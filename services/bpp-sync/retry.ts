import type { FailureDisposition, RetryPolicy } from "./types.ts";

const AMBIGUOUS_CODES = new Set([
  "ABORT_ERR",
  "ECONNRESET",
  "EPIPE",
  "ESOCKETTIMEDOUT",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const RETRYABLE_CODES = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ENETDOWN",
  "ENETUNREACH",
  "ENOTFOUND",
]);

export class BppClientFailure extends Error {
  readonly disposition: FailureDisposition;
  readonly code: string;
  readonly statusCode: number | undefined;

  constructor(
    code: string,
    disposition: FailureDisposition,
    options: { statusCode?: number | undefined; cause?: unknown } = {},
  ) {
    super(code, { cause: options.cause });
    this.name = "BppClientFailure";
    this.code = code;
    this.disposition = disposition;
    this.statusCode = options.statusCode;
  }
}

function readNumber(error: object, key: "status" | "statusCode"): number | undefined {
  const value = (error as Record<string, unknown>)[key];
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function readCode(error: object): string | undefined {
  const value = (error as Record<string, unknown>).code;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function classifyBppFailure(error: unknown): {
  disposition: FailureDisposition;
  code: string;
  statusCode?: number;
} {
  if (error instanceof BppClientFailure) {
    return {
      disposition: error.disposition,
      code: error.code,
      ...(error.statusCode === undefined ? {} : { statusCode: error.statusCode }),
    };
  }

  if (typeof error !== "object" || error === null) {
    return { disposition: "PERMANENT", code: "UNKNOWN_CLIENT_FAILURE" };
  }

  const code = readCode(error);
  const statusCode = readNumber(error, "statusCode") ?? readNumber(error, "status");
  if (code && AMBIGUOUS_CODES.has(code.toUpperCase())) {
    return { disposition: "AMBIGUOUS", code, ...(statusCode === undefined ? {} : { statusCode }) };
  }
  if (["AbortError", "TimeoutError"].includes(String((error as { name?: unknown }).name))) {
    return { disposition: "AMBIGUOUS", code: code ?? "REQUEST_ABORTED", ...(statusCode === undefined ? {} : { statusCode }) };
  }
  if (statusCode === 408) {
    return { disposition: "AMBIGUOUS", code: code ?? "HTTP_408", statusCode };
  }
  if (statusCode === 425 || statusCode === 429 || (statusCode !== undefined && statusCode >= 500 && statusCode <= 599)) {
    return { disposition: "RETRYABLE", code: code ?? `HTTP_${statusCode}`, statusCode };
  }
  if (code && RETRYABLE_CODES.has(code.toUpperCase())) {
    return { disposition: "RETRYABLE", code, ...(statusCode === undefined ? {} : { statusCode }) };
  }
  if (statusCode !== undefined && statusCode >= 400 && statusCode <= 499) {
    return { disposition: "PERMANENT", code: code ?? `HTTP_${statusCode}`, statusCode };
  }
  return { disposition: "PERMANENT", code: code ?? "UNKNOWN_CLIENT_FAILURE", ...(statusCode === undefined ? {} : { statusCode }) };
}

export function validateRetryPolicy(policy: RetryPolicy): void {
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1) {
    throw new TypeError("retryPolicy.maxAttempts must be a positive integer");
  }
  if (!Number.isFinite(policy.baseDelayMs) || policy.baseDelayMs < 0) {
    throw new TypeError("retryPolicy.baseDelayMs must be non-negative");
  }
  if (!Number.isFinite(policy.maxDelayMs) || policy.maxDelayMs < policy.baseDelayMs) {
    throw new TypeError("retryPolicy.maxDelayMs must be at least baseDelayMs");
  }
  if (!Number.isFinite(policy.jitterRatio) || policy.jitterRatio < 0 || policy.jitterRatio > 1) {
    throw new TypeError("retryPolicy.jitterRatio must be between 0 and 1");
  }
}

export function retryDelayMs(policy: RetryPolicy, attempt: number, randomValue: number): number {
  validateRetryPolicy(policy);
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new TypeError("attempt must be a positive integer");
  }
  if (!Number.isFinite(randomValue) || randomValue < 0 || randomValue > 1) {
    throw new TypeError("randomValue must be between 0 and 1");
  }

  const exponential = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  const multiplier = 1 - policy.jitterRatio + 2 * policy.jitterRatio * randomValue;
  return Math.max(0, Math.round(exponential * multiplier));
}
