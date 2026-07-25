import { sha256 } from "./canonical.ts";
import { BppClientFailure } from "./retry.ts";
import {
  OFFLINE_FIXTURE,
  RECORDED_ACTUAL_RUN,
  type BppProjectionRequest,
  type BppProjectionSourceMode,
  type BppRemoteReference,
  type BppTargetType,
  type JsonValue,
} from "./types.ts";

export const BPP_ROUTES = {
  PROJECT: ["POST", "/api/projects"],
  CONTRACT: ["POST", "/api/contracts"],
  TEST_SPEC: ["POST", "/api/test-specs"],
  CONTRACT_FREEZE: ["POST", "/api/contracts/:id/freeze"],
  BUILD: ["POST", "/api/builds/import"],
  EVENT: ["POST", "/api/events"],
  TEST_RUN: ["POST", "/api/tests/:specId/run"],
  CLAIM: ["POST", "/api/claims/draft"],
  CLAIM_EDGE: ["POST", "/api/claim-edges"],
  CLAIM_DECISION: ["POST", "/api/claims/:id/decision"],
  CLAIM_COMPILE: ["POST", "/api/claims/:id/compile"],
  SNAPSHOT: ["POST", "/api/snapshots"],
  STATE: ["GET", "/api/state"],
} as const;

export const FORGEPROOF_CLAIM_METRICS = [
  "autonomous_loop_claim_pass",
  "multimodal_asset_repair_claim_pass",
  "interaction_code_repair_claim_pass",
  "long_run_stability_claim_pass",
] as const;

type CompareOperator = "LT" | "LTE" | "EQ" | "GTE" | "GT" | "MANUAL";
type TestType = "HTTP" | "PLAYWRIGHT" | "MANUAL";
type Visibility = "PUBLIC" | "PRIVATE";

export interface BppProjectBody {
  title: string;
  problem: string;
  affectedUser: string;
  clientAlias: string;
  repositoryUrl?: string | null;
  deploymentUrl?: string | null;
  dataMode: "SYNTHETIC" | "DEIDENTIFIED";
}

export interface BppCriterionBody {
  criterion: string;
  metricKey?: string | null;
  baseline?: string | number | null;
  operator: CompareOperator;
  target: string | number;
  testType: TestType;
  testSpecId?: string | null;
  owner: "TEAM" | "CLIENT";
  visibility: Visibility;
}

export interface BppContractBody { projectId: string; problem: string; criteria: BppCriterionBody[] }
export interface BppTestSpecBody {
  contractId: string;
  criterionId: string;
  type: TestType;
  name: string;
  runnerKey: string;
  configJson: string;
  expectedJson: string;
  timeoutMs: number;
  enabled?: boolean;
}
export interface BppFreezeBody { contractId: string }
export interface BppBuildBody { projectId: string; source: "GITHUB" | "FROZEN_SEED"; repositoryUrl: string; commitSha: string; deploymentUrl: string }
export interface BppEventBody {
  projectId: string;
  type: "DECISION" | "BUILD" | "TEST" | "REVIEW";
  actorType: "TEAM" | "AI" | "SYSTEM" | "CLIENT" | "REVIEWER";
  text: string;
  source: "MANUAL" | "GITHUB" | "PROOFRUN" | "CLIENT_REVIEW";
  buildId?: string | null;
  visibility: Visibility;
  metadataJson?: string;
  occurredAt: string;
  clientRequestId: string;
}
export interface BppTestRunBody { specId: string; buildId: string }
export interface BppClaimBody { projectId: string; contractId: string; buildId: string; criterionId: string; text?: string }
export interface BppClaimEdgeBody { claimId: string; sourceType: "EVENT" | "TEST_RUN" | "CLIENT_REVIEW"; sourceId: string; relation: "SUPPORTS" | "REFUTES" | "SUPERSEDES" | "GENERATED_FROM" }
export interface BppClaimDecisionBody { claimId: string; decision: "ACCEPTED" | "MODIFIED" | "REJECTED"; modifiedText?: string }
export interface BppClaimCompileBody { claimId: string }
export interface BppSnapshotBody { projectId: string; contractId: string; buildId: string }

