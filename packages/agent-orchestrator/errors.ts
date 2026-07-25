export type OrchestratorErrorCode =
  | "INVALID_CONFIGURATION"
  | "INVALID_TASK"
  | "TASK_NOT_FOUND"
  | "TASK_ALREADY_EXISTS"
  | "NODE_LIMIT_REACHED"
  | "CHILD_LIMIT_REACHED"
  | "INVALID_GRAPH"
  | "BUDGET_EXHAUSTED"
  | "PROVIDER_UNAVAILABLE"
  | "MODEL_MISMATCH"
  | "CAPABILITY_MISSING"
  | "TASK_NOT_LEASABLE"
  | "WRITE_SCOPE_CONFLICT"
  | "LEASE_NOT_FOUND"
  | "LEASE_EXPIRED"
  | "LEASE_TOKEN_MISMATCH"
  | "INVALID_RESULT";

export class OrchestratorError extends Error {
  readonly code: OrchestratorErrorCode;

  constructor(code: OrchestratorErrorCode, message: string) {
    super(message);
    this.name = "OrchestratorError";
    this.code = code;
  }
}
