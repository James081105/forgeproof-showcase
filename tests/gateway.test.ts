import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { canonicalJson, sha256Bytes } from "../packages/contracts/src/index.ts";
import {
  createGatewayServer,
  type GatewayDependencies,
  type GatewayEvent,
  type GatewayManifest,
  type GatewayOptions,
  type GatewayProof,
  type SourceMode
} from "../services/gateway/src/index.ts";

const servers = new Set<Server>();
const temporaryDirectories = new Set<string>();

afterEach(async () => {
  await Promise.all([...servers].map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  })));
  servers.clear();
  await Promise.all([...temporaryDirectories].map((directory) => rm(directory, { recursive: true, force: true })));
  temporaryDirectories.clear();
});

function events(runId = "run_fixture_01"): GatewayEvent[] {
  return [
    {
      eventId: "evt_1",
      runId,
      seq: 1,
      state: "PREFLIGHT",
      eventType: "RUN_STARTED",
      actor: "CONTROLLER",
      round: 0,
      createdAt: "2026-07-25T00:00:00.000Z"
    },
    {
      eventId: "evt_2",
      runId,
      seq: 2,
      state: "VERIFY",
      eventType: "VERIFY_COMPLETED",
      actor: "VERIFY",
      round: 1,
      createdAt: "2026-07-25T00:01:00.000Z"
    },
    {
      eventId: "evt_3",
      runId,
      seq: 3,
      state: "ACCEPT",
      eventType: "RUN_ACCEPTED",
      actor: "CONTROLLER",
      round: 1,
      createdAt: "2026-07-25T00:02:00.000Z"
    }
  ];
}

function manifest(mode: SourceMode = "OFFLINE_FIXTURE", runId = "run_fixture_01"): GatewayManifest {
  return {
    runId,
    mode,
    status: "ACCEPT",
    timing: {
      startedAt: "2026-07-25T00:00:00.000Z",
      endedAt: "2026-07-25T00:02:00.000Z"
    },
    stateCoverage: {
      implemented: ["PREFLIGHT", "VERIFY", "ACCEPT"],
      visited: ["PREFLIGHT", "VERIFY", "ACCEPT"],
      terminal: "ACCEPT"
    },
    rounds: [
      {
        round: 1,
        startedAt: "2026-07-25T00:00:30.000Z",
        endedAt: "2026-07-25T00:02:00.000Z",
        artifacts: [
          {
            artifactId: "artifact_final",
            kind: "CODE",
            mediaType: "text/html",
            sha256: "b".repeat(64),
            round: 1,
            sourceEventId: "evt_3",
            relativePath: "private/server/path.html"
          }
        ],
        findings: [{ findingId: "finding_1", category: "INTERACTION" }],
        repairs: [{ repairId: "repair_1", decision: "PATCH_CODE" }],
        regressions: [{ regressionId: "regression_1", verdict: "PASS" }],
        metrics: { acceptedChecks: 1 }
      }
    ],
    longRun: {
      unattendedMinutes: 63,
      humanEventsBetweenRounds: 0,
      cost: { amount: 1.25, currency: "USD" }
    },
    events: events(runId)
  };
}

function proof(
  mode: SourceMode = "OFFLINE_FIXTURE",
  runId = "run_fixture_01",
  publishable = false,
  sourceManifest: GatewayManifest = manifest(mode, runId)
): GatewayProof {
  return {
    runId,
    sourceMode: mode,
    manifestHash: sha256Bytes(canonicalJson(sourceManifest)),
    valid: true,
    computedAt: "2026-07-25T00:03:00.000Z",
    metrics: {
      implementedStateCount: 12,
      successfulPathStateCount: 11,
      escalateNegativeCovered: 0,
      autonomousRounds: 3,
      humanEventsBetweenRounds: 0,
      assetRegenerationCount: 1,
      codeRepairCount: 1,
      unattendedMinutes: 63,
      regressionPassCount: 1,
      finalGatePassed: publishable ? 1 : 0
    },
    claims: [
      "autonomous_loop",
      "multimodal_asset_repair",
      "interaction_code_repair",
      "long_run_stability",
      "state_coverage"
    ].map((claimKey) => ({
      claimKey,
      status: publishable ? "PASS" as const : "INCOMPLETE" as const,
      ruleVersion: "1",
      evidenceRefs: []
    })),
    validationErrors: []
  };
}

