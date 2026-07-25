import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  CONTROLLER_STATES,
  appendHashedEvent,
  canonicalJson,
  computeRequirementHash,
  sha256Bytes,
  type ControllerState,
  type EvoEvent,
  type RunArtifact,
  type RunManifest
} from "../../contracts/src/index.ts";
import { validateManifest } from "../../../services/proof-api/src/index.ts";
import {
  RECORDED_BUNDLE_FILE,
  RECORDED_BUNDLE_SCHEMA_VERSION,
  parseRecordedBundle,
  type RecordedActualRunBundle
} from "./recorded-bundle.ts";

const HEX40 = /^[a-f0-9]{40}$/u;
const HEX64 = /^[a-f0-9]{64}$/u;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const ZERO_HASH = "0".repeat(64);
const BPP_REVISION = "8e83fa9dda72b5a509b39457155eac45da4cebcb";

type JsonRecord = Record<string, unknown>;

interface SourceEvent {
  run_id: string;
  seq: number;
  event_type: string;
  state: ControllerState;
  artifact_type: string | null;
  artifact_ref: string | null;
  artifact_hash: string | null;
  prev_event_hash: string | null;
  event_hash: string;
  actor: string;
  created_at: string;
}

interface SourceEvidence {
  index: number;
  kind: "ARTIFACT" | "SCREENSHOT";
  artifactType: string | null;
  ref: string;
  sha256: string;
  byteLength: number;
  round: number | null;
  actor: string;
  mediaType: string;
  parentHashes: string[];
  bytes: Buffer;
}

interface VerifiedLongRun {
  startedAt: string;
  endedAt: string;
  durationMs: number;
  totalCost: number;
  currency: string;
  recoveryEvents: Array<{ createdAt: string; outcome: "RESUMED" }>;
  metricSeries: Array<{ timestamp: string; metric: string; value: number }>;
  files: Array<{ name: string; bytes: Buffer; kind: "LOG" | "METRIC" | "REPORT" }>;
}

export interface ConvertRecordedRunOptions {
  evoRunRoot: string;
  outputRoot: string;
  evoforgeRevision: string;
  forgeproofRevision: string;
  bppRevision?: string;
  requirementTitle?: string;
  styleReference?: string;
  allowTestFixture?: boolean;
}

export interface ConvertRecordedRunResult {
  bundleRoot: string;
  bundlePath: string;
  bundleSha256: string;
  manifestPath: string;
  manifestSha256: string;
  runId: string;
  mode: "RECORDED_ACTUAL_RUN";
  bundleKind: "RECORDED_ACTUAL_RUN" | "TEST_FIXTURE";
}

export class RecordedBundleConversionError extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "RecordedBundleConversionError";
  }
}

function fail(code: string, message: string): never {
  throw new RecordedBundleConversionError(code, message);
}

function record(value: unknown, name: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("EVO_SOURCE_INVALID", `${name} must be an object`);
  }
  return value as JsonRecord;
}

function stringValue(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) fail("EVO_SOURCE_INVALID", `${name} must be a non-empty string`);
  return value;
}

function integer(value: unknown, name: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) {
    fail("EVO_SOURCE_INVALID", `${name} must be an integer >= ${minimum}`);
  }
  return value as number;
}

function numberValue(value: unknown, name: string, minimum = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum) {
    fail("EVO_SOURCE_INVALID", `${name} must be a finite number >= ${minimum}`);
  }
  return value;
}

function array(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) fail("EVO_SOURCE_INVALID", `${name} must be an array`);
  return value;
}

function hash(value: unknown, name: string): string {
  const result = stringValue(value, name);
  if (!HEX64.test(result)) fail("EVO_SOURCE_INVALID", `${name} must be lowercase SHA-256`);
  return result;
}

function iso(value: unknown, name: string): string {
  const result = stringValue(value, name);
  if (!Number.isFinite(Date.parse(result))) fail("EVO_SOURCE_INVALID", `${name} must be an RFC3339 timestamp`);
  return result;
}

function equalJson(left: unknown, right: unknown): boolean {
  try {
    return canonicalJson(left) === canonicalJson(right);
  } catch {
    return false;
  }
}

function unicodeLength(value: string): number {
  return [...value].length;
}

function committedText(bytes: Buffer, name: string, maximum: number): string {
  const value = bytes.toString("utf8").trim();
  const length = unicodeLength(value);
  if (length < 1 || length > maximum) {
    fail("EVO_REQUIREMENT_INVALID", `${name} must contain 1..${maximum} Unicode code points without truncation`);
  }
  return value;
}

function isContained(root: string, target: string): boolean {
  const value = relative(root, target);
  return value === "" || (!value.startsWith("..") && !isAbsolute(value));
}

function portableRef(value: unknown, name: string): string {
  const ref = stringValue(value, name);
  if (ref.includes("\\") || ref.includes(":") || ref.includes("\0") || ref.startsWith("/") || /(^|\/)\.\.($|\/)/u.test(ref)) {
    fail("EVO_SOURCE_PATH_INVALID", `${name} is not a portable relative path`);
  }
  return ref;
}

async function regularBytes(root: string, ref: string, name: string): Promise<Buffer> {
  const rootReal = await realpath(root).catch(() => fail("EVO_SOURCE_MISSING", `${name} root does not exist`));
  const requested = resolve(rootReal, ref);
  if (!isContained(rootReal, requested)) fail("EVO_SOURCE_PATH_INVALID", `${name} escapes its root`);
  const info = await lstat(requested).catch(() => fail("EVO_SOURCE_MISSING", `${name} is missing`));
  if (!info.isFile() || info.isSymbolicLink()) fail("EVO_SOURCE_PATH_INVALID", `${name} must be a regular file`);
  const actual = await realpath(requested).catch(() => fail("EVO_SOURCE_MISSING", `${name} cannot be resolved`));
  if (!isContained(rootReal, actual)) fail("EVO_SOURCE_PATH_INVALID", `${name} resolves outside its root`);
  return readFile(actual);
}

async function containedAbsoluteBytes(root: string, absoluteRef: unknown, expected: string, name: string): Promise<Buffer> {
  const source = resolve(stringValue(absoluteRef, name));
  const expectedPath = resolve(root, expected);
  const rootReal = await realpath(root).catch(() => fail("EVO_SOURCE_MISSING", `${name} root is missing`));
  const sourceReal = await realpath(source).catch(() => fail("EVO_SOURCE_MISSING", `${name} is missing`));
  const expectedReal = await realpath(expectedPath).catch(() => fail("EVO_SOURCE_MISSING", `${name} canonical file is missing`));
  if (!isContained(rootReal, sourceReal) || sourceReal !== expectedReal) {
    fail("EVO_SOURCE_PATH_INVALID", `${name} does not identify ${expected}`);
  }
  const info = await lstat(sourceReal);
  if (!info.isFile() || info.isSymbolicLink()) fail("EVO_SOURCE_PATH_INVALID", `${name} must be a regular file`);
  return readFile(sourceReal);
}

async function jsonFile(root: string, ref: string, name: string): Promise<JsonRecord> {
  const bytes = await regularBytes(root, ref, name);
  try {
    return record(JSON.parse(bytes.toString("utf8")), name);
  } catch (error) {
    if (error instanceof RecordedBundleConversionError) throw error;
    fail("EVO_SOURCE_INVALID", `${name} is not valid JSON`);
  }
}

function parseJsonBytes(bytes: Buffer, name: string): JsonRecord {
  try {
    return record(JSON.parse(bytes.toString("utf8")), name);
  } catch (error) {
    if (error instanceof RecordedBundleConversionError) throw error;
    fail("EVO_SOURCE_INVALID", `${name} is not valid JSON`);
  }
}

