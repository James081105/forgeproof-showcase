import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

import {
  AgentOrchestrator,
  OrchestratorError,
} from "../packages/agent-orchestrator/index.ts";

const LOGICAL_TASK_LIMIT = 500;
const DEFAULT_WORKER_SLOTS = 12;
const FIXTURE_MODEL = "gpt-5.6-sol";
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const DEFAULT_OUTPUT = path.join(REPO_ROOT, "evidence", "tasks", "orchestrator-stress.json");

export function buildLogicalDag({
  count = LOGICAL_TASK_LIMIT,
  baseSha = "0".repeat(40),
  deadlineAt = new Date(Date.now() + 60 * 60 * 1000).toISOString(),
} = {}) {
  if (!Number.isSafeInteger(count) || count < 1 || count > LOGICAL_TASK_LIMIT) {
    throw new RangeError(`count must be between 1 and ${LOGICAL_TASK_LIMIT}`);
  }

  const tasks = [];
  for (let index = 0; index < count; index += 1) {
    const parentIndex = index === 0 ? null : Math.floor((index - 1) / 3);
    const parent = parentIndex === null ? null : tasks[parentIndex];
    tasks.push({
      schemaVersion: "forgeproof.task-envelope.v1",
      taskId: `stress-${String(index).padStart(3, "0")}`,
      parentTaskId: parent?.taskId ?? null,
      depth: parent ? parent.depth + 1 : 0,
      provider: "CODEX",
      model: FIXTURE_MODEL,
      kind: "TEST",
      baseSha,
      readSet: ["packages/agent-orchestrator/**"],
      writeScope: [],
      acceptance: ["in-process orchestration fixture completes without a live provider"],
      deadlineAt,
      maxChildren: 3,
      tokenBudget: 1,
      retryLimit: 0,
    });
  }
  return tasks;
}

export function inspectLogicalDag(tasks) {
  const ids = new Set(tasks.map((task) => task.taskId));
  const roots = tasks.filter((task) => task.parentTaskId === null);
  const childrenByParent = new Map(tasks.map((task) => [task.taskId, []]));
  const orphanTaskIds = [];

  for (const task of tasks) {
    if (task.parentTaskId === null) continue;
    const children = childrenByParent.get(task.parentTaskId);
    if (!children) orphanTaskIds.push(task.taskId);
    else children.push(task.taskId);
  }

  const seen = new Set();
  const active = new Set();
  let acyclic = true;
  const visit = (taskId) => {
    if (active.has(taskId)) {
      acyclic = false;
      return;
    }
    if (seen.has(taskId)) return;
    active.add(taskId);
    for (const childId of childrenByParent.get(taskId) ?? []) visit(childId);
    active.delete(taskId);
    seen.add(taskId);
  };
  for (const root of roots) visit(root.taskId);

  const directChildCounts = [...childrenByParent.values()].map((children) => children.length);
  const maxDirectChildren = Math.max(0, ...directChildCounts);
  const edgeCount = directChildCounts.reduce((sum, count) => sum + count, 0);
  const maxDepth = Math.max(0, ...tasks.map((task) => task.depth));
  const uniqueTaskIds = ids.size === tasks.length;
  const connected = roots.length === 1 && seen.size === tasks.length;

  return {
    nodeCount: tasks.length,
    uniqueTaskIds,
    rootCount: roots.length,
    edgeCount,
    maxDepth,
    maxDirectChildren,
    orphanTaskIds,
    acyclic,
    connected,
  };
}

export function measurePeakConcurrency(intervals, startKey, endKey) {
  const events = [];
  for (const interval of intervals) {
    const start = BigInt(interval[startKey]);
    const end = BigInt(interval[endKey]);
    if (end <= start) throw new Error(`${endKey} must be later than ${startKey}`);
    events.push({ at: start, delta: 1 });
    events.push({ at: end, delta: -1 });
  }

  // Intervals are half-open: an ending interval does not overlap one starting at the same tick.
  events.sort((left, right) => {
    if (left.at < right.at) return -1;
    if (left.at > right.at) return 1;
    return left.delta - right.delta;
  });

  let active = 0;
  let peak = 0;
  for (const event of events) {
    active += event.delta;
    if (active < 0) throw new Error("interval sweep became negative");
    peak = Math.max(peak, active);
  }
  if (active !== 0) throw new Error("interval sweep did not return to zero");
  return peak;
}

