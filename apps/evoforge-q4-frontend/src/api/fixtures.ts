/**
 * EvoForge Q4 - mock fixtures & mock adapter
 *
 * Serves a complete, internally-consistent run so the dashboard is usable with
 * zero backend. Event hashes are linked (prev_event_hash -> event_hash, genesis
 * '0'*64) exactly like the real append-only chain; values are deterministic
 * (no Math.random) so the simulated stream is reproducible.
 *
 * This file is referenced ONLY by endpoints.ts when USE_MOCK is true. It is not
 * a backend interface - change backend contracts in endpoints.ts, not here.
 */

import type {
  AnyArtifact,
  Checkpoint,
  ControllerStatus,
  Defect,
  EventRecord,
  GateCheck,
  GateCheckSet,
  GateReport,
  ImageCanaryReport,
  LaunchRunRequest,
  LogEntry,
  LogFilter,
  LogLevel,
  LogSource,
  PreflightReport,
  RenderArtifact,
  RepairAttempt,
  RunDetail,
  RunSummary,
  SealedArtifact,
  SourceVideo,
  StateMachineMeta,
  StateReality,
  StreamSubscription,
  TerminalRecord,
  VerificationReport,
  VerbActivity,
  PatchPlan,
  ControllerState,
  DeterministicCheck,
} from './endpoints'

// ---------------------------------------------------------------------------
// deterministic helpers (no Math.random - reproducible mock stream)
// ---------------------------------------------------------------------------

const GENESIS = '0'.repeat(64)

/** FNV-1a -> 64-char hex. Deterministic, looks like a real digest. */
function mkHash(seed: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x1000193
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (c + 0x9e), 0x85ebca6b) >>> 0
  }
  let out = ''
  let a = h1
  let b = h2
  for (let i = 0; i < 8; i++) {
    a = Math.imul(a, 0x85ebca77) ^ (b >>> (i & 7))
    b = Math.imul(b, 0xc2b2ae3d) ^ (a >>> (i & 3))
    out += a.toString(16).padStart(8, '0')
  }
  return out.slice(0, 64)
}

function shortRef(kind: string, n: number): string {
  return `${kind}-${String(n).padStart(4, '0')}`
}

// ---------------------------------------------------------------------------
// state-machine meta (matches state-machine.ts + STATE-MACHINE.md)
// ---------------------------------------------------------------------------

export const STATE_MACHINE: StateMachineMeta = {
  states: [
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
  ],
  transitions: {
    PREFLIGHT: ['INGEST', 'ESCALATE'],
    INGEST: ['DECOMPOSE', 'ESCALATE'],
    DECOMPOSE: ['BUILD', 'ESCALATE'],
    BUILD: ['RENDER', 'ESCALATE'],
    RENDER: ['VERIFY', 'TRIAGE', 'ESCALATE'],
    VERIFY: ['TRIAGE', 'ESCALATE'],
    TRIAGE: ['REPAIR', 'CHECKPOINT'],
    REPAIR: ['REGRESSION', 'CHECKPOINT'],
    REGRESSION: ['CHECKPOINT'],
    CHECKPOINT: ['RENDER', 'ACCEPT', 'ESCALATE'],
    ACCEPT: [],
    ESCALATE: [],
  },
  terminal: ['ACCEPT', 'ESCALATE'],
  reality: {
    PREFLIGHT: 'partial',
    INGEST: 'not-implemented',
    DECOMPOSE: 'not-implemented',
    BUILD: 'real',
    RENDER: 'real',
    VERIFY: 'real',
    TRIAGE: 'real',
    REPAIR: 'real',
    REGRESSION: 'real',
    CHECKPOINT: 'real',
    ACCEPT: 'blocked',
    ESCALATE: 'real',
  },
  wired_path: ['BUILD', 'RENDER', 'VERIFY', 'TRIAGE', 'REPAIR', 'REGRESSION', 'CHECKPOINT', 'ESCALATE'],
}

// ---------------------------------------------------------------------------
// one canonical demo run
// ---------------------------------------------------------------------------

const RUN_ID = 'run-2026-0725-canary-01'
const RUN_CREATED = '2026-07-25T09:14:02+08:00'

