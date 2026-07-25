export const OFFLINE_FIXTURE = "OFFLINE_FIXTURE" as const;
export const RECORDED_ACTUAL_RUN = "RECORDED_ACTUAL_RUN" as const;
export const BPP_PROJECTION_SOURCE_MODES = [OFFLINE_FIXTURE, RECORDED_ACTUAL_RUN] as const;

export type BppProjectionSourceMode = (typeof BPP_PROJECTION_SOURCE_MODES)[number];

export const BPP_TARGET_TYPES = [
  "PROJECT",
  "CONTRACT",
  "TEST_SPEC",
  "CONTRACT_FREEZE",
  "BUILD",
  "EVENT",
  "TEST_RUN",
  "CLAIM",
  "CLAIM_EDGE",
  "CLAIM_DECISION",
  "CLAIM_COMPILE",
  "SNAPSHOT",
] as const;

export type BppTargetType = (typeof BPP_TARGET_TYPES)[number];

export const PROJECTION_STATES = [
  "PENDING",
  "SENDING",
  "ACKNOWLEDGED",
  "RETRYABLE",
  "DEAD_LETTER",
] as const;

export type ProjectionState = (typeof PROJECTION_STATES)[number];
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface ProjectionProofGate {
  schemaVersion: string;
  runId: string;
  sourceMode: string;
  manifestHash: string;
  valid: boolean;
  validationErrors: readonly unknown[];
}

export interface ProjectionIntent {
  targetType: BppTargetType;
  logicalKey: string;
  payload: JsonValue;
}

export interface ProjectionBatch {
  proof: ProjectionProofGate;
  intents: readonly ProjectionIntent[];
}

export interface BppRemoteReference {
  remoteId: string;
  publicSlug?: string;
  digest?: string;
  bindings?: Record<string, string>;
}

export interface BppProjectionRequest {
  projectionKey: string;
  requestHash: string;
  runId: string;
  manifestHash: string;
  sourceMode: BppProjectionSourceMode;
  targetType: BppTargetType;
  logicalKey: string;
  payload: JsonValue;
  attempt: number;
  priorAcknowledgements: BppAcknowledgedProjection[];
}

export interface BppAcknowledgedProjection {
  projectionKey: string;
  targetType: BppTargetType;
  logicalKey: string;
  remote: BppRemoteReference;
}

export type FailureDisposition = "AMBIGUOUS" | "RETRYABLE" | "PERMANENT";

export interface StoredFailure {
  disposition: FailureDisposition;
  code: string;
  statusCode?: number;
  at: string;
}

export interface ProjectionTransition {
  from: ProjectionState | null;
  to: ProjectionState;
  at: string;
  reason: string;
}

export interface ProjectionJournalEntry {
  projectionKey: string;
  requestHash: string;
  sequence: number;
  runId: string;
  manifestHash: string;
  sourceMode: BppProjectionSourceMode;
  targetType: BppTargetType;
  logicalKey: string;
  payload: JsonValue;
  state: ProjectionState;
  attempts: number;
  nextAttemptAt?: string;
  lastFailure?: StoredFailure;
  remote?: BppRemoteReference;
  createdAt: string;
  updatedAt: string;
  history: ProjectionTransition[];
}

export interface ProjectionJournalDocument {
  schemaVersion: "forgeproof.bpp-projection-journal.v1";
  sourceMode: BppProjectionSourceMode;
  revision: number;
  outbox: Record<string, ProjectionJournalEntry>;
}

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
}

export type ProofSyncStatus =
  | "PROOF_SYNCED"
  | "PROOF_SYNC_PENDING"
  | "PROOF_SYNC_FAILED";

export interface ProjectionResult {
  runId: string;
  manifestHash: string;
  sourceMode: BppProjectionSourceMode;
  syncStatus: ProofSyncStatus;
  entries: ProjectionJournalEntry[];
}
