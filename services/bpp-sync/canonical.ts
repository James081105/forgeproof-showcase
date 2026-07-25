import { createHash } from "node:crypto";
import {
  BPP_TARGET_TYPES,
  OFFLINE_FIXTURE,
  RECORDED_ACTUAL_RUN,
  type BppProjectionSourceMode,
  type BppTargetType,
  type JsonValue,
} from "./types.ts";

const HEX_64 = /^[a-f0-9]{64}$/;
const SECRET_KEYS = new Set([
  "authorization",
  "bearer",
  "credential",
  "cookie",
  "setcookie",
  "password",
  "passwd",
  "apikey",
  "accesstoken",
  "refreshtoken",
  "teamtoken",
  "clientsecret",
  "privatekey",
  "xbpptoken",
  "secret",
]);
const MODE_KEYS = new Set(["mode", "sourcemode", "runmode"]);
const DATA_MODE_KEYS = new Set(["datamode"]);

function normalizedKey(key: string): string {
  return key.replace(/[\s_-]/g, "").toLowerCase();
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalize(value: unknown, path: string): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${path} contains a non-finite number`);
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item, index) => canonicalize(item, `${path}[${index}]`)).join(",")}]`;
  }
  if (typeof value !== "object" || !isPlainObject(value)) {
    throw new TypeError(`${path} must contain only JSON values`);
  }

  const object = value as Record<string, unknown>;
  const keys = Object.keys(object).sort();
  return `{${keys
    .map((key) => {
      const item = object[key];
      if (item === undefined) {
        throw new TypeError(`${path}.${key} must not be undefined`);
      }
      return `${JSON.stringify(key)}:${canonicalize(item, `${path}.${key}`)}`;
    })
    .join(",")}}`;
}

export function canonicalJson(value: unknown): string {
  return canonicalize(value, "$input");
}

export function cloneJson(value: unknown): JsonValue {
  return JSON.parse(canonicalJson(value)) as JsonValue;
}

export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function projectionKey(
  runId: string,
  manifestHash: string,
  targetType: BppTargetType,
  logicalKey: string,
): string {
  assertRunId(runId);
  assertManifestHash(manifestHash);
  assertTargetType(targetType);
  assertLogicalKey(logicalKey);
  return sha256(runId + manifestHash + targetType + logicalKey);
}

export function projectionRequestHash(input: {
  runId: string;
  manifestHash: string;
  sourceMode: BppProjectionSourceMode;
  targetType: BppTargetType;
  logicalKey: string;
  payload: JsonValue;
}): string {
  return sha256(canonicalJson(input));
}

export function assertRunId(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length < 3 || value.length > 200) {
    throw new TypeError("runId must be a string between 3 and 200 characters");
  }
}

export function assertManifestHash(value: unknown): asserts value is string {
  if (typeof value !== "string" || !HEX_64.test(value)) {
    throw new TypeError("manifestHash must be a lowercase 64-character SHA-256");
  }
}

export function assertLogicalKey(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 300) {
    throw new TypeError("logicalKey must be a string between 1 and 300 characters");
  }
}

export function assertTargetType(value: unknown): asserts value is BppTargetType {
  if (!BPP_TARGET_TYPES.includes(value as BppTargetType)) {
    throw new TypeError(`unsupported BPP target type: ${String(value)}`);
  }
}

export function assertSafeProjectionPayload(
  value: JsonValue,
  sourceMode: BppProjectionSourceMode,
): void {
  const visit = (item: JsonValue, path: string): void => {
    if (Array.isArray(item)) {
      item.forEach((child, index) => visit(child, `${path}[${index}]`));
      return;
    }
    if (item === null || typeof item !== "object") return;

    for (const [key, child] of Object.entries(item)) {
      const normalized = normalizedKey(key);
      if (SECRET_KEYS.has(normalized)) {
        throw new TypeError(`${path}.${key} is a forbidden secret-bearing field`);
      }
      if (MODE_KEYS.has(normalized) && child !== sourceMode) {
        throw new TypeError(`${path}.${key} must be ${sourceMode}`);
      }
      if (DATA_MODE_KEYS.has(normalized)) {
        const expected = sourceMode === OFFLINE_FIXTURE ? "SYNTHETIC" : "DEIDENTIFIED";
        if (child !== expected) {
          throw new TypeError(`${path}.${key} must be ${expected} for ${sourceMode}`);
        }
      }
      visit(child, `${path}.${key}`);
    }
  };

  visit(value, "$payload");
}

export function assertSafeFixturePayload(value: JsonValue): void {
  assertSafeProjectionPayload(value, OFFLINE_FIXTURE);
}

export function assertBppProjectionSourceMode(value: unknown): asserts value is BppProjectionSourceMode {
  if (value !== OFFLINE_FIXTURE && value !== RECORDED_ACTUAL_RUN) {
    throw new TypeError(`unsupported BPP projection source mode: ${String(value)}`);
  }
}

export function isHex64(value: unknown): value is string {
  return typeof value === "string" && HEX_64.test(value);
}
