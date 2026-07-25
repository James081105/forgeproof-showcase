import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
  createGatewayServer,
  type AdminAction,
  type AuthorizationContext,
  type GatewayAuthorizer,
  type GatewayEvent,
  type GatewayManifest,
  type GatewayProof,
  type GatewayProjectionService,
  type GatewayPublicEvidenceSource,
  type GatewayRecordedEvidenceSource,
  type GatewayRunSource,
  type PublicPassport
} from "../../gateway/src/index.ts";
import type { ForgeProofProof, SourceMode } from "../../../packages/contracts/src/index.ts";
import {
  FixtureRunSource,
  RecordedActualRunSource,
  type EvoRunSource
} from "../../../packages/evo-adapter/src/index.ts";
import { validateManifest } from "../../proof-api/src/index.ts";
import type { ProjectionJournalEntry } from "../../bpp-sync/index.ts";
import {
  resolveRuntimeOptions,
  type ForgeProofRuntimeOptions,
  type ResolvedForgeProofRuntimeOptions
} from "./config.ts";
import { PersistentProofStore } from "./proof-store.ts";
import { PersistentProjectionService } from "./projection-service.ts";
import { RecordedRuntimeRunSource } from "./recorded-run-source.ts";
import { RecordedRunEvidenceReader } from "./recorded-evidence.ts";
import { stageRuntimeShell } from "./runtime-shell.ts";

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
export const FIXTURE_PUBLIC_SLUG = "fixture-proof-shell";

export interface RuntimeRunSource extends EvoRunSource {
  readonly mode: SourceMode;
  getRun(runId: string): Promise<Record<string, unknown>>;
  latestRunId(): Promise<string | null>;
  reset(): Promise<void>;
}

export interface RuntimeProofStore {
  getProof(runId: string): Promise<GatewayProof | ForgeProofProof | null>;
  reset(): Promise<void>;
}

export interface RuntimeProjectionService extends GatewayProjectionService {
  getPassport(runId: string): Promise<PublicPassport | null>;
  findPublicRunId?(slug: string): Promise<string | null>;
  reset(): Promise<void>;
  journalSnapshot(): Promise<{ outbox: Record<string, ProjectionJournalEntry> }>;
}

export interface RuntimeComposition {
  runSource: RuntimeRunSource;
  proofStore: RuntimeProofStore;
  projection: RuntimeProjectionService;
  publicEvidenceSource?: GatewayPublicEvidenceSource;
  recordedEvidenceSource?: GatewayRecordedEvidenceSource;
  resetChecks?: () => Promise<Record<string, boolean>>;
}

export class LoopbackAuthorizer implements GatewayAuthorizer {
  authorize(context: AuthorizationContext, _action: AdminAction): boolean {
    return typeof context.remoteAddress === "string" && LOOPBACK_ADDRESSES.has(context.remoteAddress);
  }
}

export class ForgeProofRuntime {
  readonly options: ResolvedForgeProofRuntimeOptions;
  readonly runSource: RuntimeRunSource;
  readonly proofStore: RuntimeProofStore;
  readonly projection: RuntimeProjectionService;
  readonly server: Server;
  readonly #resetChecks: (() => Promise<Record<string, boolean>>) | undefined;
  #lockTail: Promise<void> = Promise.resolve();

  private constructor(options: {
    config: ResolvedForgeProofRuntimeOptions;
    composition: RuntimeComposition;
  }) {
    this.options = options.config;
    this.runSource = options.composition.runSource;
    this.proofStore = options.composition.proofStore;
    this.projection = options.composition.projection;
    const publicEvidenceSource = options.composition.publicEvidenceSource;
    const recordedEvidenceSource = options.composition.recordedEvidenceSource;
    this.#resetChecks = options.composition.resetChecks;
    const gatewayRunSource: GatewayRunSource = {
      startRun: (input) => this.#locked(() => this.runSource.startRun(input)),
      events: (runId) => this.#gatewayEvents(runId),
      manifest: (runId) => this.#locked(async () => this.runSource.manifest(runId) as unknown as GatewayManifest),
      getRun: (runId) => this.#locked(() => this.runSource.getRun(runId))
    };
    this.server = createGatewayServer({
      runSource: gatewayRunSource,
      proofSource: {
        getProof: (runId) => this.#locked(async () => this.proofStore.getProof(runId) as unknown as GatewayProof)
      },
      ...(publicEvidenceSource
        ? {
            publicEvidenceSource: {
              getBySlug: (slug: string) => this.#locked(() => publicEvidenceSource.getBySlug(slug))
            }
          }
        : {}),
      ...(recordedEvidenceSource ? { recordedEvidenceSource } : {}),
      projection: {
        sync: (runId, proof) => this.#locked(() => this.projection.sync(runId, proof)),
        finalize: (runId, proof) => this.#locked(() => this.projection.finalize(runId, proof)),
        getPassport: (runId) => this.#locked(() => this.projection.getPassport(runId))
      },
      authorizer: new LoopbackAuthorizer(),
      demoReset: { reset: () => this.reset() },
      logger: {
        error(message, context) {
          process.stderr.write(`${message} ${JSON.stringify(context ?? {})}\n`);
        }
      }
    }, {
      staticFiles: { root: this.options.shellRoot, spaFallback: true }
    });
  }

