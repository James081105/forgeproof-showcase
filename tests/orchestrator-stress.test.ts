import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

// The production runner stays executable JavaScript; this test validates its runtime exports.
// @ts-expect-error The constrained stress artifact has no separate declaration file.
import * as stressModule from "../scripts/stress-orchestrator.mjs";

const {
  buildLogicalDag,
  inspectLogicalDag,
  measurePeakConcurrency,
  runBudgetExhaustionScenario,
  runChildLimitScenario,
  runGlobalBudgetOverrunScenario,
  runOrchestratorStress,
  runWriterLeaseScenario,
  verifyStressEvidence,
} = stressModule;

describe("orchestrator stress fixture", () => {
  it("constructs one connected, acyclic 500-node ternary DAG with unique IDs", () => {
    const tasks = buildLogicalDag({ count: 500, baseSha: "a".repeat(40) });
    const graph = inspectLogicalDag(tasks);

    assert.deepEqual(graph, {
      nodeCount: 500,
      uniqueTaskIds: true,
      rootCount: 1,
      edgeCount: 499,
      maxDepth: 6,
      maxDirectChildren: 3,
      orphanTaskIds: [],
      acyclic: true,
      connected: true,
    });
    assert.equal(new Set(tasks.map((task: { taskId: string }) => task.taskId)).size, 500);
  });

  it("executes 500 logical tasks in one process and recomputes the measured peak from raw intervals", async () => {
    const run = await runOrchestratorStress({
      logicalTaskCount: 500,
      workerSlots: 8,
      baseSha: "b".repeat(40),
    });

    assert.equal(run.logicalTaskCount, 500);
    assert.equal(run.completedTaskCount, 500);
    assert.equal(run.physicalProcessCount, 1);
    assert.equal(run.providerRequestCount, 0);
    assert.equal(run.modelInvocationCount, 0);
    assert.equal(run.realModelPeakConcurrency, null);
    assert.equal(run.realModelConcurrencyStatus, "NOT_RUN");
    assert.equal(run.intervals.length, 500);
    assert.equal(run.dag.nodes.length, 500);
    assert.deepEqual(run.nodeLimitProbe, {
      attemptedTaskId: "stress-500",
      code: "NODE_LIMIT_REACHED",
      nodeCountBefore: 500,
      nodeCountAfter: 500,
    });
    assert.ok(run.measuredPeakConcurrency > 1);
    assert.ok(run.measuredPeakConcurrency <= 8);
    assert.equal(
      run.peakLeaseConcurrency,
      measurePeakConcurrency(run.intervals, "leaseStartedOffsetNs", "leaseEndedOffsetNs"),
    );
    assert.equal(
      run.measuredPeakConcurrency,
      measurePeakConcurrency(run.intervals, "firstTokenOffsetNs", "lastTokenOffsetNs"),
    );
    assert.equal(run.claim, `500 个逻辑任务，实测峰值 ${run.measuredPeakConcurrency}`);
  });

  it("rejects a fourth direct child without mutating the existing edge set", () => {
    const result = runChildLimitScenario("f".repeat(40));
    assert.equal(result.fourthChildCode, "CHILD_LIMIT_REACHED");
    assert.deepEqual(result.childIdsBefore, ["stress-child-0", "stress-child-1", "stress-child-2"]);
    assert.deepEqual(result.childIdsAfter, result.childIdsBefore);
  });

  it("uses half-open interval semantics for overlap recomputation", () => {
    const intervals = [
      { start: "0", end: "10" },
      { start: "2", end: "4" },
      { start: "4", end: "8" },
    ];
    assert.equal(measurePeakConcurrency(intervals, "start", "end"), 2);
  });

  it("serializes overlapping writers, reaps expiry, and fences the stale lease", () => {
    const result = runWriterLeaseScenario("c".repeat(40));

    assert.equal(result.overlapConflictCode, "WRITE_SCOPE_CONFLICT");
    assert.deepEqual(result.reapedTaskIds, ["stress-writer-a"]);
    assert.equal(result.staleWriterCode, "LEASE_TOKEN_MISMATCH");
    assert.equal(result.fencingAdvanced, true);
    assert.ok(result.replacementFencingToken > result.oldFencingToken);
    assert.ok(result.formerlyBlockedFencingToken > result.replacementFencingToken);
  });

  it("stops creating downstream work when reservations exhaust the budget", () => {
    const result = runBudgetExhaustionScenario("d".repeat(40));

    assert.equal(result.totalTokenBudget, 3);
    assert.equal(result.reservedTokens, 3);
    assert.equal(result.remainingTokensBeforeRejectedCreation, 0);
    assert.equal(result.rejectedCreationCode, "BUDGET_EXHAUSTED");
    assert.equal(result.repeatedRejectedCreationCode, "BUDGET_EXHAUSTED");
    assert.equal(result.nodeCountAfterRejectedCreation, 2);
  });

  it("rejects an unreserved result that would cross the global token budget", () => {
    const result = runGlobalBudgetOverrunScenario("1".repeat(40));
    assert.equal(result.totalTokenBudget, 10);
    assert.equal(result.attemptedTotalTokens, 11);
    assert.equal(result.rejectedResultCode, "BUDGET_EXHAUSTED");
    assert.equal(result.spentTokensAfterRejection, 0);
    assert.equal(result.taskStateAfterRejection, "LEASED");
  });

  it("verifies the committed report and detects peak tampering", async () => {
    const report = JSON.parse(await readFile(
      new URL("../evidence/tasks/orchestrator-stress.json", import.meta.url),
      "utf8",
    ));
    const verification = verifyStressEvidence(report);
    assert.equal(verification.valid, true, verification.errors.join("; "));
    assert.equal(
      verification.recomputedPeakTokenConcurrency,
      report.stressRun.measuredPeakConcurrency,
    );

    const tampered = structuredClone(report);
    tampered.stressRun.measuredPeakConcurrency += 1;
    const rejected = verifyStressEvidence(tampered);
    assert.equal(rejected.valid, false);
    assert.ok(rejected.errors.includes("reported peak does not recompute"));
  });
});
