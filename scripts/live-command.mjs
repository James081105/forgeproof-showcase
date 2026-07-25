import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2];
const supportedModes = new Set(["backend", "frontend", "dev"]);

if (!supportedModes.has(mode)) {
  process.stderr.write("usage: node scripts/live-command.mjs <backend|frontend|dev>\n");
  process.exit(2);
}

const backendEntry = path.join(repositoryRoot, "services", "live-facade", "src", "server.mjs");
const viteEntry = path.join(repositoryRoot, "apps", "evoforge-q4-frontend", "node_modules", "vite", "bin", "vite.js");
const children = new Set();
let shuttingDown = false;

function launch(name, command, args, extraEnv = {}, cwd = repositoryRoot) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
    windowsHide: true
  });
  children.add(child);
  child.once("exit", () => children.delete(child));
  child.once("error", (error) => {
    process.stderr.write(`${name} failed to start: ${error.message}\n`);
  });
  return child;
}

function backend() {
  if (!existsSync(backendEntry)) throw new Error(`live facade entry is missing: ${backendEntry}`);
  return launch("backend", process.execPath, [backendEntry]);
}

function frontend() {
  if (!existsSync(viteEntry)) throw new Error("frontend dependencies are missing; run npm run live:install");
  const frontendRoot = path.join(repositoryRoot, "apps", "evoforge-q4-frontend");
  const host = process.env.FORGEPROOF_WEB_HOST ?? "127.0.0.1";
  const port = process.env.FORGEPROOF_WEB_PORT ?? "5173";
  return launch(
    "frontend",
    process.execPath,
    [viteEntry, "--host", host, "--port", port, "--strictPort"],
    {
      VITE_API_BASE: process.env.VITE_API_BASE ?? "http://127.0.0.1:8787",
      VITE_USE_MOCK: "false"
    },
    frontendRoot
  );
}

async function stopAll(signal = "SIGTERM") {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.exitCode === null && !child.killed) child.kill(signal);
  }
  await Promise.all([...children].map((child) => new Promise((resolveExit) => {
    if (child.exitCode !== null) return resolveExit();
    child.once("exit", resolveExit);
    setTimeout(() => resolveExit(), 5_000).unref();
  })));
}

const signalHandler = (signal) => {
  void stopAll(signal).then(() => process.exit(0));
};
process.once("SIGINT", () => signalHandler("SIGINT"));
process.once("SIGTERM", () => signalHandler("SIGTERM"));

try {
  const launched = mode === "backend" ? [backend()] : mode === "frontend" ? [frontend()] : [backend(), frontend()];
  if (mode === "dev") {
    const webHost = process.env.FORGEPROOF_WEB_HOST ?? "127.0.0.1";
    const webPort = process.env.FORGEPROOF_WEB_PORT ?? "5173";
    const apiHost = process.env.FORGEPROOF_API_HOST ?? "127.0.0.1";
    const apiPort = process.env.FORGEPROOF_API_PORT ?? "8787";
    process.stdout.write(`ForgeProof UI: http://${webHost}:${webPort}\nForgeProof API: http://${apiHost}:${apiPort}\n`);
  }
  const result = await Promise.race(launched.map((child) => new Promise((resolveExit) => {
    child.once("exit", (code, signal) => resolveExit({ code, signal }));
  })));
  await stopAll();
  process.exitCode = result.code ?? (result.signal ? 1 : 0);
} catch (error) {
  await stopAll();
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
