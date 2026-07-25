import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import test from "node:test";

const repoRoot = resolve(import.meta.dirname, "..");
const evidenceRoot = resolve(repoRoot, "evidence", "demo");
const sidecarPath = resolve(evidenceRoot, "non-competition", "offline-fixture-105", "forgeproof-offline-fixture-105.json");

test("committed 105 second demo is hash-bound, continuous, and permanently non-competition", async () => {
  const sidecar = JSON.parse(await readFile(sidecarPath, "utf8")) as Record<string, unknown>;
  assert.equal(sidecar.schemaVersion, "forgeproof.demo-evidence.v1");
  assert.equal(sidecar.classification, "NON_COMPETITION");
  assert.equal(sidecar.mode, "OFFLINE_FIXTURE");
  assert.equal(sidecar.phaseBGateEligible, false);
  assert.equal(sidecar.competitionEvidence, false);

  const capture = object(sidecar.capture, "capture");
  const journey = object(sidecar.journey, "journey");
  assert.equal(capture.continuous, true);
  assert.equal(capture.uncut, true);
  assert.equal(capture.videoDurationSource, "WEBM_EBML_TIMECODE_SCALE_AND_DURATION");
  assert.equal(capture.browserDurationSource, "CHROMIUM_HTML_MEDIA_METADATA");

  const videoDuration = finiteNumber(capture.videoDurationSeconds, "capture.videoDurationSeconds");
  const browserDuration = finiteNumber(capture.browserMediaDurationSeconds, "capture.browserMediaDurationSeconds");
  assert.ok(videoDuration >= 105 && videoDuration < 115, `unexpected WebM duration ${videoDuration}`);
  assert.ok(Math.abs(videoDuration - browserDuration) < 0.25, "independent duration readers disagree");

  const relativeVideoPath = string(capture.videoPath, "capture.videoPath");
  assert.match(relativeVideoPath, /^evidence\/demo\/non-competition\/offline-fixture-105\/[a-z0-9-]+\.webm$/u);
  const videoPath = resolve(repoRoot, ...relativeVideoPath.split("/"));
  assert.ok(videoPath.startsWith(`${evidenceRoot}${sep}`), "video path escapes evidence/demo");
  const video = await readFile(videoPath);
  assert.equal(video.byteLength, finiteNumber(capture.videoBytes, "capture.videoBytes"));
  assert.equal(createHash("sha256").update(video).digest("hex"), capture.videoSha256);
  assert.equal(parseWebmDurationSeconds(video), videoDuration);

  assert.match(string(journey.runId, "journey.runId"), /^run_fixture_[a-f0-9]{32}$/u);
  assert.equal(journey.entryRoute, "/");
  assert.equal(journey.singleEntry, true);
  assert.equal(journey.primaryCtaCount, 1);
  assert.equal(journey.singlePrimaryCta, true);
  assert.equal(journey.createRequestCount, 1);
  assert.equal(journey.resultTerminal, "INCOMPLETE");

  const routes = array(journey.routes, "journey.routes");
  assert.equal(routes.length, 4);
  assert.equal(routes[0], "/");
  assert.match(string(routes[1], "journey.routes[1]"), /^\/runs\/run_fixture_[a-f0-9]{32}$/u);
  assert.match(string(routes[2], "journey.routes[2]"), /^\/runs\/run_fixture_[a-f0-9]{32}\/result$/u);
  assert.equal(routes[3], "/p/fixture-proof-shell");

  const milestones = array(journey.milestones, "journey.milestones").map((value, index) => object(value, `milestones[${index}]`));
  assert.ok(milestones.length >= 11);
  let previousElapsed = -1;
  for (const milestone of milestones) {
    const elapsed = finiteNumber(milestone.elapsedMs, "milestone.elapsedMs");
    assert.ok(elapsed >= previousElapsed, "milestones are not chronological");
    previousElapsed = elapsed;
  }
  assert.ok(previousElapsed >= 105_000, "journey ended before 105 seconds");
  assert.deepEqual(milestones.map((item) => item.name), [
    "single-home-entry",
    "two-field-requirement-card",
    "one-create-request-one-run-id",
    "fixture-run-structure",
    "fixture-result-structure",
    "fixture-replacement-edge-structure",
    "fixture-repair-regression-structure",
    "fixture-round-trace-structure",
    "fixture-incomplete-terminal-structure",
    "read-only-public-projection",
    "fixture-proof-metrics-structure",
    "continuous-journey-complete"
  ]);
});