export interface BppBodyByTarget {
  PROJECT: BppProjectBody;
  CONTRACT: BppContractBody;
  TEST_SPEC: BppTestSpecBody;
  CONTRACT_FREEZE: BppFreezeBody;
  BUILD: BppBuildBody;
  EVENT: BppEventBody;
  TEST_RUN: BppTestRunBody;
  CLAIM: BppClaimBody;
  CLAIM_EDGE: BppClaimEdgeBody;
  CLAIM_DECISION: BppClaimDecisionBody;
  CLAIM_COMPILE: BppClaimCompileBody;
  SNAPSHOT: BppSnapshotBody;
}

export interface BppWorkbenchState {
  project: Record<string, unknown> | null;
  contract: Record<string, unknown> | null;
  builds: Record<string, unknown>[];
  testSpecs: Record<string, unknown>[];
  testRuns: Record<string, unknown>[];
  claims: Record<string, unknown>[];
  claimEdges: Record<string, unknown>[];
  events: Record<string, unknown>[];
  reviews: Record<string, unknown>[];
}

export type BppEntity = Record<string, unknown>;

export interface BppClient {
  readWorkbenchState(context: BppProjectionRequest): Promise<BppWorkbenchState>;
  createProject(body: BppProjectBody, context: BppProjectionRequest): Promise<BppEntity>;
  createContract(body: BppContractBody, context: BppProjectionRequest): Promise<BppEntity>;
  createTestSpec(body: BppTestSpecBody, context: BppProjectionRequest): Promise<BppEntity>;
  freezeContract(body: BppFreezeBody, context: BppProjectionRequest): Promise<BppEntity>;
  importBuild(body: BppBuildBody, context: BppProjectionRequest): Promise<BppEntity>;
  createEvent(body: BppEventBody, context: BppProjectionRequest): Promise<BppEntity>;
  runTest(body: BppTestRunBody, context: BppProjectionRequest): Promise<BppEntity>;
  draftClaim(body: BppClaimBody, context: BppProjectionRequest): Promise<BppEntity>;
  createClaimEdge(body: BppClaimEdgeBody, context: BppProjectionRequest): Promise<BppEntity>;
  decideClaim(body: BppClaimDecisionBody, context: BppProjectionRequest): Promise<BppEntity>;
  compileClaim(body: BppClaimCompileBody, context: BppProjectionRequest): Promise<BppEntity>;
  createSnapshot(body: BppSnapshotBody, context: BppProjectionRequest): Promise<BppEntity>;
}

interface BppEnvelope<T> { data: T | null; error: { code: string; message: string } | null; requestId: string }
export interface BppHttpClientOptions { baseUrl: string; teamToken: string; fetch?: typeof fetch; timeoutMs?: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) throw new BppClientFailure(`BPP_BODY_INVALID_${key.toUpperCase()}`, "PERMANENT");
  return field;
}

function exactKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of required) if (!(key in value)) throw new BppClientFailure(`BPP_BODY_MISSING_${key.toUpperCase()}`, "PERMANENT");
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new BppClientFailure(`BPP_BODY_UNKNOWN_${key.toUpperCase()}`, "PERMANENT");
}

function oneOf(value: unknown, allowed: readonly string[], code: string): void {
  if (typeof value !== "string" || !allowed.includes(value)) throw new BppClientFailure(code, "PERMANENT");
}

function parseJsonObject(raw: string, code: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw);
    if (!isRecord(value)) throw new Error("not object");
    return value;
  } catch (error) {
    throw new BppClientFailure(code, "PERMANENT", { cause: error });
  }
}

