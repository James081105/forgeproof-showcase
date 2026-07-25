import type { IncomingHttpHeaders } from "node:http";

export type SourceMode = "LIVE" | "RECORDED_ACTUAL_RUN" | "OFFLINE_FIXTURE";

export interface RequirementInput {
  requirementText: string;
  styleText: string;
}

export interface RunHandle {
  runId: string;
  status: string;
  mode: SourceMode;
  createdAt: string;
}

export interface GatewayEvent {
  eventId: string;
  runId: string;
  seq: number;
  state: string;
  eventType: string;
  actor: string;
  round: number;
  createdAt: string;
  [key: string]: unknown;
}

export interface GatewayManifest {
  runId: string;
  mode: SourceMode;
  status: string;
  timing?: { startedAt?: string; endedAt?: string };
  stateCoverage?: {
    implemented?: string[];
    visited?: string[];
    terminal?: string;
  };
  rounds?: Array<Record<string, unknown>>;
  longRun?: Record<string, unknown>;
  events?: GatewayEvent[];
  [key: string]: unknown;
}

export interface GatewayRunSource {
  startRun(input: RequirementInput): Promise<RunHandle>;
  events(runId: string): AsyncIterable<GatewayEvent>;
  manifest(runId: string): Promise<GatewayManifest>;
  getRun?(runId: string): Promise<Record<string, unknown>>;
}

export interface ProofMetrics {
  autonomousRounds: number;
  humanEventsBetweenRounds: number;
  assetRegenerationCount: number;
  codeRepairCount: number;
  unattendedMinutes: number;
  finalGatePassed: number;
  [key: string]: number;
}

export interface GatewayProof {
  runId: string;
  sourceMode: SourceMode;
  manifestHash: string;
  valid: boolean;
  metrics: ProofMetrics;
  claims: Array<{
    claimKey: string;
    status: "PASS" | "FAIL" | "INCOMPLETE";
    ruleVersion?: string;
    evidenceRefs?: string[];
  }>;
  computedAt?: string;
  validationErrors?: Array<{ code: string; message: string }>;
  [key: string]: unknown;
}

export interface GatewayProofSource {
  getProof(runId: string): Promise<GatewayProof | null>;
}

export interface GatewayPublicEvidenceReference {
  slug: string;
  runId: string;
}

export interface GatewayPublicEvidenceSource {
  getBySlug(slug: string): Promise<GatewayPublicEvidenceReference | null>;
}

export type ProjectionStatus =
  | "PENDING"
  | "SENDING"
  | "ACKNOWLEDGED"
  | "RETRYABLE"
  | "DEAD_LETTER";

export interface SyncOutcome {
  status: ProjectionStatus;
  projectionId?: string;
  retryAfterMs?: number;
}

export interface PublicPassport {
  passportId?: string;
  slug: string;
  status: "PUBLISHED";
  url?: string;
}

export interface FinalizeOutcome {
  status: "PUBLISHED" | "INCOMPLETE" | "FAILED" | "PENDING";
  passport?: PublicPassport | null;
}

export interface GatewayProjectionService {
  sync(runId: string, proof: GatewayProof): Promise<SyncOutcome>;
  finalize(runId: string, proof: GatewayProof): Promise<FinalizeOutcome>;
  getPassport?(runId: string): Promise<PublicPassport | null>;
}

export type AdminAction = "SYNC" | "FINALIZE" | "DEMO_RESET";

export interface AuthorizationContext {
  headers: IncomingHttpHeaders;
  remoteAddress?: string | undefined;
}

export interface GatewayAuthorizer {
  authorize(context: AuthorizationContext, action: AdminAction): Promise<boolean> | boolean;
}

export interface DemoResetOutcome {
  resetId: string;
  healthy: boolean;
  checks?: Record<string, boolean>;
}

export interface GatewayDemoReset {
  reset(): Promise<DemoResetOutcome>;
}

export interface GatewayLogger {
  error(message: string, context?: Record<string, unknown>): void;
}

export interface RecordedEvidenceQuery {
  offset?: number;
  limit: number;
  tail?: number;
}

export interface GatewayRecordedEvidenceSource {
  summary(runId?: string): Promise<Record<string, unknown>>;
  events(query: RecordedEvidenceQuery): Promise<Record<string, unknown>>;
  metrics(query: RecordedEvidenceQuery): Promise<Record<string, unknown>>;
  recovery(query: RecordedEvidenceQuery): Promise<Record<string, unknown>>;
  launchLogs(stream: string, tail: number): Promise<Record<string, unknown>>;
}

export interface GatewayDependencies {
  runSource: GatewayRunSource;
  proofSource: GatewayProofSource;
  publicEvidenceSource?: GatewayPublicEvidenceSource;
  projection: GatewayProjectionService;
  authorizer?: GatewayAuthorizer;
  demoReset?: GatewayDemoReset;
  logger?: GatewayLogger;
  recordedEvidenceSource?: GatewayRecordedEvidenceSource;
}

export interface StaticFilesOptions {
  root: string;
  indexFile?: string;
  spaFallback?: boolean;
}

export interface GatewayOptions {
  staticFiles?: StaticFilesOptions;
  maxRequestBytes?: number;
}
