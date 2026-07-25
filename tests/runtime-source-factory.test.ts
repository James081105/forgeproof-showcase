import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { sha256Bytes, type RunManifest } from "../packages/contracts/src/index.ts";
import {
  RECORDED_BUNDLE_FILE,
  RECORDED_BUNDLE_SCHEMA_VERSION,
  type RecordedActualRunBundle
} from "../packages/evo-adapter/src/index.ts";
import { createForgeProofRuntime, resolveRuntimeOptions } from "../services/runtime/src/index.ts";
import { createManifestFixture, rehashEvents } from "./helpers/manifest-fixture.ts";

const COMPLETION_REVISION = "c".repeat(40);
const RUN_ID = "run_recorded_factory_fixture";
const REPO_ROOT = join(import.meta.dirname, "..");

async function writeJson(path: string, value: unknown): Promise<string> {
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  await writeFile(path, bytes);
  return sha256Bytes(bytes);
}

interface RecordedBundle {
  bundleRoot: string;
  bundleSha256: string;
  sourceLockPath: string;
  manifest: RunManifest;
}

async function createRecordedBundle(root: string): Promise<RecordedBundle> {
  const runRoot = join(root, "runs", RUN_ID);
  await mkdir(runRoot, { recursive: true });
  const manifest = await createManifestFixture(runRoot, "RECORDED_ACTUAL_RUN");
  manifest.runId = RUN_ID;
  manifest.source.evoforgeRevision = COMPLETION_REVISION;
  manifest.events = rehashEvents(manifest.events.map((event) => ({ ...event, runId: RUN_ID })));
  manifest.eventChain = {
    algorithm: "SHA-256",
    eventCount: manifest.events.length,
    headHash: manifest.events.at(-1)!.eventHash
  };
  const manifestSha256 = await writeJson(join(runRoot, "run-manifest.v1.json"), manifest);

  const sourceLockPath = join(root, "SOURCE_LOCK.TEST_FIXTURE.json");
  await writeJson(sourceLockPath, {
    schemaVersion: "forgeproof.source-lock.v1",
    sources: { evoforge: { completionRevision: COMPLETION_REVISION } }
  });

  const bundle: RecordedActualRunBundle = {
    schemaVersion: RECORDED_BUNDLE_SCHEMA_VERSION,
    bundleKind: "TEST_FIXTURE",
    latestRunId: RUN_ID,
    runs: [{
      runId: RUN_ID,
      runPath: `runs/${RUN_ID}`,
      manifestPath: `runs/${RUN_ID}/run-manifest.v1.json`,
      manifestSha256,
      eventCommitment: {
        algorithm: "SHA-256",
        eventCount: manifest.eventChain.eventCount,
        headHash: manifest.eventChain.headHash
      }
    }]
  };
  const bundleSha256 = await writeJson(join(root, RECORDED_BUNDLE_FILE), bundle);
  return { bundleRoot: root, bundleSha256, sourceLockPath, manifest };
}

test("runtime defaults to the OFFLINE_FIXTURE source when no run source is selected", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-factory-default-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const runtime = await createForgeProofRuntime({
    repoRoot: REPO_ROOT,
    stateDir: join(root, "state"),
    port: 0
  });
  t.after(() => runtime.stop());
  assert.equal(runtime.runSource.mode, "OFFLINE_FIXTURE");
  assert.equal(runtime.options.runSource, "fixture");
});

