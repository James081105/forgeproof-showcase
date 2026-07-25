import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CONTROLLER_STATES,
  appendHashedEvent,
  computeRequirementHash,
  sha256Bytes,
  type EvoEvent,
  type RunArtifact,
  type RunManifest,
  type SourceMode
} from "../../packages/contracts/src/index.ts";

const zeroHash = "0".repeat(64);
const times = {
  start: "2026-07-25T10:00:00.000Z",
  end: "2026-07-25T11:03:00.000Z"
};

interface StoredArtifact {
  artifact: RunArtifact;
  bytes: Uint8Array;
}

function storedArtifact(
  artifactId: string,
  kind: RunArtifact["kind"],
  relativePath: string,
  mediaType: string,
  content: string,
  createdAt: string,
  producer: RunArtifact["producer"],
  round: number,
  sourceEventId: string,
  replacesArtifactId?: string
): StoredArtifact {
  const bytes = Buffer.from(content, "utf8");
  const base: RunArtifact = {
    artifactId,
    kind,
    relativePath,
    mediaType,
    byteSize: bytes.byteLength,
    sha256: sha256Bytes(bytes),
    createdAt,
    producer,
    round,
    sourceEventId
  };
  return {
    artifact: replacesArtifactId === undefined ? base : { ...base, replacesArtifactId },
    bytes
  };
}

export function rehashEvents(events: readonly EvoEvent[]): EvoEvent[] {
  let result: EvoEvent[] = [];
  for (const source of events) {
    const { seq: _seq, prevEventHash: _prev, eventHash: _hash, ...event } = source;
    result = appendHashedEvent(result, event);
  }
  return result;
}