function resolveBindings(value: JsonValue, bindings: Map<string, string>): JsonValue {
  if (typeof value === "string" && value.startsWith("$binding:")) {
    const key = value.slice("$binding:".length);
    const binding = bindings.get(key);
    if (!binding) throw new BppClientFailure(`BPP_BINDING_MISSING_${key}`, "PERMANENT");
    return binding;
  }
  if (Array.isArray(value)) return value.map((item) => resolveBindings(item, bindings));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveBindings(item, bindings)]));
  return value;
}

function validateClaimContract(body: BppContractBody): void {
  const seen = new Set<string>();
  for (const criterion of body.criteria) {
    const metric = criterion.metricKey;
    if (typeof metric !== "string" || !FORGEPROOF_CLAIM_METRICS.includes(metric as (typeof FORGEPROOF_CLAIM_METRICS)[number])) throw new BppClientFailure("BPP_CONTRACT_METRIC_INVALID", "PERMANENT");
    if (seen.has(metric)) throw new BppClientFailure("BPP_CONTRACT_METRIC_DUPLICATE", "PERMANENT");
    seen.add(metric);
    if (criterion.operator !== "EQ" || criterion.target !== 1 || criterion.testType !== "HTTP" || criterion.owner !== "TEAM") throw new BppClientFailure("BPP_CONTRACT_CLAIM_MUST_BE_EQ_ONE", "PERMANENT");
  }
  if (seen.size !== FORGEPROOF_CLAIM_METRICS.length) throw new BppClientFailure("BPP_CONTRACT_REQUIRES_FOUR_CLAIM_METRICS", "PERMANENT");
}

