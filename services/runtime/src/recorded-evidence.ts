import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath, readdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { canonicalJson, sha256Bytes } from "../../../packages/contracts/src/index.ts";
import type {
  GatewayRecordedEvidenceSource,
  RecordedEvidenceQuery
} from "../../gateway/src/index.ts";

const HEX_64 = /^[a-f0-9]{64}$/u;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const MAX_LOG_BYTES = 64 * 1024 * 1024;
const TERMINAL_RECORD = /^\d+-checkpoint-\d+-\d+-TerminalRecord\.json$/u;
const SECRET_KEY = /(authorization|api[-_]?key|password|secret|token)/iu;

interface ValidationSnapshot {
  runId: string;
  report: Record<string, unknown>;
  checkpoint: Record<string, unknown>;
  metadata: Record<string, unknown>;
  eventCount: number;
  metricCount: number;
  recoveryCount: number;
  converter: { status: "REJECTED"; code: "EVO_FINAL_CANDIDATE_MISMATCH"; message: string };
  latestAttemptRoot: string;
}

export class RecordedEvidenceFailure extends Error {
  readonly code = "RECORDED_EVIDENCE_INVALID";
}

function fail(message: string): never {
  throw new RecordedEvidenceFailure(message);
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function string(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "") fail(`${name} must be a non-empty string`);
  return value;
}

function number(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(`${name} must be finite`);
  return value;
}

function integer(value: unknown, name: string): number {
  const result = number(value, name);
  if (!Number.isSafeInteger(result) || result < 0) fail(`${name} must be a non-negative safe integer`);
  return result;
}