export async function runOrchestratorStress({
  logicalTaskCount = LOGICAL_TASK_LIMIT,
  workerSlots = DEFAULT_WORKER_SLOTS,
  baseSha = "0".repeat(40),
} = {}) {
  if (!Number.isSafeInteger(workerSlots) || workerSlots < 1) {
    throw new RangeError("workerSlots must be a positive integer");
  }

  const startedAt = new Date().toISOString();
  const originNs = process.hrtime.bigint();
  const originWallMs = Date.now();
  const elapsedNs = () => process.hrtime.bigint() - originNs;
  const offsetToIso = (offset) => new Date(originWallMs + Number(offset) / 1_000_000).toISOString();
  const orchestrator = createOrchestrator({ totalTokenBudget: logicalTaskCount });
  activateFixtureProvider(orchestrator);
  const tasks = buildLogicalDag({ count: logicalTaskCount, baseSha });
  for (const task of tasks) orchestrator.registerTask(task);
  orchestrator.assertGraphIntegrity();
  const nodeCountBeforeLimitProbe = orchestrator.nodeCount;
  const overflowTask = buildLogicalDag({ count: 1, baseSha })[0];
  overflowTask.taskId = "stress-500";
  const nodeLimitCode = captureErrorCode(() => orchestrator.registerTask(overflowTask));
  const nodeLimitProbe = {
    attemptedTaskId: overflowTask.taskId,
    code: nodeLimitCode,
    nodeCountBefore: nodeCountBeforeLimitProbe,
    nodeCountAfter: orchestrator.nodeCount,
  };

  const graph = inspectLogicalDag(tasks);
  assertGraphReport(graph, logicalTaskCount);
  const intervals = [];
  let cursor = 0;
  const activeWorkers = Math.min(workerSlots, logicalTaskCount);

  const workers = Array.from({ length: activeWorkers }, (_, workerIndex) => (async () => {
    while (cursor < tasks.length) {
      const task = tasks[cursor];
      cursor += 1;
      if (!task) return;

      const lease = orchestrator.acquireLease(task.taskId, `in-process-worker-${workerIndex}`);
      const leaseStartedOffsetNs = elapsedNs();
      await sleep(1);
      const firstTokenOffsetNs = elapsedNs();
      await sleep(2 + (cursor % 3));
      const lastTokenOffsetNs = elapsedNs();
      const snapshot = orchestrator.getTask(task.taskId);
      const inputHash = sha256(task);
      const resultOutputHash = sha256({
        taskId: task.taskId,
        workerIndex,
        firstTokenOffsetNs: firstTokenOffsetNs.toString(),
        lastTokenOffsetNs: lastTokenOffsetNs.toString(),
      });
      const result = {
        schemaVersion: "forgeproof.agent-result.v1",
        taskId: task.taskId,
        baseSha,
        provider: "CODEX",
        reportedModel: FIXTURE_MODEL,
        status: "SUCCESS",
        summary: "Completed one in-process orchestration work item; no provider request was made.",
        filesRead: ["packages/agent-orchestrator/orchestrator.ts"],
        filesChanged: [],
        commands: ["in-process deterministic orchestration workload"],
        testResults: [{
          command: "in-process work item",
          status: "PASS",
          summary: "Lease acquisition and result submission completed.",
        }],
        evidencePaths: ["evidence/tasks/orchestrator-stress.json"],
        risks: ["Timing markers are synthetic workload markers, not model tokens."],
        childIds: snapshot.childIds,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 },
        timestamps: {
          startedAt: offsetToIso(firstTokenOffsetNs),
          completedAt: offsetToIso(lastTokenOffsetNs),
        },
        outputHash: resultOutputHash,
      };
      orchestrator.submitResult(task.taskId, lease.token, result);
      const leaseEndedOffsetNs = elapsedNs();

      intervals.push({
        taskId: task.taskId,
        workerId: `in-process-worker-${workerIndex}`,
        leaseIdHash: sha256(lease.token),
        fencingToken: lease.fencingToken,
        leaseAcquiredAt: lease.acquiredAt,
        leaseStartedAt: offsetToIso(leaseStartedOffsetNs),
        firstTokenAt: offsetToIso(firstTokenOffsetNs),
        lastTokenAt: offsetToIso(lastTokenOffsetNs),
        leaseEndedAt: offsetToIso(leaseEndedOffsetNs),
        leaseStartedOffsetNs: leaseStartedOffsetNs.toString(),
        firstTokenOffsetNs: firstTokenOffsetNs.toString(),
        lastTokenOffsetNs: lastTokenOffsetNs.toString(),
        leaseEndedOffsetNs: leaseEndedOffsetNs.toString(),
        terminalState: orchestrator.getTask(task.taskId).state,
        inputHash,
        outputHash: resultOutputHash,
      });
    }
  })());
  await Promise.all(workers);

  intervals.sort((left, right) => left.taskId.localeCompare(right.taskId));
  const peakLeaseConcurrency = measurePeakConcurrency(
    intervals,
    "leaseStartedOffsetNs",
    "leaseEndedOffsetNs",
  );
  const peakTokenConcurrency = measurePeakConcurrency(
    intervals,
    "firstTokenOffsetNs",
    "lastTokenOffsetNs",
  );
  const completedTaskCount = orchestrator.listTasks()
    .filter((snapshot) => snapshot.state === "COMPLETED").length;
  const completedAt = new Date().toISOString();
  const executionsByTaskId = new Map(intervals.map((interval) => [interval.taskId, interval]));
  const dag = {
    rootTaskId: tasks[0]?.taskId ?? null,
    nodes: tasks.map((task) => {
      const execution = executionsByTaskId.get(task.taskId);
      return {
        taskId: task.taskId,
        parentTaskId: task.parentTaskId,
        depth: task.depth,
        childTaskIds: orchestrator.getTask(task.taskId).childIds,
        inputHash: execution?.inputHash ?? null,
        outputHash: execution?.outputHash ?? null,
      };
    }),
  };

  return {
    mode: "IN_PROCESS_SYNTHETIC_WORKLOAD",
    claim: `${logicalTaskCount} 个逻辑任务，实测峰值 ${peakTokenConcurrency}`,
    qualification: "The peak is in-process synthetic workload overlap, not live provider concurrency.",
    intervalSemantics: "Half-open monotonic intervals; firstTokenAt/lastTokenAt are synthetic work markers, not provider tokens.",
    logicalTaskCount,
    physicalProcessCount: 1,
    providerRequestCount: 0,
    modelInvocationCount: 0,
    realModelPeakConcurrency: null,
    realModelConcurrencyStatus: "NOT_RUN",
    workerSlotCount: activeWorkers,
    completedTaskCount,
    startedAt,
    completedAt,
    durationMs: Number(elapsedNs()) / 1_000_000,
    measuredPeakConcurrency: peakTokenConcurrency,
    peakLeaseConcurrency,
    peakTokenConcurrency,
    graph,
    dag,
    nodeLimitProbe,
    intervals,
  };
}

