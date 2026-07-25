import { once } from "node:events";
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from "node:http";
import { canonicalJson, sha256Bytes } from "../../../packages/contracts/src/index.ts";
import { toProofMetricsApi } from "../../proof-api/src/index.ts";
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
const PUBLIC_EVIDENCE_PATH = /^\/api\/forgeproof\/public\/([^/]+)$/u;
const RECORDED_EVIDENCE_PATH = /^\/api\/forgeproof\/recorded-run\/(summary|events|metrics|recovery|launch-logs)$/u;
const DEFAULT_MAX_REQUEST_BYTES = 16 * 1024;
const SOURCE_MODES = ["LIVE", "RECORDED_ACTUAL_RUN", "OFFLINE_FIXTURE"] as const;
const PROJECTION_STATUSES = ["PENDING", "SENDING", "ACKNOWLEDGED", "RETRYABLE", "DEAD_LETTER"] as const;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const PUBLIC_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const MAX_RECORDED_PAGE_SIZE = 500;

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

function decodeIdentifier(raw: string, name: string, pattern: RegExp): string {
  let value: string;
  try {
    value = decodeURIComponent(raw);
  } catch {
    throw new GatewayHttpError(400, "INPUT_INVALID", `${name} is invalid`);
  }
  if (!pattern.test(value)) {
    throw new GatewayHttpError(400, "INPUT_INVALID", `${name} is invalid`);
  }
  return value;
}

function decodeRunId(raw: string): string {
  return decodeIdentifier(raw, "runId", RUN_ID_PATTERN);
}

function decodePublicSlug(raw: string): string {
  return decodeIdentifier(raw, "slug", PUBLIC_SLUG_PATTERN);
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function queryInteger(url: URL, name: string, fallback: number, maximum: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  if (!/^\d+$/u.test(raw)) throw new GatewayHttpError(400, "INPUT_INVALID", `${name} is invalid`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new GatewayHttpError(400, "INPUT_INVALID", `${name} is invalid`);
  }
  return value;
}

function recordedQuery(url: URL): { offset?: number; limit: number; tail?: number } {
  const tailRaw = url.searchParams.get("tail");
  if (tailRaw !== null) {
    if (url.searchParams.has("offset") || url.searchParams.has("limit")) {
      throw new GatewayHttpError(400, "INPUT_INVALID", "tail cannot be combined with offset or limit");
    }
    return { limit: MAX_RECORDED_PAGE_SIZE, tail: queryInteger(url, "tail", 100, MAX_RECORDED_PAGE_SIZE) };
  }
  return {
    offset: queryInteger(url, "offset", 0, Number.MAX_SAFE_INTEGER),
    limit: queryInteger(url, "limit", 100, MAX_RECORDED_PAGE_SIZE)
  };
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
  let manifestHash: string;
  try {
    const canonicalManifestBytes = canonicalJson(manifest);
    manifestHash = sha256Bytes(canonicalManifestBytes);
  } catch {
    throw new GatewayHttpError(422, "MANIFEST_INVALID", "Evidence validation failed", { runId });
  }
  if (
    manifest.runId !== runId ||
    manifest.mode !== proof.sourceMode ||
    manifestHash !== proof.manifestHash
  ) {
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
  const fixture = proof.sourceMode === "OFFLINE_FIXTURE";
  return {
    runId: proof.runId,
    sourceMode: proof.sourceMode,
    manifestHash: proof.manifestHash,
    valid: proof.valid,
    computedAt: proof.computedAt,
    metrics: {
      ...proof.metrics,
      ...(fixture ? { finalGatePassed: 0 } : {})
    },
    claims: proof.claims.map((claim) => ({
      claimKey: claim.claimKey,
      status: fixture ? "INCOMPLETE" : claim.status,
      ruleVersion: publicString(claim.ruleVersion),
      evidenceRefs: publicStringArray(claim.evidenceRefs)
    })),
    validationErrors: (proof.validationErrors ?? []).map((error) => ({
      code: publicString(error.code),
      message: publicString(error.message)
    }))
  };
}

function publicString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function publicNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function publicStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function publicFinding(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const finding = raw as Record<string, unknown>;
  return {
    findingId: publicString(finding.findingId),
    category: publicString(finding.category),
    severity: publicString(finding.severity),
    evidenceRefs: publicStringArray(finding.evidenceRefs),
    createdAt: publicString(finding.createdAt)
  };
}

function publicRepair(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const repair = raw as Record<string, unknown>;
  return {
    repairId: publicString(repair.repairId),
    findingIds: publicStringArray(repair.findingIds),
    decision: publicString(repair.decision),
    oldArtifactHashes: publicStringArray(repair.oldArtifactHashes),
    newArtifactHashes: publicStringArray(repair.newArtifactHashes),
    rerenderEventId: publicString(repair.rerenderEventId),
    createdAt: publicString(repair.createdAt)
  };
}

function publicRegression(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const regression = raw as Record<string, unknown>;
  return {
    regressionId: publicString(regression.regressionId),
    repairId: publicString(regression.repairId),
    subjectHashes: publicStringArray(regression.subjectHashes),
    verdict: publicString(regression.verdict),
    evidenceRefs: publicStringArray(regression.evidenceRefs),
    createdAt: publicString(regression.createdAt)
  };
}

function publicList(
  value: unknown,
  project: (item: unknown) => Record<string, unknown> | null
): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.map(project).filter((item): item is Record<string, unknown> => item !== null);
}

function publicNumberRecord(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, number] =>
      typeof entry[1] === "number" && Number.isFinite(entry[1])
    )
  );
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
    metrics: publicNumberRecord(round.metrics),
    artifacts: publicArtifacts(round),
    findings: publicList(round.findings, publicFinding),
    repairs: publicList(round.repairs, publicRepair),
    regressions: publicList(round.regressions, publicRegression)
  }));
}

