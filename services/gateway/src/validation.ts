import type { IncomingMessage } from "node:http";
import { GatewayHttpError } from "./errors.ts";
import type { RequirementInput } from "./types.ts";

function codePointLength(value: string): number {
  return [...value].length;
}

function isSingleSentence(value: string): boolean {
  if (/\r|\n/u.test(value)) return false;
  const withoutTrailingMark = value.replace(/[。！？!?]\s*$/u, "");
  if (/[。！？!?]/u.test(withoutTrailingMark)) return false;
  return !/\.\s+\p{L}/u.test(withoutTrailingMark);
}

export function validateCreateRunBody(value: unknown): RequirementInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GatewayHttpError(400, "INPUT_INVALID", "Request input is invalid");
  }

  const body = value as Record<string, unknown>;
  const keys = Object.keys(body).sort();
  if (keys.length !== 2 || keys[0] !== "requirementText" || keys[1] !== "styleText") {
    throw new GatewayHttpError(400, "INPUT_INVALID", "Only requirementText and styleText are accepted");
  }
  if (typeof body.requirementText !== "string" || typeof body.styleText !== "string") {
    throw new GatewayHttpError(400, "INPUT_INVALID", "Request input is invalid");
  }

  const requirementText = body.requirementText.trim();
  const styleText = body.styleText.trim();
  if (codePointLength(requirementText) < 1 || codePointLength(requirementText) > 100) {
    throw new GatewayHttpError(
      400,
      "INPUT_INVALID",
      "requirementText must contain 1 to 100 Unicode characters"
    );
  }
  if (codePointLength(styleText) < 1 || codePointLength(styleText) > 200 || !isSingleSentence(styleText)) {
    throw new GatewayHttpError(
      400,
      "INPUT_INVALID",
      "styleText must be one sentence containing 1 to 200 Unicode characters"
    );
  }
  return { requirementText, styleText };
}

async function readRequestBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const rawChunk of request) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    length += chunk.byteLength;
    if (length > limit) {
      throw new GatewayHttpError(413, "REQUEST_TOO_LARGE", "Request body is too large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody(request: IncomingMessage, limit: number): Promise<unknown> {
  const contentType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new GatewayHttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json");
  }
  const raw = await readRequestBody(request, limit);
  if (raw.byteLength === 0) {
    throw new GatewayHttpError(400, "INPUT_INVALID", "Request input is invalid");
  }
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new GatewayHttpError(400, "INPUT_INVALID", "Request body must be valid JSON");
  }
}

export async function requireEmptyBody(request: IncomingMessage, limit: number): Promise<void> {
  const raw = await readRequestBody(request, limit);
  if (raw.byteLength !== 0) {
    throw new GatewayHttpError(
      400,
      "INPUT_INVALID",
      "This action does not accept browser-supplied proof or state"
    );
  }
}

export function parseLastEventId(value: string | undefined): number {
  if (value === undefined || value === "") return -1;
  if (!/^(0|[1-9]\d*)$/u.test(value)) {
    throw new GatewayHttpError(400, "INPUT_INVALID", "Last-Event-ID must be an event sequence number");
  }
  const sequence = Number(value);
  if (!Number.isSafeInteger(sequence)) {
    throw new GatewayHttpError(400, "INPUT_INVALID", "Last-Event-ID must be an event sequence number");
  }
  return sequence;
}
