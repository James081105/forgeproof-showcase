/**
 * ============================================================================
 * ForgeProof 验真进化场 - UNIFIED BACKEND INTERFACE
 * ============================================================================
 *
 * This is the SINGLE file that defines every backend contract the frontend
 * talks to. To retarget the app at a real server:
 *   1. set VITE_API_BASE (e.g. "https://api.example.com/v1") and
 *      VITE_USE_MOCK="false" in your .env
 *   2. adjust paths/methods in the ENDPOINTS registry below if your server
 *      differs from the default REST layout
 *   3. everything else (types, stores, components) follows automatically
 *
 * Types are lifted faithfully from schemas/contracts.v2.json (the vendored
 * implementation contract). Field names match the backend 1:1; the few
 * UI-derived convenience types are marked with a `[UI]` comment.
 *
 * This integration build is live-only and never falls back to fixtures.
 * ============================================================================
 */

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------

// guard: import.meta.env is only injected by Vite; it is undefined in a plain
// Node/tsx import context.
const env: Record<string, string | undefined> =
  (import.meta.env ?? {}) as Record<string, string | undefined>

export const API_BASE: string = env.VITE_API_BASE ?? 'http://127.0.0.1:8787'

/** Retained for the header/footer mode badge; this integration is live-only. */
export const USE_MOCK = false

export const REQUEST_TIMEOUT_MS = 12_000

// ---------------------------------------------------------------------------
// primitive / shared types  (contracts.v2.json $defs.Hash, ISOTime, ...)
// ---------------------------------------------------------------------------

/** lowercase 64-char SHA-256 hex digest, or the all-zero genesis sentinel */
export type Hash = string

/** RFC 3339 / ISO 8601 timestamp */
export type ISOTime = string

export const CONTROLLER_STATES = [
  'PREFLIGHT',
  'INGEST',
  'DECOMPOSE',
  'BUILD',
  'RENDER',
  'VERIFY',
  'TRIAGE',
  'REPAIR',
  'REGRESSION',
  'CHECKPOINT',
  'ACCEPT',
  'ESCALATE',
] as const
export type ControllerState = (typeof CONTROLLER_STATES)[number]

export const TERMINAL_STATES: readonly ControllerState[] = ['ACCEPT', 'ESCALATE']

export type EventActor =
  | 'CONTROLLER'
  | 'INVENTORY'
  | 'TIMELINE'
  | 'BUILDER'
  | 'RUNNER'
  | 'PLAN_AUDIT'
  | 'VERIFY'

export type ArtifactType =
  | 'SourceVideo'
  | 'EventRecord'
  | 'ReferenceInventory'
  | 'TimelinePlan'
  | 'PlanAuditReport'
  | 'HtmlArtifact'
  | 'RenderArtifact'
  | 'RunnerFailure'
  | 'VerificationReport'
  | 'PatchPlan'
  | 'PendingRepair'
  | 'RepairAttempt'
  | 'RegressionReport'
  | 'RoleIsolationEvidence'
  | 'ProviderAudit'
  | 'BudgetLedgerEntry'
  | 'BudgetSnapshot'
  | 'Checkpoint'
  | 'FinalMismatchReport'
  | 'TerminalRecord'
  | 'ImageCanaryReport'
  | 'LongRunPlan'
  | 'LongRunReport'
  | 'HoldoutFreezeManifest'
  | 'HoldoutReport'
  | 'CheckpointRecoveryReport'
  | 'DemoRehearsalReport'
  | 'EvidenceManifest'
  | 'ReleaseGateRecord'

/** every sealed artifact carries these (contracts $defs.* base fields) */
export interface SealedArtifact {
  run_id: string
  scope: string
  artifact_type: ArtifactType
  sha256: Hash
  created_at: ISOTime
}

// ---------------------------------------------------------------------------
// model boundary
// ---------------------------------------------------------------------------

export interface EvidenceRef {
  ref: string
  sha256?: Hash
  kind?: string
  time_ms?: number
  region?: string
}