function digest(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function withoutHash(value: Record<string, unknown>): Record<string, unknown> {
  const { sha256: _sha256, ...rest } = value;
  return rest;
}

function verifySelfHash(value: Record<string, unknown>, name: string): void {
  const expected = string(value.sha256, `${name}.sha256`);
  if (!HEX_64.test(expected) || sha256Bytes(canonicalJson(withoutHash(value))) !== expected) {
    fail(`${name} hash does not match its canonical bytes`);
  }
}

function redactText(value: string): string {
  return value
    .replace(/(bearer\s+)[A-Za-z0-9._~+\/-]+/giu, "$1[REDACTED]")
    .replace(/((?:api[-_]?key|password|secret|token)\s*[=:]\s*)[^\s,;"']+/giu, "$1[REDACTED]")
    .replace(/("(?:authorization|api[-_]?key|password|secret|token)"\s*:\s*")[^"]*(")/giu, "$1[REDACTED]$2");
}

function sanitize(value: unknown, key = ""): unknown {
  if (SECRET_KEY.test(key)) return "[REDACTED]";
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((item) => sanitize(item));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [childKey, sanitize(child, childKey)]));
  }
  return value;
}

function page(items: unknown[], total: number, query: RecordedEvidenceQuery): Record<string, unknown> {
  const offset = query.tail === undefined ? query.offset ?? 0 : Math.max(0, total - query.tail);
  return {
    classification: "RECORDED_ACTUAL_RUN",
    items: items.map((item) => sanitize(item)),
    page: {
      offset,
      limit: query.tail ?? query.limit,
      total,
      nextOffset: offset + items.length < total ? offset + items.length : null
    }
  };
}

export class RecordedRunEvidenceReader implements GatewayRecordedEvidenceSource {
  readonly #root: string;
  readonly #validated: Promise<ValidationSnapshot>;

  private constructor(root: string) {
    this.#root = root;
    this.#validated = this.#validate();
  }

  static async open(root: string): Promise<RecordedRunEvidenceReader> {
    if (typeof root !== "string" || root.trim() === "") throw new TypeError("recorded run root is required");
    const canonicalRoot = await realpath(resolve(root));
    const info = await lstat(canonicalRoot);
    if (!info.isDirectory()) throw new TypeError("recorded run root must be a directory");
    const reader = new RecordedRunEvidenceReader(canonicalRoot);
    await reader.#validated;
    return reader;
  }

  async #file(relativePath: string, maxBytes = MAX_JSON_BYTES, allowEmpty = false): Promise<string> {
    if (isAbsolute(relativePath) || relativePath.split(/[\\/]/u).includes("..")) fail("evidence path escaped the root");
    const candidate = resolve(this.#root, relativePath);
    const rel = relative(this.#root, candidate);
    if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) fail("evidence path escaped the root");
    const canonical = await realpath(candidate).catch(() => fail(`required evidence file is missing: ${relativePath}`));
    const canonicalRel = relative(this.#root, canonical);
    if (canonicalRel.startsWith(`..${sep}`) || canonicalRel === ".." || isAbsolute(canonicalRel)) fail("evidence path escaped the root");
    const info = await lstat(candidate);
    if (!info.isFile() || info.isSymbolicLink() || (!allowEmpty && info.size < 1) || info.size > maxBytes) {
      fail(`evidence file is invalid: ${relativePath}`);
    }
    return canonical;
  }

  async #json(relativePath: string): Promise<Record<string, unknown>> {
    const path = await this.#file(relativePath);
    try {
      return object(JSON.parse(await readFile(path, "utf8")), relativePath);
    } catch (error) {
      if (error instanceof RecordedEvidenceFailure) throw error;
      return fail(`evidence JSON is invalid: ${relativePath}`);
    }
  }

  async #jsonLines(relativePath: string): Promise<Record<string, unknown>[]> {
    const path = await this.#file(relativePath, MAX_LOG_BYTES);
    const records: Record<string, unknown>[] = [];
    const input = createReadStream(path, { encoding: "utf8" });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (line.trim() === "") continue;
        records.push(object(JSON.parse(line), `${relativePath} line ${records.length + 1}`));
      }
    } catch {
      input.destroy();
      fail(`evidence JSONL is invalid: ${relativePath}`);
    }
    if (records.length === 0) fail(`evidence JSONL is empty: ${relativePath}`);
    return records;
  }

  async #validate(): Promise<ValidationSnapshot> {
    const [report, checkpoint, metadata, latestLaunch, events, metrics] = await Promise.all([
      this.#json("long-run/report.json"),
      this.#json("long-run/checkpoint.json"),
      this.#json("long-run/metadata.json"),
      this.#json("latest-launch.json"),
      this.#jsonLines("long-run/raw-events.jsonl"),
      this.#jsonLines("long-run/metrics.jsonl")
    ]);
    verifySelfHash(report, "report");
    verifySelfHash(checkpoint, "checkpoint");
    verifySelfHash(metadata, "metadata");
    const runId = string(report.run_id, "report.run_id");
    if (!RUN_ID.test(runId) || report.evidence_mode !== "ACTUAL" || report.status !== "COMPLETED" || report.computed_pass !== true) {
      fail("report is not a completed ACTUAL unattended run");
    }
    const duration = integer(report.duration_ms, "report.duration_ms");
    if (duration < integer(report.required_duration_ms, "report.required_duration_ms")) fail("long run duration is insufficient");
    for (const [name, value] of [["checkpoint", checkpoint], ["metadata", metadata]] as const) {
      if (value.run_id !== runId || value.evidence_mode !== "ACTUAL" || value.requirement_hash !== report.requirement_hash) {
        fail(`${name} identity does not match report`);
      }
    }
    if (checkpoint.status !== "COMPLETED" || checkpoint.deadline_wall_clock_ms !== metadata.deadline_wall_clock_ms) {
      fail("checkpoint is not a completed continuation of metadata");
    }
    let previousHash: string | null = null;
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]!;
      if (event.run_id !== runId || event.seq !== index || event.prev_event_hash !== previousHash) fail("event chain identity or order is invalid");
      const eventHash = string(event.event_hash, "event.event_hash");
      const { event_hash: _eventHash, ...hashInput } = event;
      if (!HEX_64.test(eventHash) || sha256Bytes(canonicalJson(hashInput)) !== eventHash) fail("event hash chain is invalid");
      previousHash = eventHash;
    }
    const eventCount = integer(report.event_count, "report.event_count");
    const metricCount = integer(report.metric_count, "report.metric_count");
    if (events.length !== eventCount || metrics.length !== metricCount || previousHash !== report.event_log_head_hash ||
        checkpoint.event_count !== eventCount || checkpoint.event_log_head_hash !== previousHash) {
      fail("report counts or chain head do not match raw logs");
    }
    const eventHashes = new Set(events.map((event) => event.event_hash));
    for (let index = 0; index < metrics.length; index += 1) {
      const metric = metrics[index]!;
      if (metric.seq !== index || !eventHashes.has(metric.event_hash)) fail("metric series is not bound to the event chain");
    }
    const recoveryCount = events.filter((event) => event.event_type === "RECOVERY").length;
    if (recoveryCount !== report.recovery_count) fail("recovery count does not match raw events");

    const attemptReportPath = string(latestLaunch.report_path, "latest-launch.report_path");
    const requestedAttemptReportPath = isAbsolute(attemptReportPath)
      ? attemptReportPath
      : resolve(this.#root, attemptReportPath);
    const canonicalAttemptReportPath = await realpath(requestedAttemptReportPath)
      .catch(() => fail("latest launch report is missing"));
    const attemptRelative = relative(this.#root, canonicalAttemptReportPath);
    if (attemptRelative.startsWith(`..${sep}`) || attemptRelative === ".." || isAbsolute(attemptRelative)) fail("latest launch escaped the run root");
    const launchReport = await this.#json(attemptRelative);
    if (digest(await readFile(await this.#file(attemptRelative))) !== latestLaunch.report_sha256 || launchReport.status !== "COMPLETED") {
      fail("latest launch report is invalid");
    }
    const latestAttemptRoot = relative(this.#root, resolve(canonicalAttemptReportPath, ".."));
    await Promise.all([
      this.#file(`${latestAttemptRoot}/cli.stdout.log`, MAX_LOG_BYTES),
      this.#file(`${latestAttemptRoot}/cli.stderr.log`, MAX_LOG_BYTES, true)
    ]);

    const artifacts = await readdir(await this.#file("completion/artifacts/round-3-checkpoint.json").then((path) => resolve(path, "..")));
    const terminalNames = artifacts.filter((name) => TERMINAL_RECORD.test(name));
    if (terminalNames.length !== 1) fail("exactly one terminal record is required");
    const terminal = await this.#json(`completion/artifacts/${terminalNames[0]}`);
    const terminalHtml = string(terminal.final_html_ref, "terminal.final_html_ref");
    const [terminalBytes, finalCandidateBytes] = await Promise.all([
      readFile(await this.#file(`completion/${terminalHtml}`, MAX_LOG_BYTES)),
      readFile(await this.#file("candidates/round-3.html", MAX_LOG_BYTES))
    ]);
    if (digest(terminalBytes) === digest(finalCandidateBytes)) fail("converter rejection evidence is absent");

    return {
      runId,
      report,
      checkpoint,
      metadata,
      eventCount,
      metricCount,
      recoveryCount,
      latestAttemptRoot,
      converter: {
        status: "REJECTED",
        code: "EVO_FINAL_CANDIDATE_MISMATCH",
        message: "TerminalRecord final_html_ref does not match the final round candidate bytes."
      }
    };
  }

  async #slice(relativePath: string, query: RecordedEvidenceQuery, filter?: (value: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
    await this.#validated;
    const records = (await this.#jsonLines(relativePath)).filter(filter ?? (() => true));
    const offset = query.tail === undefined ? query.offset ?? 0 : Math.max(0, records.length - query.tail);
    const limit = query.tail ?? query.limit;
    return page(records.slice(offset, offset + limit), records.length, query);
  }

  async summary(requestedRunId?: string): Promise<Record<string, unknown>> {
    const snapshot = await this.#validated;
    if (requestedRunId !== undefined && requestedRunId !== snapshot.runId) fail("recorded run id does not match the result run");
    const [metrics, events] = await Promise.all([
      this.#jsonLines("long-run/metrics.jsonl"),
      this.#jsonLines("long-run/raw-events.jsonl")
    ]);
    const sampleStep = Math.max(1, Math.ceil(metrics.length / 120));
    const startedWallClockMs = number(snapshot.metadata.started_wall_clock_ms, "metadata.started_wall_clock_ms");
    const recoverySequences = events.filter((event) => event.event_type === "RECOVERY")
      .map((event) => integer(event.seq, "recovery.seq"));
    const series = metrics
      .map((metric, index) => ({ metric, index }))
      .filter(({ index }) => index % sampleStep === 0 || index === metrics.length - 1)
      .map(({ metric, index }) => {
        const eventSequence = integer(metric.event_seq, "metric.event_seq");
        return {
          elapsedMs: number(metric.wall_clock_ms, "metric.wall_clock_ms") - startedWallClockMs,
          eventCount: eventSequence + 1,
          metricCount: index + 1,
          recoveryCount: recoverySequences.filter((sequence) => sequence <= eventSequence).length
        };
      });
    const logTail = events.slice(-80).map((event) => {
      const payload = typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
        ? event.payload as Record<string, unknown>
        : {};
      const message = typeof payload.step === "string"
        ? payload.step
        : typeof payload.status === "string"
          ? payload.status
          : "";
      return {
        seq: event.seq,
        kind: event.event_type,
        wallClockMs: event.wall_clock_ms,
        message: redactText(message)
      };
    });
    return {
      classification: "RECORDED_ACTUAL_RUN",
      runId: snapshot.runId,
      durationMs: snapshot.report.duration_ms,
      eventCount: snapshot.eventCount,
      metricCount: snapshot.metricCount,
      recoveryCount: snapshot.recoveryCount,
      maximumObservedGapMs: snapshot.report.maximum_observed_gap_ms,
      totalCost: snapshot.report.total_cost,
      status: snapshot.report.status,
      eventHeadHash: snapshot.report.event_log_head_hash,
      reportSha256: snapshot.report.sha256,
      converter: snapshot.converter,
      series,
      logTail,
      downloads: [
        { label: "Events JSONL", kind: "EVENTS", url: "/api/forgeproof/recorded-run/events?tail=500" },
        { label: "Metrics JSONL", kind: "METRICS", url: "/api/forgeproof/recorded-run/metrics?tail=500" },
        { label: "Recovery", kind: "RECOVERY", url: "/api/forgeproof/recorded-run/recovery?tail=500" },
        { label: "Launch stdout", kind: "LOG", url: "/api/forgeproof/recorded-run/launch-logs?stream=cli.stdout&tail=500" },
        { label: "Launch stderr", kind: "LOG", url: "/api/forgeproof/recorded-run/launch-logs?stream=cli.stderr&tail=500" }
      ]
    };
  }

  events(query: RecordedEvidenceQuery): Promise<Record<string, unknown>> {
    return this.#slice("long-run/raw-events.jsonl", query);
  }

  metrics(query: RecordedEvidenceQuery): Promise<Record<string, unknown>> {
    return this.#slice("long-run/metrics.jsonl", query);
  }

  recovery(query: RecordedEvidenceQuery): Promise<Record<string, unknown>> {
    return this.#slice("long-run/raw-events.jsonl", query, (event) => event.event_type === "RECOVERY");
  }

  async launchLogs(stream: string, tail: number): Promise<Record<string, unknown>> {
    const snapshot = await this.#validated;
    const files: Record<string, string> = {
      "cli.stdout": `${snapshot.latestAttemptRoot}/cli.stdout.log`,
      "cli.stderr": `${snapshot.latestAttemptRoot}/cli.stderr.log`,
      "attempt.stdout": `${snapshot.latestAttemptRoot}/cli.stdout.log`,
      "attempt.stderr": `${snapshot.latestAttemptRoot}/cli.stderr.log`,
      "observer.stdout": `${snapshot.latestAttemptRoot}/egress-observer.stdout.log`,
      "observer.stderr": `${snapshot.latestAttemptRoot}/egress-observer.stderr.log`,
      "monitor.stdout": `${snapshot.latestAttemptRoot}/monitor.stdout.log`,
      "monitor.stderr": `${snapshot.latestAttemptRoot}/monitor.stderr.log`
    };
    const relativePath = files[stream];
    if (!relativePath || !Number.isSafeInteger(tail) || tail < 0 || tail > 500) fail("launch log request is invalid");
    const path = await this.#file(relativePath, MAX_LOG_BYTES, true);
    const input = createReadStream(path, { encoding: "utf8" });
    const lines = createInterface({ input, crlfDelay: Infinity });
    const ring: string[] = [];
    let total = 0;
    for await (const line of lines) {
      total += 1;
      if (tail === 0) continue;
      ring.push(redactText(line));
      if (ring.length > tail) ring.shift();
    }
    return {
      classification: "RECORDED_ACTUAL_RUN",
      stream,
      items: ring,
      page: { offset: Math.max(0, total - ring.length), limit: tail, total, nextOffset: null }
    };
  }
}
