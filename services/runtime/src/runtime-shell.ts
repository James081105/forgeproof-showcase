import { createHash } from "node:crypto";
import { copyFile, cp, lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { SourceMode } from "../../../packages/contracts/src/index.ts";

const MINIMUM_BACKUP_DURATION_SECONDS = 105;
const RUNTIME_CONFIG_FILE = "runtime-config.js";
const BACKUP_VIDEO_FILE = "forgeproof-recorded-actual-run-105.webm";
const BACKUP_SIDECAR_FILE = "forgeproof-recorded-actual-run-105.json";

export interface RuntimeShellBackupInput {
  videoPath: string;
  sidecarPath: string;
}

export interface RuntimeShellInput {
  sourceRoot: string;
  stateDir: string;
  sourceMode: SourceMode;
  evidenceClassification: "OFFLINE_FIXTURE" | "RECORDED_ACTUAL_RUN" | "TEST_FIXTURE";
  latestRunId: string | null;
  requirementCard?: string;
  styleReference?: string;
  recordedEvidenceAvailable?: boolean;
  backup?: RuntimeShellBackupInput;
}

export interface RuntimeShellConfig {
  schemaVersion: "forgeproof.runtime-config.v1";
  sourceMode: SourceMode;
  evidenceClassification: "OFFLINE_FIXTURE" | "RECORDED_ACTUAL_RUN" | "TEST_FIXTURE";
  latestRunId: string | null;
  requirementCard: string | null;
  styleReference: string | null;
  recordedEvidenceAvailable: boolean;
  offlineReplay: true;
  demoBackup: {
    available: boolean;
    videoUrl: string | null;
    sidecarUrl: string | null;
    durationSeconds: number | null;
    sha256: string | null;
  };
}

interface DemoSidecar {
  schemaVersion?: unknown;
  mode?: unknown;
  classification?: unknown;
  capture?: {
    videoSha256?: unknown;
    videoDurationSeconds?: unknown;
    continuous?: unknown;
    uncut?: unknown;
  };
  journey?: { runId?: unknown };
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function readRegularFile(path: string, label: string): Promise<Buffer> {
  const absolute = resolve(path);
  const stat = await lstat(absolute).catch(() => {
    throw new TypeError(`${label} does not exist`);
  });
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new TypeError(`${label} must be a regular file`);
  }
  const resolved = await realpath(absolute);
  return readFile(resolved);
}

function parseSidecar(bytes: Buffer): DemoSidecar {
  try {
    const value = JSON.parse(bytes.toString("utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error("sidecar is not an object");
    }
    return value as DemoSidecar;
  } catch {
    throw new TypeError("Demo backup sidecar must be valid JSON");
  }
}

function readVint(bytes: Buffer, offset: number, keepMarker: boolean): {
  length: number;
  value: bigint;
  unknown: boolean;
} {
  if (offset >= bytes.length) throw new TypeError("Demo backup contains a truncated WebM vint");
  const first = bytes[offset]!;
  let length = 1;
  let marker = 0x80;
  while (length <= 8 && (first & marker) === 0) {
    marker >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > bytes.length) throw new TypeError("Demo backup contains an invalid WebM vint");
  let value = BigInt(keepMarker ? first : first & (marker - 1));
  for (let index = 1; index < length; index += 1) value = (value << 8n) | BigInt(bytes[offset + index]!);
  const unknownValue = (1n << BigInt(7 * length)) - 1n;
  return { length, value, unknown: !keepMarker && value === unknownValue };
}

function findElement(bytes: Buffer, start: number, end: number, wantedId: number): {
  dataStart: number;
  dataEnd: number;
} | null {
  let cursor = start;
  while (cursor < end) {
    const id = readVint(bytes, cursor, true);
    const size = readVint(bytes, cursor + id.length, false);
    const dataStart = cursor + id.length + size.length;
    const availableEnd = size.unknown ? end : dataStart + Number(size.value);
    const dataEnd = Math.min(availableEnd, end);
    if (dataStart > end || dataEnd <= cursor) throw new TypeError("Demo backup contains malformed WebM boundaries");
    if (Number(id.value) === wantedId) return { dataStart, dataEnd };
    cursor = dataEnd;
  }
  return null;
}

function readUnsigned(bytes: Buffer, start: number, end: number): number {
  let value = 0n;
  for (let index = start; index < end; index += 1) value = (value << 8n) | BigInt(bytes[index]!);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new TypeError("Demo backup WebM integer is too large");
  return number;
}

function readFloat(bytes: Buffer, start: number, end: number): number {
  if (end - start === 4) return bytes.readFloatBE(start);
  if (end - start === 8) return bytes.readDoubleBE(start);
  throw new TypeError("Demo backup WebM duration has an unsupported encoding");
}

export function parseWebmDurationSeconds(bytes: Buffer): number {
  const segment = findElement(bytes, 0, bytes.length, 0x18538067);
  if (!segment) throw new TypeError("Demo backup WebM Segment is missing");
  const info = findElement(bytes, segment.dataStart, segment.dataEnd, 0x1549a966);
  if (!info) throw new TypeError("Demo backup WebM Info is missing");
  const scale = findElement(bytes, info.dataStart, info.dataEnd, 0x2ad7b1);
  const duration = findElement(bytes, info.dataStart, info.dataEnd, 0x4489);
  if (!duration) throw new TypeError("Demo backup WebM Duration is missing");
  const timecodeScale = scale ? readUnsigned(bytes, scale.dataStart, scale.dataEnd) : 1_000_000;
  const seconds = readFloat(bytes, duration.dataStart, duration.dataEnd) * timecodeScale / 1_000_000_000;
  if (!Number.isFinite(seconds) || seconds <= 0) throw new TypeError("Demo backup WebM duration is invalid");
  return Number(seconds.toFixed(3));
}

async function installBackup(
  targetRoot: string,
  backup: RuntimeShellBackupInput,
  latestRunId: string | null,
  evidenceClassification: RuntimeShellInput["evidenceClassification"]
): Promise<RuntimeShellConfig["demoBackup"]> {
  if (latestRunId === null) throw new TypeError("Demo backup requires a latest recorded run");
  const [videoBytes, sidecarBytes] = await Promise.all([
    readRegularFile(backup.videoPath, "Demo backup video"),
    readRegularFile(backup.sidecarPath, "Demo backup sidecar")
  ]);
  const sidecar = parseSidecar(sidecarBytes);
  const digest = sha256(videoBytes);
  const measuredDurationSeconds = parseWebmDurationSeconds(videoBytes);
  const expectedClassification = evidenceClassification === "TEST_FIXTURE" ? "TEST_FIXTURE" : "RECORDED_ACTUAL_RUN";
  if (
    sidecar.schemaVersion !== "forgeproof.demo-evidence.v1" ||
    sidecar.mode !== "RECORDED_ACTUAL_RUN" ||
    sidecar.classification !== expectedClassification ||
    sidecar.journey?.runId !== latestRunId ||
    sidecar.capture?.videoSha256 !== digest ||
    sidecar.capture?.continuous !== true ||
    sidecar.capture?.uncut !== true ||
    typeof sidecar.capture?.videoDurationSeconds !== "number" ||
    !Number.isFinite(sidecar.capture.videoDurationSeconds) ||
    sidecar.capture.videoDurationSeconds < MINIMUM_BACKUP_DURATION_SECONDS ||
    Math.abs(sidecar.capture.videoDurationSeconds - measuredDurationSeconds) > 0.25 ||
    measuredDurationSeconds < MINIMUM_BACKUP_DURATION_SECONDS
  ) {
    throw new TypeError("Demo backup sidecar does not match the recorded run and measured video");
  }

  const assetsRoot = join(targetRoot, "assets");
  await mkdir(assetsRoot, { recursive: true });
  await Promise.all([
    copyFile(resolve(backup.videoPath), join(assetsRoot, BACKUP_VIDEO_FILE)),
    copyFile(resolve(backup.sidecarPath), join(assetsRoot, BACKUP_SIDECAR_FILE))
  ]);
  return {
    available: true,
    videoUrl: `/assets/${BACKUP_VIDEO_FILE}`,
    sidecarUrl: `/assets/${BACKUP_SIDECAR_FILE}`,
    durationSeconds: measuredDurationSeconds,
    sha256: digest
  };
}

export async function stageRuntimeShell(input: RuntimeShellInput): Promise<{
  shellRoot: string;
  config: RuntimeShellConfig;
}> {
  const sourceRoot = await realpath(resolve(input.sourceRoot));
  const sourceStat = await lstat(sourceRoot);
  if (!sourceStat.isDirectory()) throw new TypeError("Runtime shell source root must be a directory");
  const shellRoot = join(resolve(input.stateDir), "runtime-shell");
  await rm(shellRoot, { recursive: true, force: true });
  await mkdir(dirname(shellRoot), { recursive: true });
  await cp(sourceRoot, shellRoot, { recursive: true, errorOnExist: true, force: false });

  const demoBackup = input.backup
    ? await installBackup(shellRoot, input.backup, input.latestRunId, input.evidenceClassification)
    : {
        available: false,
        videoUrl: null,
        sidecarUrl: null,
        durationSeconds: null,
        sha256: null
      };
  const config: RuntimeShellConfig = {
    schemaVersion: "forgeproof.runtime-config.v1",
    sourceMode: input.sourceMode,
    evidenceClassification: input.evidenceClassification,
    latestRunId: input.latestRunId,
    requirementCard: input.requirementCard ?? null,
    styleReference: input.styleReference ?? null,
    recordedEvidenceAvailable: input.recordedEvidenceAvailable === true,
    offlineReplay: true,
    demoBackup
  };
  const serialized = JSON.stringify(config).replaceAll("<", "\\u003c");
  await writeFile(
    join(shellRoot, RUNTIME_CONFIG_FILE),
    `globalThis.__FORGEPROOF_RUNTIME__ = Object.freeze(${serialized});\n`,
    "utf8"
  );
  return { shellRoot, config };
}

export const runtimeShellFiles = Object.freeze({
  config: RUNTIME_CONFIG_FILE,
  backupVideo: BACKUP_VIDEO_FILE,
  backupSidecar: BACKUP_SIDECAR_FILE
});