export function resolveAndValidateBppBody<T extends BppTargetType>(targetType: T, payload: JsonValue, context: BppProjectionRequest): BppBodyByTarget[T] {
  const bindings = new Map<string, string>();
  for (const acknowledgement of context.priorAcknowledgements) {
    for (const [key, value] of Object.entries(acknowledgement.remote.bindings ?? {})) bindings.set(key, value);
  }
  const resolved = resolveBindings(payload, bindings);
  if (!isRecord(resolved)) throw new BppClientFailure("BPP_BODY_NOT_OBJECT", "PERMANENT");
  switch (targetType) {
    case "PROJECT":
      exactKeys(resolved, ["title", "problem", "affectedUser", "clientAlias", "dataMode"], ["repositoryUrl", "deploymentUrl"]);
      for (const key of ["title", "problem", "affectedUser", "clientAlias"]) stringField(resolved, key);
      if (context.sourceMode === OFFLINE_FIXTURE && resolved.dataMode !== "SYNTHETIC") {
        throw new BppClientFailure("BPP_FIXTURE_PROJECT_MUST_BE_SYNTHETIC", "PERMANENT");
      }
      if (context.sourceMode === RECORDED_ACTUAL_RUN && resolved.dataMode !== "DEIDENTIFIED") {
        throw new BppClientFailure("BPP_RECORDED_PROJECT_MUST_BE_DEIDENTIFIED", "PERMANENT");
      }
      for (const key of ["repositoryUrl", "deploymentUrl"]) if (resolved[key] !== undefined && resolved[key] !== null && typeof resolved[key] !== "string") throw new BppClientFailure("BPP_PROJECT_URL_INVALID", "PERMANENT");
      break;
    case "CONTRACT":
      exactKeys(resolved, ["projectId", "problem", "criteria"]); stringField(resolved, "projectId"); stringField(resolved, "problem");
      if (!Array.isArray(resolved.criteria) || resolved.criteria.length !== 4) throw new BppClientFailure("BPP_CONTRACT_REQUIRES_FOUR_CLAIMS", "PERMANENT");
      for (const criterion of resolved.criteria) {
        if (!isRecord(criterion)) throw new BppClientFailure("BPP_CRITERION_INVALID", "PERMANENT");
        exactKeys(criterion, ["criterion", "metricKey", "operator", "target", "testType", "owner", "visibility"], ["baseline", "testSpecId"]); stringField(criterion, "criterion");
        if (criterion.visibility !== "PUBLIC" || (criterion.testSpecId !== undefined && criterion.testSpecId !== null)) throw new BppClientFailure("BPP_CONTRACT_CRITERION_INVALID", "PERMANENT");
      }
      validateClaimContract(resolved as unknown as BppContractBody);
      break;
    case "TEST_SPEC": {
      exactKeys(resolved, ["contractId", "criterionId", "type", "name", "runnerKey", "configJson", "expectedJson", "timeoutMs"], ["enabled"]);
      for (const key of ["contractId", "criterionId", "name", "runnerKey", "configJson", "expectedJson"]) stringField(resolved, key);
      if (resolved.type !== "HTTP" || resolved.runnerKey !== "http_json_metric_v1") throw new BppClientFailure("BPP_TEST_SPEC_RUNNER_INVALID", "PERMANENT");
      if (!Number.isInteger(resolved.timeoutMs) || (resolved.timeoutMs as number) <= 0 || (resolved.timeoutMs as number) > 120_000) throw new BppClientFailure("BPP_TEST_SPEC_TIMEOUT_INVALID", "PERMANENT");
      if (resolved.enabled !== undefined && typeof resolved.enabled !== "boolean") throw new BppClientFailure("BPP_TEST_SPEC_ENABLED_INVALID", "PERMANENT");
      const config = parseJsonObject(resolved.configJson as string, "BPP_TEST_SPEC_CONFIG_INVALID");
      const expected = parseJsonObject(resolved.expectedJson as string, "BPP_TEST_SPEC_EXPECTED_INVALID");
      if (typeof config.targetProfileKey !== "string" || typeof config.jsonKey !== "string" || !FORGEPROOF_CLAIM_METRICS.includes(config.jsonKey as (typeof FORGEPROOF_CLAIM_METRICS)[number])) throw new BppClientFailure("BPP_TEST_SPEC_CONFIG_INVALID", "PERMANENT");
      if (config.metricKey !== undefined && config.metricKey !== config.jsonKey) throw new BppClientFailure("BPP_TEST_SPEC_METRIC_KEY_MISMATCH", "PERMANENT");
      if (expected.operator !== "EQ" || expected.target !== 1) throw new BppClientFailure("BPP_TEST_SPEC_EXPECTED_MUST_BE_EQ_ONE", "PERMANENT");
      break;
    }
    case "CONTRACT_FREEZE":
      exactKeys(resolved, ["contractId"]); stringField(resolved, "contractId");
      if (context.priorAcknowledgements.filter((item) => item.targetType === "TEST_SPEC").length !== FORGEPROOF_CLAIM_METRICS.length) throw new BppClientFailure("BPP_FREEZE_REQUIRES_FOUR_TEST_SPECS", "PERMANENT");
      break;
    case "BUILD":
      exactKeys(resolved, ["projectId", "source", "repositoryUrl", "commitSha", "deploymentUrl"]); for (const key of ["projectId", "repositoryUrl", "commitSha", "deploymentUrl"]) stringField(resolved, key);
      if (context.sourceMode === OFFLINE_FIXTURE && resolved.source !== "FROZEN_SEED") {
        throw new BppClientFailure("BPP_FIXTURE_BUILD_MUST_BE_FROZEN_SEED", "PERMANENT");
      }
      if (context.sourceMode === RECORDED_ACTUAL_RUN) {
        if (resolved.source !== "GITHUB") {
          throw new BppClientFailure("BPP_RECORDED_BUILD_MUST_BE_GITHUB", "PERMANENT");
        }
        let repositoryUrl: URL;
        try {
          repositoryUrl = new URL(resolved.repositoryUrl as string);
        } catch {
          throw new BppClientFailure("BPP_RECORDED_BUILD_REPOSITORY_INVALID", "PERMANENT");
        }
        if (
          repositoryUrl.protocol !== "https:" ||
          repositoryUrl.hostname !== "github.com" ||
          !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/u.test(repositoryUrl.pathname)
        ) {
          throw new BppClientFailure("BPP_RECORDED_BUILD_REPOSITORY_INVALID", "PERMANENT");
        }
        if (!/^[a-f0-9]{40}$/u.test(resolved.commitSha as string)) {
          throw new BppClientFailure("BPP_RECORDED_BUILD_SHA_INVALID", "PERMANENT");
        }
      }
      break;
    case "EVENT":
      exactKeys(resolved, ["projectId", "type", "actorType", "text", "source", "visibility", "occurredAt", "clientRequestId"], ["buildId", "metadataJson"]); for (const key of ["projectId", "type", "actorType", "text", "source", "visibility", "occurredAt", "clientRequestId"]) stringField(resolved, key);
      oneOf(resolved.type, ["DECISION", "BUILD", "TEST", "REVIEW"], "BPP_EVENT_TYPE_INVALID");
      oneOf(resolved.actorType, ["TEAM", "AI", "SYSTEM", "CLIENT", "REVIEWER"], "BPP_EVENT_ACTOR_INVALID");
      oneOf(resolved.source, ["MANUAL", "GITHUB", "PROOFRUN", "CLIENT_REVIEW"], "BPP_EVENT_SOURCE_INVALID");
      oneOf(resolved.visibility, ["PUBLIC", "PRIVATE"], "BPP_EVENT_VISIBILITY_INVALID");
      break;
    case "TEST_RUN": exactKeys(resolved, ["specId", "buildId"]); stringField(resolved, "specId"); stringField(resolved, "buildId"); break;
    case "CLAIM": exactKeys(resolved, ["projectId", "contractId", "buildId", "criterionId"], ["text"]); for (const key of ["projectId", "contractId", "buildId", "criterionId"]) stringField(resolved, key); break;
    case "CLAIM_EDGE":
      exactKeys(resolved, ["claimId", "sourceType", "sourceId", "relation"]); for (const key of ["claimId", "sourceType", "sourceId", "relation"]) stringField(resolved, key);
      oneOf(resolved.sourceType, ["EVENT", "TEST_RUN", "CLIENT_REVIEW"], "BPP_CLAIM_EDGE_SOURCE_INVALID");
      oneOf(resolved.relation, ["SUPPORTS", "REFUTES", "SUPERSEDES", "GENERATED_FROM"], "BPP_CLAIM_EDGE_RELATION_INVALID");
      break;
    case "CLAIM_DECISION":
      exactKeys(resolved, ["claimId", "decision"], ["modifiedText"]); stringField(resolved, "claimId");
      oneOf(resolved.decision, ["ACCEPTED", "MODIFIED", "REJECTED"], "BPP_CLAIM_DECISION_INVALID");
      if (resolved.decision === "MODIFIED") stringField(resolved, "modifiedText");
      break;
    case "CLAIM_COMPILE": exactKeys(resolved, ["claimId"]); stringField(resolved, "claimId"); break;
    case "SNAPSHOT": exactKeys(resolved, ["projectId", "contractId", "buildId"]); for (const key of ["projectId", "contractId", "buildId"]) stringField(resolved, key); break;
  }
  return resolved as unknown as BppBodyByTarget[T];
}

