import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  BppClientFailure,
  BppHttpClient,
  BppProjector,
  OFFLINE_FIXTURE,
  ProjectionJournal,
  classifyBppFailure,
  projectionKey,
  retryDelayMs,
  sha256,
  type BppClient,
  type BppBodyByTarget,
  type BppBuildBody,
  type BppClaimBody,
  type BppClaimCompileBody,
  type BppClaimDecisionBody,
  type BppClaimEdgeBody,
  type BppContractBody,
  type BppEntity,
  type BppEventBody,
  type BppFreezeBody,
  type BppProjectionRequest,
  type BppProjectBody,
  type BppSnapshotBody,
  type BppTargetType,
  type BppTestRunBody,
  type BppTestSpecBody,
  type BppWorkbenchState,
  type ProjectionBatch,
} from "../services/bpp-sync/index.ts";

const MANIFEST_HASH = "b".repeat(64);
const BASE_TIME = Date.parse("2026-07-25T00:00:00.000Z");
const CLAIM_METRICS = [
  { label: "Autonomous loop", claimKey: "autonomous-loop", metricKey: "autonomous_loop_claim_pass" },
  { label: "Asset repair", claimKey: "multimodal-asset-repair", metricKey: "multimodal_asset_repair_claim_pass" },
  { label: "Code repair", claimKey: "interaction-code-repair", metricKey: "interaction_code_repair_claim_pass" },
  { label: "Long run", claimKey: "long-run-stability", metricKey: "long_run_stability_claim_pass" },
] as const;

function fixtureBatch(): ProjectionBatch {
  return {
    proof: {
      schemaVersion: "forgeproof.proof.v1",
      runId: "run_fixture_01",
      sourceMode: OFFLINE_FIXTURE,
      manifestHash: MANIFEST_HASH,
      valid: true,
      validationErrors: [],
    },
    intents: [
      {
        targetType: "PROJECT",
        logicalKey: "forgeproof",
        payload: {
          title: "ForgeProof",
          problem: "Fixture projection verification",
          affectedUser: "Fixture builder",
          clientAlias: "Fixture",
          repositoryUrl: "https://example.invalid/forgeproof",
          deploymentUrl: "https://example.invalid/demo",
          dataMode: "SYNTHETIC",
        },
      },
      {
        targetType: "CONTRACT",
        logicalKey: "requirement-01",
        payload: {
          projectId: "$binding:project.id",
          problem: "Fixture projection verification",
          criteria: CLAIM_METRICS.map(({ label, metricKey }) => ({ criterion: label, metricKey, operator: "EQ", target: 1, testType: "HTTP", owner: "TEAM", visibility: "PUBLIC" })),
        },
      },
      ...CLAIM_METRICS.map(({ label, claimKey, metricKey }) => ({
        targetType: "TEST_SPEC" as const,
        logicalKey: `${claimKey}-v1`,
        payload: {
          contractId: "$binding:contract.id",
          criterionId: `$binding:criterion.${metricKey}.id`,
          type: "HTTP",
          name: `${label} proof`,
          runnerKey: "http_json_metric_v1",
          configJson: JSON.stringify({ targetProfileKey: "forgeproof_fixture", jsonKey: metricKey, metricKey }),
          expectedJson: JSON.stringify({ operator: "EQ", target: 1 }),
          timeoutMs: 30_000,
          enabled: true,
        },
      })),
      { targetType: "CONTRACT_FREEZE", logicalKey: "requirement-01", payload: { contractId: "$binding:contract.id" } },
      {
        targetType: "BUILD",
        logicalKey: "fixture-build",
        payload: {
          projectId: "$binding:project.id",
          source: "FROZEN_SEED",
          repositoryUrl: "https://example.invalid/forgeproof",
          commitSha: "fixture-build-seed",
          deploymentUrl: "https://example.invalid/demo",
        },
      },
      { targetType: "TEST_RUN", logicalKey: "autonomous-loop-v1/fixture-build", payload: { specId: "$binding:test_spec.autonomous-loop-v1.id", buildId: "$binding:build.id" } },
      { targetType: "CLAIM", logicalKey: "autonomous-loop", payload: { projectId: "$binding:project.id", contractId: "$binding:contract.id", buildId: "$binding:build.id", criterionId: "$binding:criterion.autonomous_loop_claim_pass.id", text: "Fixture-only autonomous loop claim" } },
      { targetType: "SNAPSHOT", logicalKey: "fixture-snapshot", payload: { projectId: "$binding:project.id", contractId: "$binding:contract.id", buildId: "$binding:build.id" } },
    ],
  };
}

