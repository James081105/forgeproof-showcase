import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  OFFLINE_FIXTURE,
  sha256,
  type BppWorkbenchState,
  type ProjectionBatch,
} from "../../services/bpp-sync/index.ts";

export const FROZEN_BPP_ROUTES = {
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

export const HTTP_E2E_METRICS = [
  { label: "Autonomous loop", claimKey: "autonomous-loop", metricKey: "autonomous_loop_claim_pass" },
  { label: "Asset repair", claimKey: "multimodal-asset-repair", metricKey: "multimodal_asset_repair_claim_pass" },
  { label: "Code repair", claimKey: "interaction-code-repair", metricKey: "interaction_code_repair_claim_pass" },
  { label: "Long run", claimKey: "long-run-stability", metricKey: "long_run_stability_claim_pass" },
] as const;

export const HTTP_E2E_MANIFEST_HASH = "c".repeat(64);
export const HTTP_E2E_RUN_ID = "run_bpp_http_e2e";

export function bppHttpProjectionBatch(): ProjectionBatch {
  const testRuns = HTTP_E2E_METRICS.map(({ claimKey }) => ({
    targetType: "TEST_RUN" as const,
    logicalKey: `${claimKey}-v1/fixture-build`,
    payload: {
      specId: `$binding:test_spec.${claimKey}-v1.id`,
      buildId: "$binding:build.id",
    },
  }));
  const claims = HTTP_E2E_METRICS.map(({ claimKey, metricKey }) => ({
    targetType: "CLAIM" as const,
    logicalKey: claimKey,
    payload: {
      projectId: "$binding:project.id",
      contractId: "$binding:contract.id",
      buildId: "$binding:build.id",
      criterionId: `$binding:criterion.${metricKey}.id`,
      text: `Fixture-only ${claimKey} claim`,
    },
  }));
  const claimEdges = HTTP_E2E_METRICS.map(({ claimKey }) => ({
    targetType: "CLAIM_EDGE" as const,
    logicalKey: `${claimKey}-test-run`,
    payload: {
      claimId: `$binding:claim.${claimKey}.id`,
      sourceType: "TEST_RUN",
      sourceId: `$binding:test_run.${claimKey}-v1/fixture-build.id`,
      relation: "SUPPORTS",
    },
  }));
  const claimDecisions = HTTP_E2E_METRICS.map(({ claimKey }) => ({
    targetType: "CLAIM_DECISION" as const,
    logicalKey: claimKey,
    payload: { claimId: `$binding:claim.${claimKey}.id`, decision: "ACCEPTED" },
  }));
  const claimCompiles = HTTP_E2E_METRICS.map(({ claimKey }) => ({
    targetType: "CLAIM_COMPILE" as const,
    logicalKey: claimKey,
    payload: { claimId: `$binding:claim.${claimKey}.id` },
  }));

  return {
    proof: {
      schemaVersion: "forgeproof.proof.v1",
      runId: HTTP_E2E_RUN_ID,
      sourceMode: OFFLINE_FIXTURE,
      manifestHash: HTTP_E2E_MANIFEST_HASH,
      valid: true,
      validationErrors: [],
    },
    intents: [
      {
        targetType: "PROJECT",
        logicalKey: "forgeproof",
        payload: {
          title: "ForgeProof",
          problem: "Fixture HTTP projection verification",
          affectedUser: "Fixture builder",
          clientAlias: "Fixture",
          repositoryUrl: "https://example.invalid/forgeproof",
          deploymentUrl: "https://example.invalid/demo",
          dataMode: "SYNTHETIC",
        },
      },
      {
        targetType: "CONTRACT",
        logicalKey: "requirement-http-e2e",
        payload: {
          projectId: "$binding:project.id",
          problem: "Fixture HTTP projection verification",
          criteria: HTTP_E2E_METRICS.map(({ label, metricKey }) => ({
            criterion: label,
            metricKey,
            operator: "EQ",
            target: 1,
            testType: "HTTP",
            owner: "TEAM",
            visibility: "PUBLIC",
          })),
        },
      },
      ...HTTP_E2E_METRICS.map(({ label, claimKey, metricKey }) => ({
        targetType: "TEST_SPEC" as const,
        logicalKey: `${claimKey}-v1`,
        payload: {
          contractId: "$binding:contract.id",
          criterionId: `$binding:criterion.${metricKey}.id`,
          type: "HTTP",
          name: `${label} proof`,
          runnerKey: "http_json_metric_v1",
          configJson: JSON.stringify({ targetProfileKey: "forgeproof_fixture", jsonKey: metricKey, metricKey }),
          expectedJson: JSON.stringify({ operator: "EQ", target: 1 }),
          timeoutMs: 30_000,
          enabled: true,
        },
      })),
      {
        targetType: "CONTRACT_FREEZE",
        logicalKey: "requirement-http-e2e",
        payload: { contractId: "$binding:contract.id" },
      },
      {
        targetType: "BUILD",
        logicalKey: "fixture-build",
        payload: {
          projectId: "$binding:project.id",
          source: "FROZEN_SEED",
          repositoryUrl: "https://example.invalid/forgeproof",
          commitSha: "fixture-build-seed",
          deploymentUrl: "https://example.invalid/demo",
        },
      },
      {
        targetType: "EVENT",
        logicalKey: "proof-ready",
        payload: {
          projectId: "$binding:project.id",
          type: "TEST",
          actorType: "SYSTEM",
          text: "Fixture proof is ready for BPP projection",
          source: "PROOFRUN",
          buildId: "$binding:build.id",
          visibility: "PUBLIC",
          metadataJson: JSON.stringify({ sourceMode: OFFLINE_FIXTURE }),
          occurredAt: "2026-07-25T00:00:00.000Z",
          clientRequestId: "forgeproof-http-e2e-proof-ready",
        },
      },
      ...testRuns,
      ...claims,
      ...claimEdges,
      ...claimDecisions,
      ...claimCompiles,
      {
        targetType: "SNAPSHOT",
        logicalKey: "fixture-snapshot",
        payload: {
          projectId: "$binding:project.id",
          contractId: "$binding:contract.id",
          buildId: "$binding:build.id",
        },
      },
    ],
  };
}

export interface BppHttpRequestRecord {
  method: string;
  path: string;
  routeKey: keyof typeof FROZEN_BPP_ROUTES | "UNMATCHED";
  headers: Record<string, string>;
  body: unknown;
  requestId: string;
}

export interface BppHttpResponseRecord {
  requestId: string;
  status: number;
  envelope: {
    data: unknown | null;
    error: { code: string; message: string } | null;
    requestId: string;
  };
}

interface FaultPlan {
  method: "GET" | "POST";
  path: string;
  remaining: number;
  status?: number;
  delayMs?: number;
}

interface MockStore {
  state: BppWorkbenchState;
  snapshots: Record<string, unknown>[];
}

export interface BppHttpMock {
  baseUrl: string;
  requests: BppHttpRequestRecord[];
  responses: BppHttpResponseRecord[];
  store: MockStore;
  failNext(method: "GET" | "POST", path: string, status?: number): void;
  delayNext(method: "GET" | "POST", path: string, delayMs: number): void;
  close(): Promise<void>;
}

function emptyState(): BppWorkbenchState {
  return {
    project: null,
    contract: null,
    builds: [],
    testSpecs: [],
    testRuns: [],
    claims: [],
    claimEdges: [],
    events: [],
    reviews: [],
  };
}

function headerRecord(request: IncomingMessage): Record<string, string> {
  return Object.fromEntries(Object.entries(request.headers).map(([key, value]) => [
    key,
    Array.isArray(value) ? value.join(", ") : value ?? "",
  ]));
}

async function requestBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > 1_000_000) throw new Error("mock request body is too large");
    chunks.push(buffer);
  }
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function routeFor(method: string, path: string): { key: keyof typeof FROZEN_BPP_ROUTES; parameter?: string } | undefined {
  if (method === "GET" && path === "/api/state") return { key: "STATE" };
  if (method !== "POST") return undefined;
  if (path === "/api/projects") return { key: "PROJECT" };
  if (path === "/api/contracts") return { key: "CONTRACT" };
  if (path === "/api/test-specs") return { key: "TEST_SPEC" };
  if (path === "/api/builds/import") return { key: "BUILD" };
  if (path === "/api/events") return { key: "EVENT" };
  if (path === "/api/claims/draft") return { key: "CLAIM" };
  if (path === "/api/claim-edges") return { key: "CLAIM_EDGE" };
  if (path === "/api/snapshots") return { key: "SNAPSHOT" };
  let match = /^\/api\/contracts\/([^/]+)\/freeze$/u.exec(path);
  if (match) return { key: "CONTRACT_FREEZE", parameter: decodeURIComponent(match[1]!) };
  match = /^\/api\/tests\/([^/]+)\/run$/u.exec(path);
  if (match) return { key: "TEST_RUN", parameter: decodeURIComponent(match[1]!) };
  match = /^\/api\/claims\/([^/]+)\/decision$/u.exec(path);
  if (match) return { key: "CLAIM_DECISION", parameter: decodeURIComponent(match[1]!) };
  match = /^\/api\/claims\/([^/]+)\/compile$/u.exec(path);
  if (match) return { key: "CLAIM_COMPILE", parameter: decodeURIComponent(match[1]!) };
  return undefined;
}

