import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { sha256Bytes, type RunManifest } from "../packages/contracts/src/index.ts";
import {
  RECORDED_BUNDLE_FILE,
  RECORDED_BUNDLE_SCHEMA_VERSION,
  type RecordedActualRunBundle,
} from "../packages/evo-adapter/src/index.ts";
import { createForgeProofRuntime, type ForgeProofRuntime } from "../services/runtime/src/index.ts";
import { startBppHttpMock } from "./helpers/bpp-http-mock.ts";
import { createManifestFixture, rehashEvents } from "./helpers/manifest-fixture.ts";

const COMPLETION_REVISION = "c".repeat(40);
const RUN_ID = "run_recorded_bpp_result_e2e";
const REPO_ROOT = join(import.meta.dirname, "..");
const TEAM_TOKEN = "fixture_team_credential";

async function writeJson(path: string, value: unknown): Promise<string> {
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  await writeFile(path, bytes);
  return sha256Bytes(bytes);
}

async function createRecordedBundle(root: string): Promise<{
  bundleRoot: string;
  bundleSha256: string;
  sourceLockPath: string;
  manifest: RunManifest;
}> {
  const runRoot = join(root, "runs", RUN_ID);
  await mkdir(runRoot, { recursive: true });
  const manifest = await createManifestFixture(runRoot, "RECORDED_ACTUAL_RUN");
  manifest.runId = RUN_ID;
  manifest.source.evoforgeRevision = COMPLETION_REVISION;
  manifest.events = rehashEvents(manifest.events.map((event) => ({ ...event, runId: RUN_ID })));
  manifest.eventChain = {
    algorithm: "SHA-256",
    eventCount: manifest.events.length,
    headHash: manifest.events.at(-1)!.eventHash,
  };
  const manifestSha256 = await writeJson(join(runRoot, "run-manifest.v1.json"), manifest);

  const sourceLockPath = join(root, "SOURCE_LOCK.TEST_FIXTURE.json");
  await writeJson(sourceLockPath, {
    schemaVersion: "forgeproof.source-lock.v1",
    primaryRepository: "https://github.com/example/forgeproof",
    sources: {
      evoforge: {
        repository: "https://github.com/example/evoforge",
        completionRevision: COMPLETION_REVISION,
      },
    },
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
        headHash: manifest.eventChain.headHash,
      },
    }],
  };
  const bundleSha256 = await writeJson(join(root, RECORDED_BUNDLE_FILE), bundle);
  return { bundleRoot: root, bundleSha256, sourceLockPath, manifest };
}

async function json(response: Response): Promise<Record<string, any>> {
  return await response.json() as Record<string, any>;
}