export interface ProviderCall {
  call_id: string
  role: 'BUILDER' | 'VERIFY' | string
  session_id: string
  endpoint: string
  request_model: string
  request_hash: Hash
  response_model?: string
  attested?: boolean
  status: 'OK' | 'PROVIDER_VIOLATION' | 'ERROR'
  evidence?: EvidenceRef
}

export interface ProviderAudit {
  run_id: string
  scope: string
  artifact_type: 'ProviderAudit'
  sha256: Hash
  created_at: ISOTime
  calls: ProviderCall[]
  policy_clean: boolean
}

// ---------------------------------------------------------------------------
// input
// ---------------------------------------------------------------------------

export interface SourceVideo {
  run_id: string
  scope: string
  artifact_type: 'SourceVideo'
  sha256: Hash
  created_at: ISOTime
  title: string
  duration_ms: number
  container: string
  source_lock: Hash
  brief: string
}

export interface LaunchRunRequest {
  title: string
  brief: string
  source_ref?: string
  duration_ms?: number
}

// ---------------------------------------------------------------------------
// the append-only event chain  (contracts $defs.EventRecord)
// ---------------------------------------------------------------------------

export interface EventRecord {
  run_id: string
  seq: number
  event_type: string
  state: ControllerState
  artifact_type: ArtifactType | null
  artifact_ref: string | null
  artifact_hash: Hash | null
  prev_event_hash: Hash | null
  event_hash: Hash
  actor: EventActor
  created_at: ISOTime
}

// ---------------------------------------------------------------------------
// the four verbs - artifacts
// ---------------------------------------------------------------------------

export interface DeterministicCheck {
  name: string
  pass: boolean
  detail: string
}

/** 它写 / 它画 - sealed HTML render leaf */
export interface RenderArtifact extends SealedArtifact {
  artifact_type: 'RenderArtifact'
  html_ref: string
  html_sha256: Hash
  provider_call_id?: string
  checks: DeterministicCheck[]
  round: number
}

export type DefectSeverity = 'BLOCKER' | 'MAJOR' | 'MINOR'
export type DefectCheck =
  | 'hash_mismatch'
  | 'content_hash'
  | 'provider_evidence'
  | 'html_hash'

export interface Defect {
  id: string
  severity: DefectSeverity
  check: DefectCheck | string
  message: string
}

/** 它验 - 4-check defect table over the sealed artifact */
export interface VerificationReport extends SealedArtifact {
  artifact_type: 'VerificationReport'
  render_ref: string
  defects: Defect[]
  pass: boolean
  blocker_count: number
  major_count: number
  minor_count: number
}

/** 它修 (plan) */
export interface PatchPlan extends SealedArtifact {
  artifact_type: 'PatchPlan'
  verification_ref: string
  defect_ids: string[]
  patch_summary: string
}

export type RepairResult = 'APPLIED' | 'NOOP' | 'PLAN_TAMPERED' | 'FAILED'

/** 它修 (apply) - sandbox apply + reconciliation */
export interface RepairAttempt extends SealedArtifact {
  artifact_type: 'RepairAttempt'
  patch_plan_ref: string
  result: RepairResult
  diff_summary: string
  meaningful: boolean
}

/** 它修 (regress) */
export interface RegressionReport extends SealedArtifact {
  artifact_type: 'RegressionReport'
  repair_attempt_ref: string
  regress_pass: boolean
  notes: string
}

export type CheckpointVerdict = 'CONTINUE' | 'ESCALATE' | 'ACCEPT_CANDIDATE'

/** 它修 (decide) */
export interface Checkpoint extends SealedArtifact {
  artifact_type: 'Checkpoint'
  regression_ref: string
  verdict: CheckpointVerdict
  round: number
}

// ---------------------------------------------------------------------------
// the gate  (contracts $defs.GateCheck, GateCheckSet)
// ---------------------------------------------------------------------------

export type GateCheckStatus = 'PASS' | 'FAIL' | 'UNAVAILABLE'

export interface GateCheck {
  name: string
  pass: boolean
  status: GateCheckStatus
  measured: string
  threshold: string
  command: string
  exit_code: number
  output_ref: string
  input_hashes: Hash[]
}

