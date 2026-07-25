import {
  assertLogicalKey,
  assertManifestHash,
  assertRunId,
  assertSafeProjectionPayload,
  assertTargetType,
  cloneJson,
} from "./canonical.ts";
import { ProjectionJournal } from "./journal.ts";
import { BppClientFailure, classifyBppFailure, retryDelayMs, validateRetryPolicy } from "./retry.ts";
import {
  createBppEntity,
  reconcileBppState,
  remoteReferenceFromEntity,
  resolveAndValidateBppBody,
  type BppClient,
  type BppBodyByTarget,
} from "./bpp-api.ts";
import {
  BPP_TARGET_TYPES,
  OFFLINE_FIXTURE,
  type BppProjectionSourceMode,
  type BppProjectionRequest,
  type BppTargetType,
  type ProjectionBatch,
  type ProjectionIntent,
  type ProjectionJournalEntry,
  type ProjectionResult,
  type RetryPolicy,
  type StoredFailure,
} from "./types.ts";

const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 1_000,
  maxDelayMs: 60_000,
  jitterRatio: 0.2,
};

export interface BppProjectorOptions {
  journalPath: string;
  client: BppClient;
  sourceMode?: BppProjectionSourceMode;
  retryPolicy?: Partial<RetryPolicy>;
  clock?: () => number;
  random?: () => number;
}

function assertProofGate(batch: ProjectionBatch, sourceMode: BppProjectionSourceMode): void {
  const { proof } = batch;
  if (!proof || proof.schemaVersion !== "forgeproof.proof.v1") {
    throw new TypeError("only forgeproof.proof.v1 can be projected");
  }
  assertRunId(proof.runId);
  assertManifestHash(proof.manifestHash);
  if (proof.sourceMode !== sourceMode) {
    throw new TypeError(`BPP projector is bound to ${sourceMode}`);
  }
  if (proof.valid !== true || !Array.isArray(proof.validationErrors) || proof.validationErrors.length !== 0) {
    throw new TypeError("invalid proof must not enter BPP projection");
  }
  if (!Array.isArray(batch.intents) || batch.intents.length === 0) {
    throw new TypeError("at least one BPP projection intent is required");
  }
}

function normalizeIntents(
  intents: readonly ProjectionIntent[],
  sourceMode: BppProjectionSourceMode,
): ProjectionIntent[] {
  let previousRank = -1;
  const identities = new Set<string>();
  const testSpecCriteria = new Set<string>();
  return intents.map((intent) => {
    assertTargetType(intent.targetType);
    assertLogicalKey(intent.logicalKey);
    const rank = BPP_TARGET_TYPES.indexOf(intent.targetType);
    if (rank < previousRank) {
      throw new TypeError("BPP projection intents are not in API dependency order");
    }
    previousRank = rank;
    const identity = `${intent.targetType}\0${intent.logicalKey}`;
    if (identities.has(identity)) throw new TypeError(`duplicate projection intent ${intent.targetType}/${intent.logicalKey}`);
    identities.add(identity);
    const payload = cloneJson(intent.payload);
    assertSafeProjectionPayload(payload, sourceMode);
    if (intent.targetType === "TEST_SPEC" && payload !== null && !Array.isArray(payload) && typeof payload === "object") {
      const criterionId = payload.criterionId;
      if (typeof criterionId !== "string" || testSpecCriteria.has(criterionId)) {
        throw new TypeError("each BPP criterion may bind to exactly one TestSpec");
      }
      testSpecCriteria.add(criterionId);
    }
    return { targetType: intent.targetType, logicalKey: intent.logicalKey, payload };
  });
}

export class BppProjector {
  readonly journal: ProjectionJournal;
  readonly #client: BppClient;
  readonly #sourceMode: BppProjectionSourceMode;
  readonly #retryPolicy: RetryPolicy;
  readonly #clock: () => number;
  readonly #random: () => number;
  #operationTail: Promise<void> = Promise.resolve();

  private constructor(options: {
    journal: ProjectionJournal;
    client: BppClient;
    sourceMode: BppProjectionSourceMode;
    retryPolicy: RetryPolicy;
    clock: () => number;
    random: () => number;
  }) {
    this.journal = options.journal;
    this.#client = options.client;
    this.#sourceMode = options.sourceMode;
    this.#retryPolicy = options.retryPolicy;
    this.#clock = options.clock;
    this.#random = options.random;
  }