class MemoryBppClient implements BppClient {
  readonly creates: BppProjectionRequest[] = [];
  readonly lookups: BppProjectionRequest[] = [];
  readonly state: BppWorkbenchState = { project: null, contract: null, builds: [], testSpecs: [], testRuns: [], claims: [], claimEdges: [], events: [], reviews: [] };
  failCreateAt = -1;
  timeoutAfterCreateAt = -1;

  async readWorkbenchState(request: BppProjectionRequest): Promise<BppWorkbenchState> {
    this.lookups.push(structuredClone(request));
    return structuredClone(this.state);
  }

  async #create<T extends BppTargetType>(targetType: T, body: BppBodyByTarget[T], request: BppProjectionRequest): Promise<BppEntity> {
    this.creates.push(structuredClone({ ...request, targetType }));
    const index = this.creates.length - 1;
    if (index === this.failCreateAt) {
      throw new BppClientFailure("BPP_UNAVAILABLE", "RETRYABLE", { statusCode: 503 });
    }
    const value = body as unknown as Record<string, unknown>;
    const id = `remote_${targetType.toLowerCase()}_${index}`;
    let entity: BppEntity = { ...value, id };
    if (targetType === "PROJECT") this.state.project = entity;
    if (targetType === "CONTRACT") {
      entity = { ...entity, criteria: (body as BppContractBody).criteria.map((criterion, criterionIndex) => ({ ...criterion, id: `crit_remote_${criterionIndex + 1}`, testSpecId: null })), frozenAt: null };
      this.state.contract = entity;
    }
    if (targetType === "TEST_SPEC") this.state.testSpecs.push(entity);
    if (targetType === "CONTRACT_FREEZE") { entity = { ...this.state.contract!, frozenAt: "2026-07-25T00:00:00.000Z" }; this.state.contract = entity; }
    if (targetType === "BUILD") this.state.builds.push(entity);
    if (targetType === "EVENT") { entity.id = `ev_${sha256((body as BppEventBody).clientRequestId).slice(0, 24)}`; this.state.events.push(entity); }
    if (targetType === "TEST_RUN") { entity.testSpecId = (body as BppTestRunBody).specId; this.state.testRuns.push(entity); }
    if (targetType === "CLAIM") { entity.humanDecision = "PENDING"; entity.compiledAt = null; this.state.claims.push(entity); }
    if (targetType === "CLAIM_EDGE") this.state.claimEdges.push(entity);
    if (targetType === "CLAIM_DECISION") { const claim = this.state.claims.find((item) => item.id === (body as BppClaimDecisionBody).claimId)!; claim.humanDecision = (body as BppClaimDecisionBody).decision; entity = claim; }
    if (targetType === "CLAIM_COMPILE") { const claim = this.state.claims.find((item) => item.id === (body as BppClaimCompileBody).claimId)!; claim.compiledAt = "2026-07-25T00:00:00.000Z"; entity = claim; }
    if (targetType === "SNAPSHOT") entity = { ...entity, publicSlug: "fixture-only", digest: "d".repeat(64) };
    if (index === this.timeoutAfterCreateAt) {
      const timeout = new Error("request timeout") as NodeJS.ErrnoException;
      timeout.code = "ETIMEDOUT";
      throw timeout;
    }
    return structuredClone(entity);
  }

  createProject(body: BppProjectBody, context: BppProjectionRequest) { return this.#create("PROJECT", body, context); }
  createContract(body: BppContractBody, context: BppProjectionRequest) { return this.#create("CONTRACT", body, context); }
  createTestSpec(body: BppTestSpecBody, context: BppProjectionRequest) { return this.#create("TEST_SPEC", body, context); }
  freezeContract(body: BppFreezeBody, context: BppProjectionRequest) { return this.#create("CONTRACT_FREEZE", body, context); }
  importBuild(body: BppBuildBody, context: BppProjectionRequest) { return this.#create("BUILD", body, context); }
  createEvent(body: BppEventBody, context: BppProjectionRequest) { return this.#create("EVENT", body, context); }
  runTest(body: BppTestRunBody, context: BppProjectionRequest) { return this.#create("TEST_RUN", body, context); }
  draftClaim(body: BppClaimBody, context: BppProjectionRequest) { return this.#create("CLAIM", body, context); }
  createClaimEdge(body: BppClaimEdgeBody, context: BppProjectionRequest) { return this.#create("CLAIM_EDGE", body, context); }
  decideClaim(body: BppClaimDecisionBody, context: BppProjectionRequest) { return this.#create("CLAIM_DECISION", body, context); }
  compileClaim(body: BppClaimCompileBody, context: BppProjectionRequest) { return this.#create("CLAIM_COMPILE", body, context); }
  createSnapshot(body: BppSnapshotBody, context: BppProjectionRequest) { return this.#create("SNAPSHOT", body, context); }
}

async function tempJournal(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "forgeproof-bpp-sync-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, "projection-journal.json");
}

test("projection key follows the frozen concatenation contract", () => {
  const actual = projectionKey("run_fixture_01", MANIFEST_HASH, "CLAIM", "autonomous-loop");
  assert.equal(actual, "f3396af5262fcc3e169c74b427fc3a754230b3e30ad484e63fa29d116c772661");
});

test("projects in BPP dependency order and exact replay creates no duplicates", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME, random: () => 0.5 });

  const first = await projector.project(fixtureBatch());
  assert.equal(first.syncStatus, "PROOF_SYNCED");
  assert.equal(client.creates.length, fixtureBatch().intents.length);
  assert.deepEqual(client.creates.map((request) => request.targetType), fixtureBatch().intents.map((intent) => intent.targetType));
  assert.ok(client.creates.every((request) => request.sourceMode === OFFLINE_FIXTURE));
  const testSpecRequest = client.creates.find((request) => request.targetType === "TEST_SPEC");
  assert.equal(
    testSpecRequest?.priorAcknowledgements.find((item) => item.targetType === "CONTRACT")?.remote.bindings?.["criterion.autonomous_loop_claim_pass.id"],
    "crit_remote_1",
  );
  assert.ok(first.entries.every((entry) => entry.state === "ACKNOWLEDGED" && entry.remote?.remoteId));

  const replay = await projector.project(fixtureBatch());
  assert.equal(replay.syncStatus, "PROOF_SYNCED");
  assert.equal(client.creates.length, fixtureBatch().intents.length);
  const reopened = await ProjectionJournal.open(journalPath);
  assert.equal((await reopened.snapshot()).revision > 0, true);
  assert.deepEqual(await readdir(join(journalPath, "..")), ["projection-journal.json"]);
});

test("partial 5xx remains pending and resumes after restart without replaying acknowledgements", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  client.failCreateAt = 2;
  let now = BASE_TIME;
  const firstProjector = await BppProjector.open({
    journalPath,
    client,
    clock: () => now,
    random: () => 0.5,
    retryPolicy: { baseDelayMs: 100, maxDelayMs: 100, jitterRatio: 0 },
  });

  const interrupted = await firstProjector.project(fixtureBatch());
  assert.equal(interrupted.syncStatus, "PROOF_SYNC_PENDING");
  assert.deepEqual(interrupted.entries.slice(0, 2).map((entry) => entry.state), ["ACKNOWLEDGED", "ACKNOWLEDGED"]);
  assert.equal(interrupted.entries[2]?.state, "RETRYABLE");
  assert.ok(interrupted.entries.slice(3).every((entry) => entry.state === "PENDING"));

  client.failCreateAt = -1;
  now += 100;
  const restarted = await BppProjector.open({ journalPath, client, clock: () => now, random: () => 0.5 });
  const recovered = await restarted.resume("run_fixture_01", MANIFEST_HASH);
  assert.equal(recovered.syncStatus, "PROOF_SYNCED");
  assert.equal(client.creates.filter((request) => request.targetType === "PROJECT").length, 1);
  assert.equal(client.creates.filter((request) => request.targetType === "CONTRACT").length, 1);
  assert.equal(recovered.entries[2]?.attempts, 2);
});

test("timeout after remote creation reconciles before retry and never duplicates", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  client.timeoutAfterCreateAt = 0;
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME });
  const batch = fixtureBatch();
  batch.intents = batch.intents.slice(0, 1);

  const result = await projector.project(batch);
  assert.equal(result.syncStatus, "PROOF_SYNCED");
  assert.equal(client.creates.length, 1);
  assert.equal(client.lookups.length, 2);
  assert.equal(result.entries[0]?.state, "ACKNOWLEDGED");
});

test("snapshot timeout is dead-lettered because frozen BPP state cannot reconcile snapshots", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  client.timeoutAfterCreateAt = fixtureBatch().intents.length - 1;
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME });

  const result = await projector.project(fixtureBatch());
  const snapshot = result.entries.at(-1);
  assert.equal(result.syncStatus, "PROOF_SYNC_FAILED");
  assert.equal(snapshot?.targetType, "SNAPSHOT");
  assert.equal(snapshot?.state, "DEAD_LETTER");
  assert.equal(snapshot?.lastFailure?.code, "SNAPSHOT_RECONCILIATION_UNAVAILABLE");
  assert.equal(snapshot?.remote, undefined);
  const creates = client.creates.length;
  assert.equal((await projector.resume("run_fixture_01", MANIFEST_HASH)).syncStatus, "PROOF_SYNC_FAILED");
  assert.equal(client.creates.length, creates);
});

test("snapshot 5xx after remote persistence is dead-lettered and never published twice", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  const createSnapshot = client.createSnapshot.bind(client);
  client.createSnapshot = async (body, context) => {
    await createSnapshot(body, context);
    throw new BppClientFailure("BPP_503_AFTER_SNAPSHOT_COMMIT", "RETRYABLE", { statusCode: 503 });
  };
  const projector = await BppProjector.open({
    journalPath,
    client,
    clock: () => BASE_TIME,
    retryPolicy: { baseDelayMs: 0, maxDelayMs: 0, jitterRatio: 0 },
  });

  const result = await projector.project(fixtureBatch());
  const snapshot = result.entries.at(-1);
  assert.equal(result.syncStatus, "PROOF_SYNC_FAILED");
  assert.equal(snapshot?.targetType, "SNAPSHOT");
  assert.equal(snapshot?.state, "DEAD_LETTER");
  assert.equal(snapshot?.lastFailure?.disposition, "PERMANENT");
  assert.equal(snapshot?.lastFailure?.code, "SNAPSHOT_RECONCILIATION_UNAVAILABLE");
  assert.equal(snapshot?.lastFailure?.statusCode, 503);
  assert.equal(client.creates.filter((request) => request.targetType === "SNAPSHOT").length, 1);

  const resumed = await projector.resume("run_fixture_01", MANIFEST_HASH);
  assert.equal(resumed.syncStatus, "PROOF_SYNC_FAILED");
  assert.equal(client.creates.filter((request) => request.targetType === "SNAPSHOT").length, 1);
});

