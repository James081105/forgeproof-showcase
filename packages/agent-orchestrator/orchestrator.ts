import { randomUUID } from "node:crypto";

import {
  boundedInteger,
  isNonEmptyString,
  validateAgentResult,
  validateAndNormalizeTask,
} from "./contract.ts";
import { OrchestratorError } from "./errors.ts";
import { pathMatchesScope, scopePatternsOverlap } from "./path-scope.ts";
import { ProviderPool } from "./provider-pool.ts";
import type {
  AgentProviderName,
  AgentResult,
  AgentTask,
  CapabilityReport,
  MergeQueueEntry,
  OrchestratorOptions,
  ProviderState,
  TaskLease,
  TaskSnapshot,
  TaskState,
} from "./types.ts";

interface InternalTask {
  task: AgentTask;
  state: TaskState;
  childIds: Set<string>;
  lease: TaskLease | null;
  result: AgentResult | null;
  reservedTokens: number;
}

export class AgentOrchestrator {
  readonly maxNodes: number;
  readonly maxDirectChildren: number;
  readonly defaultLeaseTtlMs: number;
  readonly totalTokenBudget: number;

  readonly #now: () => number;
  readonly #providerPool: ProviderPool;
  readonly #tasks = new Map<string, InternalTask>();
  readonly #mergeQueue: MergeQueueEntry[] = [];
  #reservedTokens = 0;
  #spentTokens = 0;
  #nextFencingToken = 1;

  constructor(options: OrchestratorOptions) {
    this.maxNodes = boundedInteger(options.maxNodes ?? 500, 1, 500, "maxNodes");
    this.maxDirectChildren = boundedInteger(
      options.maxDirectChildren ?? 3,
      1,
      3,
      "maxDirectChildren",
    );
    this.defaultLeaseTtlMs = boundedInteger(
      options.defaultLeaseTtlMs ?? 60_000,
      1,
      Number.MAX_SAFE_INTEGER,
      "defaultLeaseTtlMs",
    );
    this.totalTokenBudget = boundedInteger(
      options.totalTokenBudget ?? Number.MAX_SAFE_INTEGER,
      1,
      Number.MAX_SAFE_INTEGER,
      "totalTokenBudget",
    );
    this.#now = options.now ?? Date.now;
    this.#providerPool = new ProviderPool(options.providerPolicies);
  }

  get nodeCount(): number {
    return this.#tasks.size;
  }

  get spentTokens(): number {
    return this.#spentTokens;
  }

  get reservedTokens(): number {
    return this.#reservedTokens;
  }

