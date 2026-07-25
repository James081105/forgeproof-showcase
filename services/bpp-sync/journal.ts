import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import {
  assertLogicalKey,
  assertManifestHash,
  assertRunId,
  assertBppProjectionSourceMode,
  assertSafeProjectionPayload,
  assertTargetType,
  cloneJson,
  isHex64,
  projectionKey,
  projectionRequestHash,
} from "./canonical.ts";
import {
  BPP_TARGET_TYPES,
  OFFLINE_FIXTURE,
  PROJECTION_STATES,
  type BppRemoteReference,
  type BppProjectionSourceMode,
  type ProjectionIntent,
  type ProjectionJournalDocument,
  type ProjectionJournalEntry,
  type ProjectionState,
  type StoredFailure,
} from "./types.ts";

const SCHEMA_VERSION = "forgeproof.bpp-projection-journal.v1" as const;

function isoTime(epochMs: number): string {
  if (!Number.isFinite(epochMs)) throw new TypeError("clock must return a finite epoch timestamp");
  return new Date(epochMs).toISOString();
}

function cloneDocument(document: ProjectionJournalDocument): ProjectionJournalDocument {
  return structuredClone(document);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertRemoteReference(
  value: unknown,
  sourceMode: BppProjectionSourceMode,
): asserts value is BppRemoteReference {
  if (!isRecord(value) || typeof value.remoteId !== "string" || value.remoteId.length === 0) {
    throw new Error("journal contains an invalid remote reference");
  }
  if (value.publicSlug !== undefined && (typeof value.publicSlug !== "string" || value.publicSlug.length === 0)) {
    throw new Error("journal contains an invalid public slug");
  }
  if (
    value.digest !== undefined &&
    !isHex64(value.digest) &&
    !(typeof value.digest === "string" && /^sha256:[a-f0-9]{64}$/u.test(value.digest))
  ) {
    throw new Error("journal contains an invalid remote digest");
  }
  if (value.bindings !== undefined) {
    if (!isRecord(value.bindings)) throw new Error("journal contains invalid remote bindings");
    assertSafeProjectionPayload(value.bindings as Record<string, string>, sourceMode);
    for (const [key, binding] of Object.entries(value.bindings)) {
      if (key.length === 0 || typeof binding !== "string" || binding.length === 0) {
        throw new Error("journal contains invalid remote bindings");
      }
    }
  }
}

function assertStoredFailure(value: unknown, key: string): void {
  if (!isRecord(value) || !["AMBIGUOUS", "RETRYABLE", "PERMANENT"].includes(String(value.disposition))) {
    throw new Error(`journal entry ${key} has an invalid stored failure`);
  }
  if (typeof value.code !== "string" || value.code.length === 0 || typeof value.at !== "string" || Number.isNaN(Date.parse(value.at))) {
    throw new Error(`journal entry ${key} has invalid failure metadata`);
  }
  if (value.statusCode !== undefined && (!Number.isInteger(value.statusCode) || (value.statusCode as number) < 100 || (value.statusCode as number) > 599)) {
    throw new Error(`journal entry ${key} has an invalid failure status`);
  }
}

function assertTransitionHistory(value: unknown, state: ProjectionState, key: string): void {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`journal entry ${key} has no transition history`);
  let prior: ProjectionState | null = null;
  const allowed = new Set([
    "null->PENDING",
    "PENDING->SENDING",
    "SENDING->ACKNOWLEDGED",
    "SENDING->RETRYABLE",
    "SENDING->DEAD_LETTER",
    "RETRYABLE->PENDING",
  ]);
  for (const transition of value) {
    if (!isRecord(transition)) throw new Error(`journal entry ${key} has malformed transition history`);
    const from = transition.from as ProjectionState | null;
    const to = transition.to as ProjectionState;
    if (from !== prior || !allowed.has(`${String(from)}->${String(to)}`)) {
      throw new Error(`journal entry ${key} has an invalid transition history`);
    }
    if (typeof transition.at !== "string" || Number.isNaN(Date.parse(transition.at)) || typeof transition.reason !== "string" || transition.reason.length === 0) {
      throw new Error(`journal entry ${key} has invalid transition metadata`);
    }
    prior = to;
  }
  if (prior !== state) throw new Error(`journal entry ${key} history does not match its state`);
}