test("HTTP client uses frozen BPP headers, route, and response envelope", async () => {
  let capturedUrl = "";
  let capturedHeaders: Headers | undefined;
  const client = new BppHttpClient({
    baseUrl: "https://bpp.example.invalid",
    teamToken: "fixture_team_credential",
    fetch: async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify({ data: { id: "proj_fixture" }, error: null, requestId: "req_fixture" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const batch = fixtureBatch();
  assert.deepEqual(await client.createProject(batch.intents[0]!.payload as unknown as BppProjectBody), { id: "proj_fixture" });
  assert.equal(capturedUrl, "https://bpp.example.invalid/api/projects");
  assert.equal(capturedHeaders?.get("x-bpp-role"), "team");
  assert.equal(capturedHeaders?.get("x-bpp-token"), "fixture_team_credential");
});

test("restart recovers an in-flight send by looking up the projection before create", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  const batch = fixtureBatch();
  batch.intents = batch.intents.slice(0, 1);
  const journal = await ProjectionJournal.open(journalPath);
  const [pending] = await journal.enqueue(
    [{ runId: batch.proof.runId, manifestHash: batch.proof.manifestHash, intent: batch.intents[0]! }],
    BASE_TIME,
  );
  await journal.markSending(pending!.projectionKey, BASE_TIME + 1);
  client.state.project = { ...(batch.intents[0]!.payload as Record<string, unknown>), id: "remote_created_before_crash" };

  const restarted = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME + 2 });
  const [result] = await restarted.resumeAll();
  assert.ok(result);
  assert.equal(result.syncStatus, "PROOF_SYNCED");
  assert.equal(result.entries[0]?.remote?.remoteId, "remote_created_before_crash");
  assert.equal(client.creates.length, 0);
  assert.deepEqual(result.entries[0]?.history.map((item) => `${item.from}->${item.to}`), [
    "null->PENDING",
    "PENDING->SENDING",
    "SENDING->RETRYABLE",
    "RETRYABLE->PENDING",
    "PENDING->SENDING",
    "SENDING->ACKNOWLEDGED",
  ]);
});

test("same projector resume recovers an interrupted SENDING entry", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME });
  const batch = fixtureBatch();
  batch.intents = batch.intents.slice(0, 1);
  const [pending] = await projector.journal.enqueue(
    [{ runId: batch.proof.runId, manifestHash: batch.proof.manifestHash, intent: batch.intents[0]! }],
    BASE_TIME,
  );
  await projector.journal.markSending(pending!.projectionKey, BASE_TIME);
  client.state.project = { ...(batch.intents[0]!.payload as Record<string, unknown>), id: "remote_created_before_resume" };

  const result = await projector.resume(batch.proof.runId, batch.proof.manifestHash);
  assert.equal(result.syncStatus, "PROOF_SYNCED");
  assert.equal(result.entries[0]?.state, "ACKNOWLEDGED");
  assert.equal(result.entries[0]?.remote?.remoteId, "remote_created_before_resume");
  assert.equal(client.creates.length, 0);
  assert.equal(result.entries.some((entry) => entry.state === "SENDING"), false);
});

