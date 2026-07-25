export const SOURCE_MODES = ["LIVE", "RECORDED_ACTUAL_RUN", "OFFLINE_FIXTURE"] as const;
export type SourceMode = (typeof SOURCE_MODES)[number];

export const CONTROLLER_STATES = [
  "PREFLIGHT",
  "INGEST",
  "DECOMPOSE",
  "BUILD",
  "RENDER",
  "VERIFY",
  "TRIAGE",
  "REPAIR",
  "REGRESSION",
  "CHECKPOINT",
  "ACCEPT",
  "ESCALATE"
] as const;
export type ControllerState = (typeof CONTROLLER_STATES)[number];

export type ArtifactKind =
  | "CODE"
  | "ASSET"
  | "SCREENSHOT"
  | "TRACE"
  | "REPORT"
  | "DIFF"
  | "LOG"
  | "METRIC";

export interface RequirementInput {
  requirementText: string;
  styleText: string;
}

export interface RunHandle {
  runId: string;
  status: ControllerState;
  mode: SourceMode;
  createdAt: string;
}

export interface EvoEvent {
  eventId: string;
  runId: string;
  seq: number;
  state: ControllerState;
  eventType: string;
  actor: "CONTROLLER" | "BUILDER" | "ASSET" | "VERIFY" | "RUNNER" | "HUMAN" | "PROJECTOR";
  round: number;
  artifactHash: string;
  artifactId?: string;
  references: string[];
  createdAt: string;
  prevEventHash: string;
  eventHash: string;
}

export interface RunArtifact {
  artifactId: string;
  kind: ArtifactKind;
  relativePath: string;
  mediaType: string;
  byteSize: number;
  sha256: string;
  createdAt: string;
  producer: "BUILDER" | "ASSET" | "VERIFY" | "RUNNER" | "CONTROLLER" | "PROJECTOR";
  round: number;
  sourceEventId: string;
  replacesArtifactId?: string;
}

export interface Finding {
  findingId: string;
  category: "LAYOUT" | "ASSET_OFF_TOPIC" | "STYLE_CONFLICT" | "INTERACTION" | "RESPONSIVE" | "CONTENT" | "OTHER";
  severity: "MINOR" | "MAJOR" | "BLOCKER";
  evidenceRefs: string[];
  createdAt: string;
}

export interface Repair {
  repairId: string;
  findingIds: string[];
  decision: "PATCH_CODE" | "REGENERATE_ASSET" | "BOTH";
  oldArtifactHashes: string[];
  newArtifactHashes: string[];
  rerenderEventId: string;
  createdAt: string;
}

export interface Regression {
  regressionId: string;
  repairId: string;
  subjectHashes: string[];
  verdict: "PASS" | "FAIL" | "ERROR";
  evidenceRefs: string[];
  createdAt: string;
}

export interface RunRound {
  round: number;
  startedAt: string;
  endedAt: string;
  artifacts: RunArtifact[];
  findings: Finding[];
  repairs: Repair[];
  regressions: Regression[];
  metrics: Record<string, number>;
}

export interface RunManifest {
  schemaVersion: "forgeproof.run-manifest.v1";
  runId: string;
  mode: SourceMode;
  input: {
    requirementCard: string;
    styleReference: string;
    requirementHash: string;
  };
  source: {
    evoforgeRevision: string;
    forgeproofRevision: string;
    bppRevision: string;
  };
  timing: { startedAt: string; endedAt: string };
  status: "RUNNING" | "ACCEPT" | "ESCALATE" | "FAILED";
  stateCoverage: {
    implemented: ControllerState[];
    visited: ControllerState[];
    terminal: "ACCEPT" | "ESCALATE" | "FAILED" | "RUNNING";
  };
  rounds: RunRound[];
  longRun: {
    startedAt: string;
    endedAt: string;
    unattendedMinutes: number;
    humanEventsBetweenRounds: number;
    checkpoints: Array<{ checkpointId: string; createdAt: string; requirementHash: string }>;
    recoveryEvents: Array<{ eventId: string; createdAt: string; checkpointId: string; outcome: "RESUMED" | "FAILED" }>;
    cost: { inputTokens: number; outputTokens: number; imageCalls: number; amount: number; currency: string };
    metricSeries: Array<{ timestamp: string; metric: string; value: number }>;
  };
  events: EvoEvent[];
  eventChain: { algorithm: "SHA-256"; eventCount: number; headHash: string };
}

export interface ValidationError {
  code: string;
  message: string;
  path?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
}

export interface ProofMetrics {
  implementedStateCount: number;
  successfulPathStateCount: number;
  escalateNegativeCovered: number;
  autonomousRounds: number;
  unattendedMinutes: number;
  humanEventsBetweenRounds: number;
  assetRegenerationCount: number;
  codeRepairCount: number;
  regressionPassCount: number;
  finalGatePassed: number;
}

export type ClaimKey =
  | "autonomous_loop"
  | "multimodal_asset_repair"
  | "interaction_code_repair"
  | "long_run_stability"
  | "state_coverage";

export interface ForgeProofProof {
  schemaVersion: "forgeproof.proof.v1";
  runId: string;
  sourceMode: SourceMode;
  manifestHash: string;
  computedAt: string;
  valid: boolean;
  metrics: ProofMetrics;
  claims: Array<{
    claimKey: ClaimKey;
    status: "PASS" | "FAIL" | "INCOMPLETE";
    ruleVersion: string;
    evidenceRefs: string[];
  }>;
  validationErrors: ValidationError[];
}
