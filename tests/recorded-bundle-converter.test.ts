import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  canonicalJson,
  computeRequirementHash,
  sha256Bytes,
  type ControllerState
} from "../packages/contracts/src/index.ts";
import {
  RECORDED_BUNDLE_FILE,
  RecordedBundleConversionError,
  convertEvoRunToRecordedBundle,
  parseRecordedBundle
} from "../packages/evo-adapter/src/index.ts";
import { validateManifest } from "../services/proof-api/src/index.ts";

const REVISION = "a".repeat(40);
const BPP = "8e83fa9dda72b5a509b39457155eac45da4cebcb";
const RUN_ID = "TEST-FIXTURE-recorded-converter";

type Json = Record<string, unknown>;

function hashRecord(value: Json, omitted?: string): string {
  const preimage = omitted === undefined
    ? value
    : Object.fromEntries(Object.entries(value).filter(([key]) => key !== omitted));
  return sha256Bytes(canonicalJson(preimage));
}

function seal(value: Json): Json {
  return { ...value, sha256: hashRecord(value) };
}

async function write(root: string, ref: string, bytes: Buffer | string): Promise<Buffer> {
  const value = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes;
  const target = join(root, ref);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, value);
  return value;
}

async function writeJson(root: string, ref: string, value: unknown): Promise<Buffer> {
  return write(root, ref, `${JSON.stringify(value)}\n`);
}

interface FixtureResult {
  root: string;
  completion: Json;
  terminalRef: string;
}

