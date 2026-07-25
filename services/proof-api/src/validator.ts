import { lstat, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve } from "node:path";
import {
  CONTROLLER_STATES,
  GENESIS_EVENT_HASH,
  computeEventHash,
  computeRequirementHash,
  sha256Bytes,
  type ControllerState,
  type RunArtifact,
  type RunManifest,
  type ValidationError,
  type ValidationResult
} from "../../../packages/contracts/src/index.ts";

const schema = JSON.parse(
  await readFile(new URL("../../../schemas/run-manifest.v1.schema.json", import.meta.url), "utf8")
) as object;
const require = createRequire(import.meta.url);
const Ajv2020 = (require("ajv/dist/2020").default ?? require("ajv/dist/2020")) as
  (typeof import("ajv/dist/2020.js"))["default"];
const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateSchema = ajv.compile<RunManifest>(schema);

const transitions: Readonly<Record<ControllerState, readonly ControllerState[]>> = {
  PREFLIGHT: ["INGEST", "ESCALATE"],
  INGEST: ["DECOMPOSE", "ESCALATE"],
  DECOMPOSE: ["BUILD", "ESCALATE"],
  BUILD: ["RENDER", "ESCALATE"],
  RENDER: ["VERIFY", "TRIAGE", "ESCALATE"],
  VERIFY: ["TRIAGE", "ESCALATE"],
  TRIAGE: ["REPAIR", "CHECKPOINT"],
  REPAIR: ["REGRESSION", "CHECKPOINT"],
  REGRESSION: ["CHECKPOINT"],
  CHECKPOINT: ["RENDER", "ACCEPT", "ESCALATE"],
  ACCEPT: [],
  ESCALATE: []
};

export interface ValidatorOptions {
  expectedChainHead?: string;
  expectedEventCount?: number;
}

function isContained(root: string, target: string): boolean {
  const pathFromRoot = relative(root, target);
  return pathFromRoot === "" || (!pathFromRoot.startsWith("..") && !isAbsolute(pathFromRoot));
}