/** the 15 gate checks, in canonical order (GATE_CHECK_ORDER in step-artifacts.ts) */
export interface GateCheckSet {
  source_lock: GateCheck
  provider_lock: GateCheck
  timeline_plan: GateCheck
  single_html: GateCheck
  playback_controls: GateCheck
  duration: GateCheck
  prohibited_resources: GateCheck
  narration_subtitles: GateCheck
  official_priority: GateCheck
  open_defects: GateCheck
  meaningful_repairs: GateCheck
  independent_verify: GateCheck
  final_mismatch_report: GateCheck
  evidence_completeness: GateCheck
  budget: GateCheck
}

export const GATE_CHECK_NAMES = [
  'source_lock',
  'provider_lock',
  'timeline_plan',
  'single_html',
  'playback_controls',
  'duration',
  'prohibited_resources',
  'narration_subtitles',
  'official_priority',
  'open_defects',
  'meaningful_repairs',
  'independent_verify',
  'final_mismatch_report',
  'evidence_completeness',
  'budget',
] as const
export type GateCheckName = (typeof GATE_CHECK_NAMES)[number]

export type EscalateStopReason =
  | 'PROVIDER_VIOLATION'
  | 'VISION_UNSUPPORTED'
  | 'SOURCE_CHANGED'
  | 'TIMELINE_INVALID'
  | 'BUILD_FAILURE'
  | 'RENDER_FAILURE'
  | 'NOT_CONVERGING'
  | 'INSUFFICIENT_MEANINGFUL_ITERATIONS'
  | 'BUDGET_EXHAUSTED'
  | 'FATAL'

/** the sealed terminal record - ACCEPT or ESCALATE */
export type TerminalRecord =
  | {
      record_id: string
      type: 'ACCEPT'
      gate_version: 'gate-v2-run'
      checks: GateCheckSet
      final_html_ref: string
      meaningful_repair_count: number
      event_log_head_hash: Hash
      created_at: ISOTime
    }
  | {
      record_id: string
      type: 'ESCALATE'
      stop_reason: EscalateStopReason
      best_html_ref: string | null
      open_defects: string[]
      checkpoint_ref: string | null
      provider_audit_ref: string
      provider_audit_hash: Hash
      event_log_head_hash?: Hash
      resume_hint: string
      created_at: ISOTime
    }

// ---------------------------------------------------------------------------
// canary & preflight
// ---------------------------------------------------------------------------

export interface ImageCanaryReport {
  seed: string
  status: 'GO' | 'NO-GO' | 'SEMANTIC_PASS_EGRESS_UNVERIFIED'
  request_model: string
  request_hash: Hash
  response_model?: string
  observation: string
  evidence: EvidenceRef[]
  created_at: ISOTime
}

export type PreflightStatus =
  | 'PROVIDER_CONFIG_ONLY'
  | 'GO'
  | 'NO-GO'
  | 'PROVIDER_VIOLATION'

export interface PreflightReport {
  scope: 'PROVIDER_CONFIG_ONLY'
  status: PreflightStatus
  endpoint: string
  model: string
  session_check: { builder_session_id: string; verify_session_id: string; differ: boolean }
  notes: string[]
  created_at: ISOTime
}

// ---------------------------------------------------------------------------
// UI-derived aggregates  [UI] - not in contracts; convenience for the dashboard
// ---------------------------------------------------------------------------

export type StateReality = 'real' | 'partial' | 'not-implemented' | 'blocked'

export interface StateMachineMeta {
  states: ControllerState[]
  transitions: Record<ControllerState, ControllerState[]>
  terminal: ControllerState[]
  reality: Record<ControllerState, StateReality>
  wired_path: ControllerState[]
}

export interface RunSummary {
  run_id: string
  title: string
  state: ControllerState
  terminal: TerminalRecord['type'] | null
  event_count: number
  meaningful_repair_count: number
  gate_pass: number
  gate_unavailable: number
  gate_fail: number
  created_at: ISOTime
  updated_at: ISOTime
  execution_status?: string | null
  completion_status?: string | null
  delivery_status?: string | null
  long_run_status?: string | null
}