function dependencies(overrides: Partial<GatewayDependencies> = {}): GatewayDependencies {
  const runId = "run_fixture_01";
  const defaults: GatewayDependencies = {
    runSource: {
      async startRun() {
        return {
          runId,
          status: "PREFLIGHT",
          mode: "OFFLINE_FIXTURE",
          createdAt: "2026-07-25T00:00:00.000Z"
        };
      },
      async *events() {
        yield* events(runId);
      },
      async manifest() {
        return manifest();
      }
    },
    proofSource: { async getProof() { return proof(); } },
    projection: {
      async sync() {
        return { status: "ACKNOWLEDGED", projectionId: "projection_1" };
      },
      async finalize() {
        return {
          status: "PUBLISHED",
          passport: { slug: "proof-1", status: "PUBLISHED" }
        };
      },
      async getPassport() {
        return { slug: "proof-1", status: "PUBLISHED" };
      }
    },
    authorizer: {
      authorize(context) {
        return context.headers.authorization === "Bearer local-admin";
      }
    }
  };
  return { ...defaults, ...overrides };
}

async function start(
  deps: GatewayDependencies = dependencies(),
  options: GatewayOptions = {}
): Promise<string> {
  const server = createGatewayServer(deps, options);
  servers.add(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

async function json(response: Response): Promise<Record<string, any>> {
  return await response.json() as Record<string, any>;
}

test("POST /runs accepts exactly the two user inputs and counts Unicode code points", async () => {
  const received: unknown[] = [];
  const deps = dependencies({
    runSource: {
      ...dependencies().runSource,
      async startRun(input) {
        received.push(input);
        return {
          runId: "run_fixture_01",
          status: "PREFLIGHT",
          mode: "OFFLINE_FIXTURE",
          createdAt: "2026-07-25T00:00:00.000Z"
        };
      }
    }
  });
  const base = await start(deps);

  const created = await fetch(`${base}/api/forgeproof/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requirementText: "  做一个活动页  ", styleText: "  明亮克制。  " })
  });
  assert.equal(created.status, 201);
  assert.deepEqual(received, [{ requirementText: "做一个活动页", styleText: "明亮克制。" }]);
  assert.deepEqual((await json(created)).data, {
    runId: "run_fixture_01",
    status: "PREFLIGHT",
    mode: "OFFLINE_FIXTURE",
    eventsUrl: "/api/forgeproof/runs/run_fixture_01/events",
    resultUrl: "/runs/run_fixture_01/result"
  });

  const injected = await fetch(`${base}/api/forgeproof/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      requirementText: "做一个活动页",
      styleText: "明亮克制",
      proof: { finalGatePassed: 1 }
    })
  });
  assert.equal(injected.status, 400);
  assert.equal((await json(injected)).error.code, "INPUT_INVALID");

  const tooLong = await fetch(`${base}/api/forgeproof/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requirementText: "😀".repeat(101), styleText: "明亮克制" })
  });
  assert.equal(tooLong.status, 400);

  const twoSentences = await fetch(`${base}/api/forgeproof/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requirementText: "Build an activity page", styleText: "Clean. Calm." })
  });
  assert.equal(twoSentences.status, 400);
  assert.equal(received.length, 1);
});

