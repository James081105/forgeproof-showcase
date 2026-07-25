import {
  CONTROLLER_STATES,
  SOURCE_MODES,
  canonicalJson,
  sha256Bytes,
  type ClaimKey,
  type ForgeProofProof,
  type ProofMetrics,
  type RunManifest,
  type SourceMode,
  type ValidationResult
} from "../../../packages/contracts/src/index.ts";
import { validateManifest, type ValidatorOptions } from "./validator.ts";

const claimKeys: ClaimKey[] = [
  "autonomous_loop",
  "multimodal_asset_repair",
  "interaction_code_repair",
  "long_run_stability",
  "state_coverage"
];

const zeroMetrics = (): ProofMetrics => ({
  implementedStateCount: 0,
  successfulPathStateCount: 0,
  escalateNegativeCovered: 0,
  autonomousRounds: 0,
  unattendedMinutes: 0,
  humanEventsBetweenRounds: 0,
  assetRegenerationCount: 0,
  codeRepairCount: 0,
  regressionPassCount: 0,
  finalGatePassed: 0
});

function sourceModeOf(input: unknown): SourceMode {
  const mode = (input as { mode?: unknown } | null)?.mode;
  return SOURCE_MODES.includes(mode as SourceMode) ? mode as SourceMode : "OFFLINE_FIXTURE";
}

function runIdOf(input: unknown): string {
  const runId = (input as { runId?: unknown } | null)?.runId;
  return typeof runId === "string" && runId.length >= 3 ? runId : "unknown-run";
}

function closedRepairCount(manifest: RunManifest, decisions: readonly string[]): number {
  const regressions = manifest.rounds.flatMap((round) => round.regressions);
  return manifest.rounds
    .flatMap((round) => round.repairs)
    .filter((repair) => decisions.includes(repair.decision))
    .filter((repair) => regressions.some((regression) =>
      regression.repairId === repair.repairId &&
      regression.verdict === "PASS" &&
      regression.subjectHashes.every((hash) => repair.newArtifactHashes.includes(hash))
    )).length;
}

function calculateMetrics(manifest: RunManifest): ProofMetrics {
  const eventStatesByRound = new Map<number, Set<string>>();
  for (const event of manifest.events) {
    const states = eventStatesByRound.get(event.round) ?? new Set<string>();
    states.add(event.state);
    eventStatesByRound.set(event.round, states);
  }
  const autonomousRounds = manifest.rounds.filter((round) => {
    const states = eventStatesByRound.get(round.round) ?? new Set<string>();
    return states.has("RENDER") && states.has("VERIFY") && states.has("CHECKPOINT");
  }).length;
  const firstEvent = manifest.events[0];
  const lastEvent = manifest.events.at(-1);
  const unattendedMinutes = firstEvent && lastEvent
    ? Math.max(0, (Date.parse(lastEvent.createdAt) - Date.parse(firstEvent.createdAt)) / 60_000)
    : 0;
  const humanEvents = manifest.events.filter((event) => event.actor === "HUMAN" && event.round > 0).length;
  const regressionPassCount = manifest.rounds.flatMap((round) => round.regressions)
    .filter((regression) => regression.verdict === "PASS").length;
  const assetRegenerationCount = closedRepairCount(manifest, ["REGENERATE_ASSET", "BOTH"]);
  const codeRepairCount = closedRepairCount(manifest, ["PATCH_CODE", "BOTH"]);
  const implementedStateCount = new Set(manifest.stateCoverage.implemented.filter((state) => CONTROLLER_STATES.includes(state))).size;
  const successfulPathStateCount = manifest.status === "ACCEPT"
    ? new Set(manifest.stateCoverage.visited.filter((state) => state !== "ESCALATE")).size
    : 0;
  const structurallyComplete =
    autonomousRounds >= 3 &&
    humanEvents === 0 &&
    assetRegenerationCount >= 1 &&
    codeRepairCount >= 1 &&
    unattendedMinutes >= 60 &&
    successfulPathStateCount === 11;

  return {
    implementedStateCount,
    successfulPathStateCount,
    escalateNegativeCovered: manifest.status === "ESCALATE" ? 1 : 0,
    autonomousRounds,
    unattendedMinutes,
    humanEventsBetweenRounds: humanEvents,
    assetRegenerationCount,
    codeRepairCount,
    regressionPassCount,
    finalGatePassed: manifest.mode !== "OFFLINE_FIXTURE" && manifest.status === "ACCEPT" && structurallyComplete ? 1 : 0
  };
}

function evidenceFor(manifest: RunManifest, key: ClaimKey): string[] {
  const rounds = manifest.rounds;
  if (key === "autonomous_loop") return rounds.map((round) => `round:${round.round}`);
  if (key === "multimodal_asset_repair") {
    return rounds.flatMap((round) => [
      ...round.findings.filter((finding) => finding.category === "ASSET_OFF_TOPIC").map((finding) => finding.findingId),
      ...round.repairs.filter((repair) => ["REGENERATE_ASSET", "BOTH"].includes(repair.decision)).map((repair) => repair.repairId),
      ...round.regressions.filter((regression) => regression.verdict === "PASS").map((regression) => regression.regressionId)
    ]);
  }
  if (key === "interaction_code_repair") {
    return rounds.flatMap((round) => [
      ...round.findings.filter((finding) => finding.category === "INTERACTION").map((finding) => finding.findingId),
      ...round.repairs.filter((repair) => ["PATCH_CODE", "BOTH"].includes(repair.decision)).map((repair) => repair.repairId),
      ...round.artifacts.filter((artifact) => artifact.kind === "DIFF" || artifact.kind === "TRACE").map((artifact) => artifact.artifactId)
    ]);
  }
  if (key === "long_run_stability") {
    return [
      ...manifest.longRun.checkpoints.map((checkpoint) => checkpoint.checkpointId),
      ...manifest.longRun.recoveryEvents.map((event) => event.eventId)
    ];
  }
  return manifest.stateCoverage.visited;
}

