import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createGatewayServer,
  type AdminAction,
  type AuthorizationContext,
  type GatewayAuthorizer,
  type GatewayEvent,
  type GatewayManifest,
  type GatewayProof,
  type GatewayRunSource
} from "../../gateway/src/index.ts";
import { FixtureRunSource } from "../../../packages/evo-adapter/src/index.ts";
import {
  resolveRuntimeOptions,
  type ForgeProofRuntimeOptions,
  type ResolvedForgeProofRuntimeOptions
} from "./config.ts";
import { PersistentProofStore } from "./proof-store.ts";
import { PersistentProjectionService } from "./projection-service.ts";

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
export const FIXTURE_PUBLIC_SLUG = "fixture-proof-shell";

export class LoopbackAuthorizer implements GatewayAuthorizer {
  authorize(context: AuthorizationContext, _action: AdminAction): boolean {
    return typeof context.remoteAddress === "string" && LOOPBACK_ADDRESSES.has(context.remoteAddress);
  }
}

export class ForgeProofRuntime {
  readonly options: ResolvedForgeProofRuntimeOptions;
  readonly runSource: FixtureRunSource;
  readonly proofStore: PersistentProofStore;
  readonly projection: PersistentProjectionService;
  readonly server: Server;
  #lockTail: Promise<void> = Promise.resolve();

  private constructor(options: {
    config: ResolvedForgeProofRuntimeOptions;
    runSource: FixtureRunSource;
    proofStore: PersistentProofStore;
    projection: PersistentProjectionService;
  }) {
    this.options = options.config;
    this.runSource = options.runSource;
    this.proofStore = options.proofStore;
    this.projection = options.projection;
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
      publicEvidenceSource: {
        getBySlug: (slug) => this.#locked(async () => {
          if (slug !== FIXTURE_PUBLIC_SLUG) return null;
          const runId = await this.runSource.latestRunId();
          return runId ? { slug, runId } : null;
        })
      },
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

  static async open(rawOptions: ForgeProofRuntimeOptions): Promise<ForgeProofRuntime> {
    const config = resolveRuntimeOptions(rawOptions);
    await mkdir(config.stateDir, { recursive: true });
    const runSource = new FixtureRunSource({ fixtureRoot: config.fixtureRoot, stateRoot: config.stateDir });
    const proofStore = new PersistentProofStore({ runSource, runRoot: config.fixtureRoot, stateDir: config.stateDir });
    const projection = await PersistentProjectionService.open({
      stateDir: config.stateDir,
      runSource,
      ...(config.bppUrl && config.bppTeamToken
        ? { bppUrl: config.bppUrl, bppTeamToken: config.bppTeamToken }
        : {})
    });
    return new ForgeProofRuntime({ config, runSource, proofStore, projection });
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
    this.server.close();
    await once(this.server, "close");
  }

  async reset(): Promise<{ resetId: string; healthy: true; checks: Record<string, boolean> }> {
    return this.#locked(async () => {
      await this.runSource.reset();
      await this.proofStore.reset();
      await this.projection.reset();
      const journal = await this.projection.journalSnapshot();
      return {
        resetId: `reset_${Date.now()}_${randomUUID().replaceAll("-", "")}`,
        healthy: true,
        checks: {
          runsCleared: true,
          proofsCleared: true,
          outboxCleared: Object.keys(journal.outbox).length === 0,
          sourceOfflineFixture: this.runSource.mode === "OFFLINE_FIXTURE"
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

export async function createForgeProofRuntime(options: ForgeProofRuntimeOptions): Promise<ForgeProofRuntime> {
  return ForgeProofRuntime.open(options);
}
