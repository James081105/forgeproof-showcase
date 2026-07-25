import { OrchestratorError } from "./errors.ts";
import { normalizeScope } from "./path-scope.ts";
import type {
  AgentProviderName,
  AgentResult,
  AgentTask,
  AgentTaskKind,
  CapabilityReport,
  ProviderPolicy,
} from "./types.ts";

const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const OUTPUT_HASH_PATTERN = /^[a-f0-9]{64}$/i;
const TASK_KINDS = new Set<AgentTaskKind>([
  "ARCHITECTURE",
  "CODE",
  "TEST",
  "REVIEW",
  "RESEARCH",
  "DOCS",
  "RED_TEAM",
]);
export const PROVIDERS = new Set<AgentProviderName>(["CODEX", "CLAUDE_CLI"]);
const RESULT_STATUSES = new Set(["SUCCESS", "FAILED", "BLOCKED", "CANCELLED"]);
const TEST_STATUSES = new Set(["PASS", "FAIL", "SKIP"]);

export function validateAndNormalizeTask(task: AgentTask, globalChildLimit: number): AgentTask {
  if (!isPlainObject(task)) {
    throw new OrchestratorError("INVALID_TASK", "Task must be an object");
  }
  if (task.schemaVersion !== "forgeproof.task-envelope.v1") {
    throw new OrchestratorError("INVALID_TASK", "Unsupported task schemaVersion");
  }
  if (!isNonEmptyString(task.taskId) || !TASK_ID_PATTERN.test(task.taskId)) {
    throw new OrchestratorError("INVALID_TASK", "taskId does not match the task envelope contract");
  }
  if (task.parentTaskId !== undefined && task.parentTaskId !== null && !isNonEmptyString(task.parentTaskId)) {
    throw new OrchestratorError("INVALID_TASK", "parentTaskId must be a task ID or null");
  }
  boundedInteger(task.depth, 0, 16, "task.depth", "INVALID_TASK");
  if (!PROVIDERS.has(task.provider)) {
    throw new OrchestratorError("INVALID_TASK", "Task provider is not supported");
  }
  if (!isNonEmptyString(task.model) || !TASK_KINDS.has(task.kind)) {
    throw new OrchestratorError("INVALID_TASK", "Task model or kind is invalid");
  }
  if (!isNonEmptyString(task.baseSha)) {
    throw new OrchestratorError("INVALID_TASK", "Task baseSha is required");
  }
  validateStringArray(task.readSet, "readSet");
  validateStringArray(task.writeScope, "writeScope", true);
  validateStringArray(task.acceptance, "acceptance");
  if (task.acceptance.length === 0) {
    throw new OrchestratorError("INVALID_TASK", "Task acceptance cannot be empty");
  }
  if (!isIsoDate(task.deadlineAt)) {
    throw new OrchestratorError("INVALID_TASK", "Task deadlineAt must be an ISO-8601 timestamp");
  }
  boundedInteger(task.maxChildren, 0, globalChildLimit, "task.maxChildren", "INVALID_TASK");
  if (task.tokenBudget !== undefined) {
    boundedInteger(task.tokenBudget, 1, Number.MAX_SAFE_INTEGER, "task.tokenBudget", "INVALID_TASK");
  }
  if (task.retryLimit !== undefined) {
    boundedInteger(task.retryLimit, 0, 2, "task.retryLimit", "INVALID_TASK");
  }

  const normalizedScopes = task.writeScope.map(normalizeScope);
  if (new Set(normalizedScopes).size !== normalizedScopes.length) {
    throw new OrchestratorError("INVALID_TASK", "Task writeScope contains duplicates");
  }

  return structuredClone({
    ...task,
    parentTaskId: task.parentTaskId ?? null,
    readSet: [...task.readSet],
    writeScope: normalizedScopes,
    acceptance: [...task.acceptance],
  });
}