function publicLongRun(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const longRun = value as Record<string, unknown>;
  const checkpoints = publicList(longRun.checkpoints, (raw) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const checkpoint = raw as Record<string, unknown>;
    return {
      checkpointId: publicString(checkpoint.checkpointId),
      createdAt: publicString(checkpoint.createdAt),
      requirementHash: publicString(checkpoint.requirementHash)
    };
  });
  const recoveryEvents = publicList(longRun.recoveryEvents, (raw) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const recovery = raw as Record<string, unknown>;
    return {
      eventId: publicString(recovery.eventId),
      createdAt: publicString(recovery.createdAt),
      checkpointId: publicString(recovery.checkpointId),
      outcome: publicString(recovery.outcome)
    };
  });
  const metricSeries = publicList(longRun.metricSeries, (raw) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const metric = raw as Record<string, unknown>;
    return {
      timestamp: publicString(metric.timestamp),
      metric: publicString(metric.metric),
      value: publicNumber(metric.value)
    };
  });
  const rawCost = typeof longRun.cost === "object" && longRun.cost !== null && !Array.isArray(longRun.cost)
    ? longRun.cost as Record<string, unknown>
    : null;
  const cost = rawCost ? {
    inputTokens: publicNumber(rawCost.inputTokens),
    outputTokens: publicNumber(rawCost.outputTokens),
    imageCalls: publicNumber(rawCost.imageCalls),
    amount: publicNumber(rawCost.amount),
    currency: publicString(rawCost.currency)
  } : null;
  return {
    startedAt: publicString(longRun.startedAt),
    endedAt: publicString(longRun.endedAt),
    unattendedMinutes: publicNumber(longRun.unattendedMinutes),
    humanEventsBetweenRounds: publicNumber(longRun.humanEventsBetweenRounds),
    checkpoints,
    recoveryEvents,
    cost,
    metricSeries
  };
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
    cost: publicLongRun(manifest.longRun)?.cost ?? null,
    findings: publicList(findings, publicFinding)
  };
}