test("GET run, result, and metrics expose server facts without publishing fixture proof", async () => {
  const base = await start();

  const runResponse = await fetch(`${base}/api/forgeproof/runs/run_fixture_01`);
  assert.equal(runResponse.status, 200);
  const run = (await json(runResponse)).data;
  assert.equal(run.status, "ACCEPT");
  assert.equal(run.mode, "OFFLINE_FIXTURE");

  const resultResponse = await fetch(`${base}/api/forgeproof/runs/run_fixture_01/result`);
  assert.equal(resultResponse.status, 200);
  const result = (await json(resultResponse)).data;
  assert.equal(result.passport, null);
  assert.equal(result.proof.sourceMode, "OFFLINE_FIXTURE");
  assert.equal(result.finalArtifact.artifactId, "artifact_final");
  assert.equal("relativePath" in result.finalArtifact, false);

  const metricsResponse = await fetch(`${base}/api/forgeproof/proof/run_fixture_01/metrics`);
  assert.equal(metricsResponse.status, 200);
  assert.deepEqual(await json(metricsResponse), {
    run_id: "run_fixture_01",
    manifest_hash: sha256Bytes(canonicalJson(manifest())),
    source_mode: "OFFLINE_FIXTURE",
    proof_valid: 1,
    autonomous_rounds: 3,
    human_events_between_rounds: 0,
    asset_regeneration_count: 1,
    code_repair_count: 1,
    unattended_minutes: 63,
    final_gate_passed: 0,
    autonomous_loop_claim_pass: 0,
    multimodal_asset_repair_claim_pass: 0,
    interaction_code_repair_claim_pass: 0,
    long_run_stability_claim_pass: 0
  });
});

test("public evidence resolves by slug and forces fixture truth boundaries", async () => {
  const fixtureManifest = manifest();
  fixtureManifest.rounds![0] = {
    ...fixtureManifest.rounds![0],
    findings: [{
      findingId: "finding_public",
      category: "INTERACTION",
      severity: "MAJOR",
      evidenceRefs: ["trace_public"],
      createdAt: "2026-07-25T00:01:00.000Z",
      internalPrompt: "do not expose"
    }],
    repairs: [{
      repairId: "repair_public",
      findingIds: ["finding_public"],
      decision: "PATCH_CODE",
      oldArtifactHashes: ["c".repeat(64)],
      newArtifactHashes: ["d".repeat(64)],
      rerenderEventId: "evt_3",
      createdAt: "2026-07-25T00:01:30.000Z",
      privatePath: "C:\\private\\repair.patch"
    }]
  };
  fixtureManifest.longRun = {
    ...fixtureManifest.longRun,
    checkpoints: [{
      checkpointId: "checkpoint_1",
      createdAt: "2026-07-25T00:01:30.000Z",
      requirementHash: "e".repeat(64),
      privateMetadata: "checkpoint-do-not-expose"
    }],
    cost: { amount: 1.25, currency: "USD", billingReference: "billing-do-not-expose" },
    internalOperator: "operator-do-not-expose"
  };
  let requestedSlug: string | null = null;
  const base = await start(dependencies({
    publicEvidenceSource: {
      async getBySlug(slug) {
        requestedSlug = slug;
        return { slug, runId: "run_fixture_01" };
      }
    },
    runSource: {
      ...dependencies().runSource,
      async manifest() { return fixtureManifest; }
    },
    proofSource: {
      async getProof() { return proof("OFFLINE_FIXTURE", "run_fixture_01", true, fixtureManifest); }
    },
    projection: {
      ...dependencies().projection,
      async getPassport() {
        throw new Error("public fixture lookup must not request a passport");
      }
    }
  }));

  const response = await fetch(`${base}/api/forgeproof/public/fixture-proof-shell`);
  assert.equal(response.status, 200);
  const data = (await json(response)).data;
  assert.equal(requestedSlug, "fixture-proof-shell");
  assert.equal(data.slug, "fixture-proof-shell");
  assert.equal(data.run.runId, "run_fixture_01");
  assert.equal(data.proof.sourceMode, "OFFLINE_FIXTURE");
  assert.equal(data.proof.metrics.finalGatePassed, 0);
  assert.ok(data.proof.claims.every((claim: Record<string, unknown>) => claim.status === "INCOMPLETE"));
  assert.equal(data.passport, null);
  const serialized = JSON.stringify(data);
  assert.doesNotMatch(serialized, /internalPrompt|privatePath|privateMetadata|billingReference|internalOperator|do-not-expose/u);

  const wrongMethod = await fetch(`${base}/api/forgeproof/public/fixture-proof-shell`, { method: "POST" });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "GET");
});