export function runChildLimitScenario(baseSha = "0".repeat(40)) {
  const orchestrator = createOrchestrator();
  const root = buildLogicalDag({ count: 1, baseSha })[0];
  root.taskId = "stress-child-root";
  orchestrator.registerTask(root);
  for (let index = 0; index < 3; index += 1) {
    const child = buildLogicalDag({ count: 1, baseSha })[0];
    child.taskId = `stress-child-${index}`;
    child.parentTaskId = root.taskId;
    child.depth = 1;
    orchestrator.registerTask(child);
  }
  const childIdsBefore = orchestrator.getTask(root.taskId).childIds;
  const fourth = buildLogicalDag({ count: 1, baseSha })[0];
  fourth.taskId = "stress-child-3";
  fourth.parentTaskId = root.taskId;
  fourth.depth = 1;
  const fourthChildCode = captureErrorCode(() => orchestrator.registerTask(fourth));
  return {
    parentTaskId: root.taskId,
    attemptedTaskId: fourth.taskId,
    childIdsBefore,
    childIdsAfter: orchestrator.getTask(root.taskId).childIds,
    fourthChildCode,
  };
}

export function runWriterLeaseScenario(baseSha = "0".repeat(40)) {
  let now = Date.parse("2026-07-25T08:00:00.000Z");
  const orchestrator = createOrchestrator({
    totalTokenBudget: 10,
    defaultLeaseTtlMs: 1_000,
    now: () => now,
  });
  activateFixtureProvider(orchestrator);
  const [writerA, writerB] = buildLogicalDag({ count: 2, baseSha });
  writerA.taskId = "stress-writer-a";
  writerA.parentTaskId = null;
  writerA.depth = 0;
  writerA.writeScope = ["packages/agent-orchestrator/**"];
  writerB.taskId = "stress-writer-b";
  writerB.parentTaskId = null;
  writerB.depth = 0;
  writerB.writeScope = ["packages/agent-orchestrator/orchestrator.ts"];
  orchestrator.registerTask(writerA);
  orchestrator.registerTask(writerB);

  const oldLease = orchestrator.acquireLease(writerA.taskId, "writer-old");
  const overlapConflictCode = captureErrorCode(() => {
    orchestrator.acquireLease(writerB.taskId, "writer-conflict");
  });
  now += 1_001;
  const reapedTaskIds = orchestrator.reapExpiredLeases();
  const replacementLease = orchestrator.acquireLease(writerA.taskId, "writer-replacement");
  const staleWriterCode = captureErrorCode(() => {
    orchestrator.releaseLease(writerA.taskId, oldLease.token);
  });
  orchestrator.releaseLease(writerA.taskId, replacementLease.token);
  const formerlyBlockedLease = orchestrator.acquireLease(writerB.taskId, "writer-after-reap");

  return {
    overlapConflictCode,
    reapedTaskIds,
    staleWriterCode,
    oldFencingToken: oldLease.fencingToken,
    replacementFencingToken: replacementLease.fencingToken,
    formerlyBlockedFencingToken: formerlyBlockedLease.fencingToken,
    fencingAdvanced: replacementLease.fencingToken > oldLease.fencingToken,
  };
}

