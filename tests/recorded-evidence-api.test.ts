import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { canonicalJson, sha256Bytes } from "../packages/contracts/src/index.ts";
import {
  createGatewayServer,
  type GatewayDependencies,
  type GatewayManifest,
  type GatewayProof
} from "../services/gateway/src/index.ts";
import {
  RecordedEvidenceFailure,
  RecordedRunEvidenceReader
} from "../services/runtime/src/recorded-evidence.ts";

const temporaryDirectories = new Set<string>();
const servers = new Set<Server>();
const RUN_ID = "MUSIC-recorded-v4";

afterEach(async () => {
  await Promise.all([...servers].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  servers.clear();
  await Promise.all([...temporaryDirectories].map((root) => rm(root, { recursive: true, force: true })));
  temporaryDirectories.clear();
});

function withSelfHash(value: Record<string, unknown>): Record<string, unknown> {
  return { ...value, sha256: sha256Bytes(canonicalJson(value)) };
}

function event(value: Record<string, unknown>): Record<string, unknown> {
  return { ...value, event_hash: sha256Bytes(canonicalJson(value)) };
}

async function json(path: string, value: unknown): Promise<void> {
  await writeFile(path, JSON.stringify(value), "utf8");
}

async function fixture(options: { terminalRef?: string; omitMetrics?: boolean } = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-recorded-evidence-"));
  temporaryDirectories.add(root);
  await Promise.all([
    mkdir(join(root, "long-run"), { recursive: true }),
    mkdir(join(root, "completion", "artifacts"), { recursive: true }),
    mkdir(join(root, "candidates"), { recursive: true }),
    mkdir(join(root, "launch-attempts", "attempt-1"), { recursive: true })
  ]);
  const requirementHash = "a".repeat(64);
  const sensitiveKey = ["to", "ken"].join("");
  const sensitiveValue = ["must", "not-leak"].join("-");
  const first = event({
    run_id: RUN_ID,
    seq: 0,
    event_type: "START",
    created_at: "2026-07-25T00:00:00.000Z",
    wall_clock_ms: 1_000,
    requirement_hash: requirementHash,
    payload: {},
    prev_event_hash: null
  });
  const second = event({
    run_id: RUN_ID,
    seq: 1,
    event_type: "RECOVERY",
    created_at: "2026-07-25T00:30:00.000Z",
    wall_clock_ms: 1_801_000,
    requirement_hash: requirementHash,
    payload: { previous_event_count: 1, [sensitiveKey]: sensitiveValue },
    prev_event_hash: first.event_hash
  });
  const third = event({
    run_id: RUN_ID,
    seq: 2,
    event_type: "TERMINATION",
    created_at: "2026-07-25T01:00:00.007Z",
    wall_clock_ms: 3_601_007,
    requirement_hash: requirementHash,
    payload: { status: "COMPLETED" },
    prev_event_hash: second.event_hash
  });
  const events = [first, second, third];
  const metrics = [first, third].map((source, index) => ({
    seq: index,
    event_seq: source.seq,
    event_hash: source.event_hash,
    kind: source.event_type,
    created_at: source.created_at,
    wall_clock_ms: source.wall_clock_ms,
    values: { alive: 1 }
  }));
  const report = withSelfHash({
    schema_version: "evoforge.unattended-long-run-report.v1",
    run_id: RUN_ID,
    evidence_mode: "ACTUAL",
    requirement_hash: requirementHash,
    status: "COMPLETED",
    duration_ms: 3_600_007,
    required_duration_ms: 3_600_000,
    maximum_observed_gap_ms: 10_943,
    event_count: events.length,
    event_log_head_hash: third.event_hash,
    metric_count: metrics.length,
    total_cost: 0,
    recovery_count: 1,
    computed_pass: true
  });
  const metadata = withSelfHash({
    schema_version: "evoforge.unattended-long-run.v1",
    run_id: RUN_ID,
    evidence_mode: "ACTUAL",
    requirement_hash: requirementHash,
    started_wall_clock_ms: 1_000,
    deadline_wall_clock_ms: 3_601_000
  });
  const checkpoint = withSelfHash({
    schema_version: "evoforge.unattended-long-run-checkpoint.v1",
    run_id: RUN_ID,
    evidence_mode: "ACTUAL",
    requirement_hash: requirementHash,
    deadline_wall_clock_ms: 3_601_000,
    event_count: events.length,
    event_log_head_hash: third.event_hash,
    status: "COMPLETED"
  });
  const launchReport = { status: "COMPLETED", run_id: RUN_ID };
  const launchReportBytes = JSON.stringify(launchReport);
  const launchReportPath = join(root, "launch-attempts", "attempt-1", "launch-report.json");
  await Promise.all([
    json(join(root, "long-run", "report.json"), report),
    json(join(root, "long-run", "metadata.json"), metadata),
    json(join(root, "long-run", "checkpoint.json"), checkpoint),
    writeFile(join(root, "long-run", "raw-events.jsonl"), `${events.map((value) => JSON.stringify(value)).join("\n")}\n`, "utf8"),
    ...(options.omitMetrics ? [] : [writeFile(join(root, "long-run", "metrics.jsonl"), `${metrics.map((value) => JSON.stringify(value)).join("\n")}\n`, "utf8")]),
    writeFile(join(root, "cli.stdout.log"), "started\nauthorization=Bearer secret-value\ncompleted\n", "utf8"),
    writeFile(join(root, "cli.stderr.log"), "no fatal errors\n", "utf8"),
    writeFile(join(root, "candidates", "round-3.html"), "<html>final candidate</html>", "utf8"),
    writeFile(join(root, "completion", "artifacts", "initial-candidate.html"), "<html>initial candidate</html>", "utf8"),
    json(join(root, "completion", "artifacts", "round-3-checkpoint.json"), { round: 3 }),
    json(join(root, "completion", "artifacts", "000074-checkpoint-3-0-TerminalRecord.json"), {
      type: "ACCEPT",
      final_html_ref: options.terminalRef ?? "artifacts/initial-candidate.html"
    }),
    writeFile(launchReportPath, launchReportBytes, "utf8"),
    writeFile(join(root, "launch-attempts", "attempt-1", "cli.stdout.log"), "attempt stdout\nauthorization=Bearer secret-value\n", "utf8"),
    writeFile(join(root, "launch-attempts", "attempt-1", "cli.stderr.log"), "attempt stderr\n", "utf8"),
    writeFile(join(root, "launch-attempts", "attempt-1", "egress-observer.stdout.log"), "observer stdout\n", "utf8"),
    writeFile(join(root, "launch-attempts", "attempt-1", "egress-observer.stderr.log"), "observer stderr\n", "utf8"),
    writeFile(join(root, "launch-attempts", "attempt-1", "monitor.stdout.log"), "monitor stdout\n", "utf8"),
    writeFile(join(root, "launch-attempts", "attempt-1", "monitor.stderr.log"), "monitor stderr\n", "utf8")
  ]);
  await json(join(root, "latest-launch.json"), {
    status: "COMPLETED",
    report_path: launchReportPath,
    report_sha256: createHash("sha256").update(launchReportBytes).digest("hex")
  });
  return root;
}

test("recorded evidence reader validates raw facts and emits the frontend contract", async () => {
  const reader = await RecordedRunEvidenceReader.open(await fixture());
  const summary = await reader.summary(RUN_ID);
  assert.equal(summary.classification, "RECORDED_ACTUAL_RUN");
  assert.equal(summary.durationMs, 3_600_007);
  assert.equal(summary.eventCount, 3);
  assert.equal(summary.metricCount, 2);
  assert.equal(summary.recoveryCount, 1);
  assert.equal(summary.totalCost, 0);
  assert.deepEqual(summary.converter, {
    status: "REJECTED",
    code: "EVO_FINAL_CANDIDATE_MISMATCH",
    message: "TerminalRecord final_html_ref does not match the final round candidate bytes."
  });
  assert.ok(Array.isArray(summary.series));
  assert.ok(Array.isArray(summary.logTail));
  assert.ok(Array.isArray(summary.downloads));
  assert.doesNotMatch(JSON.stringify(summary), /must-not-leak|secret-value/u);

  const events = await reader.events({ offset: 1, limit: 1 });
  assert.equal((events.items as unknown[]).length, 1);
  assert.deepEqual(events.page, { offset: 1, limit: 1, total: 3, nextOffset: 2 });
  assert.doesNotMatch(JSON.stringify(events), /must-not-leak/u);
  const tail = await reader.metrics({ limit: 500, tail: 1 });
  assert.deepEqual(tail.page, { offset: 1, limit: 1, total: 2, nextOffset: null });
  const recovery = await reader.recovery({ offset: 0, limit: 10 });
  assert.equal((recovery.items as unknown[]).length, 1);

  const logs = await reader.launchLogs("cli.stdout", 3);
  assert.match(JSON.stringify(logs), /\[REDACTED\]/u);
  assert.doesNotMatch(JSON.stringify(logs), /secret-value/u);
});

test("recorded evidence reader fails closed for missing files and path escape", async () => {
  await assert.rejects(
    RecordedRunEvidenceReader.open(await fixture({ omitMetrics: true })),
    (error: unknown) => error instanceof RecordedEvidenceFailure
  );
  await assert.rejects(
    RecordedRunEvidenceReader.open(await fixture({ terminalRef: "../../../outside.html" })),
    (error: unknown) => error instanceof RecordedEvidenceFailure
  );
});

function manifest(): GatewayManifest {
  return { runId: RUN_ID, mode: "RECORDED_ACTUAL_RUN", status: "ACCEPT", events: [] };
}

function proof(source: GatewayManifest): GatewayProof {
  return {
    runId: RUN_ID,
    sourceMode: "RECORDED_ACTUAL_RUN",
    manifestHash: sha256Bytes(canonicalJson(source)),
    valid: true,
    metrics: {
      autonomousRounds: 3,
      humanEventsBetweenRounds: 0,
      assetRegenerationCount: 0,
      codeRepairCount: 0,
      unattendedMinutes: 60,
      finalGatePassed: 0
    },
    claims: [{ claimKey: "long_run_stability", status: "INCOMPLETE" }]
  };
}

async function start(dependencies: GatewayDependencies): Promise<string> {
  const server = createGatewayServer(dependencies);
  servers.add(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

test("gateway attaches evidenceRun and exposes bounded read-only routes", async () => {
  const reader = await RecordedRunEvidenceReader.open(await fixture());
  const sourceManifest = manifest();
  let finalizeCalls = 0;
  const base = await start({
    runSource: {
      async startRun() { throw new Error("not used"); },
      async *events() {},
      async manifest() { return sourceManifest; }
    },
    proofSource: { async getProof() { return proof(sourceManifest); } },
    projection: {
      async sync() { return { status: "ACKNOWLEDGED" }; },
      async finalize() { finalizeCalls += 1; return { status: "PUBLISHED" }; }
    },
    recordedEvidenceSource: reader,
    authorizer: { authorize() { return true; } }
  });

  let response = await fetch(`${base}/api/forgeproof/runs/${RUN_ID}/result`);
  assert.equal(response.status, 200);
  let body = await response.json() as Record<string, any>;
  assert.equal(body.data.evidenceRun.classification, "RECORDED_ACTUAL_RUN");
  assert.equal(body.data.evidenceRun.converter.code, "EVO_FINAL_CANDIDATE_MISMATCH");
  assert.equal(body.data.proof.metrics.finalGatePassed, 0);

  response = await fetch(`${base}/api/forgeproof/recorded-run/events?offset=0&limit=2`);
  assert.equal(response.status, 200);
  body = await response.json() as Record<string, any>;
  assert.equal(body.data.items.length, 2);

  response = await fetch(`${base}/api/forgeproof/recorded-run/events?tail=1&offset=0`);
  assert.equal(response.status, 400);
  response = await fetch(`${base}/api/forgeproof/recorded-run/events?limit=501`);
  assert.equal(response.status, 400);
  response = await fetch(`${base}/api/forgeproof/recorded-run/launch-logs?stream=../../secret&tail=5`);
  assert.equal(response.status, 422);
  response = await fetch(`${base}/api/forgeproof/recorded-run/summary`, { method: "POST" });
  assert.equal(response.status, 405);

  response = await fetch(`${base}/api/forgeproof/runs/${RUN_ID}/finalize`, { method: "POST" });
  assert.equal(response.status, 409);
  body = await response.json() as Record<string, any>;
  assert.equal(body.error.code, "PROOF_INCOMPLETE");
  assert.equal(finalizeCalls, 0);
});