async function makeSourceFixture(base: string, options: { requirement?: string; requirementTitle?: string; style?: string; commitStyle?: boolean } = {}): Promise<FixtureResult> {
  const root = join(base, "evo-run");
  const completionRoot = join(root, "completion");
  const requirement = options.requirement ?? "Create a deterministic reversible music drawing tool";
  const style = options.style ?? "Quiet workbench with clear side-by-side results";
  await write(root, "inputs/requirement-card.txt", `${requirement}\n`);
  await write(root, "inputs/style-reference.txt", `${style}\n`);
  const requirementHash = computeRequirementHash({ requirementText: options.requirementTitle ?? requirement, styleText: style });

  const candidates = [
    Buffer.from("<html><body>initial</body></html>\n"),
    Buffer.from("<html><body>repair one</body></html>\n"),
    Buffer.from("<html><body>repair two</body></html>\n"),
    Buffer.from("<html><body>repair three</body></html>\n")
  ];
  for (let round = 1; round <= 3; round += 1) await write(root, `candidates/round-${round}.html`, candidates[round]!);

  const evidence: Json[] = [];
  const addEvidence = async (input: {
    ref: string;
    value: Buffer | string | Json;
    kind?: "ARTIFACT" | "SCREENSHOT";
    artifactType: string | null;
    round: number | null;
    actor: string;
    mediaType?: string;
  }): Promise<Json> => {
    const bytes = Buffer.isBuffer(input.value)
      ? await write(completionRoot, input.ref, input.value)
      : typeof input.value === "string"
        ? await write(completionRoot, input.ref, input.value)
        : await writeJson(completionRoot, input.ref, input.value);
    const item: Json = {
      kind: input.kind ?? "ARTIFACT",
      artifactType: input.artifactType,
      ref: input.ref,
      byteLength: bytes.length,
      sha256: sha256Bytes(bytes),
      runId: RUN_ID,
      round: input.round,
      evidenceMode: "TEST_FIXTURE",
      producer: { actor: input.actor, sessionId: `${input.actor.toLowerCase()}-test`, processId: 100 },
      parentHashes: [],
      mediaType: input.mediaType ?? "application/json"
    };
    evidence.push(item);
    return item;
  };

  const requirementBytes = await readFile(join(root, "inputs", "requirement-card.txt"));
  const styleBytes = await readFile(join(root, "inputs", "style-reference.txt"));
  const sourceLock = {
    source_kind: "TEST_FIXTURE_REQUIREMENT_AND_HTML",
    requirement_card: {
      ref: join(root, "inputs", "requirement-card.txt"),
      sha256: sha256Bytes(requirementBytes),
      byte_length: requirementBytes.length,
      utf8: requirementBytes.toString("utf8")
    },
    ...(options.commitStyle === false ? {} : {
      style_reference: {
        ref: join(root, "inputs", "style-reference.txt"),
        sha256: sha256Bytes(styleBytes),
        byte_length: styleBytes.length,
        utf8: styleBytes.toString("utf8")
      }
    })
  };
  const sourceEvidence = await addEvidence({ ref: "artifacts/source-lock.json", value: sourceLock, artifactType: "SourceVideo", round: null, actor: "INVENTORY" });
  const initialEvidence = await addEvidence({ ref: "artifacts/initial-candidate.html", value: candidates[0]!, artifactType: "HtmlArtifact", round: null, actor: "BUILDER", mediaType: "text/html" });

  const roundEvidence: Json[][] = [];
  for (let round = 1; round <= 3; round += 1) {
    const beforeHash = sha256Bytes(candidates[round - 1]!);
    const afterHash = sha256Bytes(candidates[round]!);
    const finding = {
      finding_id: `INTERACTION-${round}`,
      requirement: `interaction repair ${round}`,
      severity: "Major",
      passed: false,
      observed: "fixture failure",
      evidence_refs: [`fixture-observation-${round}`]
    };
    const render = await addEvidence({ ref: `artifacts/round-${round}-render.json`, value: { round, candidate: { sha256: beforeHash } }, artifactType: "RenderArtifact", round, actor: "RUNNER" });
    const desktop = await addEvidence({ ref: `artifacts/round-${round}-desktop.png`, value: Buffer.from(`fixture-desktop-${round}`), kind: "SCREENSHOT", artifactType: null, round, actor: "RUNNER", mediaType: "image/png" });
    const mobile = await addEvidence({ ref: `artifacts/round-${round}-mobile.png`, value: Buffer.from(`fixture-mobile-${round}`), kind: "SCREENSHOT", artifactType: null, round, actor: "RUNNER", mediaType: "image/png" });
    const verificationTime = new Date(Date.UTC(2026, 6, 25, 10, 1, (round - 1) * 6 + 5)).toISOString();
    const verification = await addEvidence({ ref: `artifacts/round-${round}-verification.json`, value: { findings: [finding], completed_at: verificationTime }, artifactType: "VerificationReport", round, actor: "VERIFY" });
    const patch = await addEvidence({ ref: `artifacts/round-${round}-patch-plan.json`, value: { finding }, artifactType: "PatchPlan", round, actor: "VERIFY" });
    const repair = await addEvidence({
      ref: `artifacts/round-${round}-repair-attempt.json`,
      value: { before_sha256: beforeHash, after_sha256: afterHash, provider_call: { ended_at: new Date(Date.UTC(2026, 6, 25, 10, 1, (round - 1) * 6 + 7)).toISOString() } },
      artifactType: "RepairAttempt",
      round,
      actor: "BUILDER"
    });
    const mismatch = await addEvidence({ ref: `artifacts/round-${round}-mismatch.json`, value: { round, decision: round === 3 ? "PASS" : "FAIL" }, artifactType: "FinalMismatchReport", round, actor: "VERIFY" });
    const checkpoint = await addEvidence({
      ref: `artifacts/round-${round}-checkpoint.json`,
      value: {
        round,
        candidate_ref: join(root, "candidates", `round-${round}.html`),
        regression_report: join(root, "evaluations", `round-${round}`, "regression", "verification-report.json"),
        human_events_between_rounds: 0
      },
      artifactType: "Checkpoint",
      round,
      actor: "CONTROLLER"
    });
    roundEvidence.push([render, desktop, mobile, verification, patch, repair, mismatch, checkpoint]);
  }

  const budgetEntries: Json[] = [];
  for (const [index, [dimension, amount]] of [["input_tokens", 30], ["output_tokens", 12]] .entries()) {
    const preimage = { entry_id: `BUDGET-${index + 1}`, dimension, amount };
    budgetEntries.push({ ...preimage, sha256: hashRecord(preimage) });
  }
  const budget = {
    used: { input_tokens: 30, output_tokens: 12, image_calls: 0 },
    ledger_entries: budgetEntries,
    ledger_head_hash: budgetEntries.at(-1)!.sha256
  };
  const budgetEvidence = await addEvidence({ ref: "artifacts/budget-snapshot-final.json", value: budget, artifactType: "BudgetSnapshot", round: 3, actor: "CONTROLLER" });
  const terminalRef = "artifacts/terminal.json";
  const terminalEvidence = await addEvidence({ ref: terminalRef, value: { type: "ESCALATE", reasons: ["TEST_FIXTURE terminal"] }, artifactType: "TerminalRecord", round: 3, actor: "CONTROLLER" });

  const sourceEvents: Json[] = [];
  const append = (state: ControllerState, eventType: string, actor: string, at: string, item?: Json): void => {
    const preimage: Json = {
      run_id: RUN_ID,
      event_type: eventType,
      state,
      artifact_type: item?.artifactType ?? null,
      artifact_ref: item?.ref ?? null,
      artifact_hash: item?.sha256 ?? null,
      actor,
      created_at: at,
      seq: sourceEvents.length,
      prev_event_hash: sourceEvents.at(-1)?.event_hash ?? null
    };
    sourceEvents.push({ ...preimage, event_hash: hashRecord(preimage) });
  };
  let seconds = 0;
  const at = (): string => new Date(Date.UTC(2026, 6, 25, 10, 1, seconds++)).toISOString();
  append("PREFLIGHT", "ATTEMPT_STARTED", "CONTROLLER", at());
  append("INGEST", "ARTIFACT_COMMIT", "INVENTORY", at(), sourceEvidence);
  append("DECOMPOSE", "STATE_TRANSITION", "CONTROLLER", at());
  append("BUILD", "ARTIFACT_COMMIT", "BUILDER", at(), initialEvidence);
  for (let round = 1; round <= 3; round += 1) {
    const items = roundEvidence[round - 1]!;
    append("RENDER", "ARTIFACT_COMMIT", "RUNNER", at(), items[0]);
    append("VERIFY", "ARTIFACT_COMMIT", "VERIFY", at(), items[3]);
    append("TRIAGE", "ARTIFACT_COMMIT", "VERIFY", at(), items[4]);
    append("REPAIR", "ARTIFACT_COMMIT", "BUILDER", at(), items[5]);
    append("REGRESSION", "ARTIFACT_COMMIT", "VERIFY", at(), items[6]);
    append("CHECKPOINT", "ARTIFACT_COMMIT", "CONTROLLER", at(), items[7]);
  }
  append("CHECKPOINT", "ARTIFACT_COMMIT", "CONTROLLER", at(), budgetEvidence);
  append("CHECKPOINT", "ARTIFACT_COMMIT", "CONTROLLER", at(), terminalEvidence);
  append("ESCALATE", "STATE_TRANSITION", "CONTROLLER", at());
  const commitment = { headHash: sourceEvents.at(-1)!.event_hash, eventCount: sourceEvents.length };
  await write(completionRoot, "events.jsonl", `${sourceEvents.map((event) => JSON.stringify(event)).join("\n")}\n`);
  await writeJson(completionRoot, "events.commitment.json", commitment);
  await writeJson(completionRoot, "run-metadata.json", {
    run_id: RUN_ID,
    evidence_mode: "TEST_FIXTURE",
    event_log_ref: "events.jsonl",
    commitment_ref: "events.commitment.json"
  });

  const completion: Json = {
    runId: RUN_ID,
    evidenceMode: "TEST_FIXTURE",
    finalState: "ESCALATE",
    visitedStates: sourceEvents.map((event) => event.state),
    uniqueVisitedStates: [...new Set(sourceEvents.map((event) => event.state))],
    rounds: roundEvidence.map((items, index) => ({
      round: index + 1,
      evidence: items,
      screenshotHashes: [items[1]!.sha256, items[2]!.sha256],
      identifiedDefectIds: [`DEF-${index + 1}`],
      closedDefectIds: [`DEF-${index + 1}`],
      openDefectIds: [],
      humanEventsBetweenRounds: 0
    })),
    evidence,
    events: sourceEvents,
    externalEventCommitment: commitment,
    gate: { decision: "ESCALATE" },
    terminalCommitted: true,
    failureReasons: ["TEST_FIXTURE terminal"]
  };
  await writeJson(root, "completion-result.json", completion);

  const start = Date.UTC(2026, 6, 25, 10, 0, 0);
  const end = start + 63 * 60_000;
  const session = "test-fixture-session";
  const metadata = seal({
    schema_version: "evoforge.unattended-long-run.v1",
    run_id: RUN_ID,
    evidence_mode: "TEST_FIXTURE",
    requirement_hash: requirementHash,
    started_at: new Date(start).toISOString(),
    started_wall_clock_ms: start,
    required_duration_ms: 63 * 60_000,
    deadline_wall_clock_ms: end,
    heartbeat_interval_ms: 10_000,
    maximum_gap_ms: 4_000_000,
    initial_process_id: 100,
    initial_session_id: session
  });
  const longEvents: Json[] = [];
  const longAppend = (eventType: string, wall: number, payload: Json): Json => {
    const preimage: Json = {
      run_id: RUN_ID,
      seq: longEvents.length,
      event_type: eventType,
      created_at: new Date(wall).toISOString(),
      wall_clock_ms: wall,
      monotonic_ms: wall - start,
      process_id: 100,
      session_id: session,
      requirement_hash: requirementHash,
      payload,
      prev_event_hash: longEvents.at(-1)?.event_hash ?? null
    };
    const event = { ...preimage, event_hash: hashRecord(preimage) };
    longEvents.push(event);
    return event;
  };
  longAppend("START", start, { required_duration_ms: end - start, deadline_wall_clock_ms: end });
  const values = { alive: 1 };
  const heartbeat = longAppend("HEARTBEAT", start + 10_000, { iteration: 0, metric_values_hash: hashRecord(values) });
  longAppend("TERMINATION", end, { status: "COMPLETED" });
  const metrics = [{ seq: 0, event_seq: heartbeat.seq, event_hash: heartbeat.event_hash, kind: "HEARTBEAT", created_at: heartbeat.created_at, wall_clock_ms: heartbeat.wall_clock_ms, values }];
  const maximumGap = end - (start + 10_000);
  const checkpoint = seal({
    schema_version: "evoforge.unattended-long-run-checkpoint.v1",
    run_id: RUN_ID,
    evidence_mode: "TEST_FIXTURE",
    requirement_hash: requirementHash,
    started_wall_clock_ms: start,
    required_duration_ms: end - start,
    deadline_wall_clock_ms: end,
    event_count: longEvents.length,
    event_log_head_hash: longEvents.at(-1)!.event_hash,
    last_sequence: longEvents.length - 1,
    last_created_at: new Date(end).toISOString(),
    last_wall_clock_ms: end,
    total_cost: 0,
    status: "COMPLETED",
    process_id: 100,
    session_id: session,
    updated_at: new Date(end).toISOString()
  });
  const report = seal({
    schema_version: "evoforge.unattended-long-run-report.v1",
    run_id: RUN_ID,
    evidence_mode: "TEST_FIXTURE",
    requirement_hash: requirementHash,
    status: "COMPLETED",
    started_at: new Date(start).toISOString(),
    ended_at: new Date(end).toISOString(),
    duration_ms: end - start,
    required_duration_ms: end - start,
    maximum_observed_gap_ms: maximumGap,
    event_count: longEvents.length,
    event_log_head_hash: longEvents.at(-1)!.event_hash,
    metric_count: metrics.length,
    heartbeat_curve: [{ wall_clock_ms: start + 10_000, event_seq: 1 }],
    cost_curve: [],
    total_cost: 0,
    recovery_count: 0,
    computed_pass: true,
    raw_events_ref: "raw-events.jsonl",
    metrics_ref: "metrics.jsonl",
    checkpoint_ref: "checkpoint.json"
  });
  await writeJson(join(root, "long-run"), "metadata.json", metadata);
  await write(join(root, "long-run"), "raw-events.jsonl", `${longEvents.map((event) => JSON.stringify(event)).join("\n")}\n`);
  await write(join(root, "long-run"), "metrics.jsonl", `${metrics.map((metric) => JSON.stringify(metric)).join("\n")}\n`);
  await writeJson(join(root, "long-run"), "checkpoint.json", checkpoint);
  await writeJson(join(root, "long-run"), "report.json", report);
  return { root, completion, terminalRef };
}

