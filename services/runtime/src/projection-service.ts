import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ForgeProofProof, RunManifest } from "../../../packages/contracts/src/index.ts";
import type {
  FinalizeOutcome,
  GatewayProof,
  GatewayProjectionService,
  PublicPassport,
  SyncOutcome
} from "../../gateway/src/index.ts";
import {
  BppClientFailure,
  BppHttpClient,
  BppProjector,
  type BppClient,
  type ProjectionBatch,
  type ProjectionJournalDocument,
  type ProjectionResult
} from "../../bpp-sync/index.ts";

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
  manifest(runId: string): Promise<RunManifest>;
}

const CLAIM_METRICS = [
  { label: "Autonomous loop", claimKey: "autonomous-loop", metricKey: "autonomous_loop_claim_pass" },
  { label: "Asset repair", claimKey: "multimodal-asset-repair", metricKey: "multimodal_asset_repair_claim_pass" },
  { label: "Code repair", claimKey: "interaction-code-repair", metricKey: "interaction_code_repair_claim_pass" },
  { label: "Long run", claimKey: "long-run-stability", metricKey: "long_run_stability_claim_pass" }
] as const;

function projectionBatch(manifest: RunManifest, proof: ForgeProofProof): ProjectionBatch {
  const problem = manifest.input.requirementCard;
  return {
    proof: {
      schemaVersion: proof.schemaVersion,
      runId: proof.runId,
      sourceMode: proof.sourceMode,
      manifestHash: proof.manifestHash,
      valid: proof.valid,
      validationErrors: proof.validationErrors
    },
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
          dataMode: "SYNTHETIC"
        }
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
            visibility: "PUBLIC"
          }))
        }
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
          enabled: true
        }
      })),
      {
        targetType: "CONTRACT_FREEZE",
        logicalKey: `requirement-${proof.runId}`,
        payload: { contractId: "$binding:contract.id" }
      },
      {
        targetType: "BUILD",
        logicalKey: `fixture-build-${proof.runId}`,
        payload: {
          projectId: "$binding:project.id",
          source: "FROZEN_SEED",
          repositoryUrl: "https://example.invalid/forgeproof",
          commitSha: "fixture-build-seed",
          deploymentUrl: "https://example.invalid/forgeproof/offline-fixture"
        }
      },
      ...CLAIM_METRICS.map(({ claimKey }) => ({
        targetType: "TEST_RUN" as const,
        logicalKey: `${claimKey}-v1/fixture-build-${proof.runId}`,
        payload: {
          specId: `$binding:test_spec.${claimKey}-v1.id`,
          buildId: "$binding:build.id"
        }
      })),
      ...CLAIM_METRICS.map(({ label, claimKey, metricKey }) => ({
        targetType: "CLAIM" as const,
        logicalKey: `${claimKey}-${proof.runId}`,
        payload: {
          projectId: "$binding:project.id",
          contractId: "$binding:contract.id",
          buildId: "$binding:build.id",
          criterionId: `$binding:criterion.${metricKey}.id`,
          text: `${label} OFFLINE_FIXTURE claim remains incomplete`
        }
      }))
    ]
  };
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
    ...(nextAttempt === undefined ? {} : { retryAfterMs: Math.max(0, nextAttempt - Date.now()) })
  };
}

export class PersistentProjectionService implements GatewayProjectionService {
  readonly journalPath: string;
  readonly #client: BppClient;
  readonly #configured: boolean;
  readonly #runSource: ProjectionManifestSource;
  #projector!: BppProjector;
  #operationTail: Promise<void> = Promise.resolve();

  private constructor(journalPath: string, client: BppClient, runSource: ProjectionManifestSource, configured: boolean) {
    this.journalPath = journalPath;
    this.#client = client;
    this.#runSource = runSource;
    this.#configured = configured;
  }

  static async open(options: {
    stateDir: string;
    runSource: ProjectionManifestSource;
    bppUrl?: string;
    bppTeamToken?: string;
  }): Promise<PersistentProjectionService> {
    const journalPath = join(options.stateDir, "bpp", "projection-journal.v1.json");
    let configured = false;
    let client: BppClient = new UnavailableBppClient();
    if (options.bppUrl && options.bppTeamToken) {
      configured = true;
      client = new BppHttpClient({ baseUrl: options.bppUrl, teamToken: options.bppTeamToken });
    }
    const service = new PersistentProjectionService(journalPath, client, options.runSource, configured);
    await service.#reopen();
    return service;
  }

  async sync(_runId: string, rawProof: GatewayProof): Promise<SyncOutcome> {
    return this.#serialized(async () => {
      if (rawProof.schemaVersion !== "forgeproof.proof.v1") {
        throw new TypeError("ForgeProof proof schema version is invalid");
      }
      const proof = rawProof as unknown as ForgeProofProof;
      if (proof.sourceMode !== "OFFLINE_FIXTURE") throw new TypeError("Phase A runtime accepts OFFLINE_FIXTURE proof only");
      const manifest = await this.#manifestForProof(proof);
      const batch = projectionBatch(manifest, proof);
      if (!this.#configured) {
        const entries = await this.#projector.journal.enqueue(
          batch.intents.map((intent) => ({ runId: proof.runId, manifestHash: proof.manifestHash, intent })),
          Date.now()
        );
        return syncOutcome({
          runId: proof.runId,
          manifestHash: proof.manifestHash,
          sourceMode: "OFFLINE_FIXTURE",
          syncStatus: "PROOF_SYNC_PENDING",
          entries
        });
      }
      return syncOutcome(await this.#projector.project(batch));
    });
  }

  async finalize(_runId: string, _proof: GatewayProof): Promise<FinalizeOutcome> {
    return { status: "INCOMPLETE", passport: null };
  }

  async getPassport(_runId: string): Promise<PublicPassport | null> {
    return null;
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

  async #manifestForProof(proof: ForgeProofProof): Promise<RunManifest> {
    return this.#runSource.manifest(proof.runId);
  }

  async #reopen(): Promise<void> {
    await mkdir(dirname(this.journalPath), { recursive: true });
    this.#projector = await BppProjector.open({ journalPath: this.journalPath, client: this.#client });
  }

  #serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#operationTail.then(operation);
    this.#operationTail = result.then(() => undefined, () => undefined);
    return result;
  }
}