  static async open(
    rawOptions: ForgeProofRuntimeOptions,
    composition?: RuntimeComposition
  ): Promise<ForgeProofRuntime> {
    const config = resolveRuntimeOptions(rawOptions);
    await mkdir(config.stateDir, { recursive: true });
    const baseComposition = composition ?? (config.runSource === "recorded"
      ? await ForgeProofRuntime.#openRecordedComposition(config)
      : await ForgeProofRuntime.#openFixtureComposition(config));
    const built: RuntimeComposition = config.recordedRunRoot && !baseComposition.recordedEvidenceSource
      ? {
          ...baseComposition,
          recordedEvidenceSource: await RecordedRunEvidenceReader.open(config.recordedRunRoot)
        }
      : baseComposition;
    const latestRunId = await built.runSource.latestRunId();
    const latestManifest = latestRunId === null ? null : await built.runSource.manifest(latestRunId);
    const staged = await stageRuntimeShell({
      sourceRoot: config.shellRoot,
      stateDir: config.stateDir,
      sourceMode: built.runSource.mode,
      evidenceClassification: built.runSource.mode === "OFFLINE_FIXTURE"
        ? "OFFLINE_FIXTURE"
        : composition
          ? "TEST_FIXTURE"
          : config.recorded?.allowTestFixture === true
            ? "TEST_FIXTURE"
            : "RECORDED_ACTUAL_RUN",
      latestRunId,
      recordedEvidenceAvailable: built.recordedEvidenceSource !== undefined,
      ...(latestManifest ? {
        requirementCard: latestManifest.input.requirementCard,
        styleReference: latestManifest.input.styleReference
      } : {}),
      ...(config.demoBackup ? { backup: config.demoBackup } : {})
    });
    return new ForgeProofRuntime({
      config: { ...config, shellRoot: staged.shellRoot },
      composition: built
    });
  }

  static #bppOptions(
    config: ResolvedForgeProofRuntimeOptions
  ): { bppUrl: string; bppTeamToken: string } | Record<string, never> {
    return config.bppUrl && config.bppTeamToken
      ? { bppUrl: config.bppUrl, bppTeamToken: config.bppTeamToken }
      : {};
  }

