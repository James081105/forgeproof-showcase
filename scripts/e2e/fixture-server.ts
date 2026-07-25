import { access, mkdtemp, readdir, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createForgeProofRuntime, type ForgeProofRuntime } from "../../services/runtime/src/index.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const baseURL = loopbackOrigin(process.env.FORGEPROOF_E2E_BASE_URL ?? "http://127.0.0.1:4173");
const configuredStateDir = process.env.FORGEPROOF_E2E_STATE_DIR?.trim();
const ownsStateDir = !configuredStateDir;
const stateDir = configuredStateDir
  ? resolve(configuredStateDir)
  : await mkdtemp(join(tmpdir(), "forgeproof-e2e-state-"));

let runtime: ForgeProofRuntime | undefined;
let stopping = false;

try {
  runtime = await createForgeProofRuntime({
    repoRoot,
    stateDir,
    host: baseURL.hostname === "[::1]" ? "::1" : "127.0.0.1",
    port: Number(baseURL.port),
    bppUrl: "",
    bppTeamToken: ""
  });
  const address = await runtime.start();
  if (address.port !== Number(baseURL.port)) {
    throw new Error(`Runtime listened on unexpected port ${address.port}`);
  }
  process.stdout.write(`[forgeproof-e2e] OFFLINE_FIXTURE listening on ${baseURL.origin}\n`);
} catch (error) {
  await cleanup();
  throw error;
}

async function cleanup(): Promise<void> {
  await runtime?.stop();
  if (ownsStateDir) {
    await removeTemporaryState(stateDir);
  }
}

async function removeTemporaryState(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  try {
    await access(directory);
  } catch {
    return;
  }
  await removeEmptyTree(directory);
}

async function removeEmptyTree(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const child = join(directory, entry.name);
    if (entry.isDirectory()) await removeEmptyTree(child);
    else await rm(child, { force: true });
  }
  await rmdir(directory);
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  try {
    await cleanup();
    process.exit(0);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown cleanup error";
    process.stderr.write(`[forgeproof-e2e] cleanup failed after ${signal}: ${message}\n`);
    process.exit(1);
  }
}

process.once("SIGINT", () => { void shutdown("SIGINT"); });
process.once("SIGTERM", () => { void shutdown("SIGTERM"); });

function loopbackOrigin(raw: string): URL {
  const url = new URL(raw);
  const port = Number(url.port);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65_535
  ) {
    throw new Error("FORGEPROOF_E2E_BASE_URL must be a loopback HTTP origin with an explicit port");
  }
  return url;
}