function resultView(
  manifest: GatewayManifest,
  proof: GatewayProof,
  passport: PublicPassport | null
): Record<string, unknown> {
  const rounds = publicRounds(manifest);
  const artifacts = rounds.flatMap((round) => round.artifacts as Array<Record<string, unknown>>);
  const repairs = rounds.flatMap((round) => round.repairs as Array<Record<string, unknown>>);
  return {
    run: runViewFromManifest(manifest),
    finalArtifact: artifacts.at(-1) ?? null,
    rounds,
    repairs,
    longRun: publicLongRun(manifest.longRun),
    proof: publicProof(proof),
    passport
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

  async function evidenceFor(runId: string): Promise<{ manifest: GatewayManifest; proof: GatewayProof }> {
    const [manifest, rawProof] = await Promise.all([
      dependencies.runSource.manifest(runId),
      dependencies.proofSource.getProof(runId)
    ]);
    const proof = assertTrustedProof(rawProof, runId);
    assertManifestIdentity(manifest, proof, runId);
    return { manifest, proof };
  }

  async function handleCreate(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== "POST") throw methodNotAllowed(["POST"]);
    const input = validateCreateRunBody(await readJsonBody(request, maxRequestBytes));
    const handle = await dependencies.runSource.startRun(input);
    if (
      !RUN_ID_PATTERN.test(handle.runId) ||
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
        cost: publicLongRun({ cost: raw.cost })?.cost ?? null,
        findings: publicList(raw.findings, publicFinding)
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
    const { manifest, proof } = await evidenceFor(runId);
    let passport: PublicPassport | null = null;
    if (proofCanPublish(proof) && dependencies.projection.getPassport) {
      passport = publicPassport(await dependencies.projection.getPassport(runId));
    }
    const evidenceRun = dependencies.recordedEvidenceSource && manifest.mode === "RECORDED_ACTUAL_RUN"
      ? await dependencies.recordedEvidenceSource.summary(runId)
      : undefined;
    sendJson(response, 200, {
      data: {
        ...resultView(manifest, proof, passport),
        ...(evidenceRun ? { evidenceRun } : {})
      }
    });
  }

  async function handleRecordedEvidence(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    action: string
  ): Promise<void> {
    if (request.method !== "GET") throw methodNotAllowed(["GET"]);
    const source = dependencies.recordedEvidenceSource;
    if (!source) {
      throw new GatewayHttpError(404, "RECORDED_EVIDENCE_DISABLED", "Recorded evidence is not configured");
    }
    let data: Record<string, unknown>;
    if (action === "summary") {
      if ([...url.searchParams.keys()].length > 0) {
        throw new GatewayHttpError(400, "INPUT_INVALID", "summary does not accept query parameters");
      }
      data = await source.summary();
    } else if (action === "launch-logs") {
      const stream = url.searchParams.get("stream") ?? "cli.stdout";
      const unknown = [...url.searchParams.keys()].some((key) => key !== "stream" && key !== "tail");
      if (unknown) throw new GatewayHttpError(400, "INPUT_INVALID", "launch log query is invalid");
      data = await source.launchLogs(stream, queryInteger(url, "tail", 100, MAX_RECORDED_PAGE_SIZE));
    } else {
      const unknown = [...url.searchParams.keys()].some((key) => !["offset", "limit", "tail"].includes(key));
      if (unknown) throw new GatewayHttpError(400, "INPUT_INVALID", "recorded evidence query is invalid");
      const query = recordedQuery(url);
      data = action === "events"
        ? await source.events(query)
        : action === "metrics"
          ? await source.metrics(query)
          : await source.recovery(query);
    }
    sendJson(response, 200, { data });
  }

  async function handlePublicEvidence(response: ServerResponse, slug: string): Promise<void> {
    const reference = dependencies.publicEvidenceSource
      ? await dependencies.publicEvidenceSource.getBySlug(slug)
      : null;
    if (!reference) {
      throw new GatewayHttpError(404, "PUBLIC_EVIDENCE_NOT_FOUND", "Public evidence was not found");
    }
    if (reference.slug !== slug || !RUN_ID_PATTERN.test(reference.runId)) {
      throw new GatewayHttpError(422, "PUBLIC_EVIDENCE_INVALID", "Public evidence validation failed");
    }
    const { manifest, proof } = await evidenceFor(reference.runId);
    if (manifest.mode === "OFFLINE_FIXTURE" && proof.sourceMode === "OFFLINE_FIXTURE") {
      sendJson(response, 200, {
        data: {
          slug,
          ...resultView(manifest, proof, null)
        }
      });
      return;
    }
    if (
      manifest.mode !== "RECORDED_ACTUAL_RUN" || proof.sourceMode !== "RECORDED_ACTUAL_RUN" ||
      manifest.status !== "ACCEPT" || !proofCanPublish(proof) || !dependencies.projection.getPassport
    ) {
      throw new GatewayHttpError(422, "PUBLIC_EVIDENCE_INVALID", "Public evidence validation failed", {
        runId: reference.runId
      });
    }
    const passport = publicPassport(await dependencies.projection.getPassport(reference.runId));
    if (!passport || passport.slug !== slug) {
      throw new GatewayHttpError(422, "PUBLIC_EVIDENCE_INVALID", "Public evidence validation failed", {
        runId: reference.runId
      });
    }
    sendJson(response, 200, {
      data: {
        slug,
        ...resultView(manifest, proof, passport)
      }
    });
  }

  async function handleMetrics(response: ServerResponse, runId: string): Promise<void> {
    const { proof } = await evidenceFor(runId);
    sendJson(response, 200, toProofMetricsApi(proof));
  }

  async function handleSync(
    request: IncomingMessage,
    response: ServerResponse,
    runId: string
  ): Promise<void> {
    await requireEmptyBody(request, maxRequestBytes);
    await authorize(request, "SYNC", runId);
    const { proof } = await evidenceFor(runId);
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
    const { manifest, proof } = await evidenceFor(runId);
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

      const recordedMatch = RECORDED_EVIDENCE_PATH.exec(pathname);
      if (recordedMatch) {
        await handleRecordedEvidence(request, response, url, recordedMatch[1]!);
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

      const publicEvidenceMatch = PUBLIC_EVIDENCE_PATH.exec(pathname);
      if (publicEvidenceMatch) {
        const slug = decodePublicSlug(publicEvidenceMatch[1]!);
        if (request.method !== "GET") throw methodNotAllowed(["GET"]);
        await handlePublicEvidence(response, slug);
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