test("public evidence fails closed for missing, mismatched, or non-fixture records", async () => {
  let base = await start();
  let response = await fetch(`${base}/api/forgeproof/public/missing-proof`);
  assert.equal(response.status, 404);
  assert.equal((await json(response)).error.code, "PUBLIC_EVIDENCE_NOT_FOUND");

  base = await start(dependencies({
    publicEvidenceSource: {
      async getBySlug() { return { slug: "different-proof", runId: "run_fixture_01" }; }
    }
  }));
  response = await fetch(`${base}/api/forgeproof/public/requested-proof`);
  assert.equal(response.status, 422);
  assert.equal((await json(response)).error.code, "PUBLIC_EVIDENCE_INVALID");

  base = await start(dependencies({
    publicEvidenceSource: {
      async getBySlug(slug) { return { slug, runId: "run_fixture_01" }; }
    },
    runSource: {
      ...dependencies().runSource,
      async manifest() { return manifest("LIVE"); }
    },
    proofSource: {
      async getProof() { return proof("LIVE", "run_fixture_01", true); }
    }
  }));
  response = await fetch(`${base}/api/forgeproof/public/live-proof`);
  assert.equal(response.status, 422);
  assert.equal((await json(response)).error.code, "PUBLIC_EVIDENCE_INVALID");
});

test("fixture metrics force every public claim pass metric to zero", async () => {
  const base = await start(dependencies({
    proofSource: {
      async getProof() { return proof("OFFLINE_FIXTURE", "run_fixture_01", true); }
    }
  }));
  const response = await fetch(`${base}/api/forgeproof/proof/run_fixture_01/metrics`);
  assert.equal(response.status, 200);
  const metrics = await json(response);
  assert.equal(metrics.final_gate_passed, 0);
  assert.equal(metrics.autonomous_loop_claim_pass, 0);
  assert.equal(metrics.multimodal_asset_repair_claim_pass, 0);
  assert.equal(metrics.interaction_code_repair_claim_pass, 0);
  assert.equal(metrics.long_run_stability_claim_pass, 0);
});

test("every proof-consuming route rejects a stale proof bound to different canonical Manifest bytes", async () => {
  const proofManifest = manifest();
  const staleManifest = structuredClone(proofManifest);
  staleManifest.longRun = { ...staleManifest.longRun, unattendedMinutes: 64 };
  let syncCalls = 0;
  let finalizeCalls = 0;
  let passportCalls = 0;
  const base = await start(dependencies({
    runSource: {
      ...dependencies().runSource,
      async manifest() { return staleManifest; }
    },
    proofSource: {
      async getProof() { return proof("OFFLINE_FIXTURE", "run_fixture_01", false, proofManifest); }
    },
    projection: {
      async sync() {
        syncCalls += 1;
        return { status: "ACKNOWLEDGED", projectionId: "must-not-run" };
      },
      async finalize() {
        finalizeCalls += 1;
        return { status: "PUBLISHED", passport: { slug: "must-not-run", status: "PUBLISHED" } };
      },
      async getPassport() {
        passportCalls += 1;
        return { slug: "must-not-run", status: "PUBLISHED" };
      }
    }
  }));

  const requests: Array<[string, RequestInit | undefined]> = [
    [`${base}/api/forgeproof/runs/run_fixture_01/result`, undefined],
    [`${base}/api/forgeproof/proof/run_fixture_01/metrics`, undefined],
    [`${base}/api/forgeproof/runs/run_fixture_01/sync`, {
      method: "POST",
      headers: { authorization: "Bearer local-admin" }
    }],
    [`${base}/api/forgeproof/runs/run_fixture_01/finalize`, {
      method: "POST",
      headers: { authorization: "Bearer local-admin" }
    }]
  ];
  for (const [url, init] of requests) {
    const response = await fetch(url, init);
    assert.equal(response.status, 422);
    assert.equal((await json(response)).error.code, "MANIFEST_INVALID");
  }
  assert.equal(syncCalls, 0);
  assert.equal(finalizeCalls, 0);
  assert.equal(passportCalls, 0);
});