export function validateCapabilityReport(report: CapabilityReport): void {
  if (!isPlainObject(report) || !PROVIDERS.has(report.provider)) {
    throw new OrchestratorError("PROVIDER_UNAVAILABLE", "Capability report is malformed");
  }
  if (typeof report.available !== "boolean" || !isNonEmptyString(report.reportedModel)) {
    throw new OrchestratorError("PROVIDER_UNAVAILABLE", "Capability report is incomplete");
  }
  validateStringArray(report.capabilities, "capabilities", true, "PROVIDER_UNAVAILABLE");
  if (!isIsoDate(report.observedAt)) {
    throw new OrchestratorError("PROVIDER_UNAVAILABLE", "Capability report observedAt is invalid");
  }
}

export function validateAgentResult(value: unknown): AgentResult {
  if (!isPlainObject(value)) invalidResult("Result must be an object");
  const result = value as unknown as AgentResult;
  const allowedKeys = new Set([
    "schemaVersion", "taskId", "baseSha", "provider", "reportedModel", "status", "summary",
    "filesRead", "filesChanged", "commands", "testResults", "evidencePaths", "risks",
    "childIds", "usage", "timestamps", "outputHash",
  ]);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) invalidResult(`Unexpected result property ${key}`);
  }

  if (result.schemaVersion !== "forgeproof.agent-result.v1") invalidResult("Unsupported result schemaVersion");
  if (!isNonEmptyString(result.taskId) || !TASK_ID_PATTERN.test(result.taskId)) invalidResult("Invalid taskId");
  if (!isNonEmptyString(result.baseSha)) invalidResult("Invalid baseSha");
  if (!PROVIDERS.has(result.provider)) invalidResult("Invalid provider");
  if (!isNonEmptyString(result.reportedModel)) invalidResult("Invalid reportedModel");
  if (!RESULT_STATUSES.has(result.status)) invalidResult("Invalid status");
  if (!isNonEmptyString(result.summary)) invalidResult("Invalid summary");
  validateStringArray(result.filesRead, "filesRead", true, "INVALID_RESULT");
  validateStringArray(result.filesChanged, "filesChanged", true, "INVALID_RESULT");
  validateStringArray(result.commands, "commands", true, "INVALID_RESULT");
  validateStringArray(result.evidencePaths, "evidencePaths", true, "INVALID_RESULT");
  validateStringArray(result.risks, "risks", true, "INVALID_RESULT");
  validateStringArray(result.childIds, "childIds", true, "INVALID_RESULT");

  if (!Array.isArray(result.testResults)) invalidResult("testResults must be an array");
  for (const testResult of result.testResults) {
    if (
      !isPlainObject(testResult) ||
      Object.keys(testResult).some((key) => !["command", "status", "summary"].includes(key)) ||
      !isNonEmptyString(testResult.command) ||
      !TEST_STATUSES.has(testResult.status) ||
      !isNonEmptyString(testResult.summary)
    ) {
      invalidResult("A testResults entry is malformed");
    }
  }

  if (!isPlainObject(result.usage)) invalidResult("usage must be an object");
  if (Object.keys(result.usage).some((key) => !["inputTokens", "outputTokens", "totalTokens", "costUsd"].includes(key))) {
    invalidResult("usage contains unexpected properties");
  }
  nonNegativeInteger(result.usage.inputTokens, "usage.inputTokens");
  nonNegativeInteger(result.usage.outputTokens, "usage.outputTokens");
  nonNegativeInteger(result.usage.totalTokens, "usage.totalTokens");
  if (result.usage.totalTokens !== result.usage.inputTokens + result.usage.outputTokens) {
    invalidResult("usage.totalTokens must equal inputTokens plus outputTokens");
  }
  if (result.usage.costUsd !== undefined && (!Number.isFinite(result.usage.costUsd) || result.usage.costUsd < 0)) {
    invalidResult("usage.costUsd must be a non-negative finite number");
  }

  if (!isPlainObject(result.timestamps)) invalidResult("timestamps must be an object");
  if (Object.keys(result.timestamps).some((key) => !["startedAt", "completedAt"].includes(key))) {
    invalidResult("timestamps contains unexpected properties");
  }
  if (!isIsoDate(result.timestamps.startedAt) || !isIsoDate(result.timestamps.completedAt)) {
    invalidResult("Result timestamps must be ISO-8601 timestamps");
  }
  if (Date.parse(result.timestamps.completedAt) < Date.parse(result.timestamps.startedAt)) {
    invalidResult("completedAt precedes startedAt");
  }
  if (!isNonEmptyString(result.outputHash) || !OUTPUT_HASH_PATTERN.test(result.outputHash)) {
    invalidResult("outputHash must be a 64-character hexadecimal digest");
  }

  return structuredClone(result);
}