export interface RunDetail {
  summary: RunSummary
  source: SourceVideo
  events: EventRecord[]
  artifacts: Record<string, SealedArtifact>
  terminal: TerminalRecord | null
  current_state: ControllerState
  execution?: {
    status: string
    completion_status?: string
    completion_error?: string | null
    completion_event_count?: number
    long_run_minutes?: number
    long_run_status?: string
    long_run_progress?: number
    long_run_elapsed_ms?: number
    long_run_required_ms?: number
    long_run_event_count?: number
    audit_status?: string
    audit_error?: string | null
    delivery_status?: string
    rounds?: number
    error?: string | null
  }
}

export interface GateReport {
  checks: GateCheckSet
  pass_count: number
  fail_count: number
  unavailable_count: number
  firewalls: { id: string; label: string; kind: string; detail: string }[]
  terminal: TerminalRecord | null
}

export type AnyArtifact = SealedArtifact

// ---------------------------------------------------------------------------
// controller status  [UI] - aggregate health KPIs + chart breakdowns
// ---------------------------------------------------------------------------

export type ControllerHealth = 'OPERATIONAL' | 'DEGRADED' | 'ESCALATED'

export interface StatusKpi {
  total_runs: number
  in_flight: number
  escalated: number
  /** stopped at VERIFY with zero defects (happy-path paradox) */
  clean: number
  events_total: number
  /** pass / total * 100 - always < 100 here (≥11 UNAVAILABLE) */
  gate_pass_rate: number
}

export interface GateBreakdown {
  pass: number
  fail: number
  unavailable: number
  total: number
  /** true only when every gate check passes */
  all_pass: boolean
}

export interface RunOutcomeCounts {
  escalated: number
  failed_uncommitted?: number
  in_flight: number
  clean: number
}

export interface StateRealityCounts {
  real: number
  partial: number
  not_implemented: number
  blocked: number
  total: number
}

/** one bar in the four-verb activity chart */
export interface VerbActivity {
  verb: string
  state: ControllerState
  count: number
  tone: 'green' | 'cyan' | 'pink' | 'amber'
}

export interface ControllerStatus {
  mode: 'MOCK' | 'LIVE'
  backend: string
  generated_at: ISOTime
  health: ControllerHealth
  kpi: StatusKpi
  gate: GateBreakdown
  outcomes: RunOutcomeCounts
  state_reality: StateRealityCounts
  verbs: VerbActivity[]
}

// ---------------------------------------------------------------------------
// structured logs  [UI] - leveled, source-tagged log entries (NOT plain text)
// ---------------------------------------------------------------------------

export type LogLevel = 'ERROR' | 'WARN' | 'INFO' | 'DEBUG'

export type LogSource =
  | 'CONTROLLER'
  | 'INVENTORY'
  | 'TIMELINE'
  | 'PLAN_AUDIT'
  | 'BUILDER'
  | 'RUNNER'
  | 'VERIFY'
  | 'GATE'
  | 'CANARY'
  | 'PREFLIGHT'
  | 'MODEL'
  | 'ADAPTER'
  | 'SYSTEM'

export interface LogEntry {
  id: string
  ts: ISOTime
  level: LogLevel
  source: LogSource
  message: string
  run_id?: string
  /** structured key=value fields rendered inline */
  fields?: Record<string, string | number | boolean>
}

export interface LogFilter {
  level?: LogLevel[]
  source?: LogSource[]
  q?: string
}

// ---------------------------------------------------------------------------
// ENDPOINTS registry - the single place to change paths / methods
// ---------------------------------------------------------------------------

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'

interface EndpointDef<
  P extends string = string,
  M extends Method = Method,
  Req = unknown,
  Res = unknown,
> {
  method: M
  path: P
  req?: Req
  res?: Res
}

