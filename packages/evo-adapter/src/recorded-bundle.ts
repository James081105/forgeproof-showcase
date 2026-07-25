import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { sha256Bytes } from "../../contracts/src/index.ts";

export const RECORDED_BUNDLE_FILE = "recorded-actual-run-bundle.v1.json";
export const RECORDED_BUNDLE_SCHEMA_VERSION = "forgeproof.recorded-actual-run-bundle.v1" as const;

const HEX_40 = /^[a-f0-9]{40}$/u;
const HEX_64 = /^[a-f0-9]{64}$/u;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;

export type RecordedBundleKind = "RECORDED_ACTUAL_RUN" | "TEST_FIXTURE";

export interface RecordedRunCommitment {
  algorithm: "SHA-256";
  eventCount: number;
  headHash: string;
}

export interface RecordedRunBundleEntry {
  runId: string;
  runPath: string;
  manifestPath: string;
  manifestSha256: string;
  eventCommitment: RecordedRunCommitment;
}

export interface RecordedActualRunBundle {
  schemaVersion: typeof RECORDED_BUNDLE_SCHEMA_VERSION;
  bundleKind: RecordedBundleKind;
  latestRunId: string;
  runs: RecordedRunBundleEntry[];
}

export type RecordedSourceErrorCode =
  | "RECORDED_BUNDLE_INVALID"
  | "RECORDED_BUNDLE_TAMPERED"
  | "RECORDED_RUN_CONFLICT"
  | "RECORDED_RUN_INVALID"
  | "RECORDED_SOURCE_BLOCKED"
  | "RECORDED_SOURCE_READ_ONLY"
  | "RECORDED_TEST_FIXTURE_FORBIDDEN";

export class RecordedActualRunSourceError extends Error {
  constructor(readonly code: RecordedSourceErrorCode, message: string) {
    super(message);
    this.name = "RecordedActualRunSourceError";
  }
}

