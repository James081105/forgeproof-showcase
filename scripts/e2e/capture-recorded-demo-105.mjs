import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { access, mkdir, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const evidenceDirectory = resolve(
  process.env.FORGEPROOF_RECORDED_DEMO_EVIDENCE_DIR ??
  join(repoRoot, "evidence", "demo", "recorded-actual-run-105")
);
const playwrightCli = join(repoRoot, "node_modules", "@playwright", "test", "cli.js");
const bundleRoot = process.env.FORGEPROOF_RECORDED_BUNDLE_ROOT?.trim();
const bundleSha256 = process.env.FORGEPROOF_RECORDED_BUNDLE_SHA256?.trim();
if (!bundleRoot || !bundleSha256) {
  throw new Error("A real FORGEPROOF_RECORDED_BUNDLE_ROOT and FORGEPROOF_RECORDED_BUNDLE_SHA256 are required");
}
if (process.env.FORGEPROOF_RECORDED_ALLOW_TEST_FIXTURE === "1") {
  throw new Error("The formal recorded demo refuses FORGEPROOF_RECORDED_ALLOW_TEST_FIXTURE=1");
}
await access(playwrightCli).catch(() => {
  throw new Error("Playwright is not installed. Run npm ci before capturing the demo.");
});

await rm(evidenceDirectory, { recursive: true, force: true });
await mkdir(evidenceDirectory, { recursive: true });
const runtimeLog = await open(join(evidenceDirectory, "runtime-process.jsonl"), "wx");
await runtimeLog.sync();
let logTail = Promise.resolve();
let logSequence = 0;
function log(event, payload = {}) {
  const record = {
    sequence: logSequence++,
    event,
    createdAt: new Date().toISOString(),
    ...payload
  };
  logTail = logTail.then(async () => {
    await runtimeLog.appendFile(`${JSON.stringify(record)}\n`, "utf8");
    await runtimeLog.sync();
  });
  return logTail;
}

const stateDir = await mkdtemp(join(tmpdir(), "forgeproof-recorded-demo-"));
const port = await reserveLoopbackPort();
const baseURL = `http://127.0.0.1:${port}`;
const runtimeEnvironment = {
  ...process.env,
  FORGEPROOF_RUN_SOURCE: "recorded",
  FORGEPROOF_RECORDED_BUNDLE_ROOT: bundleRoot,
  FORGEPROOF_RECORDED_BUNDLE_SHA256: bundleSha256,
  FORGEPROOF_RECORDED_ALLOW_TEST_FIXTURE: "0",
  FORGEPROOF_PORT: String(port),
  FORGEPROOF_STATE_DIR: stateDir
};
delete runtimeEnvironment.FORGEPROOF_DEMO_BACKUP_VIDEO;
delete runtimeEnvironment.FORGEPROOF_DEMO_BACKUP_SIDECAR;

const runtime = spawn(process.execPath, ["--import", "tsx", "services/runtime/src/cli.ts", "demo"], {
  cwd: repoRoot,
  env: runtimeEnvironment,
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true
});
runtime.stdout.on("data", (chunk) => { void log("runtime.stdout", { text: String(chunk).trim().slice(0, 4_000) }); });
runtime.stderr.on("data", (chunk) => { void log("runtime.stderr", { text: String(chunk).trim().slice(0, 4_000) }); });
runtime.once("error", (error) => { void log("runtime.error", { name: error.name, message: error.message }); });

let captureFailure;
try {
  await log("capture.launch", { baseURL, evidenceDirectory });
  await waitForRuntime(baseURL, runtime);
  await run(process.execPath, [
    playwrightCli,
    "test",
    "tests/e2e/recorded-demo-105.spec.ts",
    "--project=desktop-chromium",
    "--workers=1",
    "--reporter=line"
  ], {
    ...runtimeEnvironment,
    FORGEPROOF_RECORDED_DEMO_CAPTURE: "1",
    FORGEPROOF_RECORDED_DEMO_EVIDENCE_DIR: evidenceDirectory,
    FORGEPROOF_E2E_BASE_URL: baseURL,
    FORGEPROOF_E2E_SKIP_WEBSERVER: "1"
  });
  await log("capture.playwright.completed");
} catch (error) {
  captureFailure = error;
  await log("capture.failed", { message: error instanceof Error ? error.message : "unknown failure" });
} finally {
  if (!runtime.killed) runtime.kill("SIGTERM");
  await Promise.race([
    new Promise((resolveExit) => runtime.once("exit", resolveExit)),
    new Promise((resolveTimeout) => setTimeout(resolveTimeout, 5_000))
  ]);
  await log("runtime.stopped", { exitCode: runtime.exitCode, signalCode: runtime.signalCode });
  await logTail;
  await runtimeLog.sync();
  await runtimeLog.close();
  await rm(stateDir, { recursive: true, force: true });
}
if (captureFailure) throw captureFailure;

const sidecarPath = join(evidenceDirectory, "forgeproof-recorded-actual-run-105.json");
const sidecar = JSON.parse(await readFile(sidecarPath, "utf8"));
process.stdout.write(`${JSON.stringify({
  classification: sidecar.classification,
  mode: sidecar.mode,
  runId: sidecar.journey.runId,
  video: sidecar.capture.videoPath,
  videoSha256: sidecar.capture.videoSha256,
  videoDurationSeconds: sidecar.capture.videoDurationSeconds,
  browserLog: sidecar.log.path,
  browserLogSha256: sidecar.log.sha256,
  runtimeLog: join(evidenceDirectory, "runtime-process.jsonl"),
  sidecar: sidecarPath
}, null, 2)}\n`);

async function waitForRuntime(origin, child) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Recorded runtime exited with code ${child.exitCode}`);
    try {
      const response = await fetch(origin, { headers: { accept: "text/html" } });
      if (response.ok) return;
    } catch {}
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  throw new Error("Recorded runtime did not become ready within 30 seconds");
}

async function reserveLoopbackPort() {
  const server = createServer();
  await new Promise((resolveReady, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveReady);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a loopback port");
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}

async function run(command, args, environment) {
  await new Promise((resolveRun, reject) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      env: environment,
      stdio: "inherit",
      windowsHide: true
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolveRun();
      else reject(new Error(`${command} ${args.join(" ")} failed with ${signal ?? `exit ${code}`}`));
    });
  });
}