export const ENDPOINTS = {
  listRuns: { method: 'GET', path: '/runs' } as EndpointDef<'/runs', 'GET', void, RunSummary[]>,
  getRun: {
    method: 'GET',
    path: '/runs/:runId',
  } as EndpointDef<'/runs/:runId', 'GET', { runId: string }, RunDetail>,
  getEventLog: {
    method: 'GET',
    path: '/runs/:runId/events',
  } as EndpointDef<'/runs/:runId/events', 'GET', { runId: string }, EventRecord[]>,
  getArtifact: {
    method: 'GET',
    path: '/runs/:runId/artifacts/:ref',
  } as EndpointDef<'/runs/:runId/artifacts/:ref', 'GET', { runId: string; ref: string }, AnyArtifact>,
  getStateMachine: {
    method: 'GET',
    path: '/state-machine',
  } as EndpointDef<'/state-machine', 'GET', void, StateMachineMeta>,
  getGate: {
    method: 'GET',
    path: '/runs/:runId/gate',
  } as EndpointDef<'/runs/:runId/gate', 'GET', { runId: string }, GateReport>,
  getOutput: {
    method: 'GET',
    path: '/runs/:runId/output',
  } as EndpointDef<'/runs/:runId/output', 'GET', { runId: string }, string>,
  getCanary: {
    method: 'GET',
    path: '/canary',
  } as EndpointDef<'/canary', 'GET', void, { image: ImageCanaryReport; preflight: PreflightReport }>,
  launchRun: {
    method: 'POST',
    path: '/runs',
  } as EndpointDef<'/runs', 'POST', LaunchRunRequest, { run_id: string }>,
  /** SSE stream of EventRecord as a run progresses */
  streamRunEvents: {
    method: 'GET',
    path: '/runs/:runId/stream',
  } as EndpointDef<'/runs/:runId/stream', 'GET', { runId: string }, EventRecord>,
  /** aggregate controller status (KPIs + chart breakdowns) */
  getStatus: {
    method: 'GET',
    path: '/status',
  } as EndpointDef<'/status', 'GET', void, ControllerStatus>,
  /** leveled, source-tagged logs; filter via query (?level=&source=&q=) */
  getLogs: {
    method: 'GET',
    path: '/logs',
  } as EndpointDef<'/logs', 'GET', LogFilter, LogEntry[]>,
  /** SSE tail of new log entries */
  streamLogs: {
    method: 'GET',
    path: '/logs/stream',
  } as EndpointDef<'/logs/stream', 'GET', void, LogEntry>,
} as const

export type EndpointName = keyof typeof ENDPOINTS

// ---------------------------------------------------------------------------
// errors
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly endpoint: EndpointName,
    readonly cause?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

// ---------------------------------------------------------------------------
// request() - fetch wrapper (real backend path)
// ---------------------------------------------------------------------------

function withParams(path: string, params?: Record<string, string>): string {
  if (!params) return path
  let out = path
  for (const [k, v] of Object.entries(params)) {
    out = out.replace(`:${k}`, encodeURIComponent(v))
  }
  return out
}

