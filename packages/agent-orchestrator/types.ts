export type AgentProviderName = "CODEX" | "CLAUDE_CLI";

export type AgentTaskKind =
  | "ARCHITECTURE"
  | "CODE"
  | "TEST"
  | "REVIEW"
  | "RESEARCH"
  | "DOCS"
  | "RED_TEAM";

export interface AgentTask {
  schemaVersion: "forgeproof.task-envelope.v1";
  taskId: string;
  parentTaskId?: string | null;
  depth: number;
  provider: AgentProviderName;
  model: string;
  kind: AgentTaskKind;
  baseSha: string;
  branch?: string | null;
  worktree?: string | null;
  readSet: string[];
  writeScope: string[];
  acceptance: string[];
  deadlineAt: string;
  maxChildren: number;
  tokenBudget?: number;
  retryLimit?: number;
}

export interface CapabilityReport {
  provider: AgentProviderName;
  available: boolean;
  reportedModel: string;
  capabilities: string[];
  observedAt: string;
}

export interface ProviderPolicy {
  allowedModels: string[];
  requiredCapabilities?: Partial<Record<AgentTaskKind, string[]>>;
}

export interface ProviderState {
  report: CapabilityReport | null;
  failure: string | null;
}

export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd?: number;
}

export interface AgentTimestamps {
  startedAt: string;
  completedAt: string;
}

export interface AgentTestResult {
  command: string;
  status: "PASS" | "FAIL" | "SKIP";
  summary: string;
}

export interface AgentResult {
  schemaVersion: "forgeproof.agent-result.v1";
  taskId: string;
  baseSha: string;
  provider: AgentProviderName;
  reportedModel: string;
  status: "SUCCESS" | "FAILED" | "BLOCKED" | "CANCELLED";
  summary: string;
  filesRead: string[];
  filesChanged: string[];
  commands: string[];
  testResults: AgentTestResult[];
  evidencePaths: string[];
  risks: string[];
  childIds: string[];
  usage: AgentUsage;
  timestamps: AgentTimestamps;
  outputHash: string;
}

export interface TaskLease {
  taskId: string;
  ownerId: string;
  token: string;
  fencingToken: number;
  acquiredAt: string;
  expiresAt: string;
  writeScope: string[];
}

export interface MergeQueueEntry {
  taskId: string;
  fencingToken: number;
  result: AgentResult;
  enqueuedAt: string;
}

export type TaskState = "PENDING" | "LEASED" | "COMPLETED";

export interface TaskSnapshot {
  task: AgentTask;
  state: TaskState;
  childIds: string[];
  lease: TaskLease | null;
  result: AgentResult | null;
}

export interface OrchestratorOptions {
  maxNodes?: number;
  maxDirectChildren?: number;
  defaultLeaseTtlMs?: number;
  totalTokenBudget?: number;
  providerPolicies: Record<AgentProviderName, ProviderPolicy>;
  now?: () => number;
}
