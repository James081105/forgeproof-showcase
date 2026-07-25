import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { access, cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DurableJsonlLog,
  DurableRawLog,
  durableJson,
  fileDigest
} from "./durable-capture-log.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const evidenceRoot = resolve(
  process.env.FORGEPROOF_RECORDED_DEMO_EVIDENCE_DIR ??
  join(repoRoot, "evidence", "demo", "recorded-actual-run-105")
);
const attemptId = `attempt-${new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-")}-${process.pid}`;
const evidenceDirectory = join(evidenceRoot, "attempts", attemptId);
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

await mkdir(evidenceDirectory, { recursive: true });
const runtimeLog = new DurableJsonlLog(join(evidenceDirectory, "runtime-process.jsonl"));
const runtimeStdout = new DurableRawLog(join(evidenceDirectory, "runtime.stdout.log"));
const runtimeStderr = new DurableRawLog(join(evidenceDirectory, "runtime.stderr.log"));
const playwrightStdout = new DurableRawLog(join(evidenceDirectory, "playwright.stdout.log"));
const playwrightStderr = new DurableRawLog(join(evidenceDirectory, "playwright.stderr.log"));
const captureStatusPath = join(evidenceDirectory, "capture-status.json");
await Promise.all([
  runtimeLog.open(),
  runtimeStdout.open(),
  runtimeStderr.open(),
  playwrightStdout.open(),
  playwrightStderr.open()
]);
const log = (event, payload = {}) => runtimeLog.append(event, payload);
const pendingCaptures = new Set();
const captureErrors = [];
const captureChunk = async (event, output, chunk, mirror) => {
  const bytes = Buffer.from(chunk);
  await output.append(bytes);
  await log(event, {
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex")
  });
  mirror.write(bytes);
};
const scheduleCapture = (event, output, chunk, mirror) => {
  const pending = captureChunk(event, output, chunk, mirror).catch((error) => {
    captureErrors.push(error);
  });
  pendingCaptures.add(pending);
  void pending.then(() => pendingCaptures.delete(pending));
};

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
const children = new Set([runtime]);
runtime.stdout.on("data", (chunk) => scheduleCapture("runtime.stdout", runtimeStdout, chunk, process.stdout));
runtime.stderr.on("data", (chunk) => scheduleCapture("runtime.stderr", runtimeStderr, chunk, process.stderr));
runtime.once("error", (error) => { void log("runtime.error", { name: error.name, message: error.message }); });
runtime.once("exit", () => children.delete(runtime));

let pendingSignal;
const forwardSignal = (signal) => {
  pendingSignal ??= signal;
  void log("capture.signal", { signal });
  for (const child of children) {
    if (!child.killed) child.kill(signal);
  }
};
const onSigint = () => forwardSignal("SIGINT");
const onSigterm = () => forwardSignal("SIGTERM");
process.once("SIGINT", onSigint);
process.once("SIGTERM", onSigterm);