test("FORGEPROOF_RUN_SOURCE=recorded selects the immutable RecordedActualRunSource", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-factory-recorded-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bundle = await createRecordedBundle(join(root, "bundle"));

  const runtime = await createForgeProofRuntime({
    repoRoot: REPO_ROOT,
    stateDir: join(root, "state"),
    port: 0,
    runSource: "recorded",
    recordedBundleRoot: bundle.bundleRoot,
    recordedBundleSha256: bundle.bundleSha256,
    sourceLockPath: bundle.sourceLockPath,
    recordedAllowTestFixture: true
  });
  t.after(() => runtime.stop());
  assert.equal(runtime.runSource.mode, "RECORDED_ACTUAL_RUN");
  const { url } = await runtime.start();

  const browserConfigResponse = await fetch(`${url}/runtime-config.js`);
  assert.equal(browserConfigResponse.status, 200);
  const browserConfig = await browserConfigResponse.text();
  assert.match(browserConfig, /RECORDED_ACTUAL_RUN/u);
  assert.match(browserConfig, /TEST_FIXTURE/u);
  assert.match(browserConfig, new RegExp(RUN_ID, "u"));

  // POST /runs attaches to (replays) the recorded run rather than creating a new one.
  const created = await fetch(`${url}/api/forgeproof/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requirementText: "Replay the recorded run", styleText: "Quiet" })
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json() as { data: { runId: string; mode: string } };
  assert.equal(createdBody.data.runId, RUN_ID);
  assert.equal(createdBody.data.mode, "RECORDED_ACTUAL_RUN");

  // Proof compiles against the selected recorded run root and renders on the result page.
  const result = await fetch(`${url}/api/forgeproof/runs/${RUN_ID}/result`);
  assert.equal(result.status, 200);
  const resultBody = await result.json() as { data: { proof: { sourceMode: string; valid: boolean } } };
  assert.equal(resultBody.data.proof.sourceMode, "RECORDED_ACTUAL_RUN");
  assert.equal(resultBody.data.proof.valid, true);

  // Recorded evidence is not published through the OFFLINE_FIXTURE public flow.
  const publicMissing = await fetch(`${url}/api/forgeproof/public/${RUN_ID}`);
  assert.equal(publicMissing.status, 404);

  // Reset is read-only: it clears local proof/outbox state but never deletes recorded evidence.
  const reset = await fetch(`${url}/api/forgeproof/demo/reset`, { method: "POST" });
  assert.equal(reset.status, 200);
  const resetBody = await reset.json() as { data: { healthy: boolean; checks: Record<string, boolean> } };
  assert.equal(resetBody.data.healthy, true);
  assert.deepEqual(resetBody.data.checks, {
    runsCleared: true,
    proofsCleared: true,
    outboxCleared: true,
    sourceRecordedActualRun: true,
    recordedEvidenceIntact: true
  });

  const afterReset = await fetch(`${url}/api/forgeproof/runs/${RUN_ID}`);
  assert.equal(afterReset.status, 200);
  const afterResetBody = await afterReset.json() as { data: { runId: string; mode: string } };
  assert.equal(afterResetBody.data.runId, RUN_ID);
  assert.equal(afterResetBody.data.mode, "RECORDED_ACTUAL_RUN");
});

test("recorded selection fails closed when bundle configuration is missing or invalid", async () => {
  await assert.rejects(
    createForgeProofRuntime({ repoRoot: REPO_ROOT, port: 0, runSource: "recorded" }),
    /FORGEPROOF_RECORDED_BUNDLE_ROOT/u
  );
  await assert.rejects(
    createForgeProofRuntime({
      repoRoot: REPO_ROOT,
      port: 0,
      runSource: "recorded",
      recordedBundleRoot: "/tmp/nonexistent-bundle"
    }),
    /FORGEPROOF_RECORDED_BUNDLE_SHA256/u
  );
  await assert.rejects(
    createForgeProofRuntime({
      repoRoot: REPO_ROOT,
      port: 0,
      runSource: "recorded",
      recordedBundleRoot: "/tmp/nonexistent-bundle",
      recordedBundleSha256: "not-a-real-sha"
    }),
    /FORGEPROOF_RECORDED_BUNDLE_SHA256/u
  );
});

test("resolveRuntimeOptions parses the run source from the environment fail-closed", () => {
  const bundleSha256 = "a".repeat(64);
  const bundleRoot = join(tmpdir(), "recorded-bundle-env");

  const fixtureDefault = resolveRuntimeOptions({ repoRoot: REPO_ROOT }, {} as NodeJS.ProcessEnv);
  assert.equal(fixtureDefault.runSource, "fixture");
  assert.equal(fixtureDefault.recorded, undefined);
  assert.equal(fixtureDefault.sourceLockPath, join(resolve(REPO_ROOT), "SOURCE_LOCK.json"));

  const fromEnv = resolveRuntimeOptions({ repoRoot: REPO_ROOT }, {
    FORGEPROOF_RUN_SOURCE: "recorded",
    FORGEPROOF_RECORDED_BUNDLE_ROOT: bundleRoot,
    FORGEPROOF_RECORDED_BUNDLE_SHA256: bundleSha256,
    FORGEPROOF_RECORDED_ALLOW_TEST_FIXTURE: "1"
  } as NodeJS.ProcessEnv);
  assert.equal(fromEnv.runSource, "recorded");
  assert.deepEqual(fromEnv.recorded, {
    bundleRoot: resolve(bundleRoot),
    bundleSha256,
    allowTestFixture: true
  });

  assert.throws(
    () => resolveRuntimeOptions({ repoRoot: REPO_ROOT }, { FORGEPROOF_RUN_SOURCE: "live" } as NodeJS.ProcessEnv),
    /FORGEPROOF_RUN_SOURCE must be/u
  );
});
