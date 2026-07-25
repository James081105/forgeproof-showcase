import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  sha256Canonical,
  type ForgeProofProof,
  type RunManifest,
} from "../../../packages/contracts/src/index.ts";
import type {
  FinalizeOutcome,
  GatewayProof,
  GatewayProjectionService,
  PublicPassport,
  SyncOutcome,
} from "../../gateway/src/index.ts";
import {
  BppClientFailure,
  BppHttpClient,
  BppProjector,
  type BppClient,
  type BppProjectionSourceMode,
  type ProjectionBatch,
  type ProjectionIntent,
  type ProjectionJournalDocument,
  type ProjectionResult,
} from "../../bpp-sync/index.ts";

const CLAIM_METRICS = [
  { label: "Autonomous loop", claimKey: "autonomous-loop", metricKey: "autonomous_loop_claim_pass", proofClaimKey: "autonomous_loop" },
  { label: "Asset repair", claimKey: "multimodal-asset-repair", metricKey: "multimodal_asset_repair_claim_pass", proofClaimKey: "multimodal_asset_repair" },
  { label: "Code repair", claimKey: "interaction-code-repair", metricKey: "interaction_code_repair_claim_pass", proofClaimKey: "interaction_code_repair" },
  { label: "Long run", claimKey: "long-run-stability", metricKey: "long_run_stability_claim_pass", proofClaimKey: "long_run_stability" },
] as const;

const PUBLIC_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const HEX_40 = /^[a-f0-9]{40}$/u;
const BPP_DIGEST = /^sha256:[a-f0-9]{64}$/u;