function jsonLines(bytes: Buffer, name: string): JsonRecord[] {
  const text = bytes.toString("utf8");
  if (!text.endsWith("\n")) fail("EVO_SOURCE_INVALID", `${name} must end at a durable line boundary`);
  const lines = text.slice(0, -1).split(/\r?\n/u);
  if (lines.length === 1 && lines[0] === "") return [];
  return lines.map((line, index) => {
    try {
      return record(JSON.parse(line), `${name} line ${index + 1}`);
    } catch (error) {
      if (error instanceof RecordedBundleConversionError) throw error;
      fail("EVO_SOURCE_INVALID", `${name} line ${index + 1} is not valid JSON`);
    }
  });
}

function canonicalHash(value: JsonRecord, omitted?: string): string {
  const preimage = omitted === undefined
    ? value
    : Object.fromEntries(Object.entries(value).filter(([key]) => key !== omitted));
  return sha256Bytes(canonicalJson(preimage));
}

async function verifiedFacadeRequirementTitle(
  runRoot: string,
  runId: string,
  completeRequirementCard: string
): Promise<string | null> {
  const metadataPath = join(runRoot, "run.json");
  if (!await stat(metadataPath).then(() => true, () => false)) return null;
  const metadata = parseJsonBytes(
    await regularBytes(runRoot, "run.json", "ForgeProof facade run metadata"),
    "ForgeProof facade run metadata"
  );
  const source = record(metadata.source, "ForgeProof facade source");
  const title = stringValue(source.title, "ForgeProof facade source.title").trim();
  const brief = stringValue(source.brief, "ForgeProof facade source.brief").trim();
  const metadataBrief = stringValue(metadata.brief, "ForgeProof facade brief").trim();
  const sourceSeed: JsonRecord = {
    run_id: runId,
    title,
    brief,
    source_ref: null,
    workload: "music-visualization"
  };
  const expectedLock = canonicalHash(sourceSeed);
  if (
    metadata.run_id !== runId || metadata.title !== title || metadataBrief !== brief ||
    source.run_id !== runId || brief !== completeRequirementCard ||
    source.source_lock !== expectedLock || source.sha256 !== expectedLock ||
    unicodeLength(title) < 1 || unicodeLength(title) > 100
  ) {
    fail("EVO_REQUIREMENT_TITLE_INVALID", "ForgeProof facade title is not bound to the committed requirement card");
  }
  return title;
}

function verifySeal(value: JsonRecord, name: string): void {
  if (hash(value.sha256, `${name}.sha256`) !== canonicalHash(value, "sha256")) {
    fail("EVO_LONG_RUN_TAMPERED", `${name} seal does not recompute`);
  }
}

function parseSourceEvents(lines: JsonRecord[], runId: string): SourceEvent[] {
  let previous: string | null = null;
  let previousTime = Number.NEGATIVE_INFINITY;
  return lines.map((value, index) => {
    const expectedKeys = ["actor", "artifact_hash", "artifact_ref", "artifact_type", "created_at", "event_hash", "event_type", "prev_event_hash", "run_id", "seq", "state"];
    const keys = Object.keys(value).sort();
    if (keys.length !== expectedKeys.length || keys.some((key, keyIndex) => key !== expectedKeys[keyIndex])) {
      fail("EVO_EVENT_CHAIN_INVALID", `completion event ${index} has missing or unknown fields`);
    }
    const state = stringValue(value.state, `events[${index}].state`);
    if (!CONTROLLER_STATES.includes(state as ControllerState)) fail("EVO_EVENT_CHAIN_INVALID", `unknown state ${state}`);
    const event: SourceEvent = {
      run_id: stringValue(value.run_id, `events[${index}].run_id`),
      seq: integer(value.seq, `events[${index}].seq`),
      event_type: stringValue(value.event_type, `events[${index}].event_type`),
      state: state as ControllerState,
      artifact_type: value.artifact_type === null ? null : stringValue(value.artifact_type, `events[${index}].artifact_type`),
      artifact_ref: value.artifact_ref === null ? null : portableRef(value.artifact_ref, `events[${index}].artifact_ref`),
      artifact_hash: value.artifact_hash === null ? null : hash(value.artifact_hash, `events[${index}].artifact_hash`),
      prev_event_hash: value.prev_event_hash === null ? null : hash(value.prev_event_hash, `events[${index}].prev_event_hash`),
      event_hash: hash(value.event_hash, `events[${index}].event_hash`),
      actor: stringValue(value.actor, `events[${index}].actor`),
      created_at: iso(value.created_at, `events[${index}].created_at`)
    };
    const artifactValues = [event.artifact_type, event.artifact_ref, event.artifact_hash];
    const nulls = artifactValues.filter((item) => item === null).length;
    if ((nulls !== 0 && nulls !== 3) || (event.event_type === "ARTIFACT_COMMIT" && nulls !== 0)) {
      fail("EVO_EVENT_CHAIN_INVALID", `completion event ${index} has inconsistent artifact fields`);
    }
    if (event.run_id !== runId || event.seq !== index || event.prev_event_hash !== previous) {
      fail("EVO_EVENT_CHAIN_INVALID", `completion event ${index} identity, sequence, or link is invalid`);
    }
    const time = Date.parse(event.created_at);
    if (time < previousTime) fail("EVO_EVENT_CHAIN_INVALID", `completion event ${index} moves backwards in time`);
    const { event_hash: _stored, ...preimage } = event;
    if (sha256Bytes(canonicalJson(preimage)) !== event.event_hash) {
      fail("EVO_EVENT_CHAIN_INVALID", `completion event ${index} hash does not recompute`);
    }
    previous = event.event_hash;
    previousTime = time;
    return event;
  });
}

