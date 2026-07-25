import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npmCli = process.env.npm_execpath;
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

if (!npmCli) {
  process.stderr.write("live:install must be started through npm\n");
  process.exit(1);
}

function resolveFromRoot(value) {
  return path.resolve(repositoryRoot, value);
}

function findEvoForge() {
  const candidates = [
    process.env.EVOFORGE_DIR && resolveFromRoot(process.env.EVOFORGE_DIR),
    resolveFromRoot("../evoforge-worktrees/phase-b-integration"),
    resolveFromRoot("../evoforge-q4")
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(path.join(candidate, "scripts", "run-music-phase-b-durable.mjs")));
}

function run(command, args, cwd, label, options = {}) {
  process.stdout.write(`\n[${label}] ${cwd}\n`);
  const result = spawnSync(command, args, { cwd, env: process.env, stdio: "inherit", windowsHide: true, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${label} exited with ${result.status ?? "unknown"}`);
}

function runPnpm(args, cwd, label) {
  if (process.platform === "win32") {
    run(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `pnpm ${args.join(" ")}`], cwd, label);
    return;
  }
  run(pnpm, args, cwd, label);
}

try {
  const evoforgeDir = findEvoForge();
  if (!evoforgeDir) throw new Error("EvoForge live checkout is missing; set EVOFORGE_DIR to its relative or absolute path");
  run(process.execPath, [npmCli, "ci"], repositoryRoot, "root dependencies");
  run(process.execPath, [npmCli, "ci"], path.join(repositoryRoot, "services", "live-facade"), "live facade dependencies");
  runPnpm(["install", "--frozen-lockfile"], path.join(repositoryRoot, "apps", "evoforge-q4-frontend"), "frontend dependencies");
  run(process.execPath, [npmCli, "ci"], evoforgeDir, "EvoForge dependencies");
  process.stdout.write("\nLive dependencies installed. Google Chrome is required by the EvoForge Playwright evaluator.\n");
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
