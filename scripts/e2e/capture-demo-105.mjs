import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { access, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const evidenceDirectory = join(repoRoot, "evidence", "demo", "non-competition", "offline-fixture-105");
const playwrightCli = join(repoRoot, "node_modules", "@playwright", "test", "cli.js");
const sidecarPath = join(evidenceDirectory, "forgeproof-offline-fixture-105.json");

await access(playwrightCli).catch(() => {
  throw new Error("Playwright is not installed. Run npm ci before capturing the demo.");
});

const port = await reserveLoopbackPort();
const baseURL = `http://127.0.0.1:${port}`;
await rm(evidenceDirectory, { recursive: true, force: true });

await run(process.execPath, [
  playwrightCli,
  "test",
  "tests/e2e/demo-105.spec.ts",
  "--project=desktop-chromium",
  "--workers=1",
  "--reporter=line"
], {
  ...process.env,
  FORGEPROOF_DEMO_CAPTURE: "1",
  FORGEPROOF_DEMO_EVIDENCE_DIR: evidenceDirectory,
  FORGEPROOF_E2E_BASE_URL: baseURL,
  FORGEPROOF_E2E_SKIP_WEBSERVER: "0"
});

await run(process.execPath, [
  "--import",
  "tsx",
  "--test",
  "tests/demo-evidence.test.ts"
], process.env);

const sidecar = JSON.parse(await readFile(sidecarPath, "utf8"));
process.stdout.write(`${JSON.stringify({
  classification: sidecar.classification,
  mode: sidecar.mode,
  runId: sidecar.journey.runId,
  video: sidecar.capture.videoPath,
  videoSha256: sidecar.capture.videoSha256,
  videoDurationSeconds: sidecar.capture.videoDurationSeconds,
  evidenceSidecar: sidecarPath
}, null, 2)}\n`);

async function reserveLoopbackPort() {
  const server = createServer();
  await new Promise((resolveReady, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveReady);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not allocate a loopback port");
  }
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