  get remainingTokens(): number {
    return Math.max(0, this.totalTokenBudget - this.#spentTokens - this.#reservedTokens);
  }

  async probeProvider(
    provider: AgentProviderName,
    probe: () => Promise<CapabilityReport>,
  ): Promise<CapabilityReport> {
    return this.#providerPool.probe(provider, probe);
  }

  recordCapabilityReport(report: CapabilityReport, expectedProvider = report.provider): void {
    this.#providerPool.record(report, expectedProvider);
  }

  getProviderState(provider: AgentProviderName): Readonly<ProviderState> {
    return this.#providerPool.getState(provider);
  }

  registerTask(task: AgentTask): TaskSnapshot {
    const normalized = validateAndNormalizeTask(task, this.maxDirectChildren);

    if (this.#tasks.has(normalized.taskId)) {
      throw new OrchestratorError("TASK_ALREADY_EXISTS", `Task ${normalized.taskId} already exists`);
    }
    if (this.#tasks.size >= this.maxNodes) {
      throw new OrchestratorError(
        "NODE_LIMIT_REACHED",
        `Logical task limit of ${this.maxNodes} has been reached`,
      );
    }

    const parentId = normalized.parentTaskId ?? null;
    let parent: InternalTask | undefined;
    if (parentId === null) {
      if (normalized.depth !== 0) {
        throw new OrchestratorError("INVALID_GRAPH", "A root task must have depth 0");
      }
    } else {
      parent = this.#tasks.get(parentId);
      if (!parent) {
        throw new OrchestratorError("INVALID_GRAPH", `Parent task ${parentId} does not exist`);
      }
      if (parent.state === "COMPLETED") {
        throw new OrchestratorError("INVALID_GRAPH", `Completed task ${parentId} cannot add children`);
      }
      if (normalized.depth !== parent.task.depth + 1) {
        throw new OrchestratorError(
          "INVALID_GRAPH",
          `Task ${normalized.taskId} depth must be parent depth plus one`,
        );
      }
      const childLimit = Math.min(this.maxDirectChildren, parent.task.maxChildren);
      if (parent.childIds.size >= childLimit) {
        throw new OrchestratorError(
          "CHILD_LIMIT_REACHED",
          `Task ${parentId} already has ${childLimit} direct children`,
        );
      }
      this.#assertNoAncestor(normalized.taskId, parentId);
    }

    const reservation = normalized.tokenBudget ?? 0;
    if (this.remainingTokens === 0 || reservation > this.remainingTokens) {
      throw new OrchestratorError(
        "BUDGET_EXHAUSTED",
        `Token budget cannot reserve ${reservation} tokens for task ${normalized.taskId}`,
      );
    }

    const internal: InternalTask = {
      task: normalized,
      state: "PENDING",
      childIds: new Set(),
      lease: null,
      result: null,
      reservedTokens: reservation,
    };
    this.#tasks.set(normalized.taskId, internal);
    this.#reservedTokens += reservation;
    parent?.childIds.add(normalized.taskId);

    return snapshot(internal);
  }

  getTask(taskId: string): TaskSnapshot {
    return snapshot(this.#requireTask(taskId));
  }

  listTasks(): TaskSnapshot[] {
    return [...this.#tasks.values()].map(snapshot);
  }

  assertGraphIntegrity(): void {
    if (this.#tasks.size > this.maxNodes) {
      throw new OrchestratorError("INVALID_GRAPH", "Task graph exceeds its logical node limit");
    }

    for (const [taskId, node] of this.#tasks) {
      if (node.childIds.size > Math.min(this.maxDirectChildren, node.task.maxChildren)) {
        throw new OrchestratorError("INVALID_GRAPH", `Task ${taskId} exceeds its child limit`);
      }
      const parentId = node.task.parentTaskId ?? null;
      if (parentId === null) {
        if (node.task.depth !== 0) {
          throw new OrchestratorError("INVALID_GRAPH", `Root task ${taskId} has non-zero depth`);
        }
      } else {
        const parent = this.#tasks.get(parentId);
        if (!parent || !parent.childIds.has(taskId) || node.task.depth !== parent.task.depth + 1) {
          throw new OrchestratorError("INVALID_GRAPH", `Task ${taskId} has an invalid parent edge`);
        }
        this.#assertNoAncestor(taskId, parentId);
      }
    }
  }

  acquireLease(taskId: string, ownerId: string, ttlMs = this.defaultLeaseTtlMs): TaskLease {
    if (!isNonEmptyString(ownerId)) {
      throw new OrchestratorError("INVALID_TASK", "Lease ownerId must be a non-empty string");
    }
    boundedInteger(ttlMs, 1, Number.MAX_SAFE_INTEGER, "ttlMs");
    this.reapExpiredLeases();

    const node = this.#requireTask(taskId);
    if (node.state !== "PENDING") {
      throw new OrchestratorError("TASK_NOT_LEASABLE", `Task ${taskId} is ${node.state}`);
    }
    if (this.#spentTokens >= this.totalTokenBudget) {
      throw new OrchestratorError("BUDGET_EXHAUSTED", "Global token budget has been exhausted");
    }
    this.#providerPool.assertCanRun(node.task);
    this.#assertWriteScopesAvailable(node.task);

    const now = this.#now();
    const lease: TaskLease = {
      taskId,
      ownerId,
      token: randomUUID(),
      fencingToken: this.#nextFencingToken++,
      acquiredAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      writeScope: [...node.task.writeScope],
    };
    node.lease = lease;
    node.state = "LEASED";
    return structuredClone(lease);
  }

  renewLease(taskId: string, token: string, ttlMs = this.defaultLeaseTtlMs): TaskLease {
    boundedInteger(ttlMs, 1, Number.MAX_SAFE_INTEGER, "ttlMs");
    const node = this.#requireActiveLease(taskId, token);
    const now = this.#now();
    node.lease = {
      ...node.lease!,
      expiresAt: new Date(now + ttlMs).toISOString(),
    };
    return structuredClone(node.lease);
  }

  releaseLease(taskId: string, token: string): void {
    const node = this.#requireActiveLease(taskId, token);
    node.lease = null;
    node.state = "PENDING";
  }

  reapExpiredLeases(): string[] {
    const now = this.#now();
    const reaped: string[] = [];
    for (const [taskId, node] of this.#tasks) {
      if (node.state === "LEASED" && node.lease && Date.parse(node.lease.expiresAt) <= now) {
        node.lease = null;
        node.state = "PENDING";
        reaped.push(taskId);
      }
    }
    return reaped;
  }

  submitResult(taskId: string, token: string, result: unknown): AgentResult {
    const node = this.#requireActiveLease(taskId, token);
    const validated = validateAgentResult(result);
    this.#validateResultAgainstTask(node, validated);
    const availableForResult = this.totalTokenBudget
      - this.#spentTokens
      - (this.#reservedTokens - node.reservedTokens);
    if (validated.usage.totalTokens > availableForResult) {
      throw new OrchestratorError(
        "BUDGET_EXHAUSTED",
        `Result for task ${taskId} would exceed the global token budget`,
      );
    }

    const fencingToken = node.lease!.fencingToken;
    node.result = validated;
    node.lease = null;
    node.state = "COMPLETED";
    this.#reservedTokens -= node.reservedTokens;
    node.reservedTokens = 0;
    this.#spentTokens += validated.usage.totalTokens;

    if (validated.status === "SUCCESS" && validated.filesChanged.length > 0) {
      this.#mergeQueue.push({
        taskId,
        fencingToken,
        result: structuredClone(validated),
        enqueuedAt: new Date(this.#now()).toISOString(),
      });
    }

    return structuredClone(validated);
  }

  listMergeQueue(): MergeQueueEntry[] {
    return structuredClone(this.#mergeQueue);
  }

  dequeueMerge(): MergeQueueEntry | null {
    return structuredClone(this.#mergeQueue.shift() ?? null);
  }

  #assertWriteScopesAvailable(task: AgentTask): void {
    if (task.writeScope.length === 0) return;

    for (const node of this.#tasks.values()) {
      if (node.state !== "LEASED" || !node.lease || node.task.taskId === task.taskId) continue;
      for (const requested of task.writeScope) {
        for (const held of node.task.writeScope) {
          if (scopePatternsOverlap(requested, held)) {
            throw new OrchestratorError(
              "WRITE_SCOPE_CONFLICT",
              `Write scope ${requested} conflicts with task ${node.task.taskId} scope ${held}`,
            );
          }
        }
      }
    }
  }

  #validateResultAgainstTask(node: InternalTask, result: AgentResult): void {
    const task = node.task;
    if (result.taskId !== task.taskId) {
      throw new OrchestratorError("INVALID_RESULT", "Result taskId does not match its lease");
    }
    if (result.baseSha !== task.baseSha) {
      throw new OrchestratorError("INVALID_RESULT", "Result baseSha does not match its task");
    }
    if (result.provider !== task.provider) {
      throw new OrchestratorError("INVALID_RESULT", "Result provider does not match its task");
    }
    if (result.reportedModel !== task.model) {
      throw new OrchestratorError("INVALID_RESULT", "Result reportedModel does not match its task");
    }
    if (task.tokenBudget !== undefined && result.usage.totalTokens > task.tokenBudget) {
      throw new OrchestratorError("INVALID_RESULT", "Result usage exceeds the task token budget");
    }

    const expectedChildren = [...node.childIds].sort();
    const reportedChildren = [...result.childIds].sort();
    if (
      expectedChildren.length !== reportedChildren.length ||
      expectedChildren.some((childId, index) => childId !== reportedChildren[index])
    ) {
      throw new OrchestratorError("INVALID_RESULT", "Result childIds do not match direct children");
    }

    for (const changedPath of result.filesChanged) {
      if (!task.writeScope.some((scope) => pathMatchesScope(changedPath, scope))) {
        throw new OrchestratorError(
          "INVALID_RESULT",
          `Changed file ${changedPath} is outside the task writeScope`,
        );
      }
    }
  }

  #requireTask(taskId: string): InternalTask {
    const node = this.#tasks.get(taskId);
    if (!node) throw new OrchestratorError("TASK_NOT_FOUND", `Task ${taskId} does not exist`);
    return node;
  }

  #requireActiveLease(taskId: string, token: string): InternalTask {
    const node = this.#requireTask(taskId);
    if (node.state !== "LEASED" || !node.lease) {
      throw new OrchestratorError("LEASE_NOT_FOUND", `Task ${taskId} has no active lease`);
    }
    if (node.lease.token !== token) {
      throw new OrchestratorError("LEASE_TOKEN_MISMATCH", `Lease token for task ${taskId} is stale`);
    }
    if (Date.parse(node.lease.expiresAt) <= this.#now()) {
      node.lease = null;
      node.state = "PENDING";
      throw new OrchestratorError("LEASE_EXPIRED", `Lease for task ${taskId} has expired`);
    }
    return node;
  }

  #assertNoAncestor(taskId: string, parentId: string): void {
    const visited = new Set<string>([taskId]);
    let currentId: string | null = parentId;
    while (currentId !== null) {
      if (visited.has(currentId)) {
        throw new OrchestratorError("INVALID_GRAPH", `Parent edge for ${taskId} creates a cycle`);
      }
      visited.add(currentId);
      const current = this.#tasks.get(currentId);
      currentId = current?.task.parentTaskId ?? null;
    }
  }
}

function snapshot(node: InternalTask): TaskSnapshot {
  return {
    task: structuredClone(node.task),
    state: node.state,
    childIds: [...node.childIds],
    lease: structuredClone(node.lease),
    result: structuredClone(node.result),
  };
}