async function verifyLongRun(root: string, runId: string, evidenceMode: string, requirementHash: string): Promise<VerifiedLongRun> {
  const names = ["metadata.json", "raw-events.jsonl", "metrics.jsonl", "checkpoint.json", "report.json"] as const;
  const [metadataBytes, eventBytes, metricBytes, checkpointBytes, reportBytes] = await Promise.all(
    [
      regularBytes(root, names[0], `long-run/${names[0]}`),
      regularBytes(root, names[1], `long-run/${names[1]}`),
      regularBytes(root, names[2], `long-run/${names[2]}`),
      regularBytes(root, names[3], `long-run/${names[3]}`),
      regularBytes(root, names[4], `long-run/${names[4]}`)
    ]
  );
  const metadata = parseJsonBytes(metadataBytes, "long-run metadata");
  const checkpoint = parseJsonBytes(checkpointBytes, "long-run checkpoint");
  const report = parseJsonBytes(reportBytes, "long-run report");
  verifySeal(metadata, "long-run metadata");
  verifySeal(checkpoint, "long-run checkpoint");
  verifySeal(report, "long-run report");
  if (metadata.schema_version !== "evoforge.unattended-long-run.v1" ||
      checkpoint.schema_version !== "evoforge.unattended-long-run-checkpoint.v1" ||
      report.schema_version !== "evoforge.unattended-long-run-report.v1") {
    fail("EVO_LONG_RUN_INVALID", "long-run schema versions are not supported");
  }
  for (const [name, value] of [["metadata", metadata], ["checkpoint", checkpoint], ["report", report]] as const) {
    if (value.run_id !== runId || value.evidence_mode !== evidenceMode || value.requirement_hash !== requirementHash) {
      fail("EVO_LONG_RUN_INVALID", `long-run ${name} identity does not match the completion run`);
    }
  }
  const startedWall = integer(metadata.started_wall_clock_ms, "metadata.started_wall_clock_ms");
  const maximumGap = integer(metadata.maximum_gap_ms, "metadata.maximum_gap_ms", 1);
  const rawEvents = jsonLines(eventBytes, "long-run raw-events.jsonl");
  if (rawEvents.length === 0) fail("EVO_LONG_RUN_INVALID", "long-run event log is empty");
  let previousHash: string | null = null;
  let previousWall = startedWall;
  let maximumObservedGap = 0;
  let previousIdentity = `${integer(metadata.initial_process_id, "metadata.initial_process_id", 1)}:${stringValue(metadata.initial_session_id, "metadata.initial_session_id")}`;
  for (const [index, event] of rawEvents.entries()) {
    const wall = integer(event.wall_clock_ms, `long-run event ${index}.wall_clock_ms`);
    const eventHash = hash(event.event_hash, `long-run event ${index}.event_hash`);
    const eventType = stringValue(event.event_type, `long-run event ${index}.event_type`);
    const identity = `${integer(event.process_id, `long-run event ${index}.process_id`, 1)}:${stringValue(event.session_id, `long-run event ${index}.session_id`)}`;
    if (event.run_id !== runId || event.requirement_hash !== requirementHash || integer(event.seq, `long-run event ${index}.seq`) !== index ||
        event.prev_event_hash !== previousHash || iso(event.created_at, `long-run event ${index}.created_at`) !== new Date(wall).toISOString()) {
      fail("EVO_LONG_RUN_TAMPERED", `long-run event ${index} identity, sequence, time, or link is invalid`);
    }
    if (canonicalHash(event, "event_hash") !== eventHash) fail("EVO_LONG_RUN_TAMPERED", `long-run event ${index} hash does not recompute`);
    if (wall < previousWall || (identity !== previousIdentity && eventType !== "RECOVERY")) {
      fail("EVO_LONG_RUN_TAMPERED", `long-run event ${index} rolls back time or splices identity`);
    }
    if (index === 0 && eventType !== "START") fail("EVO_LONG_RUN_INVALID", "long-run must begin with START");
    maximumObservedGap = Math.max(maximumObservedGap, wall - previousWall);
    previousWall = wall;
    previousHash = eventHash;
    previousIdentity = identity;
  }
  const metrics = jsonLines(metricBytes, "long-run metrics.jsonl");
  let totalCost = 0;
  let currency = "N/A";
  const metricSeries: VerifiedLongRun["metricSeries"] = [];
  for (const [index, metric] of metrics.entries()) {
    const eventSeq = integer(metric.event_seq, `long-run metric ${index}.event_seq`);
    const event = rawEvents[eventSeq];
    const values = record(metric.values, `long-run metric ${index}.values`);
    if (integer(metric.seq, `long-run metric ${index}.seq`) !== index || event === undefined ||
        metric.event_hash !== event.event_hash || metric.created_at !== event.created_at || metric.wall_clock_ms !== event.wall_clock_ms || metric.kind !== event.event_type ||
        record(event.payload, `long-run event ${eventSeq}.payload`).metric_values_hash !== canonicalHash(values)) {
      fail("EVO_LONG_RUN_TAMPERED", `long-run metric ${index} provenance does not recompute`);
    }
    for (const [key, value] of Object.entries(values).sort(([left], [right]) => left.localeCompare(right))) {
      const numeric = numberValue(value, `long-run metric ${index}.${key}`);
      metricSeries.push({ timestamp: stringValue(metric.created_at, `long-run metric ${index}.created_at`), metric: `${String(metric.kind)}.${key}`, value: numeric });
    }
    if (metric.kind === "COST") {
      totalCost += numberValue(values.amount, `long-run metric ${index}.amount`);
      const observedCurrency = stringValue(record(event.payload, `long-run event ${eventSeq}.payload`).currency, `long-run event ${eventSeq}.currency`);
      if (currency !== "N/A" && currency !== observedCurrency) fail("EVO_LONG_RUN_INVALID", "long-run mixes cost currencies");
      currency = observedCurrency;
    }
  }
  const last = rawEvents.at(-1)!;
  const durationMs = integer(report.duration_ms, "report.duration_ms");
  const requiredMs = integer(report.required_duration_ms, "report.required_duration_ms", 1);
  if (last.event_type !== "TERMINATION" || record(last.payload, "long-run terminal payload").status !== "COMPLETED" || report.status !== "COMPLETED" || report.computed_pass !== true ||
      durationMs < requiredMs || (evidenceMode === "ACTUAL" && durationMs < 3_600_000) ||
      report.event_count !== rawEvents.length || report.event_log_head_hash !== last.event_hash || report.metric_count !== metrics.length ||
      durationMs !== (last.wall_clock_ms as number) - startedWall || report.maximum_observed_gap_ms !== maximumObservedGap || maximumObservedGap > maximumGap ||
      numberValue(report.total_cost, "report.total_cost") !== totalCost || checkpoint.event_count !== rawEvents.length || checkpoint.event_log_head_hash !== last.event_hash || checkpoint.status !== "COMPLETED") {
    fail("EVO_LONG_RUN_INVALID", "long-run report/checkpoint does not recompute from durable logs");
  }
  const startedAt = iso(metadata.started_at, "metadata.started_at");
  const endedAt = iso(report.ended_at, "report.ended_at");
  if (startedAt !== new Date(startedWall).toISOString() || endedAt !== last.created_at) {
    fail("EVO_LONG_RUN_INVALID", "long-run report boundaries do not match durable events");
  }
  const recoveryEvents = rawEvents.filter((event) => event.event_type === "RECOVERY").map((event) => ({
    createdAt: stringValue(event.created_at, "recovery.created_at"),
    outcome: "RESUMED" as const
  }));
  if (report.recovery_count !== recoveryEvents.length) fail("EVO_LONG_RUN_INVALID", "long-run recovery count does not recompute");
  return {
    startedAt,
    endedAt,
    durationMs,
    totalCost,
    currency,
    recoveryEvents,
    metricSeries,
    files: [
      { name: names[0], bytes: metadataBytes, kind: "REPORT" },
      { name: names[1], bytes: eventBytes, kind: "LOG" },
      { name: names[2], bytes: metricBytes, kind: "METRIC" },
      { name: names[3], bytes: checkpointBytes, kind: "REPORT" },
      { name: names[4], bytes: reportBytes, kind: "REPORT" }
    ]
  };
}

function sourceActor(value: string): EvoEvent["actor"] {
  if (value === "BUILDER") return "BUILDER";
  if (value === "RUNNER") return "RUNNER";
  if (value === "VERIFY") return "VERIFY";
  return "CONTROLLER";
}

function artifactProducer(value: string): RunArtifact["producer"] {
  if (value === "BUILDER") return "BUILDER";
  if (value === "RUNNER") return "RUNNER";
  if (value === "VERIFY") return "VERIFY";
  return "CONTROLLER";
}

function artifactKind(evidence: SourceEvidence): RunArtifact["kind"] {
  if (evidence.kind === "SCREENSHOT") return "SCREENSHOT";
  if (evidence.artifactType === "HtmlArtifact") return "CODE";
  if (evidence.artifactType === "VerificationReport") return "TRACE";
  if (evidence.artifactType === "RepairAttempt") return "REPORT";
  if (evidence.artifactType === "Checkpoint") return "REPORT";
  return "REPORT";
}

function category(findingId: string): "LAYOUT" | "ASSET_OFF_TOPIC" | "STYLE_CONFLICT" | "INTERACTION" | "RESPONSIVE" | "CONTENT" | "OTHER" {
  const id = findingId.toUpperCase();
  if (id.includes("MOBILE") || id.includes("RESPONSIVE")) return "RESPONSIVE";
  if (id.includes("LAYOUT")) return "LAYOUT";
  if (id.includes("ASSET") || id.includes("OFF-TOPIC") || id.includes("IMAGE")) return "ASSET_OFF_TOPIC";
  if (id.includes("STYLE") || id.includes("COLOR") || id.includes("TIMBRE")) return "STYLE_CONFLICT";
  if (["BRIDGE", "INTERACTION", "UPLOAD", "RECORDING", "PLAYBACK", "SPEED", "WIDTH", "CURVATURE", "POLYPHONY"].some((part) => id.includes(part))) return "INTERACTION";
  if (id.includes("CONTENT")) return "CONTENT";
  return "OTHER";
}

function severity(value: unknown): "MINOR" | "MAJOR" | "BLOCKER" {
  const input = stringValue(value, "finding severity").toUpperCase();
  if (input === "MINOR") return "MINOR";
  if (input === "MAJOR") return "MAJOR";
  if (input === "BLOCKER" || input === "CRITICAL") return "BLOCKER";
  fail("EVO_SOURCE_INVALID", `unknown finding severity ${input}`);
}