test("run ids follow the Manifest three-character pattern and reject tilde", async () => {
  let base = await start(dependencies({
    runSource: {
      ...dependencies().runSource,
      async manifest() { return manifest("OFFLINE_FIXTURE", "abc"); }
    }
  }));
  let response = await fetch(`${base}/api/forgeproof/runs/abc`);
  assert.equal(response.status, 200);

  response = await fetch(`${base}/api/forgeproof/runs/ab`);
  assert.equal(response.status, 400);
  assert.equal((await json(response)).error.code, "INPUT_INVALID");

  response = await fetch(`${base}/api/forgeproof/runs/abc~def`);
  assert.equal(response.status, 400);
  assert.equal((await json(response)).error.code, "INPUT_INVALID");

  base = await start(dependencies({
    runSource: {
      ...dependencies().runSource,
      async startRun() {
        return { runId: "ab", status: "PREFLIGHT", mode: "OFFLINE_FIXTURE", createdAt: "2026-07-25T00:00:00.000Z" };
      }
    }
  }));
  response = await fetch(`${base}/api/forgeproof/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requirementText: "Build", styleText: "Calm" })
  });
  assert.equal(response.status, 502);
  assert.equal((await json(response)).error.code, "EVO_INVALID_RESPONSE");
});

test("result whitelists finding, repair, regression, and long-run fields", async () => {
  const source = manifest();
  const round = source.rounds![0]!;
  const sourceFinding = (round.findings as Array<Record<string, unknown>>)[0]!;
  const sourceRepair = (round.repairs as Array<Record<string, unknown>>)[0]!;
  round.findings = [{ ...sourceFinding, internalPrompt: "finding-do-not-expose" }];
  round.repairs = [{ ...sourceRepair, privateDiff: "repair-do-not-expose" }];
  round.regressions = [{ regressionId: "reg_1", verdict: "PASS", internalTrace: "regression-do-not-expose" }];
  source.longRun = {
    ...source.longRun,
    privateMetadata: "long-run-do-not-expose",
    cost: { amount: 1.25, currency: "USD", accountId: "cost-do-not-expose" }
  };
  const base = await start(dependencies({
    runSource: {
      ...dependencies().runSource,
      async manifest() { return source; }
    },
    proofSource: {
      async getProof() { return proof("OFFLINE_FIXTURE", "run_fixture_01", false, source); }
    }
  }));
  const response = await fetch(`${base}/api/forgeproof/runs/run_fixture_01/result`);
  assert.equal(response.status, 200);
  const serialized = JSON.stringify((await json(response)).data);
  assert.doesNotMatch(serialized, /finding-do-not-expose|repair-do-not-expose|regression-do-not-expose|long-run-do-not-expose|cost-do-not-expose/u);
});

test("SSE resumes strictly after Last-Event-ID while preserving source sequence IDs", async () => {
  const base = await start();
  const response = await fetch(`${base}/api/forgeproof/runs/run_fixture_01/events`, {
    headers: { "Last-Event-ID": "1" }
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/u);
  const stream = await response.text();
  assert.doesNotMatch(stream, /id: 1\n/u);
  assert.match(stream, /id: 2\nevent: VERIFY_COMPLETED\n/u);
  assert.match(stream, /id: 3\nevent: RUN_ACCEPTED\n/u);

  const invalid = await fetch(`${base}/api/forgeproof/runs/run_fixture_01/events`, {
    headers: { "Last-Event-ID": "evt_1" }
  });
  assert.equal(invalid.status, 400);
  assert.equal((await json(invalid)).error.code, "INPUT_INVALID");
});

test("sync requires injected authorization, rejects proof bodies, and never reports publication", async () => {
  let syncCalls = 0;
  const deps = dependencies({
    projection: {
      ...dependencies().projection,
      async sync() {
        syncCalls += 1;
        return { status: "ACKNOWLEDGED", projectionId: "projection_1" };
      }
    }
  });
  const base = await start(deps);

  const forbidden = await fetch(`${base}/api/forgeproof/runs/run_fixture_01/sync`, { method: "POST" });
  assert.equal(forbidden.status, 403);
  assert.equal((await json(forbidden)).error.code, "FORBIDDEN");

  const bodyRejected = await fetch(`${base}/api/forgeproof/runs/run_fixture_01/sync`, {
    method: "POST",
    headers: {
      authorization: "Bearer local-admin",
      "content-type": "application/json"
    },
    body: JSON.stringify({ finalGatePassed: 1 })
  });
  assert.equal(bodyRejected.status, 400);
  assert.equal((await json(bodyRejected)).error.code, "INPUT_INVALID");

  const accepted = await fetch(`${base}/api/forgeproof/runs/run_fixture_01/sync`, {
    method: "POST",
    headers: { authorization: "Bearer local-admin" }
  });
  assert.equal(accepted.status, 200);
  const data = (await json(accepted)).data;
  assert.equal(data.status, "ACKNOWLEDGED");
  assert.equal(data.published, false);
  assert.equal(data.passport, null);
  assert.equal(syncCalls, 1);
});

test("finalize blocks fixture and incomplete proof before calling the projector", async () => {
  let finalizeCalls = 0;
  const fixtureDeps = dependencies({
    proofSource: { async getProof() { return proof("OFFLINE_FIXTURE", "run_fixture_01", true); } },
    projection: {
      ...dependencies().projection,
      async finalize() {
        finalizeCalls += 1;
        return { status: "PUBLISHED", passport: { slug: "fixture", status: "PUBLISHED" } };
      }
    }
  });
  let base = await start(fixtureDeps);
  let response = await fetch(`${base}/api/forgeproof/runs/run_fixture_01/finalize`, {
    method: "POST",
    headers: { authorization: "Bearer local-admin" }
  });
  assert.equal(response.status, 409);
  assert.equal((await json(response)).error.code, "FIXTURE_NOT_PUBLISHABLE");

  const liveDeps = dependencies({
    runSource: {
      ...dependencies().runSource,
      async manifest() { return manifest("LIVE"); }
    },
    proofSource: { async getProof() { return proof("LIVE", "run_fixture_01", false); } },
    projection: {
      ...dependencies().projection,
      async finalize() {
        finalizeCalls += 1;
        return { status: "PUBLISHED", passport: { slug: "live", status: "PUBLISHED" } };
      }
    }
  });
  base = await start(liveDeps);
  response = await fetch(`${base}/api/forgeproof/runs/run_fixture_01/finalize`, {
    method: "POST",
    headers: { authorization: "Bearer local-admin" }
  });
  assert.equal(response.status, 409);
  assert.equal((await json(response)).error.code, "PROOF_INCOMPLETE");
  assert.equal(finalizeCalls, 0);
});

test("finalize only publishes a live, complete proof with an explicit published passport", async () => {
  const liveProof = proof("RECORDED_ACTUAL_RUN", "run_fixture_01", true);
  const pendingBase = await start(dependencies({
    runSource: {
      ...dependencies().runSource,
      async manifest() { return manifest("RECORDED_ACTUAL_RUN"); }
    },
    proofSource: { async getProof() { return liveProof; } },
    projection: {
      ...dependencies().projection,
      async finalize() {
        return { status: "PENDING", passport: null };
      }
    }
  }));
  let response = await fetch(`${pendingBase}/api/forgeproof/runs/run_fixture_01/finalize`, {
    method: "POST",
    headers: { authorization: "Bearer local-admin" }
  });
  assert.equal(response.status, 503);
  let body = await json(response);
  assert.equal(body.error.code, "PROOF_FINALIZE_FAILED");
  assert.equal(body.error.retryable, true);

  const publishedBase = await start(dependencies({
    runSource: {
      ...dependencies().runSource,
      async manifest() { return manifest("RECORDED_ACTUAL_RUN"); }
    },
    proofSource: { async getProof() { return liveProof; } },
    projection: {
      ...dependencies().projection,
      async finalize() {
        return {
          status: "PUBLISHED",
          passport: { passportId: "passport_1", slug: "live-proof", status: "PUBLISHED" }
        };
      }
    }
  }));
  response = await fetch(`${publishedBase}/api/forgeproof/runs/run_fixture_01/finalize`, {
    method: "POST",
    headers: { authorization: "Bearer local-admin" }
  });
  assert.equal(response.status, 200);
  body = await json(response);
  assert.equal(body.data.status, "PUBLISHED");
  assert.equal(body.data.passport.slug, "live-proof");
});

test("demo reset is disabled by default and fails when its health check is not explicitly true", async () => {
  let base = await start();
  let response = await fetch(`${base}/api/forgeproof/demo/reset`, {
    method: "POST",
    headers: { authorization: "Bearer local-admin" }
  });
  assert.equal(response.status, 404);
  assert.equal((await json(response)).error.code, "DEMO_RESET_DISABLED");

  base = await start(dependencies({
    demoReset: {
      async reset() {
        return { resetId: "reset_1", healthy: false, checks: { database: true, journal: false } };
      }
    }
  }));
  response = await fetch(`${base}/api/forgeproof/demo/reset`, {
    method: "POST",
    headers: { authorization: "Bearer local-admin" }
  });
  assert.equal(response.status, 503);
  assert.equal((await json(response)).error.code, "DEMO_RESET_FAILED");
});

test("static files are opt-in and API misses never fall through to the SPA", async () => {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-gateway-"));
  temporaryDirectories.add(root);
  await writeFile(join(root, "index.html"), "<!doctype html><title>ForgeProof Shell</title>");
  const base = await start(dependencies(), {
    staticFiles: { root, spaFallback: true }
  });

  const shell = await fetch(`${base}/some/client/route`, { headers: { accept: "text/html" } });
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /ForgeProof Shell/u);

  const apiMiss = await fetch(`${base}/api/forgeproof/not-a-route`, { headers: { accept: "text/html" } });
  assert.equal(apiMiss.status, 404);
  assert.match(apiMiss.headers.get("content-type") ?? "", /^application\/json/u);
  assert.equal((await json(apiMiss)).error.code, "ROUTE_NOT_FOUND");
});

test("unknown dependency failures use the uniform envelope without leaking internal messages", async () => {
  const base = await start(dependencies({
    proofSource: {
      async getProof() {
        throw new Error("secret token and C:\\private\\proof.json");
      }
    }
  }));
  const response = await fetch(`${base}/api/forgeproof/proof/run_fixture_01/metrics`);
  assert.equal(response.status, 500);
  const body = await json(response);
  assert.deepEqual(body, {
    error: {
      code: "INTERNAL_ERROR",
      message: "The request could not be completed",
      retryable: false,
      runId: "run_fixture_01"
    }
  });
  assert.doesNotMatch(JSON.stringify(body), /secret|private/u);
});

test("result fails closed when the server-side Manifest and Proof modes disagree", async () => {
  const base = await start(dependencies({
    proofSource: {
      async getProof() {
        return proof("LIVE", "run_fixture_01", true);
      }
    }
  }));
  const response = await fetch(`${base}/api/forgeproof/runs/run_fixture_01/result`);
  assert.equal(response.status, 422);
  assert.deepEqual((await json(response)).error, {
    code: "MANIFEST_INVALID",
    message: "Evidence validation failed",
    retryable: false,
    runId: "run_fixture_01"
  });
});