  static async open(options: BppProjectorOptions): Promise<BppProjector> {
    if (!options.client || typeof options.client.readWorkbenchState !== "function" || typeof options.client.createProject !== "function" || typeof options.client.createSnapshot !== "function") {
      throw new TypeError("an injectable route-aligned BPP client is required");
    }
    const retryPolicy = { ...DEFAULT_RETRY_POLICY, ...options.retryPolicy };
    validateRetryPolicy(retryPolicy);
    const clock = options.clock ?? Date.now;
    const random = options.random ?? Math.random;
    const sourceMode = options.sourceMode ?? OFFLINE_FIXTURE;
    const journal = await ProjectionJournal.open(options.journalPath, sourceMode);
    const projector = new BppProjector({ journal, client: options.client, sourceMode, retryPolicy, clock, random });
    const now = clock();
    await journal.recoverInterrupted(now);
    await journal.promoteDue(now);
    return projector;
  }

  async project(batch: ProjectionBatch): Promise<ProjectionResult> {
    return this.#serialized(async () => {
      assertProofGate(batch, this.#sourceMode);
      const intents = normalizeIntents(batch.intents, this.#sourceMode);
      const enqueued = await this.journal.enqueue(
        intents.map((intent) => ({ runId: batch.proof.runId, manifestHash: batch.proof.manifestHash, intent })),
        this.#clock(),
      );
      const keys = enqueued.map((entry) => entry.projectionKey);
      await this.journal.promoteDue(this.#clock());
      await this.#drainKeys(keys);
      return this.#result(batch.proof.runId, batch.proof.manifestHash, keys);
    });
  }

  async resume(runId: string, manifestHash: string): Promise<ProjectionResult> {
    return this.#serialized(async () => {
      assertRunId(runId);
      assertManifestHash(manifestHash);
      await this.#recoverAndPromote();
      const existing = (await this.journal.list()).filter(
        (entry) => entry.runId === runId && entry.manifestHash === manifestHash,
      );
      if (existing.length === 0) throw new Error("no persisted projections exist for this proof");
      const keys = existing.map((entry) => entry.projectionKey);
      await this.#drainKeys(keys);
      return this.#result(runId, manifestHash, keys);
    });
  }

  async resumeAll(): Promise<ProjectionResult[]> {
    return this.#serialized(async () => {
      await this.#recoverAndPromote();
      const groups = new Map<string, ProjectionJournalEntry[]>();
      for (const entry of await this.journal.list()) {
        const groupKey = `${entry.runId}\0${entry.manifestHash}`;
        const group = groups.get(groupKey) ?? [];
        group.push(entry);
        groups.set(groupKey, group);
      }
      const results: ProjectionResult[] = [];
      for (const entries of groups.values()) {
        const keys = entries.map((entry) => entry.projectionKey);
        await this.#drainKeys(keys);
        results.push(await this.#result(entries[0]!.runId, entries[0]!.manifestHash, keys));
      }
      return results;
    });
  }

  async #send(pending: ProjectionJournalEntry): Promise<ProjectionJournalEntry["state"]> {
    const sending = await this.journal.markSending(pending.projectionKey, this.#clock());
    const priorAcknowledgements = (await this.journal.list())
      .filter((entry) =>
        entry.runId === sending.runId &&
        entry.manifestHash === sending.manifestHash &&
        entry.sequence < sending.sequence &&
        entry.state === "ACKNOWLEDGED" &&
        entry.remote,
      )
      .map((entry) => ({
        projectionKey: entry.projectionKey,
        targetType: entry.targetType,
        logicalKey: entry.logicalKey,
        remote: structuredClone(entry.remote!),
      }));
    const request: BppProjectionRequest = {
      projectionKey: sending.projectionKey,
      requestHash: sending.requestHash,
      runId: sending.runId,
      manifestHash: sending.manifestHash,
      sourceMode: sending.sourceMode,
      targetType: sending.targetType,
      logicalKey: sending.logicalKey,
      payload: structuredClone(sending.payload),
      attempt: sending.attempts,
      priorAcknowledgements,
    };
    let body: BppBodyByTarget[BppTargetType];
    try {
      body = resolveAndValidateBppBody(sending.targetType, sending.payload, request);
    } catch (error) {
      return this.#recordFailure(sending, classifyBppFailure(error));
    }

    try {
      if (sending.targetType === "SNAPSHOT" && sending.lastFailure && sending.lastFailure.disposition !== "PERMANENT") {
        throw new BppClientFailure("SNAPSHOT_RECONCILIATION_UNAVAILABLE", "PERMANENT");
      }
      if (sending.targetType !== "SNAPSHOT") {
        const state = await this.#client.readWorkbenchState(request);
        const reconciled = reconcileBppState(sending.targetType, body, state);
        if (reconciled) {
          const remote = remoteReferenceFromEntity(sending.targetType, sending.logicalKey, reconciled, sending.sourceMode);
          await this.journal.acknowledge(sending.projectionKey, remote, this.#clock());
          return "ACKNOWLEDGED";
        }
      }
      if (sending.attempts > this.#retryPolicy.maxAttempts) {
        throw new BppClientFailure("MAX_ATTEMPTS_EXHAUSTED", "PERMANENT");
      }
      const entity = await createBppEntity(this.#client, sending.targetType, body, request);
      const remote = remoteReferenceFromEntity(sending.targetType, sending.logicalKey, entity, sending.sourceMode);
      await this.journal.acknowledge(sending.projectionKey, remote, this.#clock());
      return "ACKNOWLEDGED";
    } catch (error) {
      let failure = classifyBppFailure(error);
      if (sending.targetType === "SNAPSHOT" && failure.disposition !== "PERMANENT") {
        failure = {
          disposition: "PERMANENT",
          code: "SNAPSHOT_RECONCILIATION_UNAVAILABLE",
          ...(failure.statusCode === undefined ? {} : { statusCode: failure.statusCode }),
        };
      } else if (failure.disposition === "AMBIGUOUS") {
        try {
          const state = await this.#client.readWorkbenchState(request);
          const reconciled = reconcileBppState(sending.targetType, body, state);
          if (reconciled) {
            const remote = remoteReferenceFromEntity(sending.targetType, sending.logicalKey, reconciled, sending.sourceMode);
            await this.journal.acknowledge(sending.projectionKey, remote, this.#clock());
            return "ACKNOWLEDGED";
          }
        } catch (lookupError) {
          const lookupFailure = classifyBppFailure(lookupError);
          if (lookupFailure.disposition === "PERMANENT") failure = lookupFailure;
        }
      }
      return this.#recordFailure(sending, failure);
    }
  }

  async #recoverAndPromote(): Promise<void> {
    const now = this.#clock();
    await this.journal.recoverInterrupted(now);
    await this.journal.promoteDue(now);
  }

  async #drainKeys(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      const entry = await this.journal.get(key);
      if (!entry) throw new Error(`projection ${key} disappeared from journal`);
      if (entry.state === "ACKNOWLEDGED") continue;
      if (entry.state !== "PENDING") break;
      const outcome = await this.#send(entry);
      if (outcome !== "ACKNOWLEDGED") break;
    }
  }

  async #recordFailure(
    sending: ProjectionJournalEntry,
    failure: ReturnType<typeof classifyBppFailure>,
  ): Promise<ProjectionJournalEntry["state"]> {
    const nowMs = this.#clock();
    const stored: StoredFailure = {
      disposition: failure.disposition,
      code: failure.code,
      ...(failure.statusCode === undefined ? {} : { statusCode: failure.statusCode }),
      at: new Date(nowMs).toISOString(),
    };
    if (failure.disposition === "PERMANENT" || sending.attempts >= this.#retryPolicy.maxAttempts) {
      await this.journal.markDeadLetter(sending.projectionKey, stored, nowMs);
      return "DEAD_LETTER";
    }
    const delay = retryDelayMs(this.#retryPolicy, sending.attempts, this.#random());
    await this.journal.markRetryable(sending.projectionKey, stored, nowMs + delay, nowMs);
    return "RETRYABLE";
  }

  async #result(runId: string, manifestHash: string, keys: readonly string[]): Promise<ProjectionResult> {
    const entries = await this.journal.list(keys);
    const syncStatus = entries.some((entry) => entry.state === "DEAD_LETTER")
      ? "PROOF_SYNC_FAILED"
      : entries.every((entry) => entry.state === "ACKNOWLEDGED")
        ? "PROOF_SYNCED"
        : "PROOF_SYNC_PENDING";
    return { runId, manifestHash, sourceMode: this.#sourceMode, syncStatus, entries };
  }

  async #serialized<T>(operation: () => Promise<T>): Promise<T> {
    let resolveResult!: (value: T | PromiseLike<T>) => void;
    let rejectResult!: (reason?: unknown) => void;
    const result = new Promise<T>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    this.#operationTail = this.#operationTail
      .then(async () => resolveResult(await operation()))
      .catch(rejectResult);
    await result.catch(() => undefined);
    return result;
  }
}
