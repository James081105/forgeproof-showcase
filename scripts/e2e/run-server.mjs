import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const child = spawn(process.execPath, ["--import", "tsx", "scripts/e2e/fixture-server.ts"], {
  cwd: root,
  env: process.env,
  stdio: "inherit",
  windowsHide: true
});

let stopping = false;
let childExited = false;

function stop(signal) {
  if (stopping) return;
  stopping = true;
  if (!childExited) child.kill(signal);
}

process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));
child.on("error", (error) => {
  console.error(`[forgeproof-e2e] server failed to start: ${error.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  childExited = true;
  if (stopping) process.exit(0);
  if (signal && process.platform !== "win32") process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