function parseWebmDurationSeconds(bytes: Buffer): number {
  const segment = findElement(bytes, 0, bytes.length, 0x18538067);
  assert.ok(segment, "WebM Segment element is missing");
  const info = findElement(bytes, segment.dataStart, segment.dataEnd, 0x1549a966);
  assert.ok(info, "WebM Info element is missing");
  const scaleElement = findElement(bytes, info.dataStart, info.dataEnd, 0x2ad7b1);
  const durationElement = findElement(bytes, info.dataStart, info.dataEnd, 0x4489);
  assert.ok(durationElement, "WebM Duration element is missing");
  const scale = scaleElement ? readUnsigned(bytes, scaleElement.dataStart, scaleElement.dataEnd) : 1_000_000;
  const duration = readFloat(bytes, durationElement.dataStart, durationElement.dataEnd);
  return Number((duration * scale / 1_000_000_000).toFixed(3));
}

function findElement(bytes: Buffer, start: number, end: number, wantedId: number): { dataStart: number; dataEnd: number } | null {
  let cursor = start;
  while (cursor < end) {
    const id = readVint(bytes, cursor, true);
    const size = readVint(bytes, cursor + id.length, false);
    const dataStart = cursor + id.length + size.length;
    const availableEnd = size.unknown ? end : dataStart + Number(size.value);
    const dataEnd = Math.min(availableEnd, end);
    assert.ok(dataStart <= end && dataEnd >= dataStart, "malformed WebM element boundary");
    if (Number(id.value) === wantedId) return { dataStart, dataEnd };
    cursor = dataEnd;
  }
  return null;
}

function readVint(bytes: Buffer, offset: number, keepMarker: boolean): { length: number; value: bigint; unknown: boolean } {
  assert.ok(offset < bytes.length, "unexpected end of WebM vint");
  const first = bytes[offset]!;
  let length = 1;
  let marker = 0x80;
  while (length <= 8 && (first & marker) === 0) {
    marker >>= 1;
    length += 1;
  }
  assert.ok(length <= 8 && offset + length <= bytes.length, "invalid WebM vint");
  let value = BigInt(keepMarker ? first : first & (marker - 1));
  for (let index = 1; index < length; index += 1) value = (value << 8n) | BigInt(bytes[offset + index]!);
  const unknownValue = (1n << BigInt(7 * length)) - 1n;
  return { length, value, unknown: !keepMarker && value === unknownValue };
}

function readUnsigned(bytes: Buffer, start: number, end: number): number {
  let value = 0n;
  for (let index = start; index < end; index += 1) value = (value << 8n) | BigInt(bytes[index]!);
  const number = Number(value);
  assert.ok(Number.isSafeInteger(number), "WebM unsigned integer exceeds safe range");
  return number;
}

function readFloat(bytes: Buffer, start: number, end: number): number {
  if (end - start === 4) return bytes.readFloatBE(start);
  if (end - start === 8) return bytes.readDoubleBE(start);
  assert.fail("WebM Duration must be a 32-bit or 64-bit float");
}

function object(value: unknown, label: string): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value), `${label} must be an object`);
  return value as Record<string, unknown>;
}

function array(value: unknown, label: string): unknown[] {
  assert.ok(Array.isArray(value), `${label} must be an array`);
  return value;
}

function string(value: unknown, label: string): string {
  assert.equal(typeof value, "string", `${label} must be a string`);
  return value as string;
}

function finiteNumber(value: unknown, label: string): number {
  assert.equal(typeof value, "number", `${label} must be a number`);
  assert.ok(Number.isFinite(value), `${label} must be finite`);
  return value as number;
}