test("same projector resumeAll recovers interrupted SENDING entries", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME });
  const batch = fixtureBatch();
  batch.intents = batch.intents.slice(0, 1);
  const [pending] = await projector.journal.enqueue(
    [{ runId: batch.proof.runId, manifestHash: batch.proof.manifestHash, intent: batch.intents[0]! }],
    BASE_TIME,
  );
  await projector.journal.markSending(pending!.projectionKey, BASE_TIME);
  client.state.project = { ...(batch.intents[0]!.payload as Record<string, unknown>), id: "remote_created_before_resume_all" };

  const [result] = await projector.resumeAll();
  assert.ok(result);
  assert.equal(result.syncStatus, "PROOF_SYNCED");
  assert.equal(result.entries[0]?.state, "ACKNOWLEDGED");
  assert.equal(result.entries[0]?.remote?.remoteId, "remote_created_before_resume_all");
  assert.equal(client.creates.length, 0);
  assert.equal(result.entries.some((entry) => entry.state === "SENDING"), false);
});

test("invalid, live, and secret-bearing proofs fail closed before any BPP call", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME });

  const live = fixtureBatch();
  live.proof.sourceMode = "LIVE";
  await assert.rejects(projector.project(live), /OFFLINE_FIXTURE/);

  const invalid = fixtureBatch();
  invalid.proof.valid = false;
  invalid.proof.validationErrors = [{ code: "TAMPERED" }];
  await assert.rejects(projector.project(invalid), /invalid proof/);

  const secret = fixtureBatch();
  secret.intents = [{ targetType: "PROJECT", logicalKey: "forgeproof", payload: { teamToken: "must-not-persist" } }];
  await assert.rejects(projector.project(secret), /forbidden secret-bearing field/);
  assert.equal(client.creates.length, 0);
  assert.equal((await projector.journal.list()).length, 0);
  assert.doesNotMatch(await readFile(journalPath, "utf8"), /must-not-persist/);
});

