import { resolve } from "node:path";
import { FixtureRunSource, RunNotFoundError } from "../../packages/evo-adapter/src/index.ts";
import { createGatewayServer, type GatewayRunSource } from "../../services/gateway/src/index.ts";
import { compileProof } from "../../services/proof-api/src/index.ts";

const root = resolve(import.meta.dirname, "../..");
const fixtureRoot = resolve(root, "fixtures/offline/run-fixture-core");
const staticRoot = resolve(root, "apps/forgeproof-shell/public");
const baseURL = new URL(process.env.FORGEPROOF_E2E_BASE_URL ?? "http://127.0.0.1:4173");
const host = baseURL.hostname;
const port = Number(baseURL.port || (baseURL.protocol === "https:" ? 443 : 80));

if (baseURL.protocol !== "http:" || baseURL.pathname !== "/" || !Number.isSafeInteger(port) || port < 1) {
  throw new Error("FORGEPROOF_E2E_BASE_URL must be an http origin with a valid port");
}

let runSequence = 0;
let resetSequence = 0;

function newSource(): FixtureRunSource {
  return new FixtureRunSource({
    fixtureRoot,
    idFactory: () => `run_fixture_e2e_${String(++runSequence).padStart(4, "0")}`
  });
}

let source = newSource();
const runSource: GatewayRunSource = {
  startRun: (input) => source.startRun(input),
  events: (runId) => source.events(runId),
  manifest: (runId) => source.manifest(runId)
};

const server = createGatewayServer({
  runSource,
  proofSource: {
    async getProof(runId) {
      try {
        const manifest = await source.manifest(runId);
        return await compileProof(manifest, fixtureRoot, new Date().toISOString(), {
          expectedChainHead: manifest.eventChain.headHash,
          expectedEventCount: manifest.eventChain.eventCount
        });
      } catch (error) {
        if (error instanceof RunNotFoundError) return null;
        throw error;
      }
    }
  },
  projection: {
    async sync(runId) {
      return { status: "ACKNOWLEDGED", projectionId: `e2e-${runId}` };
    },
    async finalize() {
      return { status: "INCOMPLETE", passport: null };
    },
    async getPassport() {
      return null;
    }
  },
  authorizer: {
    authorize(_context, action) {
      return action === "DEMO_RESET";
    }
  },
  demoReset: {
    async reset() {
      source = newSource();
      resetSequence += 1;
      return {
        resetId: `e2e-reset-${String(resetSequence).padStart(3, "0")}`,
        healthy: true,
        checks: { gateway: true, fixtureSource: true }
      };
    }
  }
}, {
  staticFiles: {
    root: staticRoot,
    indexFile: "index.html",
    spaFallback: true
  }
});

server.listen(port, host, () => {
  console.log(`[forgeproof-e2e] listening on ${baseURL.origin}`);
});

function closeServer(): void {
  server.closeAllConnections();
  server.close(() => process.exit(0));
}

process.on("SIGINT", closeServer);
process.on("SIGTERM", closeServer);