function equivalent(actual: Record<string, unknown>, expected: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => JSON.stringify(actual[key] ?? null) === JSON.stringify(expected[key] ?? null));
}

function oneOrConflict(candidates: Record<string, unknown>[], code: string): Record<string, unknown> | undefined {
  if (candidates.length > 1) throw new BppClientFailure(code, "PERMANENT");
  return candidates[0];
}

function assertWorkbenchState(state: BppWorkbenchState): void {
  if (!isRecord(state) || (state.project !== null && !isRecord(state.project)) || (state.contract !== null && !isRecord(state.contract))) {
    throw new BppClientFailure("BPP_STATE_INVALID", "PERMANENT");
  }
  for (const key of ["builds", "testSpecs", "testRuns", "claims", "claimEdges", "events", "reviews"] as const) {
    if (!Array.isArray(state[key]) || !state[key].every(isRecord)) throw new BppClientFailure("BPP_STATE_INVALID", "PERMANENT");
  }
}

export function reconcileBppState<T extends BppTargetType>(targetType: T, body: BppBodyByTarget[T], state: BppWorkbenchState): BppEntity | undefined {
  assertWorkbenchState(state);
  const value = body as unknown as Record<string, unknown>;
  switch (targetType) {
    case "PROJECT": if (!state.project) return undefined; if (!equivalent(state.project, value, ["title", "problem", "affectedUser", "clientAlias", "repositoryUrl", "deploymentUrl", "dataMode"])) throw new BppClientFailure("BPP_PROJECT_STATE_CONFLICT", "PERMANENT"); return state.project;
    case "CONTRACT": {
      if (!state.contract) return undefined;
      if (!equivalent(state.contract, value, ["projectId", "problem"])) throw new BppClientFailure("BPP_CONTRACT_STATE_CONFLICT", "PERMANENT");
      const criteria = state.contract.criteria;
      if (!Array.isArray(criteria)) throw new BppClientFailure("BPP_CONTRACT_STATE_INVALID", "PERMANENT");
      const expectedMetrics = (body as BppContractBody).criteria.map((item) => item.metricKey).sort();
      const actualMetrics = criteria.map((item) => isRecord(item) ? item.metricKey : undefined).sort();
      if (JSON.stringify(actualMetrics) !== JSON.stringify(expectedMetrics)) throw new BppClientFailure("BPP_CONTRACT_STATE_CONFLICT", "PERMANENT");
      return state.contract;
    }
    case "TEST_SPEC": return oneOrConflict(state.testSpecs.filter((item) => equivalent(item, value, ["contractId", "criterionId", "type", "name", "runnerKey", "configJson", "expectedJson", "timeoutMs"])), "BPP_TEST_SPEC_STATE_AMBIGUOUS");
    case "CONTRACT_FREEZE": return state.contract && state.contract.id === value.contractId && state.contract.frozenAt ? state.contract : undefined;
    case "BUILD": return oneOrConflict(state.builds.filter((item) => equivalent(item, value, ["projectId", "source", "repositoryUrl", "commitSha", "deploymentUrl"])), "BPP_BUILD_STATE_AMBIGUOUS");
    case "EVENT": return state.events.find((item) => item.id === `ev_${sha256(String(value.clientRequestId)).slice(0, 24)}`);
    case "TEST_RUN": return oneOrConflict(state.testRuns.filter((item) => item.testSpecId === value.specId && item.buildId === value.buildId), "BPP_TEST_RUN_STATE_AMBIGUOUS");
    case "CLAIM": return oneOrConflict(state.claims.filter((item) => equivalent(item, value, ["projectId", "contractId", "buildId", "criterionId"])), "BPP_CLAIM_STATE_AMBIGUOUS");
    case "CLAIM_EDGE": return oneOrConflict(state.claimEdges.filter((item) => equivalent(item, value, ["claimId", "sourceType", "sourceId", "relation"])), "BPP_CLAIM_EDGE_STATE_AMBIGUOUS");
    case "CLAIM_DECISION": return state.claims.find((item) => item.id === value.claimId && item.humanDecision === value.decision);
    case "CLAIM_COMPILE": return state.claims.find((item) => item.id === value.claimId && typeof item.compiledAt === "string");
    case "SNAPSHOT": return undefined;
  }
}