function nextId(prefix: string, collection: readonly unknown[]): string {
  return `${prefix}_srv_${collection.length + 1}`;
}

function dispatch(
  route: { key: keyof typeof FROZEN_BPP_ROUTES; parameter?: string },
  body: unknown,
  store: MockStore,
): Record<string, unknown> {
  const value = isRecord(body) ? body : {};
  switch (route.key) {
    case "STATE":
      return structuredClone(store.state) as unknown as Record<string, unknown>;
    case "PROJECT": {
      const entity = { ...value, id: "project_srv_1" };
      store.state.project = entity;
      return entity;
    }
    case "CONTRACT": {
      const criteria = Array.isArray(value.criteria)
        ? value.criteria.map((criterion, index) => {
          if (!isRecord(criterion) || typeof criterion.metricKey !== "string") throw new Error("invalid mock criterion");
          return { ...criterion, id: `criterion_srv_${index + 1}`, testSpecId: null };
        })
        : [];
      const entity = { ...value, id: "contract_srv_1", criteria, frozenAt: null };
      store.state.contract = entity;
      return entity;
    }
    case "TEST_SPEC": {
      const entity = { ...value, id: nextId("test_spec", store.state.testSpecs) };
      store.state.testSpecs.push(entity);
      const criteria = store.state.contract?.criteria;
      if (Array.isArray(criteria)) {
        const criterion = criteria.find((candidate) => isRecord(candidate) && candidate.id === value.criterionId);
        if (isRecord(criterion)) criterion.testSpecId = entity.id;
      }
      return entity;
    }
    case "CONTRACT_FREEZE": {
      if (!store.state.contract || store.state.contract.id !== route.parameter) throw new Error("contract not found");
      store.state.contract = { ...store.state.contract, frozenAt: "2026-07-25T00:00:00.000Z" };
      return store.state.contract;
    }
    case "BUILD": {
      const entity = { ...value, id: nextId("build", store.state.builds) };
      store.state.builds.push(entity);
      return entity;
    }
    case "EVENT": {
      const requestId = String(value.clientRequestId);
      const entity = { ...value, id: `ev_${sha256(requestId).slice(0, 24)}` };
      store.state.events.push(entity);
      return entity;
    }
    case "TEST_RUN": {
      const entity = {
        ...value,
        id: nextId("test_run", store.state.testRuns),
        testSpecId: route.parameter,
        status: "PASS",
      };
      store.state.testRuns.push(entity);
      return entity;
    }
    case "CLAIM": {
      const entity = {
        ...value,
        id: nextId("claim", store.state.claims),
        humanDecision: "PENDING",
        compiledAt: null,
      };
      store.state.claims.push(entity);
      return entity;
    }
    case "CLAIM_EDGE": {
      const entity = { ...value, id: nextId("claim_edge", store.state.claimEdges) };
      store.state.claimEdges.push(entity);
      return entity;
    }
    case "CLAIM_DECISION": {
      const claim = store.state.claims.find((candidate) => candidate.id === route.parameter);
      if (!claim) throw new Error("claim not found");
      claim.humanDecision = value.decision;
      return claim;
    }
    case "CLAIM_COMPILE": {
      const claim = store.state.claims.find((candidate) => candidate.id === route.parameter);
      if (!claim) throw new Error("claim not found");
      claim.compiledAt = "2026-07-25T00:00:01.000Z";
      claim.verificationStatus = "VERIFIED";
      claim.publishStatus = "READY";
      return claim;
    }
    case "SNAPSHOT": {
      const entity = {
        ...value,
        id: nextId("snapshot", store.snapshots),
        publicSlug: "forgeproof-http-e2e",
        digest: `sha256:${"d".repeat(64)}`,
      };
      store.snapshots.push(entity);
      return entity;
    }
  }
}