class UnavailableBppClient implements BppClient {
  #unavailable(): never {
    throw new BppClientFailure("BPP_NOT_CONFIGURED", "RETRYABLE");
  }

  async readWorkbenchState(): Promise<never> { return this.#unavailable(); }
  async createProject(): Promise<never> { return this.#unavailable(); }
  async createContract(): Promise<never> { return this.#unavailable(); }
  async createTestSpec(): Promise<never> { return this.#unavailable(); }
  async freezeContract(): Promise<never> { return this.#unavailable(); }
  async importBuild(): Promise<never> { return this.#unavailable(); }
  async createEvent(): Promise<never> { return this.#unavailable(); }
  async runTest(): Promise<never> { return this.#unavailable(); }
  async draftClaim(): Promise<never> { return this.#unavailable(); }
  async createClaimEdge(): Promise<never> { return this.#unavailable(); }
  async decideClaim(): Promise<never> { return this.#unavailable(); }
  async compileClaim(): Promise<never> { return this.#unavailable(); }
  async createSnapshot(): Promise<never> { return this.#unavailable(); }
}

interface ProjectionManifestSource {
  readonly mode: BppProjectionSourceMode;
  manifest(runId: string): Promise<RunManifest>;
}

interface RecordedProjectionContext {
  projectRepositoryUrl: string;
  buildRepositoryUrl: string;
  completionRevision: string;
  targetBaseUrl: string;
  targetProfileKey: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function githubRepository(value: unknown, field: string): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be a GitHub repository URL`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`${field} must be a GitHub repository URL`);
  }
  if (
    url.protocol !== "https:" || url.hostname !== "github.com" || url.username || url.password ||
    url.search || url.hash || !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/u.test(url.pathname)
  ) {
    throw new TypeError(`${field} must be https://github.com/owner/repository`);
  }
  return `${url.origin}${url.pathname.replace(/\/$/u, "")}`;
}

async function loadRecordedProjectionContext(options: {
  sourceLockPath?: string;
  targetBaseUrl?: string;
  targetProfileKey?: string;
}): Promise<RecordedProjectionContext> {
  if (!options.sourceLockPath || !options.targetBaseUrl || !options.targetProfileKey) {
    throw new TypeError(
      "recorded projection requires Source Lock, projection target base URL, and BPP target profile key"
    );
  }
  let input: unknown;
  try {
    input = JSON.parse(await readFile(options.sourceLockPath, "utf8"));
  } catch {
    throw new TypeError("recorded projection Source Lock cannot be read");
  }
  if (!isRecord(input) || !isRecord(input.sources) || !isRecord(input.sources.evoforge)) {
    throw new TypeError("recorded projection Source Lock is invalid");
  }
  const completionRevision = input.sources.evoforge.completionRevision;
  if (typeof completionRevision !== "string" || !HEX_40.test(completionRevision)) {
    throw new TypeError("recorded projection requires a locked EvoForge completion revision");
  }
  const target = new URL(options.targetBaseUrl);
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || target.search || target.hash) {
    throw new TypeError("recorded projection target base URL is invalid");
  }
  return {
    projectRepositoryUrl: githubRepository(input.primaryRepository, "Source Lock primaryRepository"),
    buildRepositoryUrl: githubRepository(input.sources.evoforge.repository, "Source Lock EvoForge repository"),
    completionRevision,
    targetBaseUrl: target.href.replace(/\/$/u, ""),
    targetProfileKey: options.targetProfileKey,
  };
}

function proofGate(proof: ForgeProofProof): ProjectionBatch["proof"] {
  return {
    schemaVersion: proof.schemaVersion,
    runId: proof.runId,
    sourceMode: proof.sourceMode as BppProjectionSourceMode,
    manifestHash: proof.manifestHash,
    valid: proof.valid,
    validationErrors: proof.validationErrors,
  };
}

function fixtureProjectionBatch(manifest: RunManifest, proof: ForgeProofProof): ProjectionBatch {
  const problem = manifest.input.requirementCard;
  return {
    proof: proofGate(proof),
    intents: [
      {
        targetType: "PROJECT",
        logicalKey: "forgeproof-offline-fixture",
        payload: {
          title: "ForgeProof OFFLINE_FIXTURE",
          problem: "Evidence-backed autonomous frontend delivery",
          affectedUser: "Fixture builder",
          clientAlias: "OFFLINE_FIXTURE",
          repositoryUrl: "https://example.invalid/forgeproof",
          deploymentUrl: "https://example.invalid/forgeproof/offline-fixture",
          dataMode: "SYNTHETIC",
        },
      },
      {
        targetType: "CONTRACT",
        logicalKey: `requirement-${proof.runId}`,
        payload: {
          projectId: "$binding:project.id",
          problem,
          criteria: CLAIM_METRICS.map(({ label, metricKey }) => ({
            criterion: label,
            metricKey,
            operator: "EQ",
            target: 1,
            testType: "HTTP",
            owner: "TEAM",
            visibility: "PUBLIC",
          })),
        },
      },
      ...CLAIM_METRICS.map(({ label, claimKey, metricKey }) => ({
        targetType: "TEST_SPEC" as const,
        logicalKey: `${claimKey}-v1`,
        payload: {
          contractId: "$binding:contract.id",
          criterionId: `$binding:criterion.${metricKey}.id`,
          type: "HTTP",
          name: `${label} fixture proof`,
          runnerKey: "http_json_metric_v1",
          configJson: JSON.stringify({ targetProfileKey: "forgeproof_fixture", jsonKey: metricKey, metricKey }),
          expectedJson: JSON.stringify({ operator: "EQ", target: 1 }),
          timeoutMs: 30_000,
          enabled: true,
        },
      })),
      {
        targetType: "CONTRACT_FREEZE",
        logicalKey: `requirement-${proof.runId}`,
        payload: { contractId: "$binding:contract.id" },
      },
      {
        targetType: "BUILD",
        logicalKey: `fixture-build-${proof.runId}`,
        payload: {
          projectId: "$binding:project.id",
          source: "FROZEN_SEED",
          repositoryUrl: "https://example.invalid/forgeproof",
          commitSha: "fixture-build-seed",
          deploymentUrl: "https://example.invalid/forgeproof/offline-fixture",
        },
      },
      ...CLAIM_METRICS.map(({ claimKey }) => ({
        targetType: "TEST_RUN" as const,
        logicalKey: `${claimKey}-v1/fixture-build-${proof.runId}`,
        payload: {
          specId: `$binding:test_spec.${claimKey}-v1.id`,
          buildId: "$binding:build.id",
        },
      })),
      ...CLAIM_METRICS.map(({ label, claimKey, metricKey }) => ({
        targetType: "CLAIM" as const,
        logicalKey: `${claimKey}-${proof.runId}`,
        payload: {
          projectId: "$binding:project.id",
          contractId: "$binding:contract.id",
          buildId: "$binding:build.id",
          criterionId: `$binding:criterion.${metricKey}.id`,
          text: `${label} OFFLINE_FIXTURE claim remains incomplete`,
        },
      })),
    ],
  };
}

function recordedProjectionBatch(
  manifest: RunManifest,
  proof: ForgeProofProof,
  context: RecordedProjectionContext,
  finalize: boolean,
): ProjectionBatch {
  if (manifest.source.evoforgeRevision !== context.completionRevision) {
    throw new TypeError("recorded Manifest revision does not match Source Lock completion revision");
  }
  const buildKey = `evoforge-${context.completionRevision}`;
  const proofEventKey = `proof-ready-${proof.runId}`;
  const intents: ProjectionIntent[] = [
    {
      targetType: "PROJECT",
      logicalKey: "forgeproof-recorded",
      payload: {
        title: "ForgeProof",
        problem: "Evidence-backed autonomous frontend delivery",
        affectedUser: "AI builder",
        clientAlias: "ForgeProof",
        repositoryUrl: context.projectRepositoryUrl,
        deploymentUrl: context.targetBaseUrl,
        dataMode: "DEIDENTIFIED",
      },
    },
    {
      targetType: "CONTRACT",
      logicalKey: `requirement-${proof.runId}`,
      payload: {
        projectId: "$binding:project.id",
        problem: manifest.input.requirementCard,
        criteria: CLAIM_METRICS.map(({ label, metricKey }) => ({
          criterion: label,
          metricKey,
          operator: "EQ",
          target: 1,
          testType: "HTTP",
          owner: "TEAM",
          visibility: "PUBLIC",
        })),
      },
    },
    ...CLAIM_METRICS.map(({ label, claimKey, metricKey }) => ({
      targetType: "TEST_SPEC" as const,
      logicalKey: `${claimKey}-v1`,
      payload: {
        contractId: "$binding:contract.id",
        criterionId: `$binding:criterion.${metricKey}.id`,
        type: "HTTP",
        name: `${label} proof`,
        runnerKey: "http_json_metric_v1",
        configJson: JSON.stringify({
          targetProfileKey: context.targetProfileKey,
          path: `/api/forgeproof/proof/${encodeURIComponent(proof.runId)}/metrics`,
          jsonKey: metricKey,
          metricKey,
        }),
        expectedJson: JSON.stringify({ operator: "EQ", target: 1 }),
        timeoutMs: 30_000,
        enabled: true,
      },
    })),
    {
      targetType: "CONTRACT_FREEZE",
      logicalKey: `requirement-${proof.runId}`,
      payload: { contractId: "$binding:contract.id" },
    },
    {
      targetType: "BUILD",
      logicalKey: buildKey,
      payload: {
        projectId: "$binding:project.id",
        source: "GITHUB",
        repositoryUrl: context.buildRepositoryUrl,
        commitSha: context.completionRevision,
        deploymentUrl: context.targetBaseUrl,
      },
    },
    {
      targetType: "EVENT",
      logicalKey: proofEventKey,
      payload: {
        projectId: "$binding:project.id",
        type: "TEST",
        actorType: "SYSTEM",
        text: `ForgeProof validated recorded run ${proof.runId}`,
        source: "PROOFRUN",
        buildId: "$binding:build.id",
        visibility: "PUBLIC",
        metadataJson: JSON.stringify({
          sourceMode: proof.sourceMode,
          runId: proof.runId,
          manifestHash: proof.manifestHash,
        }),
        occurredAt: manifest.timing.endedAt,
        clientRequestId: `forgeproof-${proof.runId}-${proof.manifestHash.slice(0, 16)}-proof-ready`,
      },
    },
    ...CLAIM_METRICS.map(({ claimKey }) => ({
      targetType: "TEST_RUN" as const,
      logicalKey: `${claimKey}-v1/${buildKey}`,
      payload: {
        specId: `$binding:test_spec.${claimKey}-v1.id`,
        buildId: "$binding:build.id",
      },
    })),
    ...CLAIM_METRICS.map(({ label, claimKey, metricKey }) => ({
      targetType: "CLAIM" as const,
      logicalKey: `${claimKey}-${proof.runId}`,
      payload: {
        projectId: "$binding:project.id",
        contractId: "$binding:contract.id",
        buildId: "$binding:build.id",
        criterionId: `$binding:criterion.${metricKey}.id`,
        text: `${label} passed ForgeProof recorded evidence validation`,
      },
    })),
    ...CLAIM_METRICS.map(({ claimKey }) => ({
      targetType: "CLAIM_EDGE" as const,
      logicalKey: `${claimKey}-${proof.runId}/proof-ready`,
      payload: {
        claimId: `$binding:claim.${claimKey}-${proof.runId}.id`,
        sourceType: "EVENT",
        sourceId: `$binding:event.${proofEventKey}.id`,
        relation: "SUPPORTS",
      },
    })),
  ];
  if (finalize) {
    intents.push(
      ...CLAIM_METRICS.map(({ claimKey }) => ({
        targetType: "CLAIM_DECISION" as const,
        logicalKey: `${claimKey}-${proof.runId}`,
        payload: {
          claimId: `$binding:claim.${claimKey}-${proof.runId}.id`,
          decision: "ACCEPTED",
        },
      })),
      ...CLAIM_METRICS.map(({ claimKey }) => ({
        targetType: "CLAIM_COMPILE" as const,
        logicalKey: `${claimKey}-${proof.runId}`,
        payload: { claimId: `$binding:claim.${claimKey}-${proof.runId}.id` },
      })),
      {
        targetType: "SNAPSHOT",
        logicalKey: `passport-${proof.runId}`,
        payload: {
          projectId: "$binding:project.id",
          contractId: "$binding:contract.id",
          buildId: "$binding:build.id",
        },
      },
    );
  }
  return { proof: proofGate(proof), intents };
}

function syncOutcome(result: ProjectionResult): SyncOutcome {
  const entries = result.entries;
  const status = entries.some((entry) => entry.state === "DEAD_LETTER")
    ? "DEAD_LETTER"
    : entries.every((entry) => entry.state === "ACKNOWLEDGED")
      ? "ACKNOWLEDGED"
      : entries.some((entry) => entry.state === "RETRYABLE")
        ? "RETRYABLE"
        : entries.some((entry) => entry.state === "SENDING")
          ? "SENDING"
          : "PENDING";
  const nextAttempt = entries
    .map((entry) => entry.nextAttemptAt ? Date.parse(entry.nextAttemptAt) : Number.NaN)
    .filter(Number.isFinite)
    .sort((left, right) => left - right)[0];
  return {
    status,
    ...(entries[0] ? { projectionId: entries[0].projectionKey } : {}),
    ...(nextAttempt === undefined ? {} : { retryAfterMs: Math.max(0, nextAttempt - Date.now()) }),
  };
}

export class PersistentProjectionService implements GatewayProjectionService {
  readonly journalPath: string;
  readonly #client: BppClient;
  readonly #configured: boolean;
  readonly #runSource: ProjectionManifestSource;
  readonly #sourceLockPath: string | undefined;
  readonly #targetBaseUrl: string | undefined;
  readonly #targetProfileKey: string | undefined;
  #projector!: BppProjector;
  #operationTail: Promise<void> = Promise.resolve();

  private constructor(options: {
    journalPath: string;
    client: BppClient;
    runSource: ProjectionManifestSource;
    configured: boolean;
    sourceLockPath?: string;
    targetBaseUrl?: string;
    targetProfileKey?: string;
  }) {
    this.journalPath = options.journalPath;
    this.#client = options.client;
    this.#runSource = options.runSource;
    this.#configured = options.configured;
    this.#sourceLockPath = options.sourceLockPath;
    this.#targetBaseUrl = options.targetBaseUrl;
    this.#targetProfileKey = options.targetProfileKey;
  }

  static async open(options: {
    stateDir: string;
    runSource: ProjectionManifestSource;
    bppUrl?: string;
    bppTeamToken?: string;
    sourceLockPath?: string;
    projectionTargetBaseUrl?: string;
    bppTargetProfileKey?: string;
  }): Promise<PersistentProjectionService> {
    const journalPath = join(options.stateDir, "bpp", "projection-journal.v1.json");
    let configured = false;
    let client: BppClient = new UnavailableBppClient();
    if (options.bppUrl && options.bppTeamToken) {
      configured = true;
      client = new BppHttpClient({ baseUrl: options.bppUrl, teamToken: options.bppTeamToken });
    }
    const service = new PersistentProjectionService({
      journalPath,
      client,
      runSource: options.runSource,
      configured,
      ...(options.sourceLockPath ? { sourceLockPath: options.sourceLockPath } : {}),
      ...(options.projectionTargetBaseUrl ? { targetBaseUrl: options.projectionTargetBaseUrl } : {}),
      ...(options.bppTargetProfileKey ? { targetProfileKey: options.bppTargetProfileKey } : {}),
    });
    await service.#reopen();
    return service;
  }

  async sync(runId: string, rawProof: GatewayProof): Promise<SyncOutcome> {
    return this.#serialized(async () => {
      const proof = this.#assertProof(runId, rawProof);
      const manifest = await this.#manifestForProof(proof);
      const batch = proof.sourceMode === "OFFLINE_FIXTURE"
        ? fixtureProjectionBatch(manifest, proof)
        : recordedProjectionBatch(manifest, proof, await this.#recordedContext(), false);
      const result = this.#configured
        ? await this.#projector.project(batch)
        : await this.#enqueue(batch);
      return syncOutcome(result);
    });
  }

  async finalize(runId: string, rawProof: GatewayProof): Promise<FinalizeOutcome> {
    return this.#serialized(async () => {
      const proof = this.#assertProof(runId, rawProof);
      const manifest = await this.#manifestForProof(proof);
      if (proof.sourceMode === "OFFLINE_FIXTURE") return { status: "INCOMPLETE", passport: null };
      const requiredClaimsPass = CLAIM_METRICS.every(({ proofClaimKey }) =>
        proof.claims.some((claim) => claim.claimKey === proofClaimKey && claim.status === "PASS")
      );
      if (
        manifest.status !== "ACCEPT" || manifest.stateCoverage.terminal !== "ACCEPT" ||
        proof.metrics.finalGatePassed !== 1 || !requiredClaimsPass ||
        proof.claims.some((claim) => claim.status !== "PASS")
      ) {
        return { status: "INCOMPLETE", passport: null };
      }
      const batch = recordedProjectionBatch(manifest, proof, await this.#recordedContext(), true);
      const result = this.#configured
        ? await this.#projector.project(batch)
        : await this.#enqueue(batch);
      if (result.entries.some((entry) => entry.state === "DEAD_LETTER")) {
        return { status: "FAILED", passport: null };
      }
      const passport = await this.#passportForManifest(manifest);
      if (passport) return { status: "PUBLISHED", passport };
      return {
        status: result.entries.every((entry) => entry.state === "ACKNOWLEDGED") ? "FAILED" : "PENDING",
        passport: null,
      };
    });
  }

  async getPassport(runId: string): Promise<PublicPassport | null> {
    return this.#serialized(async () => {
      const manifest = await this.#runSource.manifest(runId);
      return this.#passportForManifest(manifest);
    });
  }

  async findPublicRunId(slug: string): Promise<string | null> {
    return this.#serialized(async () => {
      if (!PUBLIC_SLUG.test(slug)) return null;
      const candidates = (await this.#projector.journal.list()).filter((entry) =>
        entry.sourceMode === "RECORDED_ACTUAL_RUN" && entry.targetType === "SNAPSHOT" &&
        entry.state === "ACKNOWLEDGED" && entry.remote?.publicSlug === slug
      );
      const runIds = [...new Set(candidates.map((entry) => entry.runId))];
      if (runIds.length !== 1) return null;
      const runId = runIds[0]!;
      const manifest = await this.#runSource.manifest(runId);
      const passport = await this.#passportForManifest(manifest);
      return passport?.slug === slug ? runId : null;
    });
  }

  async reset(): Promise<void> {
    await this.#serialized(async () => {
      await rm(dirname(this.journalPath), { recursive: true, force: true });
      await this.#reopen();
    });
  }

  async journalSnapshot(): Promise<ProjectionJournalDocument> {
    return this.#serialized(() => this.#projector.journal.snapshot());
  }

  #assertProof(runId: string, rawProof: GatewayProof): ForgeProofProof {
    if (
      rawProof.runId !== runId ||
      (rawProof.schemaVersion !== undefined && rawProof.schemaVersion !== "forgeproof.proof.v1")
    ) {
      throw new TypeError("ForgeProof proof identity is invalid");
    }
    if (rawProof.sourceMode !== this.#runSource.mode) {
      throw new TypeError("ForgeProof proof source mode does not match the runtime source");
    }
    if (rawProof.valid !== true || !Array.isArray(rawProof.validationErrors) || rawProof.validationErrors.length !== 0) {
      throw new TypeError("invalid proof must not enter BPP projection");
    }
    return rawProof as unknown as ForgeProofProof;
  }

  async #manifestForProof(proof: ForgeProofProof): Promise<RunManifest> {
    const manifest = await this.#runSource.manifest(proof.runId);
    if (
      manifest.runId !== proof.runId || manifest.mode !== proof.sourceMode ||
      sha256Canonical(manifest) !== proof.manifestHash
    ) {
      throw new TypeError("current Manifest does not match the ForgeProof proof");
    }
    return manifest;
  }

  async #recordedContext(): Promise<RecordedProjectionContext> {
    return loadRecordedProjectionContext({
      ...(this.#sourceLockPath ? { sourceLockPath: this.#sourceLockPath } : {}),
      ...(this.#targetBaseUrl ? { targetBaseUrl: this.#targetBaseUrl } : {}),
      ...(this.#targetProfileKey ? { targetProfileKey: this.#targetProfileKey } : {}),
    });
  }

  async #enqueue(batch: ProjectionBatch): Promise<ProjectionResult> {
    const entries = await this.#projector.journal.enqueue(
      batch.intents.map((intent) => ({
        runId: batch.proof.runId,
        manifestHash: batch.proof.manifestHash,
        intent,
      })),
      Date.now(),
    );
    return {
      runId: batch.proof.runId,
      manifestHash: batch.proof.manifestHash,
      sourceMode: this.#runSource.mode,
      syncStatus: entries.every((entry) => entry.state === "ACKNOWLEDGED")
        ? "PROOF_SYNCED"
        : "PROOF_SYNC_PENDING",
      entries,
    };
  }

  async #passportForManifest(manifest: RunManifest): Promise<PublicPassport | null> {
    if (manifest.mode !== "RECORDED_ACTUAL_RUN" || manifest.status !== "ACCEPT") return null;
    const manifestHash = sha256Canonical(manifest);
    const snapshots = (await this.#projector.journal.list()).filter((entry) =>
      entry.runId === manifest.runId && entry.manifestHash === manifestHash &&
      entry.sourceMode === "RECORDED_ACTUAL_RUN" && entry.targetType === "SNAPSHOT" &&
      entry.state === "ACKNOWLEDGED"
    );
    if (snapshots.length !== 1) return null;
    const remote = snapshots[0]!.remote;
    if (
      !remote || typeof remote.remoteId !== "string" || remote.remoteId.length === 0 ||
      typeof remote.publicSlug !== "string" || !PUBLIC_SLUG.test(remote.publicSlug) ||
      typeof remote.digest !== "string" || !BPP_DIGEST.test(remote.digest)
    ) {
      return null;
    }
    return {
      passportId: remote.remoteId,
      slug: remote.publicSlug,
      status: "PUBLISHED",
      url: `/p/${encodeURIComponent(remote.publicSlug)}`,
    };
  }

  async #reopen(): Promise<void> {
    await mkdir(dirname(this.journalPath), { recursive: true });
    this.#projector = await BppProjector.open({
      journalPath: this.journalPath,
      client: this.#client,
      sourceMode: this.#runSource.mode,
    });
  }

  #serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#operationTail.then(operation);
    this.#operationTail = result.then(() => undefined, () => undefined);
    return result;
  }
}