export function runBudgetExhaustionScenario(baseSha = "0".repeat(40)) {
  const orchestrator = createOrchestrator({ totalTokenBudget: 3 });
  const [root, child, rejected] = buildLogicalDag({ count: 3, baseSha });
  root.taskId = "stress-budget-root";
  root.tokenBudget = 2;
  child.taskId = "stress-budget-child";
  child.parentTaskId = root.taskId;
  child.tokenBudget = 1;
  rejected.taskId = "stress-budget-rejected";
  rejected.parentTaskId = root.taskId;
  delete rejected.tokenBudget;
  orchestrator.registerTask(root);
  orchestrator.registerTask(child);
  const remainingTokensBeforeRejectedCreation = orchestrator.remainingTokens;
  const rejectedCreationCode = captureErrorCode(() => orchestrator.registerTask(rejected));
  const reservedRejected = buildLogicalDag({ count: 1, baseSha })[0];
  reservedRejected.taskId = "stress-budget-reserved-rejected";
  reservedRejected.parentTaskId = root.taskId;
  reservedRejected.depth = 1;
  reservedRejected.tokenBudget = 1;
  const repeatedRejectedCreationCode = captureErrorCode(() => orchestrator.registerTask(reservedRejected));

  return {
    totalTokenBudget: orchestrator.totalTokenBudget,
    reservedTokens: orchestrator.reservedTokens,
    remainingTokensBeforeRejectedCreation,
    rejectedCreationCode,
    repeatedRejectedCreationCode,
    nodeCountAfterRejectedCreation: orchestrator.nodeCount,
  };
}

