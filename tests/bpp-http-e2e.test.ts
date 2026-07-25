import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  BPP_ROUTES,
  BppHttpClient,
  BppProjector,
  ProjectionJournal,
} from "../services/bpp-sync/index.ts";
import {
  FROZEN_BPP_ROUTES,
  HTTP_E2E_MANIFEST_HASH,
  HTTP_E2E_METRICS,
  HTTP_E2E_RUN_ID,
  bppHttpProjectionBatch,
  startBppHttpMock,
} from "./helpers/bpp-http-mock.ts";

const BASE_TIME = Date.parse("2026-07-25T00:00:00.000Z");
const TEAM_TOKEN = "fixture_http_team_token";

async function tempJournal(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "forgeproof-bpp-http-e2e-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, "projection-journal.json");
}

test("frozen BPP routes, TEAM headers, envelopes, four metrics, and server criterion IDs survive exact replay", async (t) => {
  assert.deepEqual(BPP_ROUTES, FROZEN_BPP_ROUTES);
  const mock = await startBppHttpMock(TEAM_TOKEN);
  t.after(() => mock.close());
  const journalPath = await tempJournal(t);
  const client = new BppHttpClient({ baseUrl: mock.baseUrl, teamToken: TEAM_TOKEN, timeoutMs: 2_000 });
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME, random: () => 0.5 });
  const batch = bppHttpProjectionBatch();

  const first = await projector.project(batch);
  assert.equal(first.syncStatus, "PROOF_SYNCED");
  assert.equal(first.entries.length, batch.intents.length);
  assert.ok(first.entries.every((entry) => entry.state === "ACKNOWLEDGED"));

  const contractRequest = mock.requests.find((request) => request.routeKey === "CONTRACT");
  assert.ok(contractRequest);
  assert.deepEqual(
    (contractRequest.body as { criteria: Array<Record<string, unknown>> }).criteria.map((criterion) => ({
      metricKey: criterion.metricKey,
      operator: criterion.operator,
      target: criterion.target,
      testType: criterion.testType,
      owner: criterion.owner,
    })),
    HTTP_E2E_METRICS.map(({ metricKey }) => ({ metricKey, operator: "EQ", target: 1, testType: "HTTP", owner: "TEAM" })),
  );

  const serverCriterionIds = (mock.store.state.contract?.criteria as Array<{ id: string; metricKey: string }>).map((criterion) => criterion.id);
  const postedCriterionIds = mock.requests
    .filter((request) => request.routeKey === "TEST_SPEC")
    .map((request) => (request.body as { criterionId: string }).criterionId);
  assert.deepEqual(postedCriterionIds, serverCriterionIds);
  assert.equal(new Set(postedCriterionIds).size, 4);
  assert.deepEqual(
    mock.requests.filter((request) => request.routeKey === "TEST_SPEC").map((request) => {
      const body = request.body as { configJson: string };
      return (JSON.parse(body.configJson) as { jsonKey: string }).jsonKey;
    }),
    HTTP_E2E_METRICS.map(({ metricKey }) => metricKey),
  );

  assert.deepEqual(
    new Set(mock.requests.map((request) => request.routeKey)),
    new Set(Object.keys(FROZEN_BPP_ROUTES)),
  );
  assert.ok(mock.requests.every((request) => request.headers["x-bpp-role"] === "team"));
  assert.ok(mock.requests.every((request) => request.headers["x-bpp-token"] === TEAM_TOKEN));
  assert.ok(mock.requests.filter((request) => request.method === "POST").every((request) => request.headers["content-type"] === "application/json"));
  assert.ok(mock.responses.every((response) => {
    assert.deepEqual(Object.keys(response.envelope).sort(), ["data", "error", "requestId"]);
    return response.envelope.requestId === response.requestId && response.envelope.error === null;
  }));

  const requestsAfterFirstProjection = mock.requests.length;
  const replay = await projector.project(bppHttpProjectionBatch());
  assert.equal(replay.syncStatus, "PROOF_SYNCED");
  assert.equal(mock.requests.length, requestsAfterFirstProjection);
  assert.equal(mock.store.state.testSpecs.length, 4);
  assert.equal(mock.store.state.testRuns.length, 4);
  assert.equal(mock.store.state.claims.length, 4);
  assert.equal(mock.store.snapshots.length, 1);
  assert.equal(replay.entries.at(-1)?.remote?.publicSlug, "forgeproof-http-e2e");
});

