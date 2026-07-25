import { spawn } from "node:child_process";
import { access, mkdtemp, readdir, rm, rmdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        probe.close(() => reject(new Error("port allocation failed")));
        return;
      }
      probe.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

function configuredBaseURL(raw) {
  if (!raw) return null;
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

async function removeTemporaryState(directory) {
  await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  try {
    await access(directory);
  } catch {
    return;
  }
  await removeEmptyTree(directory);
}

async function removeEmptyTree(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) await removeEmptyTree(child);
    else await rm(child, { force: true });
  }
  await rmdir(directory);
}

export async function runE2E() {
  const requestedBaseURL = configuredBaseURL(process.env.FORGEPROOF_E2E_BASE_URL?.trim());
  if (process.env.FORGEPROOF_E2E_SKIP_WEBSERVER === "1" && !requestedBaseURL) {
    throw new Error("FORGEPROOF_E2E_BASE_URL is required when the E2E web server is skipped");
  }
  const baseURL = requestedBaseURL ?? new URL(`http://127.0.0.1:${await findAvailablePort()}`);
  const configuredStateDir = process.env.FORGEPROOF_E2E_STATE_DIR?.trim();
  const ownsStateDir = !configuredStateDir;
  const stateDir = configuredStateDir ?? await mkdtemp(path.join(tmpdir(), "forgeproof-e2e-state-"));
  const cli = require.resolve("@playwright/test/cli");
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [cli, "test", "--config", "playwright.config.ts"], {
        cwd: projectRoot,
        env: {
          ...process.env,
          FORGEPROOF_E2E_BASE_URL: baseURL.origin,
          FORGEPROOF_E2E_STATE_DIR: stateDir
        },
        stdio: "inherit",
        windowsHide: true
      });
      child.once("error", () => reject(new Error("Playwright could not start")));
      child.once("exit", (code) => code === 0
        ? resolve()
        : reject(new Error(`Playwright failed with exit ${code ?? "unknown"}`)));
    });
  } finally {
    if (ownsStateDir) {
      await removeTemporaryState(stateDir);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runE2E().catch((error) => {
    const message = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`e2e failed: ${message}\n`);
    process.exitCode = 1;
  });
}
