import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const configuredCommand = process.env.FORGEPROOF_E2E_SERVER_COMMAND?.trim();
const child = configuredCommand
  ? spawn(configuredCommand, {
      cwd: root,
      env: process.env,
      shell: true,
      stdio: "inherit",
      windowsHide: true
    })
  : spawn(process.execPath, ["--import", "tsx", "scripts/e2e/fixture-server.ts"], {
      cwd: root,
      env: process.env,
      stdio: "inherit",
      windowsHide: true
    });

let stopping = false;

function stop(signal) {
  if (stopping) return;
  stopping = true;
  child.kill(signal);
}

process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));
child.on("error", (error) => {
  console.error(`[forgeproof-e2e] server failed to start: ${error.message}`);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