test("one-shot BPP 5xx resumes from the journal after projector restart", async (t) => {
  const mock = await startBppHttpMock(TEAM_TOKEN);
  t.after(() => mock.close());
  mock.failNext("POST", "/api/contracts", 503);
  const journalPath = await tempJournal(t);
  let now = BASE_TIME;
  const firstClient = new BppHttpClient({ baseUrl: mock.baseUrl, teamToken: TEAM_TOKEN, timeoutMs: 2_000 });
  const firstProjector = await BppProjector.open({
    journalPath,
    client: firstClient,
    clock: () => now,
    random: () => 0.5,
    retryPolicy: { baseDelayMs: 10, maxDelayMs: 10, jitterRatio: 0 },
  });

  const interrupted = await firstProjector.project(bppHttpProjectionBatch());
  assert.equal(interrupted.syncStatus, "PROOF_SYNC_PENDING");
  assert.equal(interrupted.entries[0]?.state, "ACKNOWLEDGED");
  assert.equal(interrupted.entries[1]?.state, "RETRYABLE");
  assert.equal(interrupted.entries[1]?.lastFailure?.code, "MOCK_HTTP_503");
  assert.equal(interrupted.entries[1]?.lastFailure?.statusCode, 503);
  assert.ok(interrupted.entries.slice(2).every((entry) => entry.state === "PENDING"));

  now += 10;
  const restartedClient = new BppHttpClient({ baseUrl: mock.baseUrl, teamToken: TEAM_TOKEN, timeoutMs: 2_000 });
  const restartedProjector = await BppProjector.open({
    journalPath,
    client: restartedClient,
    clock: () => now,
    random: () => 0.5,
    retryPolicy: { baseDelayMs: 10, maxDelayMs: 10, jitterRatio: 0 },
  });
  const recovered = await restartedProjector.resume(HTTP_E2E_RUN_ID, HTTP_E2E_MANIFEST_HASH);

  assert.equal(recovered.syncStatus, "PROOF_SYNCED");
  assert.equal(mock.requests.filter((request) => request.routeKey === "PROJECT" && request.method === "POST").length, 1);
  assert.equal(mock.requests.filter((request) => request.routeKey === "CONTRACT" && request.method === "POST").length, 2);
  assert.equal(mock.store.state.testSpecs.length, 4);
  assert.equal(mock.store.snapshots.length, 1);
  assert.deepEqual(recovered.entries[1]?.history.map((transition) => `${transition.from}->${transition.to}`), [
    "null->PENDING",
    "PENDING->SENDING",
    "SENDING->RETRYABLE",
    "RETRYABLE->PENDING",
    "PENDING->SENDING",
    "SENDING->ACKNOWLEDGED",
  ]);
  const persisted = await ProjectionJournal.open(journalPath);
  assert.ok((await persisted.list()).every((entry) => entry.state === "ACKNOWLEDGED"));
});

test("Snapshot HTTP timeout is a permanent dead letter and is not replayed after restart", async (t) => {
  const mock = await startBppHttpMock(TEAM_TOKEN);
  t.after(() => mock.close());
  mock.delayNext("POST", "/api/snapshots", 1_000);
  const journalPath = await tempJournal(t);
  const client = new BppHttpClient({ baseUrl: mock.baseUrl, teamToken: TEAM_TOKEN, timeoutMs: 250 });
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME, random: () => 0.5 });

  const result = await projector.project(bppHttpProjectionBatch());
  const snapshot = result.entries.at(-1);
  assert.equal(result.syncStatus, "PROOF_SYNC_FAILED");
  assert.equal(snapshot?.targetType, "SNAPSHOT");
  assert.equal(snapshot?.state, "DEAD_LETTER");
  assert.equal(snapshot?.lastFailure?.disposition, "PERMANENT");
  assert.equal(snapshot?.lastFailure?.code, "SNAPSHOT_RECONCILIATION_UNAVAILABLE");
  assert.equal(snapshot?.remote, undefined);
  assert.equal(mock.store.snapshots.length, 1);

  const snapshotPosts = mock.requests.filter((request) => request.routeKey === "SNAPSHOT").length;
  const restarted = await BppProjector.open({
    journalPath,
    client: new BppHttpClient({ baseUrl: mock.baseUrl, teamToken: TEAM_TOKEN, timeoutMs: 2_000 }),
    clock: () => BASE_TIME + 1,
  });
  const afterRestart = await restarted.resume(HTTP_E2E_RUN_ID, HTTP_E2E_MANIFEST_HASH);
  assert.equal(afterRestart.syncStatus, "PROOF_SYNC_FAILED");
  assert.equal(mock.requests.filter((request) => request.routeKey === "SNAPSHOT").length, snapshotPosts);
});