function asTime(value: string): number {
  return Date.parse(value);
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function hasUnsafeArtifactPath(value: string): boolean {
  return value.includes(":") || value.includes("\0") || /^[\\/]/.test(value) || /^[A-Za-z]:/.test(value) ||
    /(^|[\\/])\.\.([\\/]|$)/.test(value);
}

export async function validateManifest(
  input: unknown,
  runRoot: string,
  options: ValidatorOptions = {}
): Promise<ValidationResult> {
  const errors: ValidationError[] = [];
  const add = (code: string, message: string, path?: string): void => {
    errors.push(path === undefined ? { code, message } : { code, message, path });
  };

  if (!validateSchema(input)) {
    for (const issue of validateSchema.errors ?? []) {
      add("SCHEMA_INVALID", issue.message ?? "schema validation failed", issue.instancePath || "/");
    }
    return { valid: false, errors };
  }

  const manifest = input as RunManifest;
  const requirementHash = computeRequirementHash({
    requirementText: manifest.input.requirementCard,
    styleText: manifest.input.styleReference
  });
  if (requirementHash !== manifest.input.requirementHash) {
    add("REQUIREMENT_HASH_MISMATCH", "requirementHash does not match the frozen requirement and style", "/input/requirementHash");
  }

  const startedAt = asTime(manifest.timing.startedAt);
  const endedAt = asTime(manifest.timing.endedAt);
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt < startedAt) {
    add("TIMING_INVALID", "run timing must contain valid, monotonic timestamps", "/timing");
  }

  let rootReal: string;
  try {
    rootReal = await realpath(runRoot);
  } catch {
    add("RUN_ROOT_MISSING", "run artifact root does not exist");
    return { valid: false, errors };
  }

  const artifacts = manifest.rounds.flatMap((round) => round.artifacts);
  const artifactById = new Map<string, RunArtifact>();
  const artifactsByHash = new Map<string, RunArtifact[]>();

  for (const [index, artifact] of artifacts.entries()) {
    const path = `/rounds/artifacts/${index}`;
    if (artifactById.has(artifact.artifactId)) {
      add("DUPLICATE_ARTIFACT_ID", `duplicate artifactId ${artifact.artifactId}`, path);
    }
    artifactById.set(artifact.artifactId, artifact);
    artifactsByHash.set(artifact.sha256, [...(artifactsByHash.get(artifact.sha256) ?? []), artifact]);

    if (hasUnsafeArtifactPath(artifact.relativePath)) {
      add("ARTIFACT_PATH_UNSAFE", `artifact path is not portable and relative: ${artifact.relativePath}`, `${path}/relativePath`);
      continue;
    }

    const absolute = resolve(rootReal, artifact.relativePath);
    if (!isContained(rootReal, absolute)) {
      add("ARTIFACT_PATH_ESCAPE", `artifact path leaves the run root: ${artifact.relativePath}`, `${path}/relativePath`);
      continue;
    }

    try {
      const stat = await lstat(absolute);
      if (stat.isSymbolicLink()) {
        add("ARTIFACT_SYMLINK", `artifact may not be a symbolic link: ${artifact.relativePath}`, `${path}/relativePath`);
        continue;
      }
      if (!stat.isFile()) {
        add("ARTIFACT_NOT_FILE", `artifact is not a regular file: ${artifact.relativePath}`, `${path}/relativePath`);
        continue;
      }
      const resolvedFile = await realpath(absolute);
      if (!isContained(rootReal, resolvedFile)) {
        add("ARTIFACT_PATH_ESCAPE", `artifact resolves outside the run root: ${artifact.relativePath}`, `${path}/relativePath`);
        continue;
      }
      const bytes = await readFile(resolvedFile);
      if (bytes.byteLength !== artifact.byteSize) {
        add("ARTIFACT_SIZE_MISMATCH", `byteSize mismatch for ${artifact.artifactId}`, `${path}/byteSize`);
      }
      if (sha256Bytes(bytes) !== artifact.sha256) {
        add("ARTIFACT_HASH_MISMATCH", `sha256 mismatch for ${artifact.artifactId}`, `${path}/sha256`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "artifact read failed";
      add("ARTIFACT_MISSING", `${artifact.artifactId}: ${message}`, `${path}/relativePath`);
    }
  }

  const eventById = new Map<string, RunManifest["events"][number]>();
  let expectedPrevious = GENESIS_EVENT_HASH;
  let previousState: ControllerState | undefined;
  let previousTime = Number.NEGATIVE_INFINITY;

  for (const [index, event] of manifest.events.entries()) {
    const path = `/events/${index}`;
    if (eventById.has(event.eventId)) {
      add("DUPLICATE_EVENT_ID", `duplicate eventId ${event.eventId}`, `${path}/eventId`);
    }
    eventById.set(event.eventId, event);
    if (event.runId !== manifest.runId) {
      add("EVENT_RUN_MISMATCH", `event ${event.eventId} belongs to another run`, `${path}/runId`);
    }
    if (event.seq !== index) {
      add("EVENT_SEQUENCE_INVALID", `event seq ${event.seq} must equal index ${index}`, `${path}/seq`);
    }
    if (event.prevEventHash !== expectedPrevious) {
      add("EVENT_LINK_INVALID", `event ${event.eventId} has an invalid prevEventHash`, `${path}/prevEventHash`);
    }
    const { eventHash, ...preimage } = event;
    if (computeEventHash(preimage) !== eventHash) {
      add("EVENT_HASH_MISMATCH", `event ${event.eventId} hash does not match its canonical preimage`, `${path}/eventHash`);
    }
    expectedPrevious = event.eventHash;

    const eventTime = asTime(event.createdAt);
    if (!Number.isFinite(eventTime) || eventTime < previousTime) {
      add("EVENT_TIME_INVALID", `event ${event.eventId} timestamp is invalid or out of order`, `${path}/createdAt`);
    }
    previousTime = eventTime;

    if (previousState !== undefined && event.state !== previousState && !transitions[previousState].includes(event.state)) {
      add("STATE_TRANSITION_INVALID", `illegal state transition ${previousState} -> ${event.state}`, `${path}/state`);
    }
    previousState = event.state;
  }

  if (manifest.events[0]?.state !== "PREFLIGHT") {
    add("INITIAL_STATE_INVALID", "the event chain must start at PREFLIGHT", "/events/0/state");
  }
  if (manifest.eventChain.eventCount !== manifest.events.length) {
    add("EVENT_COUNT_MISMATCH", "eventChain.eventCount does not match events length", "/eventChain/eventCount");
  }
  const actualHead = manifest.events.at(-1)?.eventHash ?? GENESIS_EVENT_HASH;
  if (manifest.eventChain.headHash !== actualHead) {
    add("EVENT_HEAD_MISMATCH", "eventChain.headHash does not match the final event", "/eventChain/headHash");
  }
  if (options.expectedEventCount !== undefined && options.expectedEventCount !== manifest.events.length) {
    add("EXTERNAL_EVENT_COUNT_MISMATCH", "event count does not match the external commitment");
  }
  if (options.expectedChainHead !== undefined && options.expectedChainHead !== actualHead) {
    add("EXTERNAL_CHAIN_HEAD_MISMATCH", "chain head does not match the external commitment");
  }

  const visited = unique(manifest.events.map((event) => event.state));
  if (JSON.stringify(visited) !== JSON.stringify(manifest.stateCoverage.visited)) {
    add("STATE_COVERAGE_MISMATCH", "stateCoverage.visited must equal first-seen event states", "/stateCoverage/visited");
  }
  if (manifest.status === "ACCEPT" || manifest.status === "ESCALATE") {
    if (manifest.stateCoverage.terminal !== manifest.status || manifest.events.at(-1)?.state !== manifest.status) {
      add("TERMINAL_STATE_MISMATCH", "manifest status, declared terminal, and final event must agree");
    }
  }
  if (unique(manifest.stateCoverage.implemented).length !== CONTROLLER_STATES.length ||
      CONTROLLER_STATES.some((state) => !manifest.stateCoverage.implemented.includes(state))) {
    add("IMPLEMENTED_STATE_SET_INVALID", "implemented states must contain the exact 12-state controller set", "/stateCoverage/implemented");
  }

  const firstEventTime = asTime(manifest.events[0]!.createdAt);
  const lastEventTime = asTime(manifest.events.at(-1)!.createdAt);
  const checkpointEventTimes = new Set(
    manifest.events.filter((event) => event.state === "CHECKPOINT").map((event) => event.createdAt)
  );
  const checkpointById = new Map<string, RunManifest["longRun"]["checkpoints"][number]>();
  let previousCheckpointTime = Number.NEGATIVE_INFINITY;
  for (const checkpoint of manifest.longRun.checkpoints) {
    if (checkpointById.has(checkpoint.checkpointId)) {
      add("DUPLICATE_CHECKPOINT_ID", `duplicate checkpointId ${checkpoint.checkpointId}`);
    }
    checkpointById.set(checkpoint.checkpointId, checkpoint);
    if (checkpoint.requirementHash !== manifest.input.requirementHash) {
      add("CHECKPOINT_REQUIREMENT_DRIFT", `checkpoint ${checkpoint.checkpointId} changed the frozen requirement hash`);
    }
    const checkpointTime = asTime(checkpoint.createdAt);
    if (!Number.isFinite(checkpointTime) || checkpointTime < previousCheckpointTime ||
        checkpointTime < firstEventTime || checkpointTime > lastEventTime) {
      add("CHECKPOINT_TIME_INVALID", `checkpoint ${checkpoint.checkpointId} timestamp is invalid or out of order`);
    }
    previousCheckpointTime = checkpointTime;
    if (!checkpointEventTimes.has(checkpoint.createdAt)) {
      add("CHECKPOINT_EVENT_MISMATCH", `checkpoint ${checkpoint.checkpointId} is not anchored to a CHECKPOINT event`);
    }
  }
  const recoveryIds = new Set<string>();
  let previousRecoveryTime = Number.NEGATIVE_INFINITY;
  for (const recovery of manifest.longRun.recoveryEvents) {
    if (recoveryIds.has(recovery.eventId)) {
      add("DUPLICATE_RECOVERY_EVENT_ID", `duplicate recovery eventId ${recovery.eventId}`);
    }
    recoveryIds.add(recovery.eventId);
    const recoveryTime = asTime(recovery.createdAt);
    if (!Number.isFinite(recoveryTime) || recoveryTime < previousRecoveryTime ||
        recoveryTime < firstEventTime || recoveryTime > lastEventTime) {
      add("RECOVERY_TIME_INVALID", `recovery ${recovery.eventId} timestamp is invalid or out of order`);
    }
    previousRecoveryTime = recoveryTime;
    const checkpoint = checkpointById.get(recovery.checkpointId);
    if (!checkpoint) {
      add("RECOVERY_CHECKPOINT_MISSING", `recovery ${recovery.eventId} references an unknown checkpoint`);
    } else if (recoveryTime < asTime(checkpoint.createdAt)) {
      add("RECOVERY_CAUSAL_ORDER_INVALID", `recovery ${recovery.eventId} occurs before its checkpoint`);
    }
  }
  let previousMetricTime = Number.NEGATIVE_INFINITY;
  for (const metric of manifest.longRun.metricSeries) {
    const metricTime = asTime(metric.timestamp);
    if (!Number.isFinite(metricTime) || metricTime < previousMetricTime ||
        metricTime < firstEventTime || metricTime > lastEventTime) {
      add("METRIC_TIME_INVALID", `metric ${metric.metric} timestamp is invalid or out of order`);
    }
    previousMetricTime = metricTime;
  }
  const humanEvents = manifest.events.filter((event) => event.actor === "HUMAN" && event.round > 0).length;
  if (humanEvents !== manifest.longRun.humanEventsBetweenRounds) {
    add("HUMAN_EVENT_COUNT_MISMATCH", "humanEventsBetweenRounds must be recomputed from the event chain", "/longRun/humanEventsBetweenRounds");
  }
  const recomputedMinutes = (lastEventTime - firstEventTime) / 60_000;
  if (Math.abs(recomputedMinutes - manifest.longRun.unattendedMinutes) > 1e-9 ||
      manifest.longRun.startedAt !== manifest.events[0]!.createdAt ||
      manifest.longRun.endedAt !== manifest.events.at(-1)!.createdAt) {
    add("LONG_RUN_DURATION_MISMATCH", "long-run duration and boundaries must be recomputed from the first and last event", "/longRun");
  }

  for (const artifact of artifacts) {
    const sourceEvent = eventById.get(artifact.sourceEventId);
    if (!sourceEvent) {
      add("ARTIFACT_SOURCE_EVENT_MISSING", `artifact ${artifact.artifactId} source event is missing`);
    } else if (sourceEvent.artifactId !== artifact.artifactId || sourceEvent.artifactHash !== artifact.sha256 ||
               sourceEvent.createdAt !== artifact.createdAt || sourceEvent.round !== artifact.round) {
      add("ARTIFACT_EVENT_MISMATCH", `artifact ${artifact.artifactId} does not match its source event`);
    }
  }

  const findings = manifest.rounds.flatMap((round) => round.findings);
  const repairs = manifest.rounds.flatMap((round) => round.repairs);
  const regressions = manifest.rounds.flatMap((round) => round.regressions);
  const findingById = new Map(findings.map((finding) => [finding.findingId, finding]));
  const repairById = new Map(repairs.map((repair) => [repair.repairId, repair]));
  const evidenceIds = new Set([...artifactById.keys(), ...eventById.keys()]);

  const referenceTimes = new Map<string, number>();
  for (const event of manifest.events) referenceTimes.set(event.eventId, asTime(event.createdAt));
  for (const artifact of artifacts) referenceTimes.set(artifact.artifactId, asTime(artifact.createdAt));
  for (const finding of findings) referenceTimes.set(finding.findingId, asTime(finding.createdAt));
  for (const repair of repairs) referenceTimes.set(repair.repairId, asTime(repair.createdAt));
  for (const regression of regressions) referenceTimes.set(regression.regressionId, asTime(regression.createdAt));
  for (const checkpoint of manifest.longRun.checkpoints) referenceTimes.set(checkpoint.checkpointId, asTime(checkpoint.createdAt));

  for (const event of manifest.events) {
    const eventTime = asTime(event.createdAt);
    for (const reference of event.references) {
      const referenceTime = referenceTimes.get(reference);
      if (referenceTime === undefined) {
        add("EVENT_REFERENCE_MISSING", `event ${event.eventId} references unknown object ${reference}`);
      } else if (!Number.isFinite(referenceTime) || referenceTime > eventTime) {
        add("EVENT_REFERENCE_CAUSAL_ORDER_INVALID", `event ${event.eventId} references future object ${reference}`);
      }
    }
  }

  for (const finding of findings) {
    const evidence = finding.evidenceRefs.map((ref) => artifactById.get(ref)).filter((value): value is RunArtifact => value !== undefined);
    if (finding.evidenceRefs.some((ref) => !evidenceIds.has(ref))) {
      add("FINDING_EVIDENCE_MISSING", `finding ${finding.findingId} references missing evidence`);
    }
    if (!evidence.some((artifact) => ["SCREENSHOT", "TRACE", "ASSET"].includes(artifact.kind))) {
      add("FINDING_VISUAL_EVIDENCE_MISSING", `finding ${finding.findingId} lacks screenshot, trace, or asset evidence`);
    }
  }

  for (const repair of repairs) {
    if (repair.findingIds.some((id) => !findingById.has(id))) {
      add("REPAIR_FINDING_MISSING", `repair ${repair.repairId} references a missing finding`);
    }
    if (repair.oldArtifactHashes.some((hash) => repair.newArtifactHashes.includes(hash))) {
      add("REPAIR_HASH_UNCHANGED", `repair ${repair.repairId} reuses an old hash as a new hash`);
    }
    if (repair.oldArtifactHashes.some((hash) => !artifactsByHash.has(hash)) ||
        repair.newArtifactHashes.some((hash) => !artifactsByHash.has(hash))) {
      add("REPAIR_ARTIFACT_MISSING", `repair ${repair.repairId} references an unknown artifact hash`);
    }
    const rerender = eventById.get(repair.rerenderEventId);
    if (!rerender || rerender.state !== "RENDER") {
      add("REPAIR_RERENDER_MISSING", `repair ${repair.repairId} lacks a RENDER event`);
    } else if (!repair.newArtifactHashes.includes(rerender.artifactHash)) {
      add("REPAIR_RERENDER_ARTIFACT_MISMATCH", `repair ${repair.repairId} rerender does not commit a replacement artifact`);
    }
    const latestFindingTime = Math.max(...repair.findingIds.map((id) => asTime(findingById.get(id)?.createdAt ?? "")));
    if (!Number.isFinite(latestFindingTime) || asTime(repair.createdAt) < latestFindingTime) {
      add("REPAIR_CAUSAL_ORDER_INVALID", `repair ${repair.repairId} occurs before its finding`);
    }
    if (rerender && asTime(rerender.createdAt) < asTime(repair.createdAt)) {
      add("RERENDER_CAUSAL_ORDER_INVALID", `repair ${repair.repairId} rerender occurs before the repair decision`);
    }
    if (repair.decision === "REGENERATE_ASSET" || repair.decision === "BOTH") {
      const replacements = repair.newArtifactHashes.flatMap((hash) => artifactsByHash.get(hash) ?? []);
      if (!replacements.some((artifact) => artifact.kind === "ASSET" && artifact.replacesArtifactId !== undefined)) {
        add("ASSET_REPLACEMENT_EDGE_MISSING", `repair ${repair.repairId} lacks an asset replacement edge`);
      }
    }
    if (repair.decision === "PATCH_CODE" || repair.decision === "BOTH") {
      const newArtifacts = repair.newArtifactHashes.flatMap((hash) => artifactsByHash.get(hash) ?? []);
      if (!newArtifacts.some((artifact) => artifact.kind === "CODE") || !artifacts.some((artifact) => artifact.kind === "DIFF")) {
        add("CODE_REPAIR_EVIDENCE_MISSING", `repair ${repair.repairId} lacks a diff or repaired code artifact`);
      }
    }
  }

  for (const regression of regressions) {
    const repair = repairById.get(regression.repairId);
    if (!repair) {
      add("REGRESSION_REPAIR_MISSING", `regression ${regression.regressionId} references a missing repair`);
      continue;
    }
    if (regression.subjectHashes.some((hash) => !repair.newArtifactHashes.includes(hash))) {
      add("REGRESSION_SUBJECT_MISMATCH", `regression ${regression.regressionId} does not test the repaired artifact`);
    }
    if (regression.evidenceRefs.some((ref) => !evidenceIds.has(ref))) {
      add("REGRESSION_EVIDENCE_MISSING", `regression ${regression.regressionId} references missing evidence`);
    }
    const rerender = eventById.get(repair.rerenderEventId);
    if (!rerender || asTime(regression.createdAt) < asTime(rerender.createdAt)) {
      add("REGRESSION_CAUSAL_ORDER_INVALID", `regression ${regression.regressionId} occurs before the repaired artifact rerender`);
    }
  }

  const roundNumbers = manifest.rounds.map((round) => round.round);
  if (roundNumbers.some((round, index) => round !== index + 1)) {
    add("ROUND_SEQUENCE_INVALID", "round numbers must be contiguous and start at 1", "/rounds");
  }
  let previousRoundEnd = Number.NEGATIVE_INFINITY;
  for (const round of manifest.rounds) {
    const roundStart = asTime(round.startedAt);
    const roundEnd = asTime(round.endedAt);
    if (!Number.isFinite(roundStart) || !Number.isFinite(roundEnd) || roundEnd < roundStart ||
        roundStart < startedAt || roundEnd > endedAt) {
      add("ROUND_TIMING_INVALID", `round ${round.round} has non-monotonic timing`);
    }
    if (roundStart < previousRoundEnd) {
      add("ROUND_SEQUENCE_TIMING_INVALID", `round ${round.round} starts before the previous round ended`);
    }
    previousRoundEnd = roundEnd;
    if (round.artifacts.some((artifact) => artifact.round !== round.round)) {
      add("ARTIFACT_ROUND_MISMATCH", `round ${round.round} contains an artifact assigned to another round`);
    }
    const causalObjects = [...round.artifacts, ...round.findings, ...round.repairs, ...round.regressions];
    if (causalObjects.some((object) => {
      const objectTime = asTime(object.createdAt);
      return !Number.isFinite(objectTime) || objectTime < roundStart || objectTime > roundEnd;
    })) {
      add("ROUND_CAUSAL_TIME_INVALID", `round ${round.round} contains an object outside its time boundaries`);
    }
  }

  return { valid: errors.length === 0, errors };
}