function standardBinding(targetType: BppTargetType, logicalKey: string): string {
  if (targetType === "PROJECT") return "project.id";
  if (targetType === "CONTRACT") return "contract.id";
  if (targetType === "BUILD") return "build.id";
  return `${targetType.toLowerCase()}.${logicalKey}.id`;
}

export function remoteReferenceFromEntity(
  targetType: BppTargetType,
  logicalKey: string,
  entity: BppEntity,
  sourceMode: BppProjectionSourceMode = OFFLINE_FIXTURE,
): BppRemoteReference {
  if (typeof entity.id !== "string" || entity.id.length === 0) throw new BppClientFailure("BPP_RESPONSE_MISSING_REMOTE_ID", "PERMANENT");
  if (sourceMode === RECORDED_ACTUAL_RUN) {
    if (targetType === "TEST_RUN" && entity.status !== "PASS") {
      throw new BppClientFailure("BPP_RECORDED_TEST_RUN_NOT_PASS", "PERMANENT");
    }
    if (targetType === "CLAIM_DECISION" && entity.humanDecision !== "ACCEPTED") {
      throw new BppClientFailure("BPP_RECORDED_CLAIM_DECISION_NOT_ACCEPTED", "PERMANENT");
    }
    if (
      targetType === "CLAIM_COMPILE" &&
      (entity.verificationStatus !== "VERIFIED" || entity.publishStatus !== "READY")
    ) {
      throw new BppClientFailure("BPP_RECORDED_CLAIM_NOT_VERIFIED", "PERMANENT");
    }
    if (
      targetType === "SNAPSHOT" &&
      (typeof entity.publicSlug !== "string" || entity.publicSlug.length === 0 ||
        typeof entity.digest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(entity.digest))
    ) {
      throw new BppClientFailure("BPP_RECORDED_SNAPSHOT_INVALID", "PERMANENT");
    }
  }
  const bindings: Record<string, string> = { [standardBinding(targetType, logicalKey)]: entity.id };
  if (targetType === "CONTRACT") {
    if (!Array.isArray(entity.criteria)) throw new BppClientFailure("BPP_CONTRACT_RESPONSE_MISSING_CRITERIA", "PERMANENT");
    for (const criterion of entity.criteria) {
      if (!isRecord(criterion) || typeof criterion.id !== "string" || typeof criterion.metricKey !== "string") throw new BppClientFailure("BPP_CONTRACT_RESPONSE_INVALID_CRITERION", "PERMANENT");
      bindings[`criterion.${criterion.metricKey}.id`] = criterion.id;
    }
  }
  return { remoteId: entity.id, ...(typeof entity.publicSlug === "string" ? { publicSlug: entity.publicSlug } : {}), ...(typeof entity.digest === "string" ? { digest: entity.digest } : {}), bindings };
}

