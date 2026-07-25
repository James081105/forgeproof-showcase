import { once } from "node:events";
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from "node:http";
import { GatewayHttpError, normalizeError, toErrorEnvelope } from "./errors.ts";
import { serveStaticFile } from "./static-files.ts";
import type {
  AdminAction,
  GatewayDependencies,
  GatewayEvent,
  GatewayManifest,
  GatewayOptions,
  GatewayProof,
  PublicPassport,
  SyncOutcome
} from "./types.ts";
import {
  parseLastEventId,
  readJsonBody,
  requireEmptyBody,
  validateCreateRunBody
} from "./validation.ts";

const RUN_PATH = /^\/api\/forgeproof\/runs\/([^/]+)(?:\/(events|result|sync|finalize))?$/u;
const PROOF_METRICS_PATH = /^\/api\/forgeproof\/proof\/([^/]+)\/metrics$/u;
const DEFAULT_MAX_REQUEST_BYTES = 16 * 1024;
const SOURCE_MODES = ["LIVE", "RECORDED_ACTUAL_RUN", "OFFLINE_FIXTURE"] as const;
const PROJECTION_STATUSES = ["PENDING", "SENDING", "ACKNOWLEDGED", "RETRYABLE", "DEAD_LETTER"] as const;

function sendJson(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...headers
  });
  response.end(body);
}

function methodNotAllowed(allowed: readonly string[]): GatewayHttpError {
  return new GatewayHttpError(405, "METHOD_NOT_ALLOWED", "Method is not allowed", {
    allow: allowed.join(", ")
  });
}