function fail(code: RecordedSourceErrorCode, message: string): never {
  throw new RecordedActualRunSourceError(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertExactKeys(value: Record<string, unknown>, expected: readonly string[], name: string): void {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    fail("RECORDED_BUNDLE_INVALID", `${name} contains missing or unknown fields`);
  }
}

function assertPortablePath(value: unknown, expected: string, name: string): asserts value is string {
  if (typeof value !== "string" || value !== expected || value.includes("\\") || value.includes(":") ||
      value.includes("\0") || value.startsWith("/") || /(^|\/)\.\.($|\/)/u.test(value)) {
    fail("RECORDED_BUNDLE_INVALID", `${name} is not the canonical recorded bundle path`);
  }
}

function parseCommitment(value: unknown, runId: string): RecordedRunCommitment {
  if (!isRecord(value)) fail("RECORDED_BUNDLE_INVALID", `event commitment for ${runId} is missing`);
  assertExactKeys(value, ["algorithm", "eventCount", "headHash"], `event commitment for ${runId}`);
  if (value.algorithm !== "SHA-256" || !Number.isSafeInteger(value.eventCount) ||
      (value.eventCount as number) < 1 || typeof value.headHash !== "string" || !HEX_64.test(value.headHash)) {
    fail("RECORDED_BUNDLE_INVALID", `event commitment for ${runId} is invalid`);
  }
  return {
    algorithm: "SHA-256",
    eventCount: value.eventCount as number,
    headHash: value.headHash
  };
}

function parseEntry(value: unknown): RecordedRunBundleEntry {
  if (!isRecord(value)) fail("RECORDED_BUNDLE_INVALID", "recorded run entry must be an object");
  assertExactKeys(
    value,
    ["runId", "runPath", "manifestPath", "manifestSha256", "eventCommitment"],
    "recorded run entry"
  );
  if (typeof value.runId !== "string" || !RUN_ID_PATTERN.test(value.runId)) {
    fail("RECORDED_BUNDLE_INVALID", "recorded runId is invalid");
  }
  const runId = value.runId;
  const runPath = `runs/${runId}`;
  const manifestPath = `${runPath}/run-manifest.v1.json`;
  assertPortablePath(value.runPath, runPath, `runPath for ${runId}`);
  assertPortablePath(value.manifestPath, manifestPath, `manifestPath for ${runId}`);
  if (typeof value.manifestSha256 !== "string" || !HEX_64.test(value.manifestSha256)) {
    fail("RECORDED_BUNDLE_INVALID", `manifest SHA for ${runId} is invalid`);
  }
  return {
    runId,
    runPath,
    manifestPath,
    manifestSha256: value.manifestSha256,
    eventCommitment: parseCommitment(value.eventCommitment, runId)
  };
}

export function parseRecordedBundle(input: unknown): RecordedActualRunBundle {
  if (!isRecord(input)) fail("RECORDED_BUNDLE_INVALID", "recorded bundle must be an object");
  assertExactKeys(input, ["schemaVersion", "bundleKind", "latestRunId", "runs"], "recorded bundle");
  if (input.schemaVersion !== RECORDED_BUNDLE_SCHEMA_VERSION) {
    fail("RECORDED_BUNDLE_INVALID", "recorded bundle schema version is invalid");
  }
  if (input.bundleKind !== "RECORDED_ACTUAL_RUN" && input.bundleKind !== "TEST_FIXTURE") {
    fail("RECORDED_BUNDLE_INVALID", "recorded bundle kind is invalid");
  }
  if (!Array.isArray(input.runs) || input.runs.length === 0) {
    fail("RECORDED_BUNDLE_INVALID", "recorded bundle must contain at least one run");
  }
  const runs = input.runs.map(parseEntry);
  const seen = new Map<string, string>();
  for (const run of runs) {
    const identity = `${run.manifestSha256}:${run.eventCommitment.eventCount}:${run.eventCommitment.headHash}`;
    const prior = seen.get(run.runId);
    if (prior !== undefined) {
      fail(
        "RECORDED_RUN_CONFLICT",
        prior === identity
          ? `recorded runId ${run.runId} is duplicated`
          : `recorded runId ${run.runId} has conflicting commitments`
      );
    }
    seen.set(run.runId, identity);
  }
  if (typeof input.latestRunId !== "string" || !seen.has(input.latestRunId)) {
    fail("RECORDED_BUNDLE_INVALID", "latestRunId does not identify a committed run");
  }
  return {
    schemaVersion: RECORDED_BUNDLE_SCHEMA_VERSION,
    bundleKind: input.bundleKind,
    latestRunId: input.latestRunId,
    runs
  };
}

function isContained(root: string, target: string): boolean {
  const fromRoot = relative(root, target);
  return fromRoot === "" || (!fromRoot.startsWith("..") && !isAbsolute(fromRoot));
}

export async function readCommittedJsonFile(
  root: string,
  relativePath: string,
  expectedSha256: string,
  errorCode: "RECORDED_BUNDLE_TAMPERED" | "RECORDED_RUN_INVALID"
): Promise<{ bytes: Buffer; resolvedPath: string; rootRealPath: string }> {
  if (!HEX_64.test(expectedSha256)) fail("RECORDED_BUNDLE_INVALID", "external file commitment is invalid");
  const rootRealPath = await realpath(root).catch(() =>
    fail(errorCode, "recorded bundle root does not exist")
  );
  const requestedPath = resolve(rootRealPath, relativePath);
  if (!isContained(rootRealPath, requestedPath)) fail(errorCode, "recorded bundle path escapes its root");
  const stat = await lstat(requestedPath).catch(() => fail(errorCode, "committed recorded file is missing"));
  if (stat.isSymbolicLink() || !stat.isFile()) fail(errorCode, "committed recorded file must be a regular file");
  const resolvedPath = await realpath(requestedPath).catch(() => fail(errorCode, "committed recorded file cannot be resolved"));
  if (!isContained(rootRealPath, resolvedPath)) fail(errorCode, "committed recorded file resolves outside its root");
  const bytes = await readFile(resolvedPath);
  if (sha256Bytes(bytes) !== expectedSha256) fail(errorCode, "committed recorded file SHA-256 does not match");
  return { bytes, resolvedPath, rootRealPath };
}

export function assertCompletionRevision(value: unknown): asserts value is string {
  if (typeof value !== "string" || !HEX_40.test(value)) {
    fail("RECORDED_SOURCE_BLOCKED", "a real 40-character EvoForge completionRevision is required");
  }
}