test("recorded run projects once, resumes a 5xx outbox after restart, and publishes one public Snapshot", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-recorded-bpp-"));
  const bundle = await createRecordedBundle(join(root, "bundle"));
  const bpp = await startBppHttpMock(TEAM_TOKEN);
  let runtime: ForgeProofRuntime | undefined;
  t.after(async () => {
    await runtime?.stop();
    await bpp.close();
    await rm(root, { recursive: true, force: true });
  });

  const runtimeOptions = {
    repoRoot: REPO_ROOT,
    stateDir: join(root, "state"),
    port: 0,
    runSource: "recorded" as const,
    recordedBundleRoot: bundle.bundleRoot,
    recordedBundleSha256: bundle.bundleSha256,
    sourceLockPath: bundle.sourceLockPath,
    recordedAllowTestFixture: true,
    bppUrl: bpp.baseUrl,
    bppTeamToken: TEAM_TOKEN,
    projectionTargetBaseUrl: "https://forgeproof.example.test",
    bppTargetProfileKey: "forgeproof_recorded_e2e",
  };

  runtime = await createForgeProofRuntime(runtimeOptions);
  let address = await runtime.start();

  const initialResult = await fetch(`${address.url}/api/forgeproof/runs/${RUN_ID}/result`);
  assert.equal(initialResult.status, 200);
  const initial = await json(initialResult);
  assert.equal(initial.data.run.runId, RUN_ID);
  assert.equal(initial.data.run.mode, "RECORDED_ACTUAL_RUN");
  assert.equal(initial.data.proof.sourceMode, "RECORDED_ACTUAL_RUN");
  assert.equal(initial.data.proof.valid, true);
  assert.equal(initial.data.proof.metrics.finalGatePassed, 1);
  assert.ok(initial.data.proof.claims.every((claim: { status: string }) => claim.status === "PASS"));
  assert.equal(initial.data.passport, null);

  bpp.failNext("POST", "/api/builds/import", 503);
  const interruptedResponse = await fetch(`${address.url}/api/forgeproof/runs/${RUN_ID}/sync`, { method: "POST" });
  assert.equal(interruptedResponse.status, 202);
  const interrupted = await json(interruptedResponse);
  assert.equal(interrupted.data.status, "PROOF_SYNC_PENDING");
  assert.equal(interrupted.data.projectionStatus, "RETRYABLE");
  assert.equal(interrupted.data.published, false);
  assert.equal(interrupted.data.passport, null);

  const interruptedJournal = await runtime.projection.journalSnapshot();
  const interruptedEntries = Object.values(interruptedJournal.outbox);
  assert.equal(
    (interruptedJournal as typeof interruptedJournal & { sourceMode: string }).sourceMode,
    "RECORDED_ACTUAL_RUN",
  );
  assert.equal(interruptedEntries.length, 21);
  assert.ok(interruptedEntries.some((entry) => entry.targetType === "BUILD" && entry.state === "RETRYABLE"));
  assert.ok(interruptedEntries.some((entry) => entry.targetType === "EVENT" && entry.state === "PENDING"));
  assert.ok(interruptedEntries.every((entry) => entry.sourceMode === "RECORDED_ACTUAL_RUN"));

  await runtime.stop();
  runtime = undefined;
  await new Promise((resolve) => setTimeout(resolve, 1_100));

  runtime = await createForgeProofRuntime(runtimeOptions);
  address = await runtime.start();
  const recoveredResponse = await fetch(`${address.url}/api/forgeproof/runs/${RUN_ID}/sync`, { method: "POST" });
  assert.equal(recoveredResponse.status, 200);
  const recovered = await json(recoveredResponse);
  assert.equal(recovered.data.status, "ACKNOWLEDGED");
  assert.equal(recovered.data.projectionStatus, "ACKNOWLEDGED");

  const recoveredJournal = await runtime.projection.journalSnapshot();
  assert.equal(Object.keys(recoveredJournal.outbox).length, 21);
  assert.ok(Object.values(recoveredJournal.outbox).every((entry) => entry.state === "ACKNOWLEDGED"));
  assert.equal(bpp.store.state.builds.length, 1);
  assert.equal(bpp.requests.filter((request) => request.routeKey === "BUILD").length, 2);

  const postCountAfterRecovery = bpp.requests.filter((request) => request.method === "POST").length;
  const replayResponse = await fetch(`${address.url}/api/forgeproof/runs/${RUN_ID}/sync`, { method: "POST" });
  assert.equal(replayResponse.status, 200);
  assert.equal((await json(replayResponse)).data.projectionStatus, "ACKNOWLEDGED");
  assert.equal(bpp.requests.filter((request) => request.method === "POST").length, postCountAfterRecovery);

  const finalizeResponse = await fetch(`${address.url}/api/forgeproof/runs/${RUN_ID}/finalize`, { method: "POST" });
  assert.equal(finalizeResponse.status, 200);
  const finalized = await json(finalizeResponse);
  assert.equal(finalized.data.runId, RUN_ID);
  assert.equal(finalized.data.status, "PUBLISHED");
  assert.equal(finalized.data.passport.status, "PUBLISHED");
  assert.match(finalized.data.passport.slug, /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u);
  assert.equal(finalized.data.passport.url, `/p/${finalized.data.passport.slug}`);
  assert.equal(bpp.store.snapshots.length, 1);
  assert.match(String(bpp.store.snapshots[0]!.digest), /^sha256:[a-f0-9]{64}$/u);

  const finalizedJournal = await runtime.projection.journalSnapshot();
  assert.equal(Object.keys(finalizedJournal.outbox).length, 30);
  assert.ok(Object.values(finalizedJournal.outbox).every((entry) => entry.state === "ACKNOWLEDGED"));

  const resultResponse = await fetch(`${address.url}/api/forgeproof/runs/${RUN_ID}/result`);
  assert.equal(resultResponse.status, 200);
  const result = await json(resultResponse);
  assert.equal(result.data.run.runId, RUN_ID);
  assert.equal(result.data.proof.sourceMode, "RECORDED_ACTUAL_RUN");
  assert.deepEqual(result.data.passport, finalized.data.passport);

  const publicResponse = await fetch(`${address.url}/api/forgeproof/public/${finalized.data.passport.slug}`);
  assert.equal(publicResponse.status, 200);
  const publicResult = await json(publicResponse);
  assert.equal(publicResult.data.slug, finalized.data.passport.slug);
  assert.equal(publicResult.data.run.runId, RUN_ID);
  assert.equal(publicResult.data.run.mode, "RECORDED_ACTUAL_RUN");
  assert.equal(publicResult.data.proof.sourceMode, "RECORDED_ACTUAL_RUN");
  assert.deepEqual(publicResult.data.passport, finalized.data.passport);

  const shell = await fetch(`${address.url}/p/${finalized.data.passport.slug}`, { headers: { accept: "text/html" } });
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /ForgeProof/u);

  const postCountAfterFinalize = bpp.requests.filter((request) => request.method === "POST").length;
  const replayFinalize = await fetch(`${address.url}/api/forgeproof/runs/${RUN_ID}/finalize`, { method: "POST" });
  assert.equal(replayFinalize.status, 200);
  assert.deepEqual((await json(replayFinalize)).data.passport, finalized.data.passport);
  assert.equal(bpp.requests.filter((request) => request.method === "POST").length, postCountAfterFinalize);
  assert.equal(bpp.store.snapshots.length, 1);
});
