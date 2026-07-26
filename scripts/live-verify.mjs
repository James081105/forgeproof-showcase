import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npmCli = process.env.npm_execpath;
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const staticOnly = process.argv.includes("--static");

if (!npmCli) {
  process.stderr.write("live:verify must be started through npm\n");
  process.exit(1);
}

const resolveConfigured = (value) => value ? path.resolve(repositoryRoot, value) : null;
const evoforgeCandidates = [
  resolveConfigured(process.env.EVOFORGE_DIR),
  path.resolve(repositoryRoot, "..", "evoforge-worktrees", "phase-b-integration"),
  path.resolve(repositoryRoot, "..", "evoforge-q4")
].filter(Boolean);
const evoforgeDir = evoforgeCandidates.find((candidate) => existsSync(path.join(candidate, "scripts", "run-music-phase-b-durable.mjs")));
const initialHtml = resolveConfigured(process.env.FORGEPROOF_INITIAL_HTML) ?? path.join(repositoryRoot, "workloads", "music-visualization", "initial.html");
const providerCanaryDir = resolveConfigured(process.env.FORGEPROOF_PROVIDER_CANARY_DIR) ?? path.join(repositoryRoot, "var", "provider-canary");
const actualRunDir = resolveConfigured(process.env.FORGEPROOF_LIVE_RUN_DIR) ?? path.join(repositoryRoot, "evidence", "live-runs", "run-1785010723454-a0d32d");

function requireFile(file, label) {
  if (!existsSync(file)) throw new Error(`${label} is missing: ${file}`);
}

function run(command, args, cwd, label, options = {}) {
  process.stdout.write(`[verify] ${label}\n`);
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
  if (!evoforgeDir) throw new Error("EvoForge live runner is unavailable; set EVOFORGE_DIR");
  requireFile(initialHtml, "repository-owned music initial HTML");
  requireFile(path.join(repositoryRoot, "workloads", "music-visualization", "requirement-card.zh-CN.txt"), "music requirement card");

  run(process.execPath, [npmCli, "test"], path.join(repositoryRoot, "services", "live-facade"), "live facade tests");
  requireFile(path.join(actualRunDir, "completion-result.json"), "committed actual run completion result");
  run(process.execPath, [path.join(repositoryRoot, "services", "live-facade", "scripts", "audit-live-run.mjs"), "--run-dir", actualRunDir], repositoryRoot, "independent actual run audit");
  runPnpm(["type-check"], path.join(repositoryRoot, "apps", "evoforge-q4-frontend"), "frontend typecheck");
  runPnpm(["build-only"], path.join(repositoryRoot, "apps", "evoforge-q4-frontend"), "frontend production build");
  run(process.execPath, [npmCli, "run", "typecheck"], evoforgeDir, "EvoForge typecheck");

  const initialHash = createHash("sha256").update(readFileSync(initialHtml)).digest("hex");
  if (!staticOnly) {
    if (!process.env.STEPFUN_API_KEY) throw new Error("STEPFUN_API_KEY is absent from the live backend environment");
    const bundlePath = path.join(providerCanaryDir, "evidence-bundle.json");
    const providerCallPath = path.join(providerCanaryDir, "provider-call.json");
    requireFile(bundlePath, "provider canary evidence bundle");
    requireFile(providerCallPath, "provider canary call");
    const providerCall = JSON.parse(readFileSync(providerCallPath, "utf8"));
    if (providerCall.request_model !== "step-explore" || providerCall.response_model !== "step-explore" || providerCall.http_status !== 200) {
      throw new Error("provider canary does not attest step-explore with HTTP 200");
    }
  }
  process.stdout.write(`live verification passed (${staticOnly ? "static" : "runtime-ready"}); initial_html_sha256=${initialHash}\n`);
} catch (error) {
  process.stderr.write(`live verification failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