export function cloneProviderPolicies(
  policies: Record<AgentProviderName, ProviderPolicy>,
): Record<AgentProviderName, ProviderPolicy> {
  if (!isPlainObject(policies)) {
    throw new OrchestratorError("INVALID_CONFIGURATION", "providerPolicies are required");
  }

  const cloned = {} as Record<AgentProviderName, ProviderPolicy>;
  for (const provider of PROVIDERS) {
    const policy = policies[provider];
    if (!isPlainObject(policy)) {
      throw new OrchestratorError("INVALID_CONFIGURATION", `Missing policy for ${provider}`);
    }
    validateStringArray(policy.allowedModels, `${provider}.allowedModels`, true, "INVALID_CONFIGURATION");
    if (policy.allowedModels.length === 0) {
      throw new OrchestratorError("INVALID_CONFIGURATION", `${provider} must allow at least one model`);
    }
    const requiredCapabilities: Partial<Record<AgentTaskKind, string[]>> = {};
    if (policy.requiredCapabilities !== undefined) {
      if (!isPlainObject(policy.requiredCapabilities)) {
        throw new OrchestratorError("INVALID_CONFIGURATION", `${provider} capabilities policy is invalid`);
      }
      for (const [kind, capabilities] of Object.entries(policy.requiredCapabilities)) {
        if (!TASK_KINDS.has(kind as AgentTaskKind)) {
          throw new OrchestratorError("INVALID_CONFIGURATION", `Unknown task kind ${kind}`);
        }
        validateStringArray(capabilities, `${provider}.${kind}`, true, "INVALID_CONFIGURATION");
        requiredCapabilities[kind as AgentTaskKind] = [...capabilities];
      }
    }
    cloned[provider] = {
      allowedModels: [...policy.allowedModels],
      requiredCapabilities,
    };
  }
  return cloned;
}

function validateStringArray(
  value: unknown,
  field: string,
  unique = false,
  code: "INVALID_TASK" | "INVALID_RESULT" | "INVALID_CONFIGURATION" | "PROVIDER_UNAVAILABLE" = "INVALID_TASK",
): asserts value is string[] {
  if (!Array.isArray(value) || value.some((entry) => !isNonEmptyString(entry))) {
    throw new OrchestratorError(code, `${field} must be an array of non-empty strings`);
  }
  if (unique && new Set(value).size !== value.length) {
    throw new OrchestratorError(code, `${field} must not contain duplicates`);
  }
}

export function boundedInteger(
  value: number,
  min: number,
  max: number,
  field: string,
  code: "INVALID_CONFIGURATION" | "INVALID_TASK" = "INVALID_CONFIGURATION",
): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new OrchestratorError(code, `${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function nonNegativeInteger(value: unknown, field: string): void {
  if (!Number.isSafeInteger(value) || (value as number) < 0) invalidResult(`${field} must be non-negative`);
}

function invalidResult(message: string): never {
  throw new OrchestratorError("INVALID_RESULT", message);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isIsoDate(value: unknown): value is string {
  return isNonEmptyString(value) && Number.isFinite(Date.parse(value));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
