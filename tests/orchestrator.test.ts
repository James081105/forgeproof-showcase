import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  AgentOrchestrator,
  OrchestratorError,
  type AgentResult,
  type AgentTask,
  type OrchestratorOptions,
} from "../packages/agent-orchestrator/index.ts";

const BASE_SHA = "ffe6798a44874a6c155e60d80e5c8fb1f38f0017";
const DEADLINE = "2026-07-25T12:00:00.000Z";

function options(overrides: Partial<OrchestratorOptions> = {}): OrchestratorOptions {
  return {
    providerPolicies: {
      CODEX: {
        allowedModels: ["gpt-5.6-sol"],
        requiredCapabilities: { CODE: ["typescript", "structured-result"] },
      },
      CLAUDE_CLI: {
        allowedModels: ["step-explore"],
        requiredCapabilities: { CODE: ["typescript", "structured-result"] },
      },
    },
    ...overrides,
  };
}

function task(
  taskId: string,
  overrides: Partial<AgentTask> = {},
): AgentTask {
  return {
    schemaVersion: "forgeproof.task-envelope.v1",
    taskId,
    parentTaskId: null,
    depth: 0,
    provider: "CODEX",
    model: "gpt-5.6-sol",
    kind: "CODE",
    baseSha: BASE_SHA,
    readSet: ["docs/**"],
    writeScope: [],
    acceptance: ["offline fixture invariant remains explicit"],
    deadlineAt: DEADLINE,
    maxChildren: 3,
    ...overrides,
  };
}

function activateCodex(orchestrator: AgentOrchestrator, model = "gpt-5.6-sol", capabilities = ["typescript", "structured-result"]): void {
  orchestrator.recordCapabilityReport({
    provider: "CODEX",
    available: true,
    reportedModel: model,
    capabilities,
    observedAt: "2026-07-25T08:00:00.000Z",
  });
}

function result(taskId: string, overrides: Partial<AgentResult> = {}): AgentResult {
  return {
    schemaVersion: "forgeproof.agent-result.v1",
    taskId,
    baseSha: BASE_SHA,
    provider: "CODEX",
    reportedModel: "gpt-5.6-sol",
    status: "SUCCESS",
    summary: "Implemented and verified against OFFLINE_FIXTURE contracts.",
    filesRead: ["docs/05-agent-orchestration.md"],
    filesChanged: [],
    commands: ["node --test tests/orchestrator.test.ts"],
    testResults: [{ command: "node --test", status: "PASS", summary: "All tests passed" }],
    evidencePaths: [],
    risks: ["No live provider throughput claim is made"],
    childIds: [],
    usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, costUsd: 0 },
    timestamps: {
      startedAt: "2026-07-25T08:00:00.000Z",
      completedAt: "2026-07-25T08:01:00.000Z",
    },
    outputHash: "a".repeat(64),
    ...overrides,
  };
}

function expectCode(code: OrchestratorError["code"]): (error: unknown) => boolean {
  return (error) => error instanceof OrchestratorError && error.code === code;
}

describe("logical task graph", () => {
  it("admits no more than 500 logical nodes", () => {
    const orchestrator = new AgentOrchestrator(options());
    for (let index = 0; index < 500; index += 1) {
      orchestrator.registerTask(task(`node-${index}`));
    }

    assert.equal(orchestrator.nodeCount, 500);
    assert.throws(() => orchestrator.registerTask(task("node-500")), expectCode("NODE_LIMIT_REACHED"));
  });

  it("enforces three direct children, one existing parent, depth, and an acyclic graph", () => {
    const orchestrator = new AgentOrchestrator(options());
    orchestrator.registerTask(task("root-node"));
    for (let index = 0; index < 3; index += 1) {
      orchestrator.registerTask(task(`child-${index}`, { parentTaskId: "root-node", depth: 1 }));
    }

    assert.throws(
      () => orchestrator.registerTask(task("child-3", { parentTaskId: "root-node", depth: 1 })),
      expectCode("CHILD_LIMIT_REACHED"),
    );
    assert.throws(
      () => orchestrator.registerTask(task("orphan", { parentTaskId: "missing", depth: 1 })),
      expectCode("INVALID_GRAPH"),
    );
    assert.throws(
      () => orchestrator.registerTask(task("bad-depth", { parentTaskId: "child-0", depth: 4 })),
      expectCode("INVALID_GRAPH"),
    );
    assert.doesNotThrow(() => orchestrator.assertGraphIntegrity());
  });
});

describe("writer leases", () => {
  it("serializes overlapping paths, reclaims expired leases, and fences the former writer", () => {
    let now = Date.parse("2026-07-25T08:00:00.000Z");
    const orchestrator = new AgentOrchestrator(options({ now: () => now, defaultLeaseTtlMs: 1_000 }));
    activateCodex(orchestrator);
    orchestrator.registerTask(task("writer-one", { writeScope: ["packages/agent-orchestrator/**"] }));
    orchestrator.registerTask(task("writer-two", { writeScope: ["packages/agent-orchestrator/orchestrator.ts"] }));

    const oldLease = orchestrator.acquireLease("writer-one", "worker-a");
    assert.throws(
      () => orchestrator.acquireLease("writer-two", "worker-b"),
      expectCode("WRITE_SCOPE_CONFLICT"),
    );

    now += 1_001;
    const newLease = orchestrator.acquireLease("writer-two", "worker-b");
    assert.ok(newLease.fencingToken > oldLease.fencingToken);
    assert.throws(
      () => orchestrator.submitResult("writer-one", oldLease.token, result("writer-one")),
      expectCode("LEASE_NOT_FOUND"),
    );
  });
});