test("raw compound threshold criteria are rejected in favor of four EQ-one claim metrics", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME });
  const batch = fixtureBatch();
  const contract = structuredClone(batch.intents[1]!.payload) as { criteria: Array<Record<string, unknown>> };
  contract.criteria[0]!.operator = "GTE";
  contract.criteria[0]!.target = 3;
  batch.intents = [batch.intents[0]!, { ...batch.intents[1]!, payload: contract as never }];

  const result = await projector.project(batch);
  assert.equal(result.syncStatus, "PROOF_SYNC_FAILED");
  assert.equal(result.entries[1]?.state, "DEAD_LETTER");
  assert.equal(result.entries[1]?.lastFailure?.code, "BPP_CONTRACT_CLAIM_MUST_BE_EQ_ONE");
  assert.equal(client.creates.length, 1);
});

test("same projection identity with changed payload is rejected as a collision", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME });
  const first = fixtureBatch();
  first.intents = first.intents.slice(0, 1);
  await projector.project(first);

  const changed = fixtureBatch();
  changed.intents = [{
    targetType: "PROJECT",
    logicalKey: "forgeproof",
    payload: { ...(changed.intents[0]!.payload as Record<string, never>), title: "Changed ForgeProof" },
  }];
  await assert.rejects(projector.project(changed), /projection key collision/);
  assert.equal(client.creates.length, 1);
});