function assertJournalEntry(
  key: string,
  value: unknown,
  sourceMode: BppProjectionSourceMode,
): asserts value is ProjectionJournalEntry {
  if (!isRecord(value)) throw new Error(`journal entry ${key} is not an object`);
  assertRunId(value.runId);
  assertManifestHash(value.manifestHash);
  assertTargetType(value.targetType);
  assertLogicalKey(value.logicalKey);
  if (value.sourceMode !== sourceMode) throw new Error(`journal entry ${key} is not ${sourceMode}`);
  if (value.projectionKey !== key || value.projectionKey !== projectionKey(value.runId, value.manifestHash, value.targetType, value.logicalKey)) {
    throw new Error(`journal entry ${key} has an invalid projection key`);
  }
  if (!Number.isInteger(value.sequence) || (value.sequence as number) < 0) throw new Error(`journal entry ${key} has an invalid sequence`);
  if (!PROJECTION_STATES.includes(value.state as ProjectionState)) throw new Error(`journal entry ${key} has an invalid state`);
  const state = value.state as ProjectionState;
  if (!Number.isInteger(value.attempts) || (value.attempts as number) < 0) throw new Error(`journal entry ${key} has invalid attempts`);

  const payload = cloneJson(value.payload);
  assertSafeProjectionPayload(payload, sourceMode);
  const expectedRequestHash = projectionRequestHash({
    runId: value.runId,
    manifestHash: value.manifestHash,
    sourceMode,
    targetType: value.targetType,
    logicalKey: value.logicalKey,
    payload,
  });
  if (value.requestHash !== expectedRequestHash) throw new Error(`journal entry ${key} has an invalid request hash`);
  if (typeof value.createdAt !== "string" || Number.isNaN(Date.parse(value.createdAt))) throw new Error(`journal entry ${key} has invalid createdAt`);
  if (typeof value.updatedAt !== "string" || Number.isNaN(Date.parse(value.updatedAt))) throw new Error(`journal entry ${key} has invalid updatedAt`);
  assertTransitionHistory(value.history, state, key);
  const sendCount = (value.history as unknown[]).filter((transition) => isRecord(transition) && transition.to === "SENDING").length;
  if (value.attempts !== sendCount) throw new Error(`journal entry ${key} attempts do not match its history`);
  if (state === "SENDING" && value.attempts === 0) throw new Error(`journal entry ${key} has never started sending`);
  if (state === "RETRYABLE") {
    if (typeof value.nextAttemptAt !== "string" || Number.isNaN(Date.parse(value.nextAttemptAt))) {
      throw new Error(`journal entry ${key} has an invalid retry deadline`);
    }
  } else if (value.nextAttemptAt !== undefined) {
    throw new Error(`journal entry ${key} has a retry deadline in state ${state}`);
  }
  if (value.lastFailure !== undefined) assertStoredFailure(value.lastFailure, key);
  if ((state === "RETRYABLE" || state === "DEAD_LETTER") && value.lastFailure === undefined) {
    throw new Error(`journal entry ${key} is missing failure metadata`);
  }
  if (state === "ACKNOWLEDGED") assertRemoteReference(value.remote, sourceMode);
  if (state !== "ACKNOWLEDGED" && value.remote !== undefined) {
    throw new Error(`journal entry ${key} has remote data before acknowledgement`);
  }
}

function parseJournal(raw: string, sourceMode: BppProjectionSourceMode): ProjectionJournalDocument {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error("projection journal is not valid JSON", { cause: error });
  }
  if (!isRecord(value) || value.schemaVersion !== SCHEMA_VERSION) {
    throw new Error("projection journal schema version is invalid");
  }
  if (value.sourceMode !== sourceMode) {
    throw new Error(`projection journal must be ${sourceMode}`);
  }
  if (!Number.isInteger(value.revision) || (value.revision as number) < 0 || !isRecord(value.outbox)) {
    throw new Error("projection journal metadata is invalid");
  }
  const sequences = new Set<number>();
  for (const [key, entry] of Object.entries(value.outbox)) {
    assertJournalEntry(key, entry, sourceMode);
    if (sequences.has(entry.sequence)) throw new Error("projection journal contains duplicate sequence numbers");
    sequences.add(entry.sequence);
  }
  return value as unknown as ProjectionJournalDocument;
}

async function syncDirectory(path: string): Promise<void> {
  let handle;
  try {
    handle = await open(path, "r");
    await handle.sync();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!["EBADF", "EINVAL", "EISDIR", "EPERM"].includes(code ?? "")) throw error;
  } finally {
    await handle?.close();
  }
}