  static async #openFixtureComposition(
    config: ResolvedForgeProofRuntimeOptions
  ): Promise<RuntimeComposition> {
    const runSource = new FixtureRunSource({ fixtureRoot: config.fixtureRoot, stateRoot: config.stateDir });
    const proofStore = new PersistentProofStore({
      runSource,
      stateDir: config.stateDir,
      sourceMode: "OFFLINE_FIXTURE",
      runRoot: () => config.fixtureRoot
    });
    const projection = await PersistentProjectionService.open({
      stateDir: config.stateDir,
      runSource,
      ...ForgeProofRuntime.#bppOptions(config)
    });
    const publicEvidenceSource: GatewayPublicEvidenceSource = {
      getBySlug: async (slug) => {
        if (slug !== FIXTURE_PUBLIC_SLUG) return null;
        const runId = await runSource.latestRunId();
        return runId ? { slug, runId } : null;
      }
    };
    return {
      runSource,
      proofStore,
      projection,
      publicEvidenceSource,
      resetChecks: async () => {
        const journal = await projection.journalSnapshot();
        return {
          outboxCleared: Object.keys(journal.outbox).length === 0,
          sourceOfflineFixture: runSource.mode === "OFFLINE_FIXTURE"
        };
      }
    };
  }

  static async #openRecordedComposition(
    config: ResolvedForgeProofRuntimeOptions
  ): Promise<RuntimeComposition> {
    const recorded = config.recorded;
    if (!recorded) {
      throw new TypeError("recorded run source configuration is required for FORGEPROOF_RUN_SOURCE=recorded");
    }
    const recordedSource = new RecordedActualRunSource({
      bundleRoot: recorded.bundleRoot,
      bundleSha256: recorded.bundleSha256,
      sourceLockPath: config.sourceLockPath,
      validateManifest,
      allowTestFixture: recorded.allowTestFixture
    });
    const runSource = new RecordedRuntimeRunSource(recordedSource);
    const proofStore = new PersistentProofStore({
      runSource,
      stateDir: config.stateDir,
      sourceMode: "RECORDED_ACTUAL_RUN",
      runRoot: (manifest) => join(recorded.bundleRoot, "runs", manifest.runId),
      validatorOptions: (manifest) => ({
        expectedChainHead: manifest.eventChain.headHash,
        expectedEventCount: manifest.eventChain.eventCount
      })
    });
    const projection = await PersistentProjectionService.open({
      stateDir: config.stateDir,
      runSource,
      sourceLockPath: config.sourceLockPath,
      ...(config.projectionTargetBaseUrl && config.bppTargetProfileKey
        ? {
            projectionTargetBaseUrl: config.projectionTargetBaseUrl,
            bppTargetProfileKey: config.bppTargetProfileKey
          }
        : {}),
      ...ForgeProofRuntime.#bppOptions(config)
    });
    const publicEvidenceSource: GatewayPublicEvidenceSource = {
      getBySlug: async (slug) => {
        const runId = await projection.findPublicRunId(slug);
        return runId ? { slug, runId } : null;
      }
    };
    return {
      runSource,
      proofStore,
      projection,
      publicEvidenceSource,
      resetChecks: async () => {
        const journal = await projection.journalSnapshot();
        return {
          outboxCleared: Object.keys(journal.outbox).length === 0,
          sourceRecordedActualRun: runSource.mode === "RECORDED_ACTUAL_RUN",
          recordedEvidenceIntact: (await runSource.latestRunId()) !== null
        };
      }
    };
  }

  async start(): Promise<{ host: string; port: number; url: string }> {
    if (!this.server.listening) {
      const listenError = once(this.server, "error").then(([error]) => Promise.reject(error));
      const listening = once(this.server, "listening");
      this.server.listen(this.options.port, this.options.host);
      await Promise.race([listening, listenError]);
    }
    const address = this.server.address() as AddressInfo;
    const hostForUrl = address.family === "IPv6" ? `[${address.address}]` : address.address;
    return { host: address.address, port: address.port, url: `http://${hostForUrl}:${address.port}` };
  }

  async stop(): Promise<void> {
    if (!this.server.listening) return;
    const closed = once(this.server, "close");
    this.server.close();
    this.server.closeIdleConnections();
    this.server.closeAllConnections();
    await closed;
  }

  async reset(): Promise<{ resetId: string; healthy: true; checks: Record<string, boolean> }> {
    return this.#locked(async () => {
      await this.runSource.reset();
      await this.proofStore.reset();
      await this.projection.reset();
      const sourceChecks = this.#resetChecks ? await this.#resetChecks() : {};
      return {
        resetId: `reset_${Date.now()}_${randomUUID().replaceAll("-", "")}`,
        healthy: true,
        checks: {
          runsCleared: true,
          proofsCleared: true,
          ...sourceChecks
        }
      };
    });
  }

  async *#gatewayEvents(runId: string): AsyncIterable<GatewayEvent> {
    const release = await this.#acquireLock();
    try {
      for await (const event of this.runSource.events(runId)) {
        yield { ...event };
      }
    } finally {
      release();
    }
  }

  async #locked<T>(operation: () => Promise<T>): Promise<T> {
    const release = await this.#acquireLock();
    try {
      return await operation();
    } finally {
      release();
    }
  }

  async #acquireLock(): Promise<() => void> {
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const previous = this.#lockTail;
    this.#lockTail = previous.then(() => current);
    await previous;
    return release;
  }
}

export async function createForgeProofRuntime(
  options: ForgeProofRuntimeOptions,
  composition?: RuntimeComposition
): Promise<ForgeProofRuntime> {
  return ForgeProofRuntime.open(options, composition);
}