function decodeRunId(raw: string): string {
  let runId: string;
  try {
    runId = decodeURIComponent(raw);
  } catch {
    throw new GatewayHttpError(400, "INPUT_INVALID", "runId is invalid");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/u.test(runId)) {
    throw new GatewayHttpError(400, "INPUT_INVALID", "runId is invalid");
  }
  return runId;
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function assertTrustedProof(proof: GatewayProof | null, runId: string): GatewayProof {
  if (!proof) {
    throw new GatewayHttpError(404, "PROOF_NOT_FOUND", "Proof was not found", { runId });
  }
  if (
    proof.runId !== runId ||
    !proof.valid ||
    !SOURCE_MODES.includes(proof.sourceMode) ||
    !/^[a-f0-9]{64}$/u.test(proof.manifestHash)
  ) {
    throw new GatewayHttpError(422, "MANIFEST_INVALID", "Evidence validation failed", { runId });
  }
  const requiredMetrics = [
    proof.metrics?.autonomousRounds,
    proof.metrics?.humanEventsBetweenRounds,
    proof.metrics?.assetRegenerationCount,
    proof.metrics?.codeRepairCount,
    proof.metrics?.unattendedMinutes,
    proof.metrics?.finalGatePassed
  ];
  if (!requiredMetrics.every(finiteNonNegative) || ![0, 1].includes(proof.metrics.finalGatePassed)) {
    throw new GatewayHttpError(422, "MANIFEST_INVALID", "Evidence validation failed", { runId });
  }
  const countMetrics = requiredMetrics.slice(0, 4);
  if (!countMetrics.every((value) => typeof value === "number" && Number.isSafeInteger(value))) {
    throw new GatewayHttpError(422, "MANIFEST_INVALID", "Evidence validation failed", { runId });
  }
  if (!Array.isArray(proof.claims) || proof.claims.some((claim) =>
    typeof claim?.claimKey !== "string" || !["PASS", "FAIL", "INCOMPLETE"].includes(claim.status)
  )) {
    throw new GatewayHttpError(422, "MANIFEST_INVALID", "Evidence validation failed", { runId });
  }
  return proof;
}

function assertManifestIdentity(manifest: GatewayManifest, proof: GatewayProof, runId: string): void {
  if (manifest.runId !== runId || manifest.mode !== proof.sourceMode) {
    throw new GatewayHttpError(422, "MANIFEST_INVALID", "Evidence validation failed", { runId });
  }
}

function proofCanPublish(proof: GatewayProof): boolean {
  return proof.sourceMode !== "OFFLINE_FIXTURE" &&
    proof.metrics.finalGatePassed === 1 &&
    proof.claims.length > 0 &&
    proof.claims.every((claim) => claim.status === "PASS");
}

function publicProof(proof: GatewayProof): Record<string, unknown> {
  return {
    runId: proof.runId,
    sourceMode: proof.sourceMode,
    manifestHash: proof.manifestHash,
    valid: proof.valid,
    computedAt: proof.computedAt,
    metrics: { ...proof.metrics },
    claims: proof.claims.map((claim) => ({
      claimKey: claim.claimKey,
      status: claim.status,
      ruleVersion: claim.ruleVersion,
      evidenceRefs: Array.isArray(claim.evidenceRefs) ? [...claim.evidenceRefs] : []
    })),
    validationErrors: (proof.validationErrors ?? []).map((error) => ({
      code: error.code,
      message: error.message
    }))
  };
}

function publicArtifacts(round: Record<string, unknown>): Array<Record<string, unknown>> {
  if (!Array.isArray(round.artifacts)) return [];
  return round.artifacts.map((raw) => {
    const artifact = raw as Record<string, unknown>;
    return {
      artifactId: artifact.artifactId,
      kind: artifact.kind,
      mediaType: artifact.mediaType,
      sha256: artifact.sha256,
      round: artifact.round,
      sourceEventId: artifact.sourceEventId,
      replacesArtifactId: artifact.replacesArtifactId
    };
  });
}

function publicRounds(manifest: GatewayManifest): Array<Record<string, unknown>> {
  return (manifest.rounds ?? []).map((round) => ({
    round: round.round,
    startedAt: round.startedAt,
    endedAt: round.endedAt,
    metrics: typeof round.metrics === "object" && round.metrics !== null ? { ...round.metrics } : {},
    artifacts: publicArtifacts(round),
    findings: Array.isArray(round.findings) ? structuredClone(round.findings) : [],
    repairs: Array.isArray(round.repairs) ? structuredClone(round.repairs) : [],
    regressions: Array.isArray(round.regressions) ? structuredClone(round.regressions) : []
  }));
}

function runViewFromManifest(manifest: GatewayManifest): Record<string, unknown> {
  const events = Array.isArray(manifest.events) ? manifest.events : [];
  const lastEvent = events.at(-1);
  const rounds = Array.isArray(manifest.rounds) ? manifest.rounds : [];
  const findings = rounds.flatMap((round) => Array.isArray(round.findings) ? round.findings : []);
  return {
    runId: manifest.runId,
    status: lastEvent?.state ?? manifest.status,
    terminalStatus: manifest.status,
    mode: manifest.mode,
    round: lastEvent?.round ?? 0,
    timing: manifest.timing ?? null,
    cost: typeof manifest.longRun?.cost === "object" ? structuredClone(manifest.longRun.cost) : null,
    findings: structuredClone(findings)
  };
}

function publicPassport(passport: PublicPassport | null | undefined): PublicPassport | null {
  if (!passport || passport.status !== "PUBLISHED" || typeof passport.slug !== "string" || passport.slug === "") {
    return null;
  }
  return {
    ...(typeof passport.passportId === "string" ? { passportId: passport.passportId } : {}),
    slug: passport.slug,
    status: "PUBLISHED",
    ...(typeof passport.url === "string" ? { url: passport.url } : {})
  };
}

function publicSyncOutcome(runId: string, proof: GatewayProof, outcome: SyncOutcome): Record<string, unknown> {
  const pending = outcome.status !== "ACKNOWLEDGED";
  return {
    runId,
    sourceMode: proof.sourceMode,
    status: pending ? "PROOF_SYNC_PENDING" : "ACKNOWLEDGED",
    projectionStatus: outcome.status,
    projectionId: typeof outcome.projectionId === "string" ? outcome.projectionId : null,
    retryAfterMs: finiteNonNegative(outcome.retryAfterMs) ? outcome.retryAfterMs : null,
    published: false,
    passport: null
  };
}

async function writeSse(response: ServerResponse, event: GatewayEvent): Promise<void> {
  const chunk = `id: ${event.seq}\nevent: ${event.eventType || "message"}\ndata: ${JSON.stringify(event)}\n\n`;
  if (response.write(chunk)) return;
  await Promise.race([once(response, "drain"), once(response, "close")]);
}

function remoteAddress(request: IncomingMessage): string | undefined {
  return request.socket.remoteAddress;
}

export function createGatewayHandler(
  dependencies: GatewayDependencies,
  options: GatewayOptions = {}
): RequestListener {
  const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  if (!Number.isSafeInteger(maxRequestBytes) || maxRequestBytes < 1) {
    throw new TypeError("maxRequestBytes must be a positive safe integer");
  }

  async function authorize(request: IncomingMessage, action: AdminAction, runId?: string): Promise<void> {
    const allowed = dependencies.authorizer
      ? await dependencies.authorizer.authorize({ headers: request.headers, remoteAddress: remoteAddress(request) }, action)
      : false;
    if (!allowed) {
      throw new GatewayHttpError(403, "FORBIDDEN", "This operation is not permitted", { runId });
    }
  }

  async function proofFor(runId: string): Promise<GatewayProof> {
    return assertTrustedProof(await dependencies.proofSource.getProof(runId), runId);
  }

  async function handleCreate(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== "POST") throw methodNotAllowed(["POST"]);
    const input = validateCreateRunBody(await readJsonBody(request, maxRequestBytes));
    const handle = await dependencies.runSource.startRun(input);
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/u.test(handle.runId) ||
      typeof handle.status !== "string" ||
      handle.status === "" ||
      !SOURCE_MODES.includes(handle.mode) ||
      typeof handle.createdAt !== "string" ||
      !Number.isFinite(Date.parse(handle.createdAt))
    ) {
      throw new GatewayHttpError(502, "EVO_INVALID_RESPONSE", "Run source returned an invalid response");
    }
    sendJson(response, 201, {
      data: {
        runId: handle.runId,
        status: handle.status,
        mode: handle.mode,
        eventsUrl: `/api/forgeproof/runs/${encodeURIComponent(handle.runId)}/events`,
        resultUrl: `/runs/${encodeURIComponent(handle.runId)}/result`
      }
    });
  }

  async function handleRunGet(response: ServerResponse, runId: string): Promise<void> {
    let view: Record<string, unknown>;
    if (dependencies.runSource.getRun) {
      const raw = await dependencies.runSource.getRun(runId);
      view = {
        runId,
        status: raw.status,
        terminalStatus: raw.terminalStatus,
        mode: raw.mode,
        round: raw.round,
        timing: raw.timing ?? null,
        cost: raw.cost ?? null,
        findings: Array.isArray(raw.findings) ? structuredClone(raw.findings) : []
      };
    } else {
      view = runViewFromManifest(await dependencies.runSource.manifest(runId));
    }
    sendJson(response, 200, { data: view });
  }

  async function handleEvents(
    request: IncomingMessage,
    response: ServerResponse,
    runId: string
  ): Promise<void> {
    const header = request.headers["last-event-id"];
    const lastEventId = parseLastEventId(Array.isArray(header) ? header[0] : header);
    const events = dependencies.runSource.events(runId);
    response.writeHead(200, {
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff"
    });
    response.flushHeaders();
    let previousSequence = -1;
    for await (const event of events) {
      if (response.destroyed || request.destroyed) break;
      if (
        event.runId !== runId ||
        !Number.isSafeInteger(event.seq) ||
        event.seq < 0 ||
        event.seq <= previousSequence
      ) {
        throw new GatewayHttpError(502, "EVO_INVALID_RESPONSE", "Run source returned an invalid response", { runId });
      }
      previousSequence = event.seq;
      if (event.seq <= lastEventId) continue;
      await writeSse(response, event);
    }
    response.end();
  }

  async function handleResult(response: ServerResponse, runId: string): Promise<void> {
    const manifest = await dependencies.runSource.manifest(runId);
    const proof = await proofFor(runId);
    assertManifestIdentity(manifest, proof, runId);
    const rounds = publicRounds(manifest);
    const artifacts = rounds.flatMap((round) => round.artifacts as Array<Record<string, unknown>>);
    const repairs = rounds.flatMap((round) => round.repairs as unknown[]);
    let passport: PublicPassport | null = null;
    if (proofCanPublish(proof) && dependencies.projection.getPassport) {
      passport = publicPassport(await dependencies.projection.getPassport(runId));
    }
    sendJson(response, 200, {
      data: {
        run: runViewFromManifest(manifest),
        finalArtifact: artifacts.at(-1) ?? null,
        rounds,
        repairs,
        longRun: manifest.longRun ? structuredClone(manifest.longRun) : null,
        proof: publicProof(proof),
        passport
      }
    });
  }

  async function handleMetrics(response: ServerResponse, runId: string): Promise<void> {
    const proof = await proofFor(runId);
    const claimPass = (key: string): 0 | 1 =>
      proof.claims.find((claim) => claim.claimKey === key)?.status === "PASS" ? 1 : 0;
    sendJson(response, 200, {
      run_id: runId,
      manifest_hash: proof.manifestHash,
      source_mode: proof.sourceMode,
      proof_valid: proof.valid ? 1 : 0,
      autonomous_rounds: proof.metrics.autonomousRounds,
      human_events_between_rounds: proof.metrics.humanEventsBetweenRounds,
      asset_regeneration_count: proof.metrics.assetRegenerationCount,
      code_repair_count: proof.metrics.codeRepairCount,
      unattended_minutes: proof.metrics.unattendedMinutes,
      final_gate_passed: proof.sourceMode === "OFFLINE_FIXTURE" ? 0 : proof.metrics.finalGatePassed,
      autonomous_loop_claim_pass: claimPass("autonomous_loop"),
      multimodal_asset_repair_claim_pass: claimPass("multimodal_asset_repair"),
      interaction_code_repair_claim_pass: claimPass("interaction_code_repair"),
      long_run_stability_claim_pass: claimPass("long_run_stability")
    });
  }

  async function handleSync(
    request: IncomingMessage,
    response: ServerResponse,
    runId: string
  ): Promise<void> {
    await requireEmptyBody(request, maxRequestBytes);
    await authorize(request, "SYNC", runId);
    const proof = await proofFor(runId);
    const outcome = await dependencies.projection.sync(runId, proof);
    if (!PROJECTION_STATUSES.includes(outcome.status)) {
      throw new GatewayHttpError(502, "PROJECTION_INVALID_RESPONSE", "Proof service returned an invalid response", {
        runId
      });
    }
    const status = outcome.status === "RETRYABLE" || outcome.status === "PENDING" || outcome.status === "SENDING"
      ? 202
      : 200;
    sendJson(response, status, { data: publicSyncOutcome(runId, proof, outcome) });
  }

  async function handleFinalize(
    request: IncomingMessage,
    response: ServerResponse,
    runId: string
  ): Promise<void> {
    await requireEmptyBody(request, maxRequestBytes);
    await authorize(request, "FINALIZE", runId);
    const proof = await proofFor(runId);
    const manifest = await dependencies.runSource.manifest(runId);
    assertManifestIdentity(manifest, proof, runId);
    if (manifest.status !== "ACCEPT") {
      throw new GatewayHttpError(409, "RUN_NOT_TERMINAL", "Run is not accepted and terminal", { runId });
    }
    if (!proofCanPublish(proof)) {
      throw new GatewayHttpError(
        409,
        proof.sourceMode === "OFFLINE_FIXTURE" ? "FIXTURE_NOT_PUBLISHABLE" : "PROOF_INCOMPLETE",
        proof.sourceMode === "OFFLINE_FIXTURE"
          ? "Fixture proof cannot be published"
          : "Proof gates are incomplete",
        { runId }
      );
    }
    const outcome = await dependencies.projection.finalize(runId, proof);
    const passport = publicPassport(outcome.passport);
    if (outcome.status !== "PUBLISHED" || !passport) {
      throw new GatewayHttpError(503, "PROOF_FINALIZE_FAILED", "Proof publication did not complete", {
        retryable: outcome.status === "PENDING",
        runId
      });
    }
    sendJson(response, 200, { data: { runId, status: "PUBLISHED", passport } });
  }

  async function handleDemoReset(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== "POST") throw methodNotAllowed(["POST"]);
    await requireEmptyBody(request, maxRequestBytes);
    if (!dependencies.demoReset) {
      throw new GatewayHttpError(404, "DEMO_RESET_DISABLED", "Demo reset is not enabled");
    }
    await authorize(request, "DEMO_RESET");
    const result = await dependencies.demoReset.reset();
    if (typeof result.resetId !== "string" || result.resetId === "" || result.healthy !== true) {
      throw new GatewayHttpError(503, "DEMO_RESET_FAILED", "Demo reset health check failed", {
        retryable: true
      });
    }
    const checks = Object.fromEntries(
      Object.entries(result.checks ?? {}).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean")
    );
    sendJson(response, 200, { data: { resetId: result.resetId, healthy: true, checks } });
  }

  return async (request, response) => {
    let runId: string | undefined;
    try {
      const url = new URL(request.url ?? "/", "http://forgeproof.local");
      const pathname = url.pathname;
      if (pathname === "/api/forgeproof/runs") {
        await handleCreate(request, response);
        return;
      }
      if (pathname === "/api/forgeproof/demo/reset") {
        await handleDemoReset(request, response);
        return;
      }

      const runMatch = RUN_PATH.exec(pathname);
      if (runMatch) {
        runId = decodeRunId(runMatch[1]!);
        const action = runMatch[2];
        if (!action) {
          if (request.method !== "GET") throw methodNotAllowed(["GET"]);
          await handleRunGet(response, runId);
          return;
        }
        if (action === "events") {
          if (request.method !== "GET") throw methodNotAllowed(["GET"]);
          await handleEvents(request, response, runId);
          return;
        }
        if (action === "result") {
          if (request.method !== "GET") throw methodNotAllowed(["GET"]);
          await handleResult(response, runId);
          return;
        }
        if (request.method !== "POST") throw methodNotAllowed(["POST"]);
        if (action === "sync") {
          await handleSync(request, response, runId);
          return;
        }
        await handleFinalize(request, response, runId);
        return;
      }

      const proofMatch = PROOF_METRICS_PATH.exec(pathname);
      if (proofMatch) {
        runId = decodeRunId(proofMatch[1]!);
        if (request.method !== "GET") throw methodNotAllowed(["GET"]);
        await handleMetrics(response, runId);
        return;
      }

      if (!pathname.startsWith("/api/") && options.staticFiles &&
        await serveStaticFile(request, response, pathname, options.staticFiles)) {
        return;
      }
      throw new GatewayHttpError(404, "ROUTE_NOT_FOUND", "Route was not found");
    } catch (rawError) {
      const error = normalizeError(rawError, runId);
      dependencies.logger?.error("gateway request failed", {
        code: error.code,
        method: request.method,
        path: request.url?.split("?", 1)[0],
        runId,
        causeName: rawError instanceof Error ? rawError.name : typeof rawError
      });
      if (response.headersSent) {
        if (!response.destroyed) {
          response.write(`event: error\ndata: ${JSON.stringify(toErrorEnvelope(error))}\n\n`);
          response.end();
        }
        return;
      }
      const headers = error.allow ? { Allow: error.allow } : {};
      sendJson(response, error.status, toErrorEnvelope(error), headers);
    }
  };
}

export function createGatewayServer(
  dependencies: GatewayDependencies,
  options: GatewayOptions = {}
): Server {
  return createServer(createGatewayHandler(dependencies, options));
}