test("dependency order is enforced across separate enqueue calls", async (t) => {
  const journalPath = await tempJournal(t);
  const journal = await ProjectionJournal.open(journalPath);
  const batch = fixtureBatch();
  const buildIntent = batch.intents.find((intent) => intent.targetType === "BUILD")!;
  const contractIntent = batch.intents.find((intent) => intent.targetType === "CONTRACT")!;
  await journal.enqueue(
    [{ runId: batch.proof.runId, manifestHash: batch.proof.manifestHash, intent: buildIntent }],
    BASE_TIME,
  );
  await assert.rejects(
    journal.enqueue(
      [{ runId: batch.proof.runId, manifestHash: batch.proof.manifestHash, intent: contractIntent }],
      BASE_TIME,
    ),
    /dependency order/,
  );
  assert.equal((await journal.list()).length, 1);
});

test("permanent failures become visible dead letters and never acknowledge success", async (t) => {
  const journalPath = await tempJournal(t);
  const client = new MemoryBppClient();
  client.createProject = async () => { throw new BppClientFailure("VALIDATION_ERROR", "PERMANENT", { statusCode: 400 }); };
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME });
  const batch = fixtureBatch();
  batch.intents = batch.intents.slice(0, 1);
  const result = await projector.project(batch);

  assert.equal(result.syncStatus, "PROOF_SYNC_FAILED");
  assert.equal(result.entries[0]?.state, "DEAD_LETTER");
  assert.equal(result.entries[0]?.remote, undefined);
  assert.deepEqual(result.entries[0]?.lastFailure, {
    disposition: "PERMANENT",
    code: "VALIDATION_ERROR",
    statusCode: 400,
    at: "2026-07-25T00:00:00.000Z",
  });
});