export function runGlobalBudgetOverrunScenario(baseSha = "0".repeat(40)) {
  const orchestrator = createOrchestrator({ totalTokenBudget: 10 });
  activateFixtureProvider(orchestrator);
  const task = buildLogicalDag({ count: 1, baseSha })[0];
  task.taskId = "stress-unreserved-overrun";
  delete task.tokenBudget;
  orchestrator.registerTask(task);
  const lease = orchestrator.acquireLease(task.taskId, "budget-worker");
  const rejectedResult = {
    schemaVersion: "forgeproof.agent-result.v1",
    taskId: task.taskId,
    baseSha,
    provider: "CODEX",
    reportedModel: FIXTURE_MODEL,
    status: "SUCCESS",
    summary: "Budget overrun probe result.",
    filesRead: [],
    filesChanged: [],
    commands: [],
    testResults: [],
    evidencePaths: [],
    risks: [],
    childIds: [],
    usage: { inputTokens: 5, outputTokens: 6, totalTokens: 11, costUsd: 0 },
    timestamps: {
      startedAt: "2026-07-25T08:00:00.000Z",
      completedAt: "2026-07-25T08:00:01.000Z",
    },
    outputHash: "e".repeat(64),
  };
  const rejectedResultCode = captureErrorCode(() => {
    orchestrator.submitResult(task.taskId, lease.token, rejectedResult);
  });
  const taskStateAfterRejection = orchestrator.getTask(task.taskId).state;
  orchestrator.releaseLease(task.taskId, lease.token);
  return {
    totalTokenBudget: orchestrator.totalTokenBudget,
    attemptedTotalTokens: rejectedResult.usage.totalTokens,
    rejectedResultCode,
    spentTokensAfterRejection: orchestrator.spentTokens,
    taskStateAfterRejection,
  };
}

export async function createStressEvidence({ workerSlots = DEFAULT_WORKER_SLOTS } = {}) {
  const startedAt = new Date().toISOString();
  const baseSha = gitValue(["rev-parse", "HEAD"]);
  const branch = gitValue(["branch", "--show-current"]);
  const stressRun = await runOrchestratorStress({
    logicalTaskCount: LOGICAL_TASK_LIMIT,
    workerSlots,
    baseSha,
  });
  const childLimitScenario = runChildLimitScenario(baseSha);
  const writerLeaseScenario = runWriterLeaseScenario(baseSha);
  const budgetExhaustionScenario = runBudgetExhaustionScenario(baseSha);
  const globalBudgetOverrunScenario = runGlobalBudgetOverrunScenario(baseSha);
  const completedAt = new Date().toISOString();
  const taskRecord = {
    schemaVersion: "forgeproof.task-result.v1",
    taskId: "phase-a-orchestrator-stress",
    baseSha,
    branch,
    provider: "codex",
    reportedModel: FIXTURE_MODEL,
    startedAt,
    completedAt,
    filesRead: [
      "AGENTS.md",
      "README.md",
      "SOURCE_LOCK.json",
      "docs/00-scope-and-assumptions.md",
      "docs/05-agent-orchestration.md",
      "docs/07-five-hour-runbook.md",
      "docs/08-testing-and-acceptance.md",
      "packages/agent-orchestrator/orchestrator.ts",
      "packages/agent-orchestrator/types.ts",
    ],
    filesChanged: [
      "packages/agent-orchestrator/orchestrator.ts",
      "scripts/stress-orchestrator.mjs",
      "tests/orchestrator-stress.test.ts",
      "evidence/tasks/orchestrator-stress.json",
    ],
    commands: [
      `node --import tsx scripts/stress-orchestrator.mjs --workers ${workerSlots}`,
    ],
    testResults: [{
      command: "in-process orchestrator stress assertions",
      status: "PASS",
      summary: `${stressRun.completedTaskCount} logical tasks completed; graph, interval, writer lease, and budget assertions passed.`,
    }],
    evidencePaths: ["evidence/tasks/orchestrator-stress.json"],
    risks: [
      "This run made zero live provider requests and does not measure provider concurrency.",
      "The single-process peak depends on the local event loop and worker-slot setting.",
      "firstTokenAt and lastTokenAt name synthetic work markers retained for interval audit compatibility.",
    ],
    outputHash: sha256(stressRun),
  };
  const report = {
    schemaVersion: "forgeproof.orchestrator-stress.v1",
    taskRecord,
    stressRun,
    childLimitScenario,
    writerLeaseScenario,
    budgetExhaustionScenario,
    globalBudgetOverrunScenario,
    integrity: {
      algorithm: "sha256",
      canonicalization: "recursive lexicographic key ordering; arrays retain order",
      coveredValue: "entire document excluding reportHash",
    },
  };
  return { ...report, reportHash: sha256(report) };
}