async function verifyFinalCandidate(runRoot: string, completionRoot: string, terminal: JsonRecord, finalRound: number): Promise<Buffer> {
  const finalHtmlRef = portableRef(terminal.final_html_ref, "TerminalRecord.final_html_ref");
  const finalHtml = await regularBytes(completionRoot, finalHtmlRef, "TerminalRecord final HTML");
  const finalHash = sha256Bytes(finalHtml);
  const checkpoint = await jsonFile(completionRoot, `artifacts/round-${finalRound}-checkpoint.json`, "final round checkpoint");
  const candidate = await containedAbsoluteBytes(runRoot, checkpoint.candidate_ref, `candidates/round-${finalRound}.html`, "final checkpoint candidate_ref");
  if (sha256Bytes(candidate) !== finalHash) fail("EVO_FINAL_CANDIDATE_MISMATCH", "TerminalRecord final_html_ref is not the final round candidate");
  const regressionReport = await containedAbsoluteBytes(runRoot, checkpoint.regression_report, `evaluations/round-${finalRound}/regression/verification-report.json`, "final regression report");
  const report = parseJsonBytes(regressionReport, "final regression report");
  const reportCandidate = record(report.candidate, "final regression report candidate");
  const evaluatedCandidate = await containedAbsoluteBytes(runRoot, reportCandidate.ref, `evaluations/round-${finalRound}/regression/candidate.html`, "final evaluator candidate");
  if (hash(reportCandidate.sha256, "final evaluator candidate hash") !== finalHash || sha256Bytes(evaluatedCandidate) !== finalHash) {
    fail("EVO_FINAL_CANDIDATE_MISMATCH", "final candidate does not match the round regression evaluator bytes/hash");
  }
  for (const [field, label] of [["final_render_ref", "render"], ["final_verify_ref", "verification"]] as const) {
    const summary = await jsonFile(completionRoot, portableRef(terminal[field], `TerminalRecord.${field}`), `final ${label} record`);
    const summaryCandidate = record(summary.candidate, `final ${label} candidate`);
    if (hash(summaryCandidate.sha256, `final ${label} candidate hash`) !== finalHash) {
      fail("EVO_FINAL_CANDIDATE_MISMATCH", `TerminalRecord ${field} does not commit the final candidate hash`);
    }
  }
  return finalHtml;
}

function revision(value: string, name: string): string {
  if (!HEX40.test(value)) fail("REVISION_INVALID", `${name} must be a lowercase 40-character Git SHA`);
  return value;
}

async function writeArtifact(root: string, relativePath: string, bytes: Buffer): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
}

function makeDiff(oldBytes: Buffer, newBytes: Buffer, oldHash: string, newHash: string): Buffer {
  let first = 0;
  const shared = Math.min(oldBytes.length, newBytes.length);
  while (first < shared && oldBytes[first] === newBytes[first]) first += 1;
  let oldTail = oldBytes.length - 1;
  let newTail = newBytes.length - 1;
  while (oldTail >= first && newTail >= first && oldBytes[oldTail] === newBytes[newTail]) {
    oldTail -= 1;
    newTail -= 1;
  }
  return Buffer.from(`${JSON.stringify({
    schemaVersion: "forgeproof.computed-byte-diff.v1",
    oldSha256: oldHash,
    newSha256: newHash,
    oldByteSize: oldBytes.length,
    newByteSize: newBytes.length,
    firstDifferenceOffset: first,
    oldChangedByteCount: Math.max(0, oldTail - first + 1),
    newChangedByteCount: Math.max(0, newTail - first + 1)
  }, null, 2)}\n`, "utf8");
}