async function request<P extends EndpointName>(
  name: P,
  params?: Record<string, string>,
  body?: unknown,
  query?: Record<string, string>,
): Promise<unknown> {
  const def = ENDPOINTS[name] as EndpointDef
  let url = API_BASE.replace(/\/$/, '') + withParams(def.path, params)
  if (query) {
    const qs = new URLSearchParams(
      Object.fromEntries(Object.entries(query).filter(([, v]) => v !== '')),
    ).toString()
    if (qs) url += `?${qs}`
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      method: def.method,
      headers:
        body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })
    if (res.status === 401) {
      // mirrors the backend's fail-closed provider contract
      throw new ApiError('PROVIDER_VIOLATION: 401 unauthorized', 401, name)
    }
    if (!res.ok) {
      const payload = await res.json().catch(() => null) as { error?: string; detail?: string } | null
      const message = [payload?.error ?? `HTTP ${res.status} ${res.statusText}`, payload?.detail]
        .filter(Boolean)
        .join(': ')
      throw new ApiError(message, res.status, name)
    }
    return await res.json()
  } catch (err) {
    if (err instanceof ApiError) throw err
    throw new ApiError(
      err instanceof Error ? err.message : 'network error',
      0,
      name,
      err,
    )
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------------------
// streamRunEvents - real SSE reader
// ---------------------------------------------------------------------------

export interface StreamSubscription {
  unsubscribe: () => void
}

function streamReal(
  runId: string,
  onEvent: (e: EventRecord) => void,
  signal: AbortSignal,
  onDisconnect?: () => void,
): StreamSubscription {
  const url =
    API_BASE.replace(/\/$/, '') + withParams(ENDPOINTS.streamRunEvents.path, { runId })
  const es = new EventSource(url)
  es.onmessage = (msg) => {
    try {
      onEvent(JSON.parse(msg.data) as EventRecord)
    } catch {
      /* ignore malformed frame */
    }
  }
  const close = () => es.close()
  es.onerror = () => {
    close()
    if (!signal.aborted) onDisconnect?.()
  }
  signal.addEventListener('abort', close)
  return { unsubscribe: close }
}

/** SSE tail of new log entries (real backend) */
function streamLogsReal(
  onEntry: (e: LogEntry) => void,
  signal: AbortSignal,
): StreamSubscription {
  const url = API_BASE.replace(/\/$/, '') + ENDPOINTS.streamLogs.path
  const es = new EventSource(url)
  es.onmessage = (msg) => {
    try {
      onEntry(JSON.parse(msg.data) as LogEntry)
    } catch {
      /* ignore malformed frame */
    }
  }
  const close = () => es.close()
  es.onerror = () => close()
  signal.addEventListener('abort', close)
  return { unsubscribe: close }
}

// ---------------------------------------------------------------------------
// the public api object
// ---------------------------------------------------------------------------

export const api = {
  async listRuns(): Promise<RunSummary[]> {
    return (await request('listRuns')) as RunSummary[]
  },

  async getRun(runId: string): Promise<RunDetail> {
    return (await request('getRun', { runId })) as RunDetail
  },

  async getEventLog(runId: string): Promise<EventRecord[]> {
    return (await request('getEventLog', { runId })) as EventRecord[]
  },

  async getArtifact(runId: string, ref: string): Promise<AnyArtifact> {
    return (await request('getArtifact', { runId, ref })) as AnyArtifact
  },

  async getStateMachine(): Promise<StateMachineMeta> {
    return (await request('getStateMachine')) as StateMachineMeta
  },

  async getGate(runId: string): Promise<GateReport> {
    return (await request('getGate', { runId })) as GateReport
  },

  outputUrl(runId: string): string {
    return API_BASE.replace(/\/$/, '') + withParams(ENDPOINTS.getOutput.path, { runId })
  },

  async getCanary(): Promise<{ image: ImageCanaryReport; preflight: PreflightReport }> {
    return (await request('getCanary')) as { image: ImageCanaryReport; preflight: PreflightReport }
  },

  async launchRun(req: LaunchRunRequest): Promise<{ run_id: string }> {
    return (await request('launchRun', undefined, req)) as { run_id: string }
  },

  /**
   * Subscribe to a run's persisted event replay and live tail.
   */
  streamRunEvents(
    runId: string,
    onEvent: (e: EventRecord) => void,
    signal: AbortSignal,
    onDisconnect?: () => void,
  ): StreamSubscription {
    return streamReal(runId, onEvent, signal, onDisconnect)
  },

  async getStatus(): Promise<ControllerStatus> {
    return (await request('getStatus')) as ControllerStatus
  },

  async getLogs(filter?: LogFilter): Promise<LogEntry[]> {
    const query: Record<string, string> = {}
    if (filter?.level?.length) query.level = filter.level.join(',')
    if (filter?.source?.length) query.source = filter.source.join(',')
    if (filter?.q) query.q = filter.q
    return (await request('getLogs', undefined, undefined, query)) as LogEntry[]
  },

  /** Live tail of newly persisted log entries. */
  streamLogs(onEntry: (e: LogEntry) => void, signal: AbortSignal): StreamSubscription {
    return streamLogsReal(onEntry, signal)
  },
}

export type Api = typeof api