export function verifyStressEvidence(report) {
  const errors = [];
  const run = report?.stressRun;
  if (!run || !Array.isArray(run.intervals)) {
    return { valid: false, errors: ["stressRun.intervals is missing"] };
  }

  let recomputedPeakLeaseConcurrency = null;
  let recomputedPeakTokenConcurrency = null;
  try {
    recomputedPeakLeaseConcurrency = measurePeakConcurrency(
      run.intervals,
      "leaseStartedOffsetNs",
      "leaseEndedOffsetNs",
    );
    recomputedPeakTokenConcurrency = measurePeakConcurrency(
      run.intervals,
      "firstTokenOffsetNs",
      "lastTokenOffsetNs",
    );
  } catch (error) {
    errors.push(`interval recomputation failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (run.logicalTaskCount !== LOGICAL_TASK_LIMIT) errors.push("logicalTaskCount is not 500");
  if (run.intervals.length !== run.logicalTaskCount) errors.push("interval count does not match logicalTaskCount");
  if (run.completedTaskCount !== run.logicalTaskCount) errors.push("not all logical tasks completed");
  if (run.physicalProcessCount !== 1) errors.push("physicalProcessCount is not 1");
  if (run.providerRequestCount !== 0) errors.push("providerRequestCount is not 0");
  if (run.modelInvocationCount !== 0) errors.push("modelInvocationCount is not 0");
  if (run.realModelPeakConcurrency !== null || run.realModelConcurrencyStatus !== "NOT_RUN") {
    errors.push("real model concurrency must remain NOT_RUN");
  }
  if (run.peakLeaseConcurrency !== recomputedPeakLeaseConcurrency) errors.push("lease peak does not recompute");
  if (run.peakTokenConcurrency !== recomputedPeakTokenConcurrency) errors.push("token peak does not recompute");
  if (run.measuredPeakConcurrency !== recomputedPeakTokenConcurrency) errors.push("reported peak does not recompute");
  if (run.claim !== `${LOGICAL_TASK_LIMIT} 个逻辑任务，实测峰值 ${recomputedPeakTokenConcurrency}`) {
    errors.push("claim does not match the recomputed peak");
  }
  if (!run.graph?.uniqueTaskIds || !run.graph?.acyclic || !run.graph?.connected) {
    errors.push("graph integrity flags are not all true");
  }
  if (run.graph?.maxDirectChildren > 3 || run.graph?.orphanTaskIds?.length !== 0) {
    errors.push("graph child or orphan invariant failed");
  }
  if (!run.dag || run.dag.nodes?.length !== LOGICAL_TASK_LIMIT) errors.push("full DAG evidence is missing");
  if (
    run.nodeLimitProbe?.code !== "NODE_LIMIT_REACHED" ||
    run.nodeLimitProbe?.nodeCountBefore !== LOGICAL_TASK_LIMIT ||
    run.nodeLimitProbe?.nodeCountAfter !== LOGICAL_TASK_LIMIT
  ) {
    errors.push("node 501 limit probe failed");
  }
  if (
    report.childLimitScenario?.fourthChildCode !== "CHILD_LIMIT_REACHED" ||
    JSON.stringify(report.childLimitScenario?.childIdsBefore) !== JSON.stringify(report.childLimitScenario?.childIdsAfter)
  ) {
    errors.push("fourth child limit probe failed");
  }
  if (report.writerLeaseScenario?.overlapConflictCode !== "WRITE_SCOPE_CONFLICT") {
    errors.push("writer overlap was not rejected");
  }
  if (report.writerLeaseScenario?.staleWriterCode !== "LEASE_TOKEN_MISMATCH") {
    errors.push("stale writer was not fenced");
  }
  if (!report.writerLeaseScenario?.fencingAdvanced) errors.push("fencing token did not advance");
  if (report.budgetExhaustionScenario?.rejectedCreationCode !== "BUDGET_EXHAUSTED") {
    errors.push("budget exhaustion did not stop task creation");
  }
  if (report.budgetExhaustionScenario?.repeatedRejectedCreationCode !== "BUDGET_EXHAUSTED") {
    errors.push("budget exhaustion was not stable across repeated creation attempts");
  }
  if (
    report.globalBudgetOverrunScenario?.rejectedResultCode !== "BUDGET_EXHAUSTED" ||
    report.globalBudgetOverrunScenario?.spentTokensAfterRejection !== 0 ||
    report.globalBudgetOverrunScenario?.taskStateAfterRejection !== "LEASED"
  ) {
    errors.push("global result budget overrun probe failed");
  }
  if (report.taskRecord?.outputHash !== sha256(run)) errors.push("task outputHash mismatch");
  const { reportHash, ...withoutReportHash } = report;
  if (reportHash !== sha256(withoutReportHash)) errors.push("reportHash mismatch");

  return {
    valid: errors.length === 0,
    errors,
    recomputedPeakLeaseConcurrency,
    recomputedPeakTokenConcurrency,
  };
}

export async function writeStressEvidence(outputPath = DEFAULT_OUTPUT, options = {}) {
  const report = await createStressEvidence(options);
  const verification = verifyStressEvidence(report);
  if (!verification.valid) {
    throw new Error(`Stress evidence failed verification: ${verification.errors.join("; ")}`);
  }
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return { outputPath, report, verification };
}

function createOrchestrator(overrides = {}) {
  return new AgentOrchestrator({
    maxNodes: LOGICAL_TASK_LIMIT,
    maxDirectChildren: 3,
    defaultLeaseTtlMs: 60_000,
    totalTokenBudget: LOGICAL_TASK_LIMIT,
    providerPolicies: {
      CODEX: { allowedModels: [FIXTURE_MODEL] },
      CLAUDE_CLI: { allowedModels: ["step-explore"] },
    },
    ...overrides,
  });
}

function activateFixtureProvider(orchestrator) {
  orchestrator.recordCapabilityReport({
    provider: "CODEX",
    available: true,
    reportedModel: FIXTURE_MODEL,
    capabilities: ["typescript", "structured-result"],
    observedAt: new Date().toISOString(),
  });
}

function assertGraphReport(graph, expectedCount) {
  if (
    graph.nodeCount !== expectedCount ||
    !graph.uniqueTaskIds ||
    graph.rootCount !== 1 ||
    graph.edgeCount !== expectedCount - 1 ||
    graph.maxDirectChildren > 3 ||
    graph.orphanTaskIds.length !== 0 ||
    !graph.acyclic ||
    !graph.connected
  ) {
    throw new Error(`Logical DAG integrity failed: ${JSON.stringify(graph)}`);
  }
}

function captureErrorCode(action) {
  try {
    action();
    return null;
  } catch (error) {
    if (error instanceof OrchestratorError) return error.code;
    throw error;
  }
}

function gitValue(args) {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}

function sha256(value) {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${stableStringify(value[key])}`
    )).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function main() {
  const args = process.argv.slice(2);
  let outputPath = DEFAULT_OUTPUT;
  let workerSlots = DEFAULT_WORKER_SLOTS;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--output" && args[index + 1]) {
      outputPath = path.resolve(args[index + 1]);
      index += 1;
    } else if (args[index] === "--workers" && args[index + 1]) {
      workerSlots = Number.parseInt(args[index + 1], 10);
      index += 1;
    } else {
      throw new Error(`Unknown or incomplete argument: ${args[index]}`);
    }
  }

  const { report, verification } = await writeStressEvidence(outputPath, { workerSlots });
  process.stdout.write(`${JSON.stringify({
    outputPath,
    claim: report.stressRun.claim,
    logicalTaskCount: report.stressRun.logicalTaskCount,
    physicalProcessCount: report.stressRun.physicalProcessCount,
    providerRequestCount: report.stressRun.providerRequestCount,
    peakLeaseConcurrency: verification.recomputedPeakLeaseConcurrency,
    peakTokenConcurrency: verification.recomputedPeakTokenConcurrency,
    reportHash: report.reportHash,
  }, null, 2)}\n`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