test("test-only conversion writes a validated immutable TEST_FIXTURE bundle", async (context) => {
  const base = await mkdtemp(join(tmpdir(), "forgeproof-converter-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(base, { recursive: true, force: true })));
  const fixture = await makeSourceFixture(base);
  const output = join(base, "bundle");
  const result = await convertEvoRunToRecordedBundle({
    evoRunRoot: fixture.root,
    outputRoot: output,
    evoforgeRevision: REVISION,
    forgeproofRevision: REVISION,
    bppRevision: BPP,
    allowTestFixture: true
  });
  assert.equal(result.bundleKind, "TEST_FIXTURE");
  const bundleBytes = await readFile(join(output, RECORDED_BUNDLE_FILE));
  assert.equal(sha256Bytes(bundleBytes), result.bundleSha256);
  const bundle = parseRecordedBundle(JSON.parse(bundleBytes.toString("utf8")));
  assert.equal(bundle.latestRunId, RUN_ID);
  const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
  const validation = await validateManifest(manifest, join(output, "runs", RUN_ID), {
    expectedChainHead: bundle.runs[0]!.eventCommitment.headHash,
    expectedEventCount: bundle.runs[0]!.eventCommitment.eventCount
  });
  assert.deepEqual(validation, { valid: true, errors: [] });
  assert.equal(manifest.mode, "RECORDED_ACTUAL_RUN");
  assert.equal(manifest.longRun.unattendedMinutes, 63);
  assert.equal(manifest.rounds.length, 3);
  assert.ok(manifest.rounds.flatMap((round: Json) => round.repairs as unknown[]).length >= 2);
  const inputArtifacts = manifest.rounds.at(-1).artifacts.filter((artifact: Json) => String(artifact.artifactId).startsWith("source-input-") || artifact.artifactId === "recorded-input-projection");
  assert.deepEqual(inputArtifacts.map((artifact: Json) => artifact.artifactId).sort(), [
    "recorded-input-projection",
    "source-input-lock",
    "source-input-requirement-card",
    "source-input-style-reference"
  ]);
});

test("long committed card requires an exact explicit title and preserves the complete card as a hash-bound artifact", async (context) => {
  const base = await mkdtemp(join(tmpdir(), "forgeproof-converter-long-card-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(base, { recursive: true, force: true })));
  const title = "Music synesthesia";
  const requirement = `${title}\n${"Detailed reversible requirement. ".repeat(8)}`;
  const style = "Quiet evidence workbench";
  const fixture = await makeSourceFixture(base, { requirement, requirementTitle: title, style, commitStyle: false });
  await assert.rejects(
    convertEvoRunToRecordedBundle({ evoRunRoot: fixture.root, outputRoot: join(base, "missing-title"), evoforgeRevision: REVISION, forgeproofRevision: REVISION, styleReference: style, allowTestFixture: true }),
    (error: unknown) => error instanceof RecordedBundleConversionError && error.code === "EVO_REQUIREMENT_TITLE_REQUIRED"
  );
  await assert.rejects(
    convertEvoRunToRecordedBundle({ evoRunRoot: fixture.root, outputRoot: join(base, "invented-title"), evoforgeRevision: REVISION, forgeproofRevision: REVISION, requirementTitle: "Invented summary", styleReference: style, allowTestFixture: true }),
    (error: unknown) => error instanceof RecordedBundleConversionError && error.code === "EVO_REQUIREMENT_TITLE_INVALID"
  );
  const result = await convertEvoRunToRecordedBundle({ evoRunRoot: fixture.root, outputRoot: join(base, "bundle"), evoforgeRevision: REVISION, forgeproofRevision: REVISION, requirementTitle: title, styleReference: style, allowTestFixture: true });
  const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
  assert.equal(manifest.input.requirementCard, title);
  const sourceArtifact = manifest.rounds.at(-1).artifacts.find((artifact: Json) => artifact.artifactId === "source-input-requirement-card");
  assert.equal(sourceArtifact.sha256, sha256Bytes(await readFile(join(fixture.root, "inputs", "requirement-card.txt"))));
  assert.equal(await readFile(join(dirname(result.manifestPath), sourceArtifact.relativePath), "utf8"), `${requirement}\n`);
  const projectionArtifact = manifest.rounds.at(-1).artifacts.find((artifact: Json) => artifact.artifactId === "recorded-input-projection");
  const projection = JSON.parse(await readFile(join(dirname(result.manifestPath), projectionArtifact.relativePath), "utf8"));
  assert.equal(projection.requirementTitleSource, "EXPLICIT_MATCHED_SOURCE_LINE");
  assert.equal(projection.styleReference.source, "EXPLICIT_CONVERTER_INPUT");
});

test("a long frontend brief derives its short title from hash-bound facade metadata", async (context) => {
  const base = await mkdtemp(join(tmpdir(), "forgeproof-converter-facade-title-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(base, { recursive: true, force: true })));
  const title = "Music visualization blind demo";
  const requirement = "Build a deterministic reversible music drawing tool with explicit mappings and round-trip comparison. ".repeat(3).trim();
  const style = "Kandinsky, Concerning the Spiritual in Art";
  const fixture = await makeSourceFixture(base, { requirement, requirementTitle: title, style, commitStyle: false });
  const sourceSeed = { run_id: RUN_ID, title, brief: requirement, source_ref: null, workload: "music-visualization" };
  const sourceLock = hashRecord(sourceSeed);
  await writeJson(fixture.root, "run.json", {
    run_id: RUN_ID,
    title,
    brief: requirement,
    source: { ...sourceSeed, sha256: sourceLock, source_lock: sourceLock }
  });
  const result = await convertEvoRunToRecordedBundle({
    evoRunRoot: fixture.root,
    outputRoot: join(base, "bundle"),
    evoforgeRevision: REVISION,
    forgeproofRevision: REVISION,
    styleReference: style,
    allowTestFixture: true
  });
  const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
  assert.equal(manifest.input.requirementCard, title);
  const projectionArtifact = manifest.rounds.at(-1).artifacts.find((artifact: Json) => artifact.artifactId === "recorded-input-projection");
  const projection = JSON.parse(await readFile(join(dirname(result.manifestPath), projectionArtifact.relativePath), "utf8"));
  assert.equal(projection.requirementTitleSource, "FORGEPROOF_FACADE_SOURCE_LOCK");
});

test("missing style source fails closed without explicit converter input", async (context) => {
  const base = await mkdtemp(join(tmpdir(), "forgeproof-converter-style-source-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(base, { recursive: true, force: true })));
  const fixture = await makeSourceFixture(base, { commitStyle: false });
  await assert.rejects(
    convertEvoRunToRecordedBundle({ evoRunRoot: fixture.root, outputRoot: join(base, "bundle"), evoforgeRevision: REVISION, forgeproofRevision: REVISION, allowTestFixture: true }),
    (error: unknown) => error instanceof RecordedBundleConversionError && error.code === "EVO_STYLE_SOURCE_REQUIRED"
  );
});

test("production conversion rejects TEST_FIXTURE input before writing output", async (context) => {
  const base = await mkdtemp(join(tmpdir(), "forgeproof-converter-mode-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(base, { recursive: true, force: true })));
  const fixture = await makeSourceFixture(base);
  await assert.rejects(
    convertEvoRunToRecordedBundle({ evoRunRoot: fixture.root, outputRoot: join(base, "bundle"), evoforgeRevision: REVISION, forgeproofRevision: REVISION }),
    (error: unknown) => error instanceof RecordedBundleConversionError && error.code === "EVO_ACTUAL_REQUIRED"
  );
});

test("ACCEPT rejects a TerminalRecord that points at stale initial HTML", async (context) => {
  const base = await mkdtemp(join(tmpdir(), "forgeproof-converter-stale-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(base, { recursive: true, force: true })));
  const fixture = await makeSourceFixture(base);
  const completion = fixture.completion;
  completion.evidenceMode = "ACTUAL";
  completion.finalState = "ACCEPT";
  completion.failureReasons = [];
  const events = completion.events as Json[];
  events.at(-1)!.state = "ACCEPT";
  events.at(-1)!.event_hash = hashRecord(Object.fromEntries(Object.entries(events.at(-1)!).filter(([key]) => key !== "event_hash")));
  const commitment = { headHash: events.at(-1)!.event_hash, eventCount: events.length };
  completion.externalEventCommitment = commitment;
  completion.uniqueVisitedStates = [...new Set(events.map((event) => event.state))];
  await write(join(fixture.root, "completion"), "events.jsonl", `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
  await writeJson(join(fixture.root, "completion"), "events.commitment.json", commitment);
  const staleTerminal = {
    type: "ACCEPT",
    final_html_ref: "artifacts/initial-candidate.html",
    final_render_ref: "artifacts/round-3-render.json",
    final_verify_ref: "artifacts/round-3-verification.json"
  };
  const terminalBytes = await writeJson(join(fixture.root, "completion"), fixture.terminalRef, staleTerminal);
  const terminalEvidence = (completion.evidence as Json[]).find((item) => item.artifactType === "TerminalRecord")!;
  terminalEvidence.sha256 = sha256Bytes(terminalBytes);
  terminalEvidence.byteLength = terminalBytes.length;
  const terminalEvent = events.find((event) => event.artifact_type === "TerminalRecord")!;
  terminalEvent.artifact_hash = terminalEvidence.sha256;
  // Rebuild the source chain after changing both the terminal artifact and terminal state.
  let previous: string | null = null;
  for (const [index, event] of events.entries()) {
    event.seq = index;
    event.prev_event_hash = previous;
    event.event_hash = hashRecord(Object.fromEntries(Object.entries(event).filter(([key]) => key !== "event_hash")));
    previous = event.event_hash as string;
  }
  completion.externalEventCommitment = { headHash: previous, eventCount: events.length };
  await write(join(fixture.root, "completion"), "events.jsonl", `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
  await writeJson(join(fixture.root, "completion"), "events.commitment.json", completion.externalEventCommitment);
  await writeJson(fixture.root, "completion-result.json", completion);
  await assert.rejects(
    convertEvoRunToRecordedBundle({ evoRunRoot: fixture.root, outputRoot: join(base, "bundle"), evoforgeRevision: REVISION, forgeproofRevision: REVISION }),
    (error: unknown) => error instanceof RecordedBundleConversionError && error.code === "EVO_FINAL_CANDIDATE_MISMATCH"
  );
});