export async function createBppEntity<T extends BppTargetType>(client: BppClient, targetType: T, body: BppBodyByTarget[T], context: BppProjectionRequest): Promise<BppEntity> {
  switch (targetType) {
    case "PROJECT": return client.createProject(body as BppProjectBody, context);
    case "CONTRACT": return client.createContract(body as BppContractBody, context);
    case "TEST_SPEC": return client.createTestSpec(body as BppTestSpecBody, context);
    case "CONTRACT_FREEZE": return client.freezeContract(body as BppFreezeBody, context);
    case "BUILD": return client.importBuild(body as BppBuildBody, context);
    case "EVENT": return client.createEvent(body as BppEventBody, context);
    case "TEST_RUN": return client.runTest(body as BppTestRunBody, context);
    case "CLAIM": return client.draftClaim(body as BppClaimBody, context);
    case "CLAIM_EDGE": return client.createClaimEdge(body as BppClaimEdgeBody, context);
    case "CLAIM_DECISION": return client.decideClaim(body as BppClaimDecisionBody, context);
    case "CLAIM_COMPILE": return client.compileClaim(body as BppClaimCompileBody, context);
    case "SNAPSHOT": return client.createSnapshot(body as BppSnapshotBody, context);
  }
}

export class BppHttpClient implements BppClient {
  readonly #baseUrl: URL;
  readonly #teamToken: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: BppHttpClientOptions) {
    this.#baseUrl = new URL(options.baseUrl);
    if (!["http:", "https:"].includes(this.#baseUrl.protocol) || this.#baseUrl.username || this.#baseUrl.password) throw new TypeError("BPP baseUrl must be an HTTP(S) URL without credentials");
    if (!options.teamToken) throw new TypeError("BPP team token is required");
    this.#teamToken = options.teamToken;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeoutMs = options.timeoutMs ?? 15_000;
    if (!Number.isInteger(this.#timeoutMs) || this.#timeoutMs < 1) throw new TypeError("BPP timeoutMs must be a positive integer");
  }

  readWorkbenchState(): Promise<BppWorkbenchState> { return this.#request<BppWorkbenchState>("GET", "/api/state"); }
  createProject(body: BppProjectBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", "/api/projects", body); }
  createContract(body: BppContractBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", "/api/contracts", body); }
  createTestSpec(body: BppTestSpecBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", "/api/test-specs", body); }
  freezeContract(body: BppFreezeBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", `/api/contracts/${encodeURIComponent(body.contractId)}/freeze`, {}); }
  importBuild(body: BppBuildBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", "/api/builds/import", body); }
  createEvent(body: BppEventBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", "/api/events", body); }
  runTest(body: BppTestRunBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", `/api/tests/${encodeURIComponent(body.specId)}/run`, { buildId: body.buildId }); }
  draftClaim(body: BppClaimBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", "/api/claims/draft", body); }
  createClaimEdge(body: BppClaimEdgeBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", "/api/claim-edges", body); }
  decideClaim(body: BppClaimDecisionBody): Promise<BppEntity> { const { claimId, ...request } = body; return this.#request<BppEntity>("POST", `/api/claims/${encodeURIComponent(claimId)}/decision`, request); }
  compileClaim(body: BppClaimCompileBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", `/api/claims/${encodeURIComponent(body.claimId)}/compile`, {}); }
  createSnapshot(body: BppSnapshotBody): Promise<BppEntity> { return this.#request<BppEntity>("POST", "/api/snapshots", body); }

  async #request<T extends BppEntity | BppWorkbenchState>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const response = await this.#fetch(new URL(path, this.#baseUrl), {
      method,
      headers: { accept: "application/json", ...(method === "POST" ? { "content-type": "application/json" } : {}), "x-bpp-role": "team", "x-bpp-token": this.#teamToken },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    let envelope: BppEnvelope<unknown>;
    try {
      envelope = await response.json() as BppEnvelope<unknown>;
    } catch (error) {
      throw new BppClientFailure("BPP_ENVELOPE_INVALID_JSON", response.ok ? "PERMANENT" : response.status >= 500 ? "RETRYABLE" : "PERMANENT", { statusCode: response.status, cause: error });
    }
    if (!isRecord(envelope) || typeof envelope.requestId !== "string" || !("data" in envelope) || !("error" in envelope)) throw new BppClientFailure("BPP_ENVELOPE_INVALID", "PERMANENT", { statusCode: response.status });
    if (!response.ok || envelope.error) {
      const code = isRecord(envelope.error) && typeof envelope.error.code === "string" ? envelope.error.code : `HTTP_${response.status}`;
      const disposition = response.status === 408 ? "AMBIGUOUS" : response.status === 425 || response.status === 429 || response.status >= 500 ? "RETRYABLE" : "PERMANENT";
      throw new BppClientFailure(code, disposition, { statusCode: response.status });
    }
    if (!isRecord(envelope.data)) throw new BppClientFailure("BPP_ENVELOPE_DATA_INVALID", "PERMANENT", { statusCode: response.status });
    return envelope.data as T;
  }
}