test("retry exhaustion becomes a dead letter at the configured attempt limit", async (t) => {
  const journalPath = await tempJournal(t);
  let creates = 0;
  const client = new MemoryBppClient();
  client.createProject = async () => {
    creates += 1;
    throw new BppClientFailure("BPP_UNAVAILABLE", "RETRYABLE", { statusCode: 503 });
  };
  const projector = await BppProjector.open({
    journalPath,
    client,
    clock: () => BASE_TIME,
    retryPolicy: { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, jitterRatio: 0 },
  });
  const batch = fixtureBatch();
  batch.intents = batch.intents.slice(0, 1);

  assert.equal((await projector.project(batch)).syncStatus, "PROOF_SYNC_PENDING");
  const exhausted = await projector.resume(batch.proof.runId, batch.proof.manifestHash);
  assert.equal(exhausted.syncStatus, "PROOF_SYNC_FAILED");
  assert.equal(exhausted.entries[0]?.state, "DEAD_LETTER");
  assert.equal(exhausted.entries[0]?.attempts, 2);
  assert.equal(creates, 2);
});

test("malformed workbench state cannot be mistaken for remote success", async (t) => {
  const journalPath = await tempJournal(t);
  let creates = 0;
  const client = new MemoryBppClient();
  client.readWorkbenchState = async () => ({}) as never;
  client.createProject = async () => { creates += 1; return { id: "must_not_be_created" }; };
  const projector = await BppProjector.open({ journalPath, client, clock: () => BASE_TIME });
  const batch = fixtureBatch();
  batch.intents = batch.intents.slice(0, 1);

  const result = await projector.project(batch);
  assert.equal(result.syncStatus, "PROOF_SYNC_FAILED");
  assert.equal(result.entries[0]?.state, "DEAD_LETTER");
  assert.equal(result.entries[0]?.remote, undefined);
  assert.equal(creates, 0);
});

test("journal corruption and illegal transitions fail closed", async (t) => {
  const journalPath = await tempJournal(t);
  const journal = await ProjectionJournal.open(journalPath);
  const batch = fixtureBatch();
  const [entry] = await journal.enqueue(
    [{ runId: batch.proof.runId, manifestHash: batch.proof.manifestHash, intent: batch.intents[0]! }],
    BASE_TIME,
  );
  await assert.rejects(journal.acknowledge(entry!.projectionKey, { remoteId: "invented" }, BASE_TIME), /invalid projection transition/);

  const document = JSON.parse(await readFile(journalPath, "utf8"));
  document.sourceMode = "LIVE";
  await writeFile(journalPath, JSON.stringify(document), "utf8");
  await assert.rejects(ProjectionJournal.open(journalPath), /must be OFFLINE_FIXTURE/);
});

test("retry classification and exponential jitter policy are deterministic", () => {
  const timeout = new Error("timeout") as NodeJS.ErrnoException;
  timeout.code = "ETIMEDOUT";
  assert.equal(classifyBppFailure(timeout).disposition, "AMBIGUOUS");
  assert.deepEqual(classifyBppFailure({ statusCode: 503 }), {
    disposition: "RETRYABLE",
    code: "HTTP_503",
    statusCode: 503,
  });
  assert.equal(classifyBppFailure({ statusCode: 400 }).disposition, "PERMANENT");
  assert.equal(retryDelayMs({ maxAttempts: 5, baseDelayMs: 100, maxDelayMs: 1_000, jitterRatio: 0.2 }, 3, 0), 320);
  assert.equal(retryDelayMs({ maxAttempts: 5, baseDelayMs: 100, maxDelayMs: 1_000, jitterRatio: 0.2 }, 3, 1), 480);
});