export async function createManifestFixture(
  root: string,
  mode: SourceMode = "OFFLINE_FIXTURE"
): Promise<RunManifest> {
  const requirementCard = "做一个支持城市筛选和收藏的青年活动页";
  const styleReference = "明亮克制，像会长期使用的创造工具";
  const requirementHash = computeRequirementHash({
    requirementText: requirementCard,
    styleText: styleReference
  });

  const stored = {
    oldCode: storedArtifact("code_old", "CODE", "artifacts/round-1/app-old.js", "text/javascript", "export const saved = false;\n", "2026-07-25T10:02:00.000Z", "BUILDER", 1, "evt_build_old"),
    oldAsset: storedArtifact("asset_old", "ASSET", "artifacts/round-1/hero-old.svg", "image/svg+xml", "<svg xmlns=\"http://www.w3.org/2000/svg\"><text>fixture old</text></svg>\n", "2026-07-25T10:03:00.000Z", "ASSET", 1, "evt_asset_old"),
    screenshot: storedArtifact("shot_1", "SCREENSHOT", "artifacts/round-1/page.svg", "image/svg+xml", "<svg xmlns=\"http://www.w3.org/2000/svg\"><text>fixture screenshot</text></svg>\n", "2026-07-25T10:05:00.000Z", "RUNNER", 1, "evt_shot_1"),
    newAsset: storedArtifact("asset_new", "ASSET", "artifacts/round-2/hero-new.svg", "image/svg+xml", "<svg xmlns=\"http://www.w3.org/2000/svg\"><text>fixture replacement</text></svg>\n", "2026-07-25T10:19:00.000Z", "ASSET", 2, "evt_asset_new", "asset_old"),
    failedTrace: storedArtifact("trace_fail", "TRACE", "artifacts/round-2/interaction-fail.json", "application/json", "{\"fixture\":true,\"button\":\"failed\"}\n", "2026-07-25T10:24:00.000Z", "VERIFY", 2, "evt_trace_fail"),
    diff: storedArtifact("diff_button", "DIFF", "artifacts/round-2/button.patch", "text/x-diff", "- saved = false\n+ saved = true\n", "2026-07-25T10:29:00.000Z", "BUILDER", 2, "evt_diff_button"),
    newCode: storedArtifact("final_build", "CODE", "artifacts/round-3/app-final.js", "text/javascript", "export const saved = true;\n", "2026-07-25T10:38:00.000Z", "BUILDER", 3, "evt_final_build"),
    passedTrace: storedArtifact("trace_pass", "TRACE", "artifacts/round-3/interaction-pass.json", "application/json", "{\"fixture\":true,\"button\":\"passed\"}\n", "2026-07-25T10:58:00.000Z", "VERIFY", 3, "evt_trace_pass")
  };

  for (const { artifact, bytes } of Object.values(stored)) {
    const target = join(root, artifact.relativePath);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, bytes);
  }

  const runId = "run_fixture_core";
  let events: EvoEvent[] = [];
  const add = (
    eventId: string,
    state: EvoEvent["state"],
    createdAt: string,
    round: number,
    artifact?: RunArtifact,
    actor: EvoEvent["actor"] = "CONTROLLER",
    references: string[] = []
  ): void => {
    events = appendHashedEvent(events, {
      eventId,
      runId,
      state,
      eventType: artifact ? "ARTIFACT_COMMIT" : "STATE_TRANSITION",
      actor,
      round,
      artifactHash: artifact?.sha256 ?? zeroHash,
      ...(artifact ? { artifactId: artifact.artifactId } : {}),
      references,
      createdAt
    });
  };

  add("evt_preflight", "PREFLIGHT", times.start, 0);
  add("evt_ingest", "INGEST", "2026-07-25T10:00:30.000Z", 0);
  add("evt_decompose", "DECOMPOSE", "2026-07-25T10:01:00.000Z", 0);
  add("evt_build_old", "BUILD", "2026-07-25T10:02:00.000Z", 1, stored.oldCode.artifact, "BUILDER");
  add("evt_asset_old", "RENDER", "2026-07-25T10:03:00.000Z", 1, stored.oldAsset.artifact, "ASSET");
  add("evt_shot_1", "VERIFY", "2026-07-25T10:05:00.000Z", 1, stored.screenshot.artifact, "VERIFY");
  add("evt_triage_asset", "TRIAGE", "2026-07-25T10:07:00.000Z", 1, undefined, "CONTROLLER", ["finding_asset"]);
  add("evt_repair_asset", "REPAIR", "2026-07-25T10:10:00.000Z", 1, undefined, "CONTROLLER", ["repair_asset"]);
  add("evt_regression_asset_queued", "REGRESSION", "2026-07-25T10:12:00.000Z", 1);
  add("evt_checkpoint_1", "CHECKPOINT", "2026-07-25T10:18:00.000Z", 1);
  add("evt_asset_new", "RENDER", "2026-07-25T10:19:00.000Z", 2, stored.newAsset.artifact, "ASSET", ["repair_asset"]);
  add("evt_trace_fail", "VERIFY", "2026-07-25T10:24:00.000Z", 2, stored.failedTrace.artifact, "VERIFY");
  add("evt_triage_button", "TRIAGE", "2026-07-25T10:25:00.000Z", 2, undefined, "CONTROLLER", ["finding_button"]);
  add("evt_diff_button", "REPAIR", "2026-07-25T10:29:00.000Z", 2, stored.diff.artifact, "BUILDER", ["repair_button"]);
  add("evt_regression_button_queued", "REGRESSION", "2026-07-25T10:32:00.000Z", 2);
  add("evt_checkpoint_2", "CHECKPOINT", "2026-07-25T10:36:00.000Z", 2);
  add("evt_final_build", "RENDER", "2026-07-25T10:38:00.000Z", 3, stored.newCode.artifact, "BUILDER", ["repair_button"]);
  add("evt_trace_pass", "VERIFY", "2026-07-25T10:58:00.000Z", 3, stored.passedTrace.artifact, "VERIFY", ["repair_button"]);
  add("evt_triage_clear", "TRIAGE", "2026-07-25T10:59:00.000Z", 3);
  add("evt_checkpoint_3", "CHECKPOINT", "2026-07-25T11:02:00.000Z", 3);
  add("evt_accept", "ACCEPT", times.end, 3);

  const manifest: RunManifest = {
    schemaVersion: "forgeproof.run-manifest.v1",
    runId,
    mode,
    input: { requirementCard, styleReference, requirementHash },
    source: {
      evoforgeRevision: "a47168bf074e48964b9cf95065661c1385c4d5b4",
      forgeproofRevision: "FROZEN_SEED",
      bppRevision: "8e83fa9dda72b5a509b39457155eac45da4cebcb"
    },
    timing: { startedAt: times.start, endedAt: times.end },
    status: "ACCEPT",
    stateCoverage: {
      implemented: [...CONTROLLER_STATES],
      visited: ["PREFLIGHT", "INGEST", "DECOMPOSE", "BUILD", "RENDER", "VERIFY", "TRIAGE", "REPAIR", "REGRESSION", "CHECKPOINT", "ACCEPT"],
      terminal: "ACCEPT"
    },
    rounds: [
      {
        round: 1,
        startedAt: "2026-07-25T10:01:00.000Z",
        endedAt: "2026-07-25T10:18:00.000Z",
        artifacts: [stored.oldCode.artifact, stored.oldAsset.artifact, stored.screenshot.artifact],
        findings: [{ findingId: "finding_asset", category: "ASSET_OFF_TOPIC", severity: "MAJOR", evidenceRefs: ["asset_old", "shot_1"], createdAt: "2026-07-25T10:07:00.000Z" }],
        repairs: [{ repairId: "repair_asset", findingIds: ["finding_asset"], decision: "REGENERATE_ASSET", oldArtifactHashes: [stored.oldAsset.artifact.sha256], newArtifactHashes: [stored.newAsset.artifact.sha256], rerenderEventId: "evt_asset_new", createdAt: "2026-07-25T10:10:00.000Z" }],
        regressions: [],
        metrics: { quality: 0.62 }
      },
      {
        round: 2,
        startedAt: "2026-07-25T10:18:00.000Z",
        endedAt: "2026-07-25T10:36:00.000Z",
        artifacts: [stored.newAsset.artifact, stored.failedTrace.artifact, stored.diff.artifact],
        findings: [{ findingId: "finding_button", category: "INTERACTION", severity: "BLOCKER", evidenceRefs: ["trace_fail"], createdAt: "2026-07-25T10:25:00.000Z" }],
        repairs: [{ repairId: "repair_button", findingIds: ["finding_button"], decision: "PATCH_CODE", oldArtifactHashes: [stored.oldCode.artifact.sha256], newArtifactHashes: [stored.newCode.artifact.sha256], rerenderEventId: "evt_final_build", createdAt: "2026-07-25T10:29:00.000Z" }],
        regressions: [{ regressionId: "reg_asset", repairId: "repair_asset", subjectHashes: [stored.newAsset.artifact.sha256], verdict: "PASS", evidenceRefs: ["asset_new"], createdAt: "2026-07-25T10:24:00.000Z" }],
        metrics: { quality: 0.84 }
      },
      {
        round: 3,
        startedAt: "2026-07-25T10:36:00.000Z",
        endedAt: times.end,
        artifacts: [stored.newCode.artifact, stored.passedTrace.artifact],
        findings: [],
        repairs: [],
        regressions: [{ regressionId: "reg_button", repairId: "repair_button", subjectHashes: [stored.newCode.artifact.sha256], verdict: "PASS", evidenceRefs: ["trace_pass"], createdAt: "2026-07-25T10:58:00.000Z" }],
        metrics: { quality: 0.94 }
      }
    ],
    longRun: {
      startedAt: times.start,
      endedAt: times.end,
      unattendedMinutes: 63,
      humanEventsBetweenRounds: 0,
      checkpoints: [
        { checkpointId: "cp_1", createdAt: "2026-07-25T10:18:00.000Z", requirementHash },
        { checkpointId: "cp_2", createdAt: "2026-07-25T10:36:00.000Z", requirementHash },
        { checkpointId: "cp_3", createdAt: "2026-07-25T11:02:00.000Z", requirementHash }
      ],
      recoveryEvents: [{ eventId: "recovery_1", createdAt: "2026-07-25T10:40:00.000Z", checkpointId: "cp_2", outcome: "RESUMED" }],
      cost: { inputTokens: 0, outputTokens: 0, imageCalls: 0, amount: 0, currency: "CNY" },
      metricSeries: [
        { timestamp: "2026-07-25T10:10:00.000Z", metric: "quality", value: 0.62 },
        { timestamp: "2026-07-25T10:32:00.000Z", metric: "quality", value: 0.84 },
        { timestamp: "2026-07-25T11:02:00.000Z", metric: "quality", value: 0.94 }
      ]
    },
    events,
    eventChain: { algorithm: "SHA-256", eventCount: events.length, headHash: events.at(-1)?.eventHash ?? zeroHash }
  };

  await writeFile(join(root, "run-manifest.v1.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}