let captureFailure;
const captureStartedAt = new Date().toISOString();
try {
  await log("capture.launch", { attemptId, baseURL, evidenceDirectory });
  await waitForRuntime(baseURL, runtime);
  await run(process.execPath, [
    playwrightCli,
    "test",
    "tests/e2e/recorded-demo-105.spec.ts",
    "--project=desktop-chromium",
    "--workers=1",
    "--reporter=line",
    `--output=${join(evidenceDirectory, "playwright-output")}`
  ], {
    ...runtimeEnvironment,
    FORGEPROOF_RECORDED_DEMO_CAPTURE: "1",
    FORGEPROOF_RECORDED_DEMO_EVIDENCE_DIR: evidenceDirectory,
    FORGEPROOF_E2E_BASE_URL: baseURL,
    FORGEPROOF_E2E_SKIP_WEBSERVER: "1"
  }, { stdout: playwrightStdout, stderr: playwrightStderr, children, log, scheduleCapture });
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
  const preservedState = join(evidenceDirectory, "runtime-state");
  await cp(stateDir, preservedState, { recursive: true, force: false }).catch(async (error) => {
    await log("runtime.state.preserve_failed", { name: error.name, message: error.message });
  });
  await Promise.all([...pendingCaptures]);
  if (captureFailure === undefined && captureErrors.length > 0) {
    captureFailure = captureErrors[0];
    await log("capture.stream.failed", {
      count: captureErrors.length,
      message: captureFailure instanceof Error ? captureFailure.message : String(captureFailure)
    });
  }
  await Promise.all([
    runtimeStdout.close(),
    runtimeStderr.close(),
    playwrightStdout.close(),
    playwrightStderr.close()
  ]);
  await log("capture.logs.closed");
  await runtimeLog.close();
  await durableJson(captureStatusPath, {
    schemaVersion: "forgeproof.capture-status.v1",
    attemptId,
    status: pendingSignal === undefined
      ? (captureFailure === undefined ? "CAPTURED_PENDING_FINALIZATION" : "FAILED")
      : "INTERRUPTED",
    startedAt: captureStartedAt,
    endedAt: new Date().toISOString(),
    signal: pendingSignal ?? null,
    failure: captureFailure === undefined ? null : {
      name: captureFailure instanceof Error ? captureFailure.name : "Error",
      message: captureFailure instanceof Error ? captureFailure.message : String(captureFailure)
    },
    runtime: { exitCode: runtime.exitCode, signalCode: runtime.signalCode },
    evidenceDirectory,
    preservedRuntimeState: preservedState
  });
  await rm(stateDir, { recursive: true, force: true });
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
}
if (captureFailure) throw captureFailure;

const sidecarPath = join(evidenceDirectory, "forgeproof-recorded-actual-run-105.json");
const sidecar = JSON.parse(await readFile(sidecarPath, "utf8"));
sidecar.processLogs = {
  runtimeEvents: { path: join(evidenceDirectory, "runtime-process.jsonl"), ...await fileDigest(join(evidenceDirectory, "runtime-process.jsonl")) },
  runtimeStdout: { path: runtimeStdout.path, ...await fileDigest(runtimeStdout.path) },
  runtimeStderr: { path: runtimeStderr.path, ...await fileDigest(runtimeStderr.path) },
  playwrightStdout: { path: playwrightStdout.path, ...await fileDigest(playwrightStdout.path) },
  playwrightStderr: { path: playwrightStderr.path, ...await fileDigest(playwrightStderr.path) }
};
sidecar.captureStatus = join(evidenceDirectory, "capture-status.json");
await durableJson(sidecarPath, sidecar);
await durableJson(join(evidenceRoot, "latest-success.json"), {
  schemaVersion: "forgeproof.capture-latest.v1",
  attemptId,
  evidenceDirectory,
  sidecarPath,
  sidecarSha256: (await fileDigest(sidecarPath)).sha256
});
await durableJson(captureStatusPath, {
  schemaVersion: "forgeproof.capture-status.v1",
  attemptId,
  status: "SUCCEEDED",
  startedAt: captureStartedAt,
  endedAt: new Date().toISOString(),
  signal: null,
  failure: null,
  runtime: { exitCode: runtime.exitCode, signalCode: runtime.signalCode },
  evidenceDirectory,
  preservedRuntimeState: join(evidenceDirectory, "runtime-state"),
  sidecarPath
});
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
  captureStatus: join(evidenceDirectory, "capture-status.json"),
  attemptId,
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

async function run(command, args, environment, capture) {
  await new Promise((resolveRun, reject) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    capture.children.add(child);
    child.stdout.on("data", (chunk) => {
      capture.scheduleCapture("playwright.stdout", capture.stdout, chunk, process.stdout);
    });
    child.stderr.on("data", (chunk) => {
      capture.scheduleCapture("playwright.stderr", capture.stderr, chunk, process.stderr);
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      capture.children.delete(child);
      void capture.log("playwright.exit", { exitCode: code, signalCode: signal });
      if (code === 0) resolveRun();
      else reject(new Error(`Playwright failed with ${signal ?? `exit ${code}`}`));
    });
  });
}
