import { spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { buildShell } from "./build.mjs";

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

export async function runE2E() {
  await buildShell(projectRoot);
  const port = process.env.FORGEPROOF_E2E_PORT ?? String(await findAvailablePort());
  const cli = require.resolve("@playwright/test/cli");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "test", "--config", "scripts/ci/playwright.config.ts"], {
      cwd: projectRoot,
      env: { ...process.env, FORGEPROOF_E2E_PORT: port },
      stdio: "inherit",
      windowsHide: true
    });
    child.once("error", () => reject(new Error("Playwright could not start")));
    child.once("exit", (code) => code === 0
      ? resolve()
      : reject(new Error(`Playwright failed with exit ${code ?? "unknown"}`)));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runE2E().catch((error) => {
    const message = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`e2e failed: ${message}\n`);
    process.exitCode = 1;
  });
}