const source: SourceVideo = {
  run_id: RUN_ID,
  scope: 'STEP_CHAIN_SMOKE',
  artifact_type: 'SourceVideo',
  sha256: mkHash('source:' + RUN_ID),
  created_at: RUN_CREATED,
  title: '递归与分治 · 讲解视频复刻',
  duration_ms: 184_000,
  container: 'mp4',
  source_lock: mkHash('source-lock:' + RUN_ID),
  brief:
    '复刻一段约3分钟的「递归与分治」讲解视频：单文件 HTML，自带播放控制与字幕轨，' +
    '无外部资源依赖，画面随讲解推进而绘制。',
}

// --- the sealed HTML the factory produced (BUILD stub -> RENDER) ---------
const SEALED_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>递归与分治</title><style>body{margin:0;background:#0b0d10;color:#e6edf3;
font:14px/1.6 ui-monospace,monospace;padding:32px}
h1{font-family:monospace;color:#3ee68a;margin:0 0 8px}
.dot{color:#4ad8e8}</style></head>
<body><h1>递归与分治 <span class="dot">·</span> recursion &amp; divide-and-conquer</h1>
<p>将问题分解为同构子问题，直至到达基准情形，再合并子解。</p>
<p class="dot">// sealed by EvoForge · 它写 → 它画 → 它验</p>
</body></html>`

interface EventSpec {
  event_type: string
  state: ControllerState
  artifact_type: SealedArtifact['artifact_type']
  ref: string
  artifact: SealedArtifact
}

// build the artifact set first so events can reference them
const now = (offsetMs: number) =>
  new Date(Date.parse(RUN_CREATED) + offsetMs).toISOString()

const htmlArtifact: SealedArtifact & { html: string } = {
  run_id: RUN_ID,
  scope: 'STEP_CHAIN_SMOKE',
  artifact_type: 'HtmlArtifact',
  sha256: mkHash('html:' + RUN_ID),
  created_at: now(1_000),
  html: SEALED_HTML,
}

const renderChecks: DeterministicCheck[] = [
  { name: 'single_file', pass: true, detail: 'no external resources' },
  { name: 'has_playback_controls', pass: true, detail: 'play/pause + scrubber present' },
  { name: 'has_subtitle_track', pass: false, detail: 'subtitle <track> missing' },
]

const renderArtifact: RenderArtifact = {
  run_id: RUN_ID,
  scope: 'STEP_CHAIN_SMOKE',
  artifact_type: 'RenderArtifact',
  sha256: mkHash('render:' + RUN_ID),
  created_at: now(4_000),
  html_ref: 'html-0001',
  html_sha256: htmlArtifact.sha256,
  provider_call_id: 'call-0001',
  checks: renderChecks,
  round: 1,
}

const defects: Defect[] = [
  {
    id: 'D-01',
    severity: 'MAJOR',
    check: 'provider_evidence',
    message: 'subtitle track absent - narration_subtitles gate cannot pass',
  },
  {
    id: 'D-02',
    severity: 'MINOR',
    check: 'html_hash',
    message: 'inline <style> not canonicalized; content-hash unstable',
  },
  {
    id: 'D-03',
    severity: 'MINOR',
    check: 'content_hash',
    message: 'duration meta tag drifts ±120ms across re-renders',
  },
]

const verificationReport: VerificationReport = {
  run_id: RUN_ID,
  scope: 'STEP_CHAIN_SMOKE',
  artifact_type: 'VerificationReport',
  sha256: mkHash('verify:' + RUN_ID),
  created_at: now(7_000),
  render_ref: renderArtifact.html_ref,
  defects,
  pass: false,
  blocker_count: 0,
  major_count: 1,
  minor_count: 2,
}

const patchPlan: PatchPlan = {
  run_id: RUN_ID,
  scope: 'STEP_CHAIN_SMOKE',
  artifact_type: 'PatchPlan',
  sha256: mkHash('patch:' + RUN_ID),
  created_at: now(10_000),
  verification_ref: 'verify-0001',
  defect_ids: ['D-01', 'D-02'],
  patch_summary:
    'inject a <track kind="subtitles"> element sourced from the narration transcript; canonicalize inline <style>.',
}

const repairAttempt: RepairAttempt = {
  run_id: RUN_ID,
  scope: 'STEP_CHAIN_SMOKE',
  artifact_type: 'RepairAttempt',
  sha256: mkHash('repair:' + RUN_ID),
  created_at: now(14_000),
  patch_plan_ref: 'patch-0001',
  result: 'APPLIED',
  diff_summary: '+1 <track> element, -1 inline <style> → canonicalized <style> block',
  meaningful: true,
}

const regressionReport: SealedArtifact & {
  repair_attempt_ref: string
  regress_pass: boolean
  notes: string
} = {
  run_id: RUN_ID,
  scope: 'STEP_CHAIN_SMOKE',
  artifact_type: 'RepairAttempt',
  sha256: mkHash('regress:' + RUN_ID),
  created_at: now(17_000),
  repair_attempt_ref: 'repair-0001',
  regress_pass: true,
  notes: 're-render → re-verify: subtitle check now present; duration drift persists (deferred).',
}

const checkpoint: Checkpoint = {
  run_id: RUN_ID,
  scope: 'STEP_CHAIN_SMOKE',
  artifact_type: 'Checkpoint',
  sha256: mkHash('checkpoint:' + RUN_ID),
  created_at: now(20_000),
  regression_ref: 'repair-0001',
  verdict: 'ESCALATE',
  round: 1,
}

// --- gate check set: 4 real (2 pass / 2 fail) + 11 unavailable -----------
function mkCheck(
  name: string,
  status: 'PASS' | 'FAIL' | 'UNAVAILABLE',
  measured: string,
  threshold: string,
): GateCheck {
  return {
    name,
    pass: status === 'PASS',
    status,
    measured,
    threshold,
    command: `node --import tsx src/cli.ts gate-v2 --check ${name}`,
    exit_code: status === 'PASS' ? 0 : status === 'FAIL' ? 1 : 3,
    output_ref: `gate/${name}.json`,
    input_hashes: [mkHash('gate-input:' + name)],
  }
}

const checks: GateCheckSet = {
  source_lock: mkCheck('source_lock', 'UNAVAILABLE', 'no upstream artifact', 'frozen sha256'),
  provider_lock: mkCheck('provider_lock', 'PASS', '1/1 calls policy-clean', '0 violations'),
  timeline_plan: mkCheck('timeline_plan', 'PASS', 'head=64-hex valid', '64-hex'),
  single_html: mkCheck('single_html', 'UNAVAILABLE', 'no upstream artifact', '1 file'),
  playback_controls: mkCheck('playback_controls', 'UNAVAILABLE', 'Chromium not open', 'play+pause+scrub'),
  duration: mkCheck('duration', 'UNAVAILABLE', 'Chromium not open', '±2% of 184s'),
  prohibited_resources: mkCheck('prohibited_resources', 'UNAVAILABLE', 'Chromium not open', '0 egress'),
  narration_subtitles: mkCheck('narration_subtitles', 'UNAVAILABLE', 'Chromium not open', 'track present'),
  official_priority: mkCheck('official_priority', 'UNAVAILABLE', 'no upstream artifact', 'ranked'),
  open_defects: mkCheck('open_defects', 'FAIL', '1 major / 2 minor', '0 major, ≤3 minor'),
  meaningful_repairs: mkCheck('meaningful_repairs', 'FAIL', 'count=1', 'count≥3'),
  independent_verify: mkCheck('independent_verify', 'UNAVAILABLE', 'role-isolation pending', 'builder≠verify'),
  final_mismatch_report: mkCheck('final_mismatch_report', 'UNAVAILABLE', 'no upstream artifact', '≤minor'),
  evidence_completeness: mkCheck('evidence_completeness', 'UNAVAILABLE', 'no upstream artifact', 'all present'),
  budget: mkCheck('budget', 'UNAVAILABLE', 'no upstream artifact', 'within ledger'),
}

const terminal: Extract<TerminalRecord, { type: 'ESCALATE' }> = {
  record_id: 'term-0001',
  type: 'ESCALATE',
  stop_reason: 'NOT_CONVERGING',
  best_html_ref: 'html-0001',
  open_defects: [
    'narration_subtitles gate UNAVAILABLE (needs Chromium)',
    'meaningful_repairs count=1 < floor 3',
  ],
  checkpoint_ref: 'checkpoint-0001',
  provider_audit_ref: 'audit-0001',
  provider_audit_hash: mkHash('audit:' + RUN_ID),
  event_log_head_hash: '', // filled after chain build
  resume_hint:
    'Attach an independent egress audit + open Chromium to materialize the 11 UNAVAILABLE checks; ' +
    'run ≥3 distinct verified repair rounds to lift meaningful_repairs above the floor.',
  created_at: now(23_000),
}

// --- assemble the event chain (linked prev -> event hash) ----------------
const eventSpecs: EventSpec[] = [
  {
    event_type: 'BUILD_STUB_SEALED',
    state: 'BUILD',
    artifact_type: 'HtmlArtifact',
    ref: 'html-0001',
    artifact: htmlArtifact,
  },
  {
    event_type: 'RENDER_SEALED',
    state: 'RENDER',
    artifact_type: 'RenderArtifact',
    ref: 'render-0001',
    artifact: renderArtifact,
  },
  {
    event_type: 'VERIFY_SEALED',
    state: 'VERIFY',
    artifact_type: 'VerificationReport',
    ref: 'verify-0001',
    artifact: verificationReport,
  },
  {
    event_type: 'PATCH_PLAN_SEALED',
    state: 'TRIAGE',
    artifact_type: 'PatchPlan',
    ref: 'patch-0001',
    artifact: patchPlan,
  },
  {
    event_type: 'REPAIR_SEALED',
    state: 'REPAIR',
    artifact_type: 'RepairAttempt',
    ref: 'repair-0001',
    artifact: repairAttempt,
  },
  {
    event_type: 'REGRESSION_SEALED',
    state: 'REGRESSION',
    artifact_type: 'RepairAttempt',
    ref: 'repair-0001',
    artifact: regressionReport,
  },
  {
    event_type: 'CHECKPOINT_SEALED',
    state: 'CHECKPOINT',
    artifact_type: 'Checkpoint',
    ref: 'checkpoint-0001',
    artifact: checkpoint,
  },
  {
    event_type: 'TERMINAL_SEALED',
    state: 'ESCALATE',
    artifact_type: 'TerminalRecord',
    ref: 'term-0001',
    artifact: terminal as unknown as SealedArtifact,
  },
]

function buildChain(specs: EventSpec[]): { events: EventRecord[]; head: string } {
  const events: EventRecord[] = []
  let prev = GENESIS
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i]!
    const artifact_hash = s.artifact.sha256
    const preimage = `${RUN_ID}|${i}|${s.event_type}|${s.state}|${s.artifact_type}|${s.ref}|${artifact_hash}|${prev}`
    const event_hash = mkHash(preimage)
    events.push({
      run_id: RUN_ID,
      seq: i,
      event_type: s.event_type,
      state: s.state,
      artifact_type: s.artifact_type,
      artifact_ref: s.ref,
      artifact_hash,
      prev_event_hash: prev,
      event_hash,
      actor: 'CONTROLLER',
      created_at: s.artifact.created_at,
    })
    prev = event_hash
  }
  return { events, head: prev }
}

const { events: FULL_CHAIN, head: HEAD_HASH } = buildChain(eventSpecs)
// backfill the terminal's head hash now that the chain is sealed
terminal.event_log_head_hash = HEAD_HASH

const ARTIFACTS: Record<string, SealedArtifact> = {
  'html-0001': htmlArtifact,
  'render-0001': renderArtifact,
  'verify-0001': verificationReport,
  'patch-0001': patchPlan,
  'repair-0001': repairAttempt,
  'checkpoint-0001': checkpoint,
  'term-0001': terminal as unknown as SealedArtifact,
}

// --- the run summary + a couple of siblings for the list view ------------
const demoRunSummary: RunSummary = {
  run_id: RUN_ID,
  title: source.title,
  state: 'ESCALATE',
  terminal: 'ESCALATE',
  event_count: FULL_CHAIN.length,
  meaningful_repair_count: 1,
  gate_pass: 2,
  gate_unavailable: 11,
  gate_fail: 2,
  created_at: RUN_CREATED,
  updated_at: terminal.created_at,
}

const cleanRunSummary: RunSummary = {
  run_id: 'run-2026-0725-clean-02',
  title: '冒泡排序 · 讲解视频复刻',
  state: 'VERIFY',
  terminal: null,
  event_count: 2,
  meaningful_repair_count: 0,
  gate_pass: 2,
  gate_unavailable: 11,
  gate_fail: 0,
  created_at: '2026-07-25T08:02:11+08:00',
  updated_at: '2026-07-25T08:02:48+08:00',
}

const inFlightRunSummary: RunSummary = {
  run_id: 'run-2026-0725-live-03',
  title: '动态规划入门 · 讲解视频复刻',
  state: 'REPAIR',
  terminal: null,
  event_count: 4,
  meaningful_repair_count: 0,
  gate_pass: 0,
  gate_unavailable: 11,
  gate_fail: 0,
  created_at: '2026-07-25T09:31:55+08:00',
  updated_at: '2026-07-25T09:32:40+08:00',
}

const RUNS: RunSummary[] = [demoRunSummary, inFlightRunSummary, cleanRunSummary]

const gateReport: GateReport = {
  checks,
  pass_count: 2,
  fail_count: 2,
  unavailable_count: 11,
  firewalls: [
    {
      id: 'TYPE',
      label: 'type · gate-intrinsic',
      kind: 'GateDecision has no ACCEPT member',
      detail:
        'GateDecision is a single-member union "ESCALATE". There is no ACCEPT value to return.',
    },
    {
      id: 'SCHEMA',
      label: 'schema · gate-intrinsic',
      kind: 'sealed decision: z.literal("ESCALATE")',
      detail:
        'The sealed record fixes decision=ESCALATE and gate_all_pass=false. Even a logic bug computing true could not be sealed.',
    },
    {
      id: 'NOT-ALL-PASS',
      label: 'not-all-pass · caller-bounded',
      kind: '≥11 of 15 checks UNAVAILABLE',
      detail:
        '11 browser-dependent checks are honestly UNAVAILABLE, never silently PASS. An all-pass set is arithmetically out of reach.',
    },
  ],
  terminal,
}

// ---------------------------------------------------------------------------
// canary + preflight
// ---------------------------------------------------------------------------

const imageCanary: ImageCanaryReport = {
  seed: 'adventurex-q4-v1',
  status: 'SEMANTIC_PASS_EGRESS_UNVERIFIED',
  request_model: 'step-explore',
  request_hash: mkHash('canary-req'),
  response_model: 'step-explore',
  observation:
    'Screenshot diff within tolerance; model attested step-explore via SSE message_start. ' +
    'Reported SEMANTIC_PASS_EGRESS_UNVERIFIED (not GO) until an independent egress audit is attached.',
  evidence: [
    { ref: 'canary/request.sanitized.json', sha256: mkHash('canary-req'), kind: 'sanitized-request' },
    { ref: 'canary/response.sse.raw', sha256: mkHash('canary-resp'), kind: 'raw-sse' },
    { ref: 'canary/screenshot.png', sha256: mkHash('canary-shot'), kind: 'screenshot' },
  ],
  created_at: '2026-07-25T09:10:00+08:00',
}

const preflight: PreflightReport = {
  scope: 'PROVIDER_CONFIG_ONLY',
  status: 'PROVIDER_CONFIG_ONLY',
  endpoint: 'https://api.stepfun.com/v1/messages',
  model: 'step-explore',
  session_check: {
    builder_session_id: 'sess-b-7f3a',
    verify_session_id: 'sess-v-2c19',
    differ: true,
  },
  notes: [
    'scoped PROVIDER_CONFIG_ONLY - does not replace RoleIsolationEvidence',
    'session check proves only that two IDs differ',
    'whitelist contract: x-api-key + anthropic-version; fails on 401, never guesses a second auth method',
  ],
  created_at: '2026-07-25T09:11:20+08:00',
}

// ---------------------------------------------------------------------------
// structured logs - derived from the demo run's lifecycle
// ---------------------------------------------------------------------------

let _logSeq = 0
function log(
  level: LogLevel,
  source: LogSource,
  message: string,
  fields?: Record<string, string | number | boolean>,
  run_id: string = RUN_ID,
  ts_offset = 0,
): LogEntry {
  const id = 'log-' + String(_logSeq++).padStart(4, '0')
  return {
    id,
    ts: new Date(Date.parse(RUN_CREATED) + ts_offset).toISOString(),
    level,
    source,
    message,
    run_id,
    fields,
  }
}

export const LOG_ENTRIES: LogEntry[] = [
  log('INFO', 'SYSTEM', 'controller boot · step-explore single-model lock', { endpoint: 'api.stepfun.com/v1/messages', model: 'step-explore' }, RUN_ID, -3000),
  log('DEBUG', 'PREFLIGHT', 'preflight scoped PROVIDER_CONFIG_ONLY', { status: 'PASS', violations: 0 }, RUN_ID, -2000),
  log('INFO', 'CONTROLLER', `run started · ${source.title}`, { run_id: RUN_ID }, RUN_ID, 0),
  log('INFO', 'CONTROLLER', 'BUILD stub sealed HtmlArtifact', { ref: 'html-0001' }),
  log('DEBUG', 'MODEL', 'render requested · step-explore via SSE', { round: 1, role: 'BUILDER' }, RUN_ID, 3000),
  log('INFO', 'CONTROLLER', 'RENDER sealed RenderArtifact', { ref: 'render-0001', round: 1 }, RUN_ID, 4000),
  log('WARN', 'CONTROLLER', 'verification found defects', { blocker: 0, major: 1, minor: 2 }, RUN_ID, 7000),
  log('INFO', 'CONTROLLER', 'patch plan sealed', { ref: 'patch-0001', defects: 2 }, RUN_ID, 10000),
  log('INFO', 'CONTROLLER', 'repair applied in sandbox', { ref: 'repair-0001', result: 'APPLIED', meaningful: true }, RUN_ID, 14000),
  log('DEBUG', 'CONTROLLER', 'regression re-verify passed', { regress_pass: true }, RUN_ID, 17000),
  log('WARN', 'GATE', 'checkpoint verdict ESCALATE', { round: 1, verdict: 'ESCALATE' }, RUN_ID, 20000),
  log('ERROR', 'GATE', 'gate sealed ESCALATE terminal record', { stop_reason: 'NOT_CONVERGING', all_pass: false }, RUN_ID, 23000),
  log('ERROR', 'GATE', 'open defects blocking ACCEPT', { narration_subtitles: 'UNAVAILABLE', meaningful_repairs: 'count=1<3' }, RUN_ID, 23100),
  log('INFO', 'CANARY', 'image canary reported SEMANTIC_PASS_EGRESS_UNVERIFIED', { seed: 'adventurex-q4-v1', exit: 3 }, RUN_ID, 23200),
  log('DEBUG', 'SYSTEM', 'event chain head hash sealed', { head: HEAD_HASH.slice(0, 12) + '…' }, RUN_ID, 23300),
  log('INFO', 'SYSTEM', 'in-flight run active', { run_id: 'run-2026-0725-live-03', state: 'REPAIR' }, 'run-2026-0725-live-03', 24000),
]

function filterLogs(entries: LogEntry[], f?: LogFilter): LogEntry[] {
  if (!f) return entries
  return entries.filter((e) => {
    if (f.level?.length && !f.level.includes(e.level)) return false
    if (f.source?.length && !f.source.includes(e.source)) return false
    if (f.q) {
      const hay = `${e.message} ${e.source} ${e.run_id ?? ''} ${JSON.stringify(e.fields ?? {})}`.toLowerCase()
      if (!hay.includes(f.q.toLowerCase())) return false
    }
    return true
  })
}

// ---------------------------------------------------------------------------
// controller status - aggregate KPIs + chart breakdowns
// ---------------------------------------------------------------------------

const STATUS_VERBS: VerbActivity[] = [
  { verb: '它写 / 它画', state: 'RENDER', count: 2, tone: 'green' },
  { verb: '它验', state: 'VERIFY', count: 1, tone: 'cyan' },
  { verb: '它修', state: 'TRIAGE', count: 4, tone: 'pink' },
  { verb: 'gate', state: 'ESCALATE', count: 1, tone: 'amber' },
]

export const controllerStatus: ControllerStatus = {
  mode: 'MOCK',
  backend: 'mock fixtures',
  generated_at: new Date(Date.parse(RUN_CREATED) + 24000).toISOString(),
  health: 'DEGRADED',
  kpi: {
    total_runs: RUNS.length,
    in_flight: RUNS.filter((r) => r.terminal === null && r.state !== 'VERIFY').length,
    escalated: RUNS.filter((r) => r.terminal === 'ESCALATE').length,
    clean: RUNS.filter((r) => r.state === 'VERIFY' && r.terminal === null).length,
    events_total: RUNS.reduce((s, r) => s + r.event_count, 0),
    gate_pass_rate: Math.round((2 / 15) * 100),
  },
  gate: {
    pass: 2,
    fail: 2,
    unavailable: 11,
    total: 15,
    all_pass: false,
  },
  outcomes: {
    escalated: RUNS.filter((r) => r.terminal === 'ESCALATE').length,
    in_flight: RUNS.filter((r) => r.terminal === null && r.state !== 'VERIFY').length,
    clean: RUNS.filter((r) => r.state === 'VERIFY' && r.terminal === null).length,
  },
  state_reality: {
    real: Object.values(STATE_MACHINE.reality).filter((r) => r === 'real').length,
    partial: Object.values(STATE_MACHINE.reality).filter((r) => r === 'partial').length,
    not_implemented: Object.values(STATE_MACHINE.reality).filter((r) => r === 'not-implemented').length,
    blocked: Object.values(STATE_MACHINE.reality).filter((r) => r === 'blocked').length,
    total: STATE_MACHINE.states.length,
  },
  verbs: STATUS_VERBS,
}

// ---------------------------------------------------------------------------
// mock adapter - the shape endpoints.ts expects in USE_MOCK mode
// ---------------------------------------------------------------------------

export const mockAdapter = {
  listRuns(): RunSummary[] {
    return RUNS
  },

  getRun(runId: string): RunDetail {
    // the canonical demo run is the only one with full detail; others fall back
    const summary = RUNS.find((r) => r.run_id === runId) ?? demoRunSummary
    const events = runId === RUN_ID ? FULL_CHAIN : FULL_CHAIN.slice(0, summary.event_count)
    const last = events[events.length - 1]
    return {
      summary,
      source,
      events,
      artifacts: ARTIFACTS,
      terminal: summary.terminal === 'ESCALATE' ? terminal : null,
      current_state: last ? last.state : summary.state,
    }
  },

  getEventLog(runId: string): EventRecord[] {
    if (runId === RUN_ID) return FULL_CHAIN
    const r = RUNS.find((x) => x.run_id === runId)
    return FULL_CHAIN.slice(0, r ? r.event_count : FULL_CHAIN.length)
  },

  getArtifact(_runId: string, ref: string): AnyArtifact {
    return ARTIFACTS[ref] ?? htmlArtifact
  },

  getStateMachine(): StateMachineMeta {
    return STATE_MACHINE
  },

  getGate(_runId: string): GateReport {
    return gateReport
  },

  getCanary(): { image: ImageCanaryReport; preflight: PreflightReport } {
    return { image: imageCanary, preflight }
  },

  launchRun(req: LaunchRunRequest): { run_id: string } {
    // deterministic id from the brief so repeated launches are stable
    const id = 'run-' + mkHash(req.brief || req.title).slice(0, 12)
    return { run_id: id }
  },

  /**
   * Replays the demo chain on a timer so the UI animates the loop. Each event
   * arrives ~700ms apart; on completion the stream resolves.
   */
  streamRunEvents(
    runId: string,
    onEvent: (e: EventRecord) => void,
    signal: AbortSignal,
  ): StreamSubscription {
    const chain = runId === RUN_ID ? FULL_CHAIN : FULL_CHAIN.slice(0, 3)
    let i = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const step = () => {
      if (signal.aborted) return
      const ev = chain[i]
      if (!ev) return
      onEvent(ev)
      i++
      if (i < chain.length) {
        timer = setTimeout(step, 760)
      }
    }
    timer = setTimeout(step, 600)
    const unsubscribe = () => {
      if (timer) clearTimeout(timer)
    }
    signal.addEventListener('abort', unsubscribe, { once: true })
    return { unsubscribe }
  },

  getStatus(): ControllerStatus {
    return { ...controllerStatus, generated_at: new Date().toISOString() }
  },

  getLogs(filter?: LogFilter): LogEntry[] {
    return filterLogs(LOG_ENTRIES, filter)
  },

  /** Replays the log on a timer so the UI can show a live tail. */
  streamLogs(onEntry: (e: LogEntry) => void, signal: AbortSignal): StreamSubscription {
    let i = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const step = () => {
      if (signal.aborted) return
      const e = LOG_ENTRIES[i]
      if (!e) return
      onEntry(e)
      i++
      if (i < LOG_ENTRIES.length) {
        timer = setTimeout(step, 900)
      }
    }
    timer = setTimeout(step, 500)
    const unsubscribe = () => {
      if (timer) clearTimeout(timer)
    }
    signal.addEventListener('abort', unsubscribe, { once: true })
    return { unsubscribe }
  },
}

// re-export reality helper for the machine store
export const STATE_REALITY: Record<ControllerState, StateReality> = STATE_MACHINE.reality