function sendEnvelope(
  response: ServerResponse,
  responses: BppHttpResponseRecord[],
  requestId: string,
  status: number,
  data: unknown | null,
  error: { code: string; message: string } | null,
): void {
  const envelope = { data, error, requestId };
  if (response.destroyed) return;
  responses.push({ requestId, status, envelope: structuredClone(envelope) });
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(envelope));
}

async function waitForDelayOrClose(response: ServerResponse, delayMs: number): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      response.off("close", finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    response.once("close", finish);
  });
}

export async function startBppHttpMock(teamToken = "fixture_team_credential"): Promise<BppHttpMock> {
  const requests: BppHttpRequestRecord[] = [];
  const responses: BppHttpResponseRecord[] = [];
  const faults: FaultPlan[] = [];
  const store: MockStore = { state: emptyState(), snapshots: [] };
  let requestSequence = 0;

  const server = createServer(async (request, response) => {
    const requestId = `mock_request_${++requestSequence}`;
    const method = request.method ?? "";
    const path = new URL(request.url ?? "/", "http://mock.invalid").pathname;
    const route = routeFor(method, path);
    try {
      const body = await requestBody(request);
      requests.push({
        method,
        path,
        routeKey: route?.key ?? "UNMATCHED",
        headers: headerRecord(request),
        body,
        requestId,
      });

      if (request.headers["x-bpp-role"] !== "team" || request.headers["x-bpp-token"] !== teamToken) {
        sendEnvelope(response, responses, requestId, 401, null, { code: "BPP_TEAM_AUTH_REQUIRED", message: "TEAM headers required" });
        return;
      }
      if (!route) {
        sendEnvelope(response, responses, requestId, 404, null, { code: "BPP_ROUTE_NOT_FOUND", message: "route not found" });
        return;
      }

      const fault = faults.find((candidate) => candidate.remaining > 0 && candidate.method === method && candidate.path === path);
      if (fault) {
        fault.remaining -= 1;
        if (fault.status !== undefined) {
          sendEnvelope(response, responses, requestId, fault.status, null, { code: `MOCK_HTTP_${fault.status}`, message: "injected HTTP failure" });
          return;
        }
      }

      const data = dispatch(route, body, store);
      if (fault?.delayMs !== undefined) {
        await waitForDelayOrClose(response, fault.delayMs);
      }
      sendEnvelope(response, responses, requestId, route.key === "STATE" ? 200 : 201, data, null);
    } catch (error) {
      sendEnvelope(response, responses, requestId, 500, null, {
        code: "MOCK_HANDLER_FAILURE",
        message: error instanceof Error ? error.message : "unknown mock failure",
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    responses,
    store,
    failNext(method, path, status = 503) {
      faults.push({ method, path, status, remaining: 1 });
    },
    delayNext(method, path, delayMs) {
      if (!Number.isInteger(delayMs) || delayMs < 1) throw new TypeError("delayMs must be a positive integer");
      faults.push({ method, path, delayMs, remaining: 1 });
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}