describe("budget and provider gates", () => {
  it("stops downstream task creation when reservations consume the global budget", () => {
    const orchestrator = new AgentOrchestrator(options({ totalTokenBudget: 100 }));
    orchestrator.registerTask(task("budget-root", { tokenBudget: 60 }));
    orchestrator.registerTask(task("budget-child", { parentTaskId: "budget-root", depth: 1, tokenBudget: 40 }));

    assert.equal(orchestrator.remainingTokens, 0);
    assert.throws(
      () => orchestrator.registerTask(task("budget-over", { parentTaskId: "budget-root", depth: 1, tokenBudget: 1 })),
      expectCode("BUDGET_EXHAUSTED"),
    );
    assert.throws(
      () => orchestrator.registerTask(task("budget-unreserved", { parentTaskId: "budget-root", depth: 1 })),
      expectCode("BUDGET_EXHAUSTED"),
    );
  });

  it("fails closed on an unprobed provider, reported model mismatch, or missing capability", () => {
    const unprobed = new AgentOrchestrator(options());
    unprobed.registerTask(task("unprobed-task"));
    assert.throws(
      () => unprobed.acquireLease("unprobed-task", "worker"),
      expectCode("PROVIDER_UNAVAILABLE"),
    );

    const wrongModel = new AgentOrchestrator(options());
    activateCodex(wrongModel, "unexpected-model");
    wrongModel.registerTask(task("wrong-model"));
    assert.throws(
      () => wrongModel.acquireLease("wrong-model", "worker"),
      expectCode("MODEL_MISMATCH"),
    );

    const missingCapability = new AgentOrchestrator(options());
    activateCodex(missingCapability, "gpt-5.6-sol", ["typescript"]);
    missingCapability.registerTask(task("missing-cap"));
    assert.throws(
      () => missingCapability.acquireLease("missing-cap", "worker"),
      expectCode("CAPABILITY_MISSING"),
    );
  });

  it("removes a provider from the scheduling pool when its probe fails", async () => {
    const orchestrator = new AgentOrchestrator(options());
    await assert.rejects(
      orchestrator.probeProvider("CLAUDE_CLI", async () => {
        throw new Error("probe timeout");
      }),
      /probe timeout/,
    );
    assert.equal(orchestrator.getProviderState("CLAUDE_CLI").failure, "PROBE_FAILED");
  });
});

describe("task result gate", () => {
  it("keeps malformed or out-of-scope results out of the merge queue", () => {
    const orchestrator = new AgentOrchestrator(options());
    activateCodex(orchestrator);
    orchestrator.registerTask(task("result-task", { writeScope: ["packages/agent-orchestrator/**"] }));
    const lease = orchestrator.acquireLease("result-task", "worker");

    const malformed = { ...result("result-task"), outputHash: "not-a-hash" };
    assert.throws(
      () => orchestrator.submitResult("result-task", lease.token, malformed),
      expectCode("INVALID_RESULT"),
    );
    assert.equal(orchestrator.listMergeQueue().length, 0);
    assert.equal(orchestrator.getTask("result-task").state, "LEASED");

    const nestedExtra = result("result-task") as AgentResult & {
      testResults: Array<AgentResult["testResults"][number] & { fabricated: boolean }>;
    };
    nestedExtra.testResults = [{ ...nestedExtra.testResults[0]!, fabricated: true }];
    assert.throws(
      () => orchestrator.submitResult("result-task", lease.token, nestedExtra),
      expectCode("INVALID_RESULT"),
    );

    assert.throws(
      () => orchestrator.submitResult("result-task", lease.token, result("result-task", { filesChanged: ["package.json"] })),
      expectCode("INVALID_RESULT"),
    );
    assert.equal(orchestrator.listMergeQueue().length, 0);
  });

  it("queues only a schema-valid successful writer result and accounts actual usage", () => {
    const orchestrator = new AgentOrchestrator(options({ totalTokenBudget: 100 }));
    activateCodex(orchestrator);
    orchestrator.registerTask(task("merge-task", { writeScope: ["packages/agent-orchestrator/**"], tokenBudget: 50 }));
    const lease = orchestrator.acquireLease("merge-task", "worker");
    const valid = result("merge-task", {
      filesChanged: ["packages/agent-orchestrator/index.ts"],
      usage: { inputTokens: 12, outputTokens: 18, totalTokens: 30 },
    });

    orchestrator.submitResult("merge-task", lease.token, valid);
    assert.equal(orchestrator.getTask("merge-task").state, "COMPLETED");
    assert.equal(orchestrator.spentTokens, 30);
    assert.equal(orchestrator.reservedTokens, 0);
    assert.equal(orchestrator.listMergeQueue().length, 1);
    assert.equal(orchestrator.dequeueMerge()?.taskId, "merge-task");
  });
});
