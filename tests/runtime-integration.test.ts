import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  FIXTURE_PUBLIC_SLUG,
  LoopbackAuthorizer,
  createForgeProofRuntime,
  type ForgeProofRuntime
} from "../services/runtime/src/index.ts";

const repoRoot = resolve(import.meta.dirname, "..");

async function json(response: Response): Promise<Record<string, any>> {
  return await response.json() as Record<string, any>;
}

async function createRun(baseUrl: string, requirementText = "创建一个可验证的青年活动页面"): Promise<string> {
  const response = await fetch(`${baseUrl}/api/forgeproof/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requirementText, styleText: "明亮、克制、可长期使用" })
  });
  assert.equal(response.status, 201);
  const body = await json(response);
  assert.equal(body.data.mode, "OFFLINE_FIXTURE");
  return body.data.runId as string;
}

async function resetDemo(baseUrl: string): Promise<void> {
  const response = await fetch(`${baseUrl}/api/forgeproof/demo/reset`, { method: "POST" });
  assert.equal(response.status, 200);
  const body = await json(response);
  assert.equal(body.data.healthy, true);
  assert.deepEqual(body.data.checks, {
    runsCleared: true,
    proofsCleared: true,
    outboxCleared: true,
    sourceOfflineFixture: true
  });
}

test("persistent Phase A runtime serves one shell and recovers proof plus outbox without publishing fixture", async (t) => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "forgeproof-runtime-"));
  const stateDir = join(temporaryRoot, "state");
  await mkdir(stateDir, { recursive: true });
  let runtime: ForgeProofRuntime | undefined;
  t.after(async () => {
    await runtime?.stop();
    await rm(temporaryRoot, { recursive: true, force: true });
  });

  runtime = await createForgeProofRuntime({ repoRoot, stateDir, port: 0 });
  let address = await runtime.start();

  const shell = await fetch(address.url, { headers: { accept: "text/html" } });
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /ForgeProof/);
  const runId = await createRun(address.url);

  const events = await fetch(`${address.url}/api/forgeproof/runs/${runId}/events`);
  assert.equal(events.status, 200);
  const eventStream = await events.text();
  assert.match(eventStream, /^id: 0$/mu);
  assert.match(eventStream, new RegExp(`"runId":"${runId}"`, "u"));

  const runResponse = await fetch(`${address.url}/api/forgeproof/runs/${runId}`);
  assert.equal(runResponse.status, 200);
  const run = await json(runResponse);
  assert.equal(run.data.runId, runId);
  assert.equal(run.data.mode, "OFFLINE_FIXTURE");

  const resultResponse = await fetch(`${address.url}/api/forgeproof/runs/${runId}/result`);
  assert.equal(resultResponse.status, 200);
  const result = await json(resultResponse);
  assert.equal(result.data.run.runId, runId);
  assert.equal(result.data.proof.sourceMode, "OFFLINE_FIXTURE");
  assert.equal(result.data.proof.valid, true);
  assert.equal(result.data.proof.metrics.finalGatePassed, 0);
  assert.ok(result.data.proof.claims.every((claim: { status: string }) => claim.status === "INCOMPLETE"));
  assert.equal(result.data.passport, null);
  const originalComputedAt = result.data.proof.computedAt as string;

  assert.deepEqual(await runtime.projection.finalize(runId, result.data.proof), {
    status: "INCOMPLETE",
    passport: null
  });
  assert.equal(await runtime.projection.getPassport(runId), null);
  const finalizeResponse = await fetch(`${address.url}/api/forgeproof/runs/${runId}/finalize`, { method: "POST" });
  assert.equal(finalizeResponse.status, 409);
  assert.equal((await json(finalizeResponse)).error.code, "FIXTURE_NOT_PUBLISHABLE");

  const metricsResponse = await fetch(`${address.url}/api/forgeproof/proof/${runId}/metrics`);
  assert.equal(metricsResponse.status, 200);
  const metrics = await json(metricsResponse);
  assert.equal(metrics.run_id, runId);
  assert.equal(metrics.source_mode, "OFFLINE_FIXTURE");
  assert.equal(metrics.proof_valid, 1);
  assert.equal(metrics.final_gate_passed, 0);

  const publicResponse = await fetch(`${address.url}/api/forgeproof/public/${FIXTURE_PUBLIC_SLUG}`);
  assert.equal(publicResponse.status, 200);
  const publicEvidence = await json(publicResponse);
  assert.equal(publicEvidence.data.slug, FIXTURE_PUBLIC_SLUG);
  assert.equal(publicEvidence.data.run.runId, runId);
  assert.equal(publicEvidence.data.proof.sourceMode, "OFFLINE_FIXTURE");
  assert.equal(publicEvidence.data.proof.metrics.finalGatePassed, 0);
  assert.equal(publicEvidence.data.passport, null);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const syncResponse = await fetch(`${address.url}/api/forgeproof/runs/${runId}/sync`, { method: "POST" });
    assert.equal(syncResponse.status, 202);
    const sync = await json(syncResponse);
    assert.equal(sync.data.status, "PROOF_SYNC_PENDING");
    assert.equal(sync.data.projectionStatus, "PENDING");
    assert.equal(sync.data.published, false);
    assert.equal(sync.data.passport, null);
  }

  const firstJournal = await runtime.projection.journalSnapshot();
  const firstProjectionKeys = Object.keys(firstJournal.outbox).sort();
  assert.equal(firstProjectionKeys.length, 16);
  assert.ok(Object.values(firstJournal.outbox).every((entry) => entry.state === "PENDING"));
  assert.ok(Object.values(firstJournal.outbox).every((entry) => entry.attempts === 0));
  assert.ok(Object.values(firstJournal.outbox).every((entry) => entry.targetType !== "SNAPSHOT"));
  const proofPath = join(stateDir, "proofs", `${runId}.json`);
  const persistedProof = JSON.parse(await readFile(proofPath, "utf8")) as { manifestHash: string };

  await runtime.stop();
  runtime = await createForgeProofRuntime({ repoRoot, stateDir, port: 0 });
  address = await runtime.start();

  const recoveredResultResponse = await fetch(`${address.url}/api/forgeproof/runs/${runId}/result`);
  assert.equal(recoveredResultResponse.status, 200);
  const recoveredResult = await json(recoveredResultResponse);
  assert.equal(recoveredResult.data.proof.manifestHash, persistedProof.manifestHash);
  assert.equal(recoveredResult.data.proof.computedAt, originalComputedAt);
  assert.equal(recoveredResult.data.passport, null);
  const recoveredPublicResponse = await fetch(`${address.url}/api/forgeproof/public/${FIXTURE_PUBLIC_SLUG}`);
  assert.equal(recoveredPublicResponse.status, 200);
  assert.equal((await json(recoveredPublicResponse)).data.run.runId, runId);
  const recoveredJournal = await runtime.projection.journalSnapshot();
  assert.deepEqual(Object.keys(recoveredJournal.outbox).sort(), firstProjectionKeys);

  const authorizer = new LoopbackAuthorizer();
  assert.equal(authorizer.authorize({ headers: {}, remoteAddress: "127.0.0.1" }, "DEMO_RESET"), true);
  assert.equal(authorizer.authorize({ headers: {}, remoteAddress: "::1" }, "DEMO_RESET"), true);
  assert.equal(authorizer.authorize({ headers: {}, remoteAddress: "::ffff:127.0.0.1" }, "DEMO_RESET"), true);
  assert.equal(authorizer.authorize({ headers: {}, remoteAddress: "10.0.0.8" }, "DEMO_RESET"), false);
  assert.equal(authorizer.authorize({ headers: { "x-forwarded-for": "127.0.0.1" }, remoteAddress: "10.0.0.8" }, "DEMO_RESET"), false);
  assert.equal(authorizer.authorize({ headers: {} }, "DEMO_RESET"), false);

  const clearedRunIds = [runId];
  for (let resetNumber = 0; resetNumber < 3; resetNumber += 1) {
    await resetDemo(address.url);
    for (const staleRunId of clearedRunIds) {
      const staleResponse = await fetch(`${address.url}/api/forgeproof/runs/${staleRunId}`);
      assert.equal(staleResponse.status, 404);
    }
    assert.equal(Object.keys((await runtime.projection.journalSnapshot()).outbox).length, 0);
    const clearedPublicResponse = await fetch(`${address.url}/api/forgeproof/public/${FIXTURE_PUBLIC_SLUG}`);
    assert.equal(clearedPublicResponse.status, 404);
    assert.equal((await json(clearedPublicResponse)).error.code, "PUBLIC_EVIDENCE_NOT_FOUND");
    if (resetNumber < 2) {
      clearedRunIds.push(await createRun(address.url, `reset 隔离验证 ${resetNumber + 1}`));
    }
  }

  const spa = await fetch(`${address.url}/runs/example/result`, { headers: { accept: "text/html" } });
  assert.equal(spa.status, 200);
  assert.match(await spa.text(), /OFFLINE_FIXTURE/);
});