async function atomicWriteJson(filePath: string, document: ProjectionJournalDocument): Promise<void> {
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(document, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporaryPath, filePath);
    await syncDirectory(directory);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

interface NewEntry {
  runId: string;
  manifestHash: string;
  intent: ProjectionIntent;
}

export class ProjectionJournal {
  readonly filePath: string;
  #document: ProjectionJournalDocument;
  #mutationTail: Promise<void> = Promise.resolve();

  private constructor(filePath: string, document: ProjectionJournalDocument) {
    this.filePath = filePath;
    this.#document = document;
  }

  get sourceMode(): BppProjectionSourceMode {
    return this.#document.sourceMode;
  }

  static async open(
    filePath: string,
    sourceMode: BppProjectionSourceMode = OFFLINE_FIXTURE,
  ): Promise<ProjectionJournal> {
    if (typeof filePath !== "string" || filePath.length === 0) throw new TypeError("journal file path is required");
    assertBppProjectionSourceMode(sourceMode);
    try {
      const raw = await readFile(filePath, "utf8");
      return new ProjectionJournal(filePath, parseJournal(raw, sourceMode));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const document: ProjectionJournalDocument = {
        schemaVersion: SCHEMA_VERSION,
        sourceMode,
        revision: 0,
        outbox: {},
      };
      await atomicWriteJson(filePath, document);
      return new ProjectionJournal(filePath, document);
    }
  }

  async snapshot(): Promise<ProjectionJournalDocument> {
    await this.#mutationTail;
    return cloneDocument(this.#document);
  }

  async get(key: string): Promise<ProjectionJournalEntry | undefined> {
    const document = await this.snapshot();
    return document.outbox[key];
  }

  async list(keys?: readonly string[]): Promise<ProjectionJournalEntry[]> {
    const document = await this.snapshot();
    const entries = keys ? keys.map((key) => document.outbox[key]).filter((entry) => entry !== undefined) : Object.values(document.outbox);
    return entries.sort((left, right) => left.sequence - right.sequence);
  }

  async enqueue(entries: readonly NewEntry[], epochMs: number): Promise<ProjectionJournalEntry[]> {
    if (entries.length === 0) throw new TypeError("at least one projection entry is required");
    return this.#mutate((document) => {
      const now = isoTime(epochMs);
      const batchRunId = entries[0]!.runId;
      const batchManifestHash = entries[0]!.manifestHash;
      let nextSequence = Object.values(document.outbox).reduce((max, entry) => Math.max(max, entry.sequence), -1) + 1;
      let maximumTargetRank = Object.values(document.outbox)
        .filter((entry) => entry.runId === batchRunId && entry.manifestHash === batchManifestHash)
        .reduce((max, entry) => Math.max(max, BPP_TARGET_TYPES.indexOf(entry.targetType)), -1);
      const result: ProjectionJournalEntry[] = [];

      for (const candidate of entries) {
        if (candidate.runId !== batchRunId || candidate.manifestHash !== batchManifestHash) {
          throw new TypeError("one enqueue operation must contain exactly one proof identity");
        }
        assertRunId(candidate.runId);
        assertManifestHash(candidate.manifestHash);
        assertTargetType(candidate.intent.targetType);
        assertLogicalKey(candidate.intent.logicalKey);
        const payload = cloneJson(candidate.intent.payload);
        assertSafeProjectionPayload(payload, document.sourceMode);
        const key = projectionKey(candidate.runId, candidate.manifestHash, candidate.intent.targetType, candidate.intent.logicalKey);
        const requestHash = projectionRequestHash({
          runId: candidate.runId,
          manifestHash: candidate.manifestHash,
          sourceMode: document.sourceMode,
          targetType: candidate.intent.targetType,
          logicalKey: candidate.intent.logicalKey,
          payload,
        });
        const existing = document.outbox[key];
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new Error(`projection key collision for ${key}`);
          }
          result.push(existing);
          continue;
        }
        const targetRank = BPP_TARGET_TYPES.indexOf(candidate.intent.targetType);
        if (targetRank < maximumTargetRank) {
          throw new Error("BPP projection entries cannot be appended out of API dependency order");
        }
        maximumTargetRank = targetRank;

        const entry: ProjectionJournalEntry = {
          projectionKey: key,
          requestHash,
          sequence: nextSequence++,
          runId: candidate.runId,
          manifestHash: candidate.manifestHash,
          sourceMode: document.sourceMode,
          targetType: candidate.intent.targetType,
          logicalKey: candidate.intent.logicalKey,
          payload,
          state: "PENDING",
          attempts: 0,
          createdAt: now,
          updatedAt: now,
          history: [{ from: null, to: "PENDING", at: now, reason: "ENQUEUED" }],
        };
        document.outbox[key] = entry;
        result.push(entry);
      }
      return result;
    });
  }

  async markSending(key: string, epochMs: number): Promise<ProjectionJournalEntry> {
    return this.#transition(key, "PENDING", "SENDING", epochMs, "SEND_STARTED", (entry) => {
      entry.attempts += 1;
      delete entry.nextAttemptAt;
    });
  }

  async acknowledge(key: string, remote: BppRemoteReference, epochMs: number): Promise<ProjectionJournalEntry> {
    assertRemoteReference(remote, this.#document.sourceMode);
    return this.#transition(key, "SENDING", "ACKNOWLEDGED", epochMs, "REMOTE_CONFIRMED", (entry) => {
      entry.remote = structuredClone(remote);
      delete entry.nextAttemptAt;
      delete entry.lastFailure;
    });
  }

  async markRetryable(key: string, failure: StoredFailure, nextAttemptMs: number, epochMs: number): Promise<ProjectionJournalEntry> {
    return this.#transition(key, "SENDING", "RETRYABLE", epochMs, failure.code, (entry) => {
      entry.lastFailure = structuredClone(failure);
      entry.nextAttemptAt = isoTime(nextAttemptMs);
    });
  }

  async markDeadLetter(key: string, failure: StoredFailure, epochMs: number): Promise<ProjectionJournalEntry> {
    return this.#transition(key, "SENDING", "DEAD_LETTER", epochMs, failure.code, (entry) => {
      entry.lastFailure = structuredClone(failure);
      delete entry.nextAttemptAt;
    });
  }

  async recoverInterrupted(epochMs: number): Promise<number> {
    return this.#mutate((document) => {
      const now = isoTime(epochMs);
      let recovered = 0;
      for (const entry of Object.values(document.outbox)) {
        if (entry.state !== "SENDING") continue;
        const failure: StoredFailure = {
          disposition: "AMBIGUOUS",
          code: "PROCESS_RESTART_IN_FLIGHT",
          at: now,
        };
        entry.state = "RETRYABLE";
        entry.lastFailure = failure;
        entry.nextAttemptAt = now;
        entry.updatedAt = now;
        entry.history.push({ from: "SENDING", to: "RETRYABLE", at: now, reason: failure.code });
        recovered += 1;
      }
      return recovered;
    });
  }

  async promoteDue(epochMs: number): Promise<number> {
    return this.#mutate((document) => {
      const now = isoTime(epochMs);
      let promoted = 0;
      for (const entry of Object.values(document.outbox)) {
        if (entry.state !== "RETRYABLE" || !entry.nextAttemptAt || Date.parse(entry.nextAttemptAt) > epochMs) continue;
        entry.state = "PENDING";
        entry.updatedAt = now;
        delete entry.nextAttemptAt;
        entry.history.push({ from: "RETRYABLE", to: "PENDING", at: now, reason: "RETRY_DUE" });
        promoted += 1;
      }
      return promoted;
    });
  }

  async #transition(
    key: string,
    from: ProjectionState,
    to: ProjectionState,
    epochMs: number,
    reason: string,
    change: (entry: ProjectionJournalEntry) => void,
  ): Promise<ProjectionJournalEntry> {
    return this.#mutate((document) => {
      const entry = document.outbox[key];
      if (!entry) throw new Error(`projection ${key} does not exist`);
      if (entry.state !== from) throw new Error(`invalid projection transition ${entry.state} -> ${to}`);
      const now = isoTime(epochMs);
      change(entry);
      entry.state = to;
      entry.updatedAt = now;
      entry.history.push({ from, to, at: now, reason });
      return entry;
    });
  }

  async #mutate<T>(change: (document: ProjectionJournalDocument) => T): Promise<T> {
    let resolveResult!: (value: T | PromiseLike<T>) => void;
    let rejectResult!: (reason?: unknown) => void;
    const result = new Promise<T>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });

    this.#mutationTail = this.#mutationTail
      .then(async () => {
        const next = cloneDocument(this.#document);
        const changed = change(next);
        next.revision += 1;
        await atomicWriteJson(this.filePath, next);
        this.#document = next;
        resolveResult(structuredClone(changed));
      })
      .catch((error) => {
        rejectResult(error);
      });
    await result.catch(() => undefined);
    return result;
  }
}