export async function convertEvoRunToRecordedBundle(options: ConvertRecordedRunOptions): Promise<ConvertRecordedRunResult> {
  const runRoot = resolve(options.evoRunRoot);
  const outputRoot = resolve(options.outputRoot);
  const evoforgeRevision = revision(options.evoforgeRevision, "evoforgeRevision");
  const forgeproofRevision = revision(options.forgeproofRevision, "forgeproofRevision");
  const bppRevision = revision(options.bppRevision ?? BPP_REVISION, "bppRevision");
  if (bppRevision !== BPP_REVISION) fail("REVISION_INVALID", `bppRevision must remain pinned to ${BPP_REVISION}`);
  if (await stat(outputRoot).then(() => true, () => false)) fail("OUTPUT_EXISTS", "outputRoot already exists");
  const completionRoot = join(runRoot, "completion");
  const completionBytes = await regularBytes(runRoot, "completion-result.json", "completion-result.json");
  const completion = parseJsonBytes(completionBytes, "completion-result.json");
  const runId = stringValue(completion.runId, "completion.runId");
  if (!RUN_ID.test(runId)) fail("EVO_SOURCE_INVALID", "completion runId is not portable");
  const evidenceMode = stringValue(completion.evidenceMode, "completion.evidenceMode");
  if (evidenceMode !== "ACTUAL" && !(evidenceMode === "TEST_FIXTURE" && options.allowTestFixture === true)) {
    fail("EVO_ACTUAL_REQUIRED", "production conversion requires evidenceMode ACTUAL");
  }
  const finalState = stringValue(completion.finalState, "completion.finalState");
  if (finalState !== "ACCEPT" && finalState !== "ESCALATE") fail("EVO_SOURCE_INVALID", "completion finalState is not terminal");
  if (completion.terminalCommitted !== true) fail("EVO_TERMINAL_UNCOMMITTED", "completion terminal is not durably committed");
  const failureReasons = array(completion.failureReasons, "completion.failureReasons");
  if (finalState === "ACCEPT" && failureReasons.length !== 0) fail("EVO_GATE_INVALID", "ACCEPT completion contains failure reasons");

  const persistedEventBytes = await regularBytes(completionRoot, "events.jsonl", "completion events.jsonl");
  const persistedEventsRaw = jsonLines(persistedEventBytes, "completion events.jsonl");
  const sourceEvents = parseSourceEvents(persistedEventsRaw, runId);
  if (!equalJson(completion.events, persistedEventsRaw)) fail("EVO_EVENT_CHAIN_INVALID", "completion-result events differ from durable events.jsonl");
  const commitment = await jsonFile(completionRoot, "events.commitment.json", "completion event commitment");
  const resultCommitment = record(completion.externalEventCommitment, "completion externalEventCommitment");
  const actualHead = sourceEvents.at(-1)?.event_hash ?? null;
  if (commitment.eventCount !== sourceEvents.length || commitment.headHash !== actualHead || !equalJson(commitment, resultCommitment)) {
    fail("EVO_EVENT_CHAIN_INVALID", "completion event commitment does not recompute");
  }
  const uniqueStates = [...new Set(sourceEvents.map((event) => event.state))];
  if (!equalJson(completion.uniqueVisitedStates, uniqueStates) || uniqueStates.at(-1) !== finalState || sourceEvents.at(-1)?.state !== finalState) {
    fail("EVO_STATE_COVERAGE_INVALID", "completion state coverage or terminal state does not recompute");
  }
  const expectedSuccess = CONTROLLER_STATES.filter((state) => state !== "ESCALATE");
  if (finalState === "ACCEPT" && !equalJson(uniqueStates, expectedSuccess)) fail("EVO_STATE_COVERAGE_INVALID", "ACCEPT must visit the exact 11-state success path");

  const sourceRounds = array(completion.rounds, "completion.rounds").map((value, index) => record(value, `completion.rounds[${index}]`));
  const terminalEvent = [...sourceEvents].reverse().find((event) => event.artifact_type === "TerminalRecord");
  if (!terminalEvent?.artifact_ref) fail("EVO_TERMINAL_UNCOMMITTED", "TerminalRecord event is missing");
  const committedTerminal = await jsonFile(completionRoot, terminalEvent.artifact_ref, "TerminalRecord");
  if (committedTerminal.type !== finalState) fail("EVO_TERMINAL_UNCOMMITTED", "TerminalRecord type contradicts completion finalState");
  if (finalState === "ACCEPT") await verifyFinalCandidate(runRoot, completionRoot, committedTerminal, sourceRounds.length);

  const sourceLockBytes = await regularBytes(completionRoot, "artifacts/source-lock.json", "completion source lock");
  const sourceLock = parseJsonBytes(sourceLockBytes, "completion source lock");
  const requirementRecord = record(sourceLock.requirement_card, "source-lock requirement_card");
  const requirementBytes = await regularBytes(runRoot, "inputs/requirement-card.txt", "requirement-card.txt");
  if (sha256Bytes(requirementBytes) !== hash(requirementRecord.sha256, "requirement-card sha256") || requirementRecord.byte_length !== requirementBytes.length || requirementRecord.utf8 !== requirementBytes.toString("utf8")) {
    fail("EVO_REQUIREMENT_INVALID", "requirement card does not match source-lock bytes");
  }
  const completeRequirementCard = requirementBytes.toString("utf8").trim();
  if (unicodeLength(completeRequirementCard) < 1) fail("EVO_REQUIREMENT_INVALID", "complete requirement card is empty");
  const facadeRequirementTitle = await verifiedFacadeRequirementTitle(runRoot, runId, completeRequirementCard);
  const explicitRequirementTitle = options.requirementTitle?.trim();
  if (options.requirementTitle !== undefined && explicitRequirementTitle === "") {
    fail("EVO_REQUIREMENT_TITLE_INVALID", "explicit requirement title is empty");
  }
  const requirementCard = explicitRequirementTitle ?? (
    unicodeLength(completeRequirementCard) <= 100
      ? completeRequirementCard
      : facadeRequirementTitle ?? completeRequirementCard
  );
  if (unicodeLength(requirementCard) > 100) {
    fail(
      "EVO_REQUIREMENT_TITLE_REQUIRED",
      "complete requirement card exceeds 100 Unicode code points; pass --requirement-title with an exact non-empty source-card line"
    );
  }
  if (explicitRequirementTitle !== undefined) {
    const sourceLines = completeRequirementCard.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
    if (!sourceLines.includes(explicitRequirementTitle) && explicitRequirementTitle !== facadeRequirementTitle) {
      fail("EVO_REQUIREMENT_TITLE_INVALID", "explicit requirement title must exactly match a non-empty line in the committed requirement card");
    }
  }
  const requirementTitleSource = requirementCard === facadeRequirementTitle && !completeRequirementCard.split(/\r?\n/u).map((line) => line.trim()).includes(requirementCard)
    ? "FORGEPROOF_FACADE_SOURCE_LOCK"
    : explicitRequirementTitle === undefined
      ? "COMPLETE_CARD"
      : "EXPLICIT_MATCHED_SOURCE_LINE";
  const explicitStyleReference = options.styleReference?.trim();
  if (options.styleReference !== undefined && explicitStyleReference === "") {
    fail("EVO_STYLE_SOURCE_INVALID", "explicit style reference is empty");
  }
  let styleBytes: Buffer;
  let styleReferenceSource: "EVOFORGE_SOURCE_LOCK" | "EXPLICIT_CONVERTER_INPUT";
  if (sourceLock.style_reference === undefined) {
    if (explicitStyleReference === undefined) {
      fail("EVO_STYLE_SOURCE_REQUIRED", "source-lock has no style reference; pass --style-reference from a real named source or keep conversion fail-closed");
    }
    styleBytes = Buffer.from(`${explicitStyleReference}\n`, "utf8");
    styleReferenceSource = "EXPLICIT_CONVERTER_INPUT";
  } else {
    const styleRecord = record(sourceLock.style_reference, "source-lock style_reference");
    styleBytes = await regularBytes(runRoot, "inputs/style-reference.txt", "style-reference.txt");
    if (sha256Bytes(styleBytes) !== hash(styleRecord.sha256, "style-reference sha256") || styleRecord.byte_length !== styleBytes.length || styleRecord.utf8 !== styleBytes.toString("utf8")) {
      fail("EVO_STYLE_SOURCE_UNCOMMITTED", "style reference does not match source-lock bytes");
    }
    styleReferenceSource = "EVOFORGE_SOURCE_LOCK";
  }
  const committedStyleReference = committedText(styleBytes, "style reference", 200);
  if (explicitStyleReference !== undefined && styleReferenceSource === "EVOFORGE_SOURCE_LOCK" && explicitStyleReference !== committedStyleReference) {
    fail("EVO_STYLE_SOURCE_INVALID", "explicit style reference contradicts the EvoForge source-lock value");
  }
  const styleReference = explicitStyleReference ?? committedStyleReference;
  const requirementHash = computeRequirementHash({ requirementText: requirementCard, styleText: styleReference });
  const inputProjectionBytes = Buffer.from(`${JSON.stringify({
    schemaVersion: "forgeproof.recorded-input-projection.v1",
    completeRequirementCard: {
      relativePath: "artifacts/evoforge/source-inputs/requirement-card.txt",
      sha256: sha256Bytes(requirementBytes),
      byteLength: requirementBytes.length
    },
    manifestRequirementCard: requirementCard,
    requirementTitleSource,
    styleReference: {
      relativePath: "artifacts/evoforge/source-inputs/style-reference.txt",
      sha256: sha256Bytes(styleBytes),
      byteLength: styleBytes.length,
      source: styleReferenceSource
    },
    requirementHash
  }, null, 2)}\n`, "utf8");

  const evidenceInput = array(completion.evidence, "completion.evidence");
  const sourceEvidence: SourceEvidence[] = [];
  const refs = new Set<string>();
  for (const [index, raw] of evidenceInput.entries()) {
    const item = record(raw, `completion.evidence[${index}]`);
    const ref = portableRef(item.ref, `completion.evidence[${index}].ref`);
    if (refs.has(ref)) fail("EVO_EVIDENCE_INVALID", `duplicate evidence ref ${ref}`);
    refs.add(ref);
    const bytes = await regularBytes(completionRoot, ref, `completion evidence ${ref}`);
    const expectedHash = hash(item.sha256, `completion.evidence[${index}].sha256`);
    if (sha256Bytes(bytes) !== expectedHash || item.byteLength !== bytes.length || item.runId !== runId || item.evidenceMode !== evidenceMode) {
      fail("EVO_EVIDENCE_INVALID", `completion evidence ${ref} bytes or provenance do not match`);
    }
    const kind = item.kind;
    if (kind !== "ARTIFACT" && kind !== "SCREENSHOT") fail("EVO_EVIDENCE_INVALID", `unknown evidence kind at ${index}`);
    const round = item.round === null ? null : integer(item.round, `completion.evidence[${index}].round`, 1);
    const producer = record(item.producer, `completion.evidence[${index}].producer`);
    sourceEvidence.push({
      index,
      kind,
      artifactType: item.artifactType === null ? null : stringValue(item.artifactType, `completion.evidence[${index}].artifactType`),
      ref,
      sha256: expectedHash,
      byteLength: bytes.length,
      round,
      actor: stringValue(producer.actor, `completion.evidence[${index}].producer.actor`),
      mediaType: stringValue(item.mediaType, `completion.evidence[${index}].mediaType`),
      parentHashes: array(item.parentHashes, `completion.evidence[${index}].parentHashes`).map((value, parent) => hash(value, `parentHashes[${parent}]`)),
      bytes
    });
  }
  for (const event of sourceEvents.filter((item) => item.artifact_ref !== null)) {
    const evidence = sourceEvidence.find((item) => item.ref === event.artifact_ref);
    if (!evidence || evidence.sha256 !== event.artifact_hash || evidence.artifactType !== event.artifact_type) {
      fail("EVO_EVIDENCE_INVALID", `event ${event.seq} artifact does not match completion evidence`);
    }
  }

  if (sourceRounds.length < 3 || sourceRounds.some((round, index) => integer(round.round, `rounds[${index}].round`, 1) !== index + 1)) {
    fail("EVO_ROUNDS_INVALID", "completion requires at least three contiguous rounds");
  }
  for (const [index, round] of sourceRounds.entries()) {
    if (integer(round.humanEventsBetweenRounds, `rounds[${index}].humanEventsBetweenRounds`) !== 0) {
      fail("EVO_HUMAN_EVENT_UNREPRESENTABLE", "non-zero human events cannot be normalized without source event provenance");
    }
    const expectedScreens = sourceEvidence.filter((item) => item.round === index + 1 && item.kind === "SCREENSHOT").map((item) => item.sha256).sort();
    const declaredScreens = array(round.screenshotHashes, `rounds[${index}].screenshotHashes`).map((value, item) => hash(value, `rounds[${index}].screenshotHashes[${item}]`)).sort();
    if (!equalJson(expectedScreens, declaredScreens) || expectedScreens.length === 0) fail("EVO_ROUNDS_INVALID", `round ${index + 1} screenshot commitment does not recompute`);
  }
  const screenshotHashes = sourceRounds.flatMap((_, index) => sourceEvidence.filter((item) => item.round === index + 1 && item.kind === "SCREENSHOT").map((item) => item.sha256));
  if (new Set(screenshotHashes).size !== screenshotHashes.length) fail("EVO_ROUNDS_INVALID", "screenshot hash is reused across rounds");

  const terminalEvidence = sourceEvidence.find((item) => item.artifactType === "TerminalRecord");
  if (!terminalEvidence) fail("EVO_TERMINAL_UNCOMMITTED", "TerminalRecord evidence is missing");
  const terminal = parseJsonBytes(terminalEvidence.bytes, "TerminalRecord");
  if (terminal.type !== finalState) fail("EVO_TERMINAL_UNCOMMITTED", "TerminalRecord type contradicts completion finalState");
  if (!equalJson(terminal, committedTerminal)) fail("EVO_TERMINAL_UNCOMMITTED", "TerminalRecord evidence differs from the committed terminal bytes");

  const longRun = await verifyLongRun(join(runRoot, "long-run"), runId, evidenceMode, requirementHash);
  const budget = await jsonFile(completionRoot, "artifacts/budget-snapshot-final.json", "final budget snapshot");
  const used = record(budget.used, "budget.used");
  const ledger = array(budget.ledger_entries, "budget.ledger_entries");
  const sums = new Map<string, number>();
  for (const [index, raw] of ledger.entries()) {
    const entry = record(raw, `budget.ledger_entries[${index}]`);
    const dimension = stringValue(entry.dimension, `budget.ledger_entries[${index}].dimension`);
    sums.set(dimension, (sums.get(dimension) ?? 0) + numberValue(entry.amount, `budget.ledger_entries[${index}].amount`));
    if (hash(entry.sha256, `budget.ledger_entries[${index}].sha256`) !== canonicalHash(entry, "sha256")) fail("EVO_BUDGET_INVALID", `budget ledger entry ${index} hash does not recompute`);
  }
  for (const [dimension, value] of sums) {
    if (used[dimension] !== value) fail("EVO_BUDGET_INVALID", `budget used.${dimension} does not recompute`);
  }
  if (budget.ledger_head_hash !== (ledger.at(-1) as JsonRecord | undefined)?.sha256) fail("EVO_BUDGET_INVALID", "budget ledger head does not recompute");
  const completionSourceFiles = await Promise.all([
    Promise.resolve({ name: "completion-result.json", bytes: completionBytes, kind: "REPORT" as const }),
    Promise.resolve({ name: "events.jsonl", bytes: persistedEventBytes, kind: "LOG" as const }),
    regularBytes(completionRoot, "events.commitment.json", "completion events.commitment.json")
      .then((bytes) => ({ name: "events.commitment.json", bytes, kind: "REPORT" as const })),
    regularBytes(completionRoot, "run-metadata.json", "completion run-metadata.json")
      .then((bytes) => ({ name: "run-metadata.json", bytes, kind: "REPORT" as const }))
  ]);

  const staging = `${outputRoot}.tmp-${process.pid}-${Date.now()}`;
  const runOutput = join(staging, "runs", runId);
  await mkdir(runOutput, { recursive: true });
  try {
    const artifactsByRound = new Map<number, RunArtifact[]>();
    const pushArtifact = (artifact: RunArtifact): void => {
      artifactsByRound.set(artifact.round, [...(artifactsByRound.get(artifact.round) ?? []), artifact]);
    };
    const evidenceByRef = new Map(sourceEvidence.map((item) => [item.ref, item]));
    const artifactIdByRef = new Map<string, string>();
    let normalized: EvoEvent[] = [];
    const append = (event: Omit<EvoEvent, "seq" | "prevEventHash" | "eventHash">): string => {
      normalized = appendHashedEvent(normalized, event);
      return event.eventId;
    };
    append({ eventId: "normalized-long-run-start", runId, state: "PREFLIGHT", eventType: "LONG_RUN_START", actor: "CONTROLLER", round: 0, artifactHash: ZERO_HASH, references: [], createdAt: longRun.startedAt });

    let currentRound = 0;
    let priorState: ControllerState | undefined;
    for (const sourceEvent of sourceEvents) {
      if (sourceEvent.state === "BUILD" && currentRound === 0) currentRound = 1;
      if (sourceEvent.state === "RENDER" && priorState === "CHECKPOINT") currentRound += 1;
      const eventRound = currentRound;
      const evidence = sourceEvent.artifact_ref === null ? undefined : evidenceByRef.get(sourceEvent.artifact_ref);
      const artifactId = evidence === undefined ? undefined : `evo-evidence-${evidence.index}`;
      const eventId = `evo-event-${sourceEvent.seq}`;
      if (evidence !== undefined) artifactIdByRef.set(evidence.ref, artifactId!);
      append({
        eventId,
        runId,
        state: sourceEvent.state,
        eventType: `EVO_${sourceEvent.event_type}`,
        actor: sourceActor(sourceEvent.actor),
        round: eventRound,
        artifactHash: sourceEvent.artifact_hash ?? ZERO_HASH,
        ...(artifactId === undefined ? {} : { artifactId }),
        references: [],
        createdAt: sourceEvent.created_at
      });
      if (evidence !== undefined && eventRound > 0) {
        const target = `artifacts/evoforge/completion/${evidence.ref}`;
        await writeArtifact(runOutput, target, evidence.bytes);
        pushArtifact({ artifactId: artifactId!, kind: artifactKind(evidence), relativePath: target, mediaType: evidence.mediaType, byteSize: evidence.byteLength, sha256: evidence.sha256, createdAt: sourceEvent.created_at, producer: artifactProducer(evidence.actor), round: eventRound, sourceEventId: eventId });
      }
      if (evidence?.artifactType === "RenderArtifact" && evidence.round !== null) {
        const screenshots = sourceEvidence.filter((item) => item.round === evidence.round && item.kind === "SCREENSHOT");
        for (const screenshot of screenshots) {
          const screenshotEventId = `evo-evidence-event-${screenshot.index}`;
          const screenshotArtifactId = `evo-evidence-${screenshot.index}`;
          const target = `artifacts/evoforge/completion/${screenshot.ref}`;
          await writeArtifact(runOutput, target, screenshot.bytes);
          append({ eventId: screenshotEventId, runId, state: "RENDER", eventType: "EVO_SCREENSHOT_COMMIT", actor: "RUNNER", round: evidence.round, artifactHash: screenshot.sha256, artifactId: screenshotArtifactId, references: [eventId], createdAt: sourceEvent.created_at });
          pushArtifact({ artifactId: screenshotArtifactId, kind: "SCREENSHOT", relativePath: target, mediaType: screenshot.mediaType, byteSize: screenshot.byteLength, sha256: screenshot.sha256, createdAt: sourceEvent.created_at, producer: "RUNNER", round: evidence.round, sourceEventId: screenshotEventId });
          artifactIdByRef.set(screenshot.ref, screenshotArtifactId);
        }
        if (evidence.round >= 2) {
          const previousCheckpoint = await jsonFile(completionRoot, `artifacts/round-${evidence.round - 1}-checkpoint.json`, `round ${evidence.round - 1} checkpoint`);
          const candidateBytes = await containedAbsoluteBytes(runRoot, previousCheckpoint.candidate_ref, `candidates/round-${evidence.round - 1}.html`, `round ${evidence.round} candidate`);
          const candidateHash = sha256Bytes(candidateBytes);
          const renderSummary = parseJsonBytes(evidence.bytes, `round ${evidence.round} render summary`);
          if (hash(record(renderSummary.candidate, "render candidate").sha256, "render candidate sha256") !== candidateHash) fail("EVO_REPAIR_INVALID", `round ${evidence.round} render does not consume the preceding repaired candidate`);
          const codeEventId = `normalized-code-round-${evidence.round}`;
          const codeArtifactId = `candidate-code-round-${evidence.round}`;
          const target = `artifacts/evoforge/candidates/round-${evidence.round - 1}.html`;
          await writeArtifact(runOutput, target, candidateBytes);
          append({ eventId: codeEventId, runId, state: "RENDER", eventType: "NORMALIZED_REPAIRED_CODE", actor: "PROJECTOR", round: evidence.round, artifactHash: candidateHash, artifactId: codeArtifactId, references: [], createdAt: sourceEvent.created_at });
          pushArtifact({ artifactId: codeArtifactId, kind: "CODE", relativePath: target, mediaType: "text/html", byteSize: candidateBytes.length, sha256: candidateHash, createdAt: sourceEvent.created_at, producer: "PROJECTOR", round: evidence.round, sourceEventId: codeEventId });
        }
      }
      if (evidence?.artifactType === "RepairAttempt" && evidence.round !== null) {
        const attempt = parseJsonBytes(evidence.bytes, `round ${evidence.round} RepairAttempt`);
        const beforeHash = hash(attempt.before_sha256, "RepairAttempt.before_sha256");
        const afterHash = hash(attempt.after_sha256, "RepairAttempt.after_sha256");
        const before = evidence.round === 1
          ? sourceEvidence.find((item) => item.artifactType === "HtmlArtifact")?.bytes
          : await containedAbsoluteBytes(runRoot, (await jsonFile(completionRoot, `artifacts/round-${evidence.round - 1}-checkpoint.json`, "previous checkpoint")).candidate_ref, `candidates/round-${evidence.round - 1}.html`, "repair before candidate");
        const after = await containedAbsoluteBytes(runRoot, (await jsonFile(completionRoot, `artifacts/round-${evidence.round}-checkpoint.json`, "repair checkpoint")).candidate_ref, `candidates/round-${evidence.round}.html`, "repair after candidate");
        if (!before || sha256Bytes(before) !== beforeHash || sha256Bytes(after) !== afterHash || beforeHash === afterHash) fail("EVO_REPAIR_INVALID", `round ${evidence.round} repair hashes do not match candidate bytes`);
        const diff = makeDiff(before, after, beforeHash, afterHash);
        const diffEventId = `normalized-diff-round-${evidence.round}`;
        const diffArtifactId = `computed-diff-round-${evidence.round}`;
        const target = `artifacts/forgeproof/round-${evidence.round}-computed-byte-diff.json`;
        await writeArtifact(runOutput, target, diff);
        append({ eventId: diffEventId, runId, state: "REPAIR", eventType: "NORMALIZED_BYTE_DIFF", actor: "PROJECTOR", round: evidence.round, artifactHash: sha256Bytes(diff), artifactId: diffArtifactId, references: [eventId], createdAt: sourceEvent.created_at });
        pushArtifact({ artifactId: diffArtifactId, kind: "DIFF", relativePath: target, mediaType: "application/json", byteSize: diff.length, sha256: sha256Bytes(diff), createdAt: sourceEvent.created_at, producer: "PROJECTOR", round: evidence.round, sourceEventId: diffEventId });
      }
      priorState = sourceEvent.state;
    }

    const finalRound = sourceRounds.length;
    const finalEventTime = sourceEvents.at(-1)!.created_at;
    for (const item of longRun.files) {
      const id = `long-run-${item.name.replace(/[^A-Za-z0-9]+/gu, "-")}`;
      const eventId = `${id}-event`;
      const target = `artifacts/evoforge/long-run/${item.name}`;
      await writeArtifact(runOutput, target, item.bytes);
      append({ eventId, runId, state: finalState as "ACCEPT" | "ESCALATE", eventType: "LONG_RUN_EVIDENCE_COMMIT", actor: "PROJECTOR", round: finalRound, artifactHash: sha256Bytes(item.bytes), artifactId: id, references: [], createdAt: longRun.endedAt });
      pushArtifact({ artifactId: id, kind: item.kind, relativePath: target, mediaType: item.name.endsWith(".jsonl") ? "application/x-ndjson" : "application/json", byteSize: item.bytes.length, sha256: sha256Bytes(item.bytes), createdAt: longRun.endedAt, producer: "PROJECTOR", round: finalRound, sourceEventId: eventId });
    }
    for (const item of completionSourceFiles) {
      const id = `completion-source-${item.name.replace(/[^A-Za-z0-9]+/gu, "-")}`;
      const eventId = `${id}-event`;
      const target = `artifacts/evoforge/completion-source/${item.name}`;
      await writeArtifact(runOutput, target, item.bytes);
      append({ eventId, runId, state: finalState as "ACCEPT" | "ESCALATE", eventType: "COMPLETION_SOURCE_COMMIT", actor: "PROJECTOR", round: finalRound, artifactHash: sha256Bytes(item.bytes), artifactId: id, references: [], createdAt: longRun.endedAt });
      pushArtifact({ artifactId: id, kind: item.kind, relativePath: target, mediaType: item.name.endsWith(".jsonl") ? "application/x-ndjson" : "application/json", byteSize: item.bytes.length, sha256: sha256Bytes(item.bytes), createdAt: longRun.endedAt, producer: "PROJECTOR", round: finalRound, sourceEventId: eventId });
    }
    const inputSourceFiles = [
      { id: "source-input-requirement-card", name: "requirement-card.txt", bytes: requirementBytes, mediaType: "text/plain; charset=utf-8", references: [] as string[] },
      { id: "source-input-style-reference", name: "style-reference.txt", bytes: styleBytes, mediaType: "text/plain; charset=utf-8", references: [] as string[] },
      { id: "source-input-lock", name: "source-lock.json", bytes: sourceLockBytes, mediaType: "application/json", references: [] as string[] },
      {
        id: "recorded-input-projection",
        name: "recorded-input-projection.json",
        bytes: inputProjectionBytes,
        mediaType: "application/json",
        references: ["source-input-requirement-card", "source-input-style-reference", "source-input-lock"]
      }
    ];
    for (const item of inputSourceFiles) {
      const eventId = `${item.id}-event`;
      const target = item.id === "recorded-input-projection"
        ? "artifacts/forgeproof/recorded-input-projection.json"
        : `artifacts/evoforge/source-inputs/${item.name}`;
      await writeArtifact(runOutput, target, item.bytes);
      append({ eventId, runId, state: finalState as "ACCEPT" | "ESCALATE", eventType: "SOURCE_INPUT_COMMIT", actor: "PROJECTOR", round: finalRound, artifactHash: sha256Bytes(item.bytes), artifactId: item.id, references: item.references, createdAt: longRun.endedAt });
      pushArtifact({ artifactId: item.id, kind: "REPORT", relativePath: target, mediaType: item.mediaType, byteSize: item.bytes.length, sha256: sha256Bytes(item.bytes), createdAt: longRun.endedAt, producer: "PROJECTOR", round: finalRound, sourceEventId: eventId });
    }
    append({ eventId: "normalized-long-run-termination", runId, state: finalState as "ACCEPT" | "ESCALATE", eventType: "LONG_RUN_TERMINATION", actor: "CONTROLLER", round: finalRound, artifactHash: ZERO_HASH, references: [], createdAt: longRun.endedAt });

    const checkpoints = sourceRounds.map((_, index) => {
      const sourceEvent = sourceEvents.find((event) => event.artifact_ref === `artifacts/round-${index + 1}-checkpoint.json`);
      if (!sourceEvent) fail("EVO_ROUNDS_INVALID", `round ${index + 1} checkpoint event is missing`);
      return { checkpointId: `checkpoint-round-${index + 1}`, createdAt: sourceEvent.created_at, requirementHash };
    });

    const rounds: RunManifest["rounds"] = [];
    for (let roundNumber = 1; roundNumber <= finalRound; roundNumber += 1) {
      const roundEvidence = sourceEvidence.filter((item) => item.round === roundNumber);
      const verification = roundEvidence.find((item) => item.artifactType === "VerificationReport");
      const patch = roundEvidence.find((item) => item.artifactType === "PatchPlan");
      const repairAttempt = roundEvidence.find((item) => item.artifactType === "RepairAttempt");
      if (!verification || !patch || !repairAttempt) fail("EVO_ROUNDS_INVALID", `round ${roundNumber} lacks verification/patch/repair evidence`);
      const verificationJson = parseJsonBytes(verification.bytes, `round ${roundNumber} verification`);
      const failedFindings = array(verificationJson.findings, `round ${roundNumber} findings`).map((value, index) => record(value, `round ${roundNumber} finding ${index}`)).filter((finding) => finding.passed === false);
      const screenshots = roundEvidence.filter((item) => item.kind === "SCREENSHOT").map((item) => `evo-evidence-${item.index}`);
      const findings = failedFindings.map((finding) => {
        const id = stringValue(finding.finding_id, "finding_id");
        return { findingId: `round-${roundNumber}-${id}`, category: category(id), severity: severity(finding.severity), evidenceRefs: screenshots, createdAt: iso(verificationJson.completed_at, "verification.completed_at") };
      });
      const patchJson = parseJsonBytes(patch.bytes, `round ${roundNumber} patch plan`);
      const targetFinding = record(patchJson.finding, "patch plan finding");
      const targetId = `round-${roundNumber}-${stringValue(targetFinding.finding_id, "patch finding id")}`;
      if (!findings.some((finding) => finding.findingId === targetId)) fail("EVO_REPAIR_INVALID", `round ${roundNumber} patch does not target a failed finding`);
      const attempt = parseJsonBytes(repairAttempt.bytes, `round ${roundNumber} repair attempt`);
      const repairTime = iso(record(attempt.provider_call, "repair provider_call").ended_at, "repair provider ended_at");
      const repairId = `repair-round-${roundNumber}`;
      const repairs: RunManifest["rounds"][number]["repairs"] = [];
      if (roundNumber < finalRound) {
        repairs.push({ repairId, findingIds: [targetId], decision: "PATCH_CODE", oldArtifactHashes: [hash(attempt.before_sha256, "repair before hash")], newArtifactHashes: [hash(attempt.after_sha256, "repair after hash")], rerenderEventId: `normalized-code-round-${roundNumber + 1}`, createdAt: repairTime });
      }
      const regressions: RunManifest["rounds"][number]["regressions"] = [];
      if (roundNumber >= 2) {
        const previousAttemptEvidence = sourceEvidence.find((item) => item.round === roundNumber - 1 && item.artifactType === "RepairAttempt")!;
        const previousAttempt = parseJsonBytes(previousAttemptEvidence.bytes, "previous repair attempt");
        regressions.push({ regressionId: `regression-round-${roundNumber}`, repairId: `repair-round-${roundNumber - 1}`, subjectHashes: [hash(previousAttempt.after_sha256, "previous repair after hash")], verdict: "PASS", evidenceRefs: [artifactIdByRef.get(verification.ref)!, ...screenshots], createdAt: iso(verificationJson.completed_at, "verification completed_at") });
      }
      const roundEvents = normalized.filter((event) => event.round === roundNumber && Date.parse(event.createdAt) <= Date.parse(finalEventTime));
      const startedAt = roundEvents[0]?.createdAt ?? fail("EVO_ROUNDS_INVALID", `round ${roundNumber} has no normalized events`);
      const endedAt = roundNumber === finalRound ? longRun.endedAt : checkpoints[roundNumber - 1]!.createdAt;
      rounds.push({ round: roundNumber, startedAt, endedAt, artifacts: artifactsByRound.get(roundNumber) ?? [], findings, repairs, regressions, metrics: { failed_findings: failedFindings.length, screenshot_count: screenshots.length } });
    }

    const recoveryEvents = longRun.recoveryEvents.map((recovery, index) => {
      const checkpoint = [...checkpoints].reverse().find((item) => Date.parse(item.createdAt) <= Date.parse(recovery.createdAt));
      if (!checkpoint) fail("EVO_LONG_RUN_INVALID", `recovery ${index} predates all completion checkpoints`);
      return { eventId: `long-run-recovery-${index + 1}`, createdAt: recovery.createdAt, checkpointId: checkpoint.checkpointId, outcome: recovery.outcome };
    });
    const manifest: RunManifest = {
      schemaVersion: "forgeproof.run-manifest.v1",
      runId,
      mode: "RECORDED_ACTUAL_RUN",
      input: { requirementCard, styleReference, requirementHash },
      source: { evoforgeRevision, forgeproofRevision, bppRevision },
      timing: { startedAt: longRun.startedAt, endedAt: longRun.endedAt },
      status: finalState as "ACCEPT" | "ESCALATE",
      stateCoverage: { implemented: [...CONTROLLER_STATES], visited: uniqueStates, terminal: finalState as "ACCEPT" | "ESCALATE" },
      rounds,
      longRun: {
        startedAt: longRun.startedAt,
        endedAt: longRun.endedAt,
        unattendedMinutes: longRun.durationMs / 60_000,
        humanEventsBetweenRounds: 0,
        checkpoints,
        recoveryEvents,
        cost: {
          inputTokens: integer(used.input_tokens ?? 0, "budget.used.input_tokens"),
          outputTokens: integer(used.output_tokens ?? 0, "budget.used.output_tokens"),
          imageCalls: integer(used.image_calls ?? 0, "budget.used.image_calls"),
          amount: longRun.totalCost,
          currency: longRun.currency
        },
        metricSeries: longRun.metricSeries
      },
      events: normalized,
      eventChain: { algorithm: "SHA-256", eventCount: normalized.length, headHash: normalized.at(-1)!.eventHash }
    };
    const validation = await validateManifest(manifest, runOutput, { expectedChainHead: manifest.eventChain.headHash, expectedEventCount: manifest.eventChain.eventCount });
    if (!validation.valid) fail("MANIFEST_VALIDATION_FAILED", validation.errors.map((error) => `${error.code}:${error.path ?? "/"}`).join(", "));
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const manifestPath = join(runOutput, "run-manifest.v1.json");
    await writeFile(manifestPath, manifestBytes);
    const manifestSha256 = sha256Bytes(manifestBytes);
    const bundle: RecordedActualRunBundle = {
      schemaVersion: RECORDED_BUNDLE_SCHEMA_VERSION,
      bundleKind: evidenceMode === "ACTUAL" ? "RECORDED_ACTUAL_RUN" : "TEST_FIXTURE",
      latestRunId: runId,
      runs: [{ runId, runPath: `runs/${runId}`, manifestPath: `runs/${runId}/run-manifest.v1.json`, manifestSha256, eventCommitment: { algorithm: "SHA-256", eventCount: manifest.events.length, headHash: manifest.eventChain.headHash } }]
    };
    parseRecordedBundle(bundle);
    const bundleBytes = Buffer.from(`${JSON.stringify(bundle, null, 2)}\n`, "utf8");
    await writeFile(join(staging, RECORDED_BUNDLE_FILE), bundleBytes);
    await rename(staging, outputRoot);
    return {
      bundleRoot: outputRoot,
      bundlePath: join(outputRoot, RECORDED_BUNDLE_FILE),
      bundleSha256: sha256Bytes(bundleBytes),
      manifestPath: join(outputRoot, "runs", runId, "run-manifest.v1.json"),
      manifestSha256,
      runId,
      mode: "RECORDED_ACTUAL_RUN",
      bundleKind: bundle.bundleKind
    };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