function claimPassed(metrics: ProofMetrics, key: ClaimKey): boolean {
  if (key === "autonomous_loop") return metrics.autonomousRounds >= 3 && metrics.humanEventsBetweenRounds === 0;
  if (key === "multimodal_asset_repair") return metrics.assetRegenerationCount >= 1;
  if (key === "interaction_code_repair") return metrics.codeRepairCount >= 1 && metrics.finalGatePassed === 1;
  if (key === "long_run_stability") return metrics.unattendedMinutes >= 60 && metrics.humanEventsBetweenRounds === 0;
  return metrics.implementedStateCount === 12 && metrics.successfulPathStateCount === 11;
}

export function buildProof(
  input: unknown,
  validation: ValidationResult,
  computedAt: string
): ForgeProofProof {
  const manifestHash = sha256Bytes(canonicalJson(input));
  const mode = sourceModeOf(input);
  const manifest = validation.valid ? input as RunManifest : undefined;
  const metrics = manifest ? calculateMetrics(manifest) : zeroMetrics();
  return {
    schemaVersion: "forgeproof.proof.v1",
    runId: runIdOf(input),
    sourceMode: mode,
    manifestHash,
    computedAt,
    valid: validation.valid,
    metrics,
    claims: claimKeys.map((claimKey) => ({
      claimKey,
      status: !validation.valid
        ? "FAIL"
        : mode === "OFFLINE_FIXTURE"
          ? "INCOMPLETE"
          : claimPassed(metrics, claimKey) && (claimKey !== "long_run_stability" || (
              manifest!.longRun.checkpoints.length > 0 && manifest!.longRun.metricSeries.length > 0
            )) ? "PASS" : "FAIL",
      ruleVersion: "1",
      evidenceRefs: manifest ? evidenceFor(manifest, claimKey) : []
    })),
    validationErrors: validation.errors
  };
}

export async function compileProof(
  input: unknown,
  runRoot: string,
  computedAt: string,
  options: ValidatorOptions = {}
): Promise<ForgeProofProof> {
  const validation = await validateManifest(input, runRoot, options);
  return buildProof(input, validation, computedAt);
}

export interface ProofMetricsApiResponse {
  run_id: string;
  manifest_hash: string;
  source_mode: SourceMode;
  proof_valid: 0 | 1;
  autonomous_rounds: number;
  human_events_between_rounds: number;
  asset_regeneration_count: number;
  code_repair_count: number;
  unattended_minutes: number;
  final_gate_passed: number;
  autonomous_loop_claim_pass: 0 | 1;
  multimodal_asset_repair_claim_pass: 0 | 1;
  interaction_code_repair_claim_pass: 0 | 1;
  long_run_stability_claim_pass: 0 | 1;
}

export interface ProofMetricsProjectionSource {
  runId: string;
  manifestHash: string;
  sourceMode: SourceMode;
  valid: boolean;
  metrics: Pick<ProofMetrics,
    | "autonomousRounds"
    | "humanEventsBetweenRounds"
    | "assetRegenerationCount"
    | "codeRepairCount"
    | "unattendedMinutes"
    | "finalGatePassed"
  >;
  claims: Array<{ claimKey: string; status: "PASS" | "FAIL" | "INCOMPLETE" }>;
}

export function toProofMetricsApi(proof: ProofMetricsProjectionSource): ProofMetricsApiResponse {
  const publishableSource = proof.sourceMode !== "OFFLINE_FIXTURE";
  const claimPass = (key: ClaimKey): 0 | 1 =>
    publishableSource && proof.valid && proof.claims.find((claim) => claim.claimKey === key)?.status === "PASS" ? 1 : 0;
  return {
    run_id: proof.runId,
    manifest_hash: proof.manifestHash,
    source_mode: proof.sourceMode,
    proof_valid: proof.valid ? 1 : 0,
    autonomous_rounds: proof.metrics.autonomousRounds,
    human_events_between_rounds: proof.metrics.humanEventsBetweenRounds,
    asset_regeneration_count: proof.metrics.assetRegenerationCount,
    code_repair_count: proof.metrics.codeRepairCount,
    unattended_minutes: proof.metrics.unattendedMinutes,
    final_gate_passed: publishableSource && proof.valid && proof.metrics.finalGatePassed === 1 ? 1 : 0,
    autonomous_loop_claim_pass: claimPass("autonomous_loop"),
    multimodal_asset_repair_claim_pass: claimPass("multimodal_asset_repair"),
    interaction_code_repair_claim_pass: claimPass("interaction_code_repair"),
    long_run_stability_claim_pass: claimPass("long_run_stability")
  };
}
