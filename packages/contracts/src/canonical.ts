import { createHash } from "node:crypto";
import canonicalize from "canonicalize";
import type { EvoEvent, RequirementInput } from "./types.ts";

export const GENESIS_EVENT_HASH = "0".repeat(64);

export function canonicalJson(value: unknown): string {
  const encoded = canonicalize(value);
  if (encoded === undefined) {
    throw new TypeError("value is not canonicalizable JSON");
  }
  return encoded;
}

export function sha256Bytes(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function sha256Canonical(value: unknown): string {
  return sha256Bytes(canonicalJson(value));
}

export function computeRequirementHash(input: RequirementInput): string {
  return sha256Canonical({
    requirementCard: input.requirementText,
    styleReference: input.styleText
  });
}

export function computeEventHash(event: Omit<EvoEvent, "eventHash">): string {
  return sha256Canonical(event);
}

export function appendHashedEvent(
  events: readonly EvoEvent[],
  event: Omit<EvoEvent, "seq" | "prevEventHash" | "eventHash">
): EvoEvent[] {
  const previous = events.at(-1);
  const preimage: Omit<EvoEvent, "eventHash"> = {
    ...event,
    seq: events.length,
    prevEventHash: previous?.eventHash ?? GENESIS_EVENT_HASH
  };
  return [...events, { ...preimage, eventHash: computeEventHash(preimage) }];
}
