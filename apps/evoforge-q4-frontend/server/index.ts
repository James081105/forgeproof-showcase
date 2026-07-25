/**
 * ============================================================================
 * EvoForge Q4 - thin HTTP adapter (real backend connection)
 * ============================================================================
 *
 * A zero-dependency (node:http) bridge that serves the REST contract declared
 * in src/api/endpoints.ts by calling the REAL backend controller where it is
 * deterministic + key-free, and falling back to the frontend's mock fixtures
 * where a real call needs the StepFun model (STEPFUN_API_KEY) or Chromium.
 *
 * Run:
 *   pnpm serve            # from the frontend project (needs backend deps installed)
 *
 * Then point the frontend at it:
 *   VITE_API_BASE=http://localhost:8787 VITE_USE_MOCK=false pnpm dev
 *
 * WHAT IS REAL (computed by the actual backend code, key-free):
 *   GET  /state-machine        -> CONTROLLER_STATES from state-machine.ts
 *   GET  /canary               -> runPreflight() over the vendored contract
 *   POST /runs                 -> runStepChain() (real hash-chained event log)
 *   GET  /runs/:id/events      -> the real persisted event chain
 *   GET  /runs/:id/stream      -> SSE replay of the real chain
 *
 * WHAT FALLS BACK TO MOCK (needs the model / Chromium for real fidelity):
 *   GET  /runs                 -> fixture run list (+ any persisted runs)
 *   GET  /runs/:id             -> full detail (fixture run has rich bodies)
 *   GET  /runs/:id/gate        -> a real gate needs the model-render artifacts;
 *                                 mock fallback until a keyed path is wired
 *   GET  /runs/:id/artifacts   -> launched runs expose minimal sealed bodies;
 *                                 the fixture run has full bodies
 *   GET  /canary image part    -> real image canary needs Chromium
 *
 * The backend repo is expected as a sibling at ../evoforge-q4-backend (override
 * via EVOFORGE_BACKEND_PATH). Run `npm install` there once so its node_modules
 * resolve (ajv / canonicalize / zod / tsx).
 * ============================================================================
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile, mkdir, writeFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

// --- backend imports (real controller code) --------------------------------
// tsx rewrites the static `.js` specifiers to `.ts`. The backend repo is
// expected as a sibling at ../evoforge-q4-backend (two levels up from this file).
import { CONTROLLER_STATES, isTerminalState } from '../../evoforge-q4-backend/src/controller/state-machine.js'
import { runStepChain } from '../../evoforge-q4-backend/src/controller/run-step-chain.js'
import { runPreflight, loadPreflightConfig } from '../../evoforge-q4-backend/src/preflight.js'
// observability projectors (pure, deterministic, key-free) — real /status + /logs
import { projectRunLogs, filterLogs, type LogEntry, type LogLevel, type LogSource } from '../../evoforge-q4-backend/src/observability/log-projector.js'
import { projectStatus, type RunProjection } from '../../evoforge-q4-backend/src/observability/metrics-projector.js'

// mock fallback (the frontend's own fixtures, exact same shapes)
import { mockAdapter } from '../src/api/fixtures'

// --- paths (resolved from this file so cwd doesn't matter) -----------------
const __dirname = dirname(fileURLToPath(import.meta.url))
const BACKEND = process.env.EVOFORGE_BACKEND_PATH
  ? resolve(process.env.EVOFORGE_BACKEND_PATH)
  : resolve(__dirname, '../../evoforge-q4-backend')

const CONTRACT_PATH = join(BACKEND, 'schemas/contracts.v2.json')
const PREFLIGHT_FIXTURE = join(BACKEND, 'fixtures/preflight/valid.json')
// hash of contracts.v2.json from docs/source-lock.json (locked baseline)
const CONTRACT_SHA256 = 'bfa54a790baa5898ad46280a2abd37c52d05505dc3a1e0007c1f12b655ff50d1'

const PORT = Number(process.env.PORT ?? 8787)
const RUNS_DIR = join(__dirname, '.runs')

// --- run persistence -------------------------------------------------------
async function ensureRunsDir() {
  if (!existsSync(RUNS_DIR)) await mkdir(RUNS_DIR, { recursive: true })
}

interface PersistedRun {
  run_id: string
  title: string
  brief: string
  created_at: string
  events: unknown[]
  head_hash: string
  final_state: string
}

async function persistRun(run: PersistedRun) {
  await ensureRunsDir()
  const dir = join(RUNS_DIR, run.run_id)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'run.json'), JSON.stringify(run, null, 2))
}

async function loadRun(id: string): Promise<PersistedRun | null> {
  const f = join(RUNS_DIR, id, 'run.json')
  if (!existsSync(f)) return null
  return JSON.parse(await readFile(f, 'utf8')) as PersistedRun
}

async function listPersistedRuns(): Promise<string[]> {
  if (!existsSync(RUNS_DIR)) return []
  return readdir(RUNS_DIR, { withFileTypes: true })
    .then((ents) => ents.filter((e) => e.isDirectory()).map((e) => e.name))
    .catch(() => [])
}

interface PersistedEvent {
  artifact_ref: string
  artifact_type: string
  artifact_hash: string
  created_at: string
}

// --- response shape mappers (backend -> endpoints.ts shapes) --------------
function toStateMachineMeta() {
  const states = [...CONTROLLER_STATES] as string[]
  const terminal = states.filter((s) => isTerminalState(s as never))
  // transition table - not exported by state-machine.ts; matches STATE-MACHINE.md
  const transitions: Record<string, string[]> = {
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
  }
  const reality: Record<string, string> = {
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
  }
  return {
    states,
    transitions,
    terminal,
    reality,
    wired_path: ['BUILD', 'RENDER', 'VERIFY', 'TRIAGE', 'REPAIR', 'REGRESSION', 'CHECKPOINT', 'ESCALATE'],
  }
}

function summarizePersisted(r: PersistedRun) {
  return {
    run_id: r.run_id,
    title: r.title,
    state: r.final_state,
    terminal: null as string | null,
    event_count: r.events.length,
    meaningful_repair_count: 0,
    gate_pass: 0,
    gate_unavailable: 11,
    gate_fail: 0,
    created_at: r.created_at,
    updated_at: r.created_at,
  }
}

function minimalArtifact(id: string, ev: PersistedEvent) {
  return {
    run_id: id,
    scope: 'STEP_CHAIN_SMOKE',
    artifact_type: ev.artifact_type,
    sha256: ev.artifact_hash,
    created_at: ev.created_at,
  }
}

// --- observability projection (real /status + /logs, key-free) -------------
// A persisted run stores the REAL EventRecord[] chain (result.events). The two
// pure backend projectors turn those chains into the frontend LogEntry / status
// shapes with no clock/randomness inside them (generated_at is injected here).

// Build the aggregated real log stream across every persisted run. Zero persisted
// runs -> empty (the caller decides whether to fall back to mock).
async function collectRealLogs(): Promise<LogEntry[]> {
  const ids = await listPersistedRuns()
  const runs = await Promise.all(ids.map((id) => loadRun(id)))
  const all: LogEntry[] = []
  for (const r of runs) {
    if (!r) continue
    // r.events is the real EventRecord[] chain (typed unknown[] at persistence).
    all.push(...projectRunLogs(r.events as never))
  }
  return all
}

// Turn a persisted run into the minimal RunProjection the metrics projector needs.
function toRunProjection(r: PersistedRun): RunProjection {
  const stateCounts: Record<string, number> = {}
  for (const ev of r.events as { state?: string }[]) {
    const s = ev.state
    if (typeof s === 'string') stateCounts[s] = (stateCounts[s] ?? 0) + 1
  }
  return {
    run_id: r.run_id,
    final_state: r.final_state,
    // ACCEPT is non-representable; a persisted run is terminal only if it escalated.
    terminal: r.final_state === 'ESCALATE' ? 'ESCALATE' : null,
    event_count: r.events.length,
    state_counts: stateCounts,
  }
}

async function collectRunProjections(): Promise<RunProjection[]> {
  const ids = await listPersistedRuns()
  const runs = await Promise.all(ids.map((id) => loadRun(id)))
  return runs.filter((r): r is PersistedRun => r !== null).map(toRunProjection)
}

// --- HTTP plumbing ---------------------------------------------------------
function cors(res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'content-type')
}

function json(res: ServerResponse, status: number, body: unknown) {
  cors(res)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let buf = ''
    req.on('data', (c) => (buf += c))
    req.on('end', () => resolve(buf))
  })
}

// path params matcher: pattern uses :name segments
function matchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pp = pattern.split('/').filter(Boolean)
  const ap = pathname.split('/').filter(Boolean)
  if (pp.length !== ap.length) return null
  const out: Record<string, string> = {}
  for (let i = 0; i < pp.length; i++) {
    if (pp[i]!.startsWith(':')) out[pp[i]!.slice(1)] = decodeURIComponent(ap[i]!)
    else if (pp[i] !== ap[i]) return null
  }
  return out
}

async function isFixtureRun(id: string): Promise<boolean> {
  return mockAdapter.listRuns().some((r) => r.run_id === id)
}

// --- route handlers --------------------------------------------------------
async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`)
  const path = url.pathname
  const method = req.method ?? 'GET'

  if (method === 'OPTIONS') {
    cors(res)
    res.statusCode = 204
    return res.end()
  }

  try {
    // health
    if (path === '/' && method === 'GET') {
      const runCount = (await listPersistedRuns()).length
      // /status + /logs + /logs/stream are REAL when persisted runs exist, and honestly
      // fall back to mock only when there are zero runs (no real data to project).
      const obsMode = runCount > 0 ? 'real' : 'fallback_mock (no persisted runs yet)'
      return json(res, 200, {
        ok: true,
        service: 'evoforge-q4-adapter',
        backend: BACKEND,
        persisted_runs: runCount,
        real: ['/state-machine', '/canary (preflight)', 'POST /runs', '/runs/:id/events', '/runs/:id/stream'],
        observability: {
          '/status': obsMode,
          '/logs': obsMode,
          '/logs/stream': obsMode,
        },
        fallback_mock: ['/runs (list seed)', '/runs/:id (fixture detail)', '/runs/:id/gate', '/canary (image)'],
      })
    }

    // state-machine -> REAL
    if (path === '/state-machine' && method === 'GET') {
      return json(res, 200, toStateMachineMeta())
    }

    // canary -> preflight REAL + image mock
    if (path === '/canary' && method === 'GET') {
      const cfg = await loadPreflightConfig(PREFLIGHT_FIXTURE)
      const pre = await runPreflight(cfg, CONTRACT_PATH, CONTRACT_SHA256)
      const report = {
        scope: 'PROVIDER_CONFIG_ONLY' as const,
        status: pre.status === 'PASS' ? 'PROVIDER_CONFIG_ONLY' : 'PROVIDER_VIOLATION',
        endpoint: cfg.endpoint,
        model: cfg.requestModel,
        session_check: {
          builder_session_id: cfg.builderSessionId,
          verify_session_id: cfg.verifierSessionId,
          differ: cfg.builderSessionId !== cfg.verifierSessionId,
        },
        notes: [
          `preflight recomputed live: ${pre.status} (${pre.violations.length} violations)`,
          ...pre.violations.map((v) => `violation: ${v}`),
          'scoped PROVIDER_CONFIG_ONLY - does not replace RoleIsolationEvidence',
        ],
        created_at: new Date().toISOString(),
      }
      // image canary: real needs Chromium -> mock fallback for now
      const mockCanary = mockAdapter.getCanary()
      return json(res, 200, { image: mockCanary.image, preflight: report })
    }

    // status -> REAL projection over persisted runs; mock fallback when zero runs.
    if (path === '/status' && method === 'GET') {
      const runs = await collectRunProjections()
      if (runs.length === 0) return json(res, 200, mockAdapter.getStatus())
      return json(
        res,
        200,
        projectStatus({ runs, backend: BACKEND, generatedAt: new Date().toISOString() }),
      )
    }

    // logs -> REAL projection over persisted runs, filtered via query
    // (?level=&source=&q=); mock fallback when zero persisted runs.
    if (path === '/logs' && method === 'GET') {
      const level = url.searchParams.get('level')
      const source = url.searchParams.get('source')
      const qstr = url.searchParams.get('q') ?? undefined
      const real = await collectRealLogs()
      if (real.length === 0) {
        // honest: no real data -> mock fallback (same filter shape).
        const filter: Record<string, unknown> = {}
        if (level) filter.level = level.split(',').filter(Boolean)
        if (source) filter.source = source.split(',').filter(Boolean)
        if (qstr) filter.q = qstr
        return json(res, 200, mockAdapter.getLogs(filter as never))
      }
      const filtered = filterLogs(real, {
        level: level ? (level.split(',').filter(Boolean) as LogLevel[]) : undefined,
        source: source ? (source.split(',').filter(Boolean) as LogSource[]) : undefined,
        q: qstr,
      })
      return json(res, 200, filtered)
    }

    // logs stream -> SSE replay of the REAL projected logs (mock fallback if none).
    if (path === '/logs/stream' && method === 'GET') {
      cors(res)
      res.setHeader('content-type', 'text/event-stream')
      res.setHeader('cache-control', 'no-cache')
      res.setHeader('connection', 'keep-alive')
      const real = await collectRealLogs()
      if (real.length === 0) {
        const ctrl = new AbortController()
        mockAdapter.streamLogs(
          (e) => res.write(`data: ${JSON.stringify(e)}\n\n`),
          ctrl.signal,
        )
        req.on('close', () => ctrl.abort())
        return
      }
      // replay real logs one-per-tick (same cadence as /runs/:id/stream)
      let i = 0
      const timer = setInterval(() => {
        const entry = real[i]
        if (!entry) {
          clearInterval(timer)
          res.end()
          return
        }
        res.write(`data: ${JSON.stringify(entry)}\n\n`)
        i++
      }, 700)
      req.on('close', () => clearInterval(timer))
      return
    }

    // runs list -> persisted + fixture seed
    if (path === '/runs' && method === 'GET') {
      const ids = await listPersistedRuns()
      const persisted = await Promise.all(
        ids.map((id) => loadRun(id).then((r) => (r ? summarizePersisted(r) : null))),
      )
      const seed = mockAdapter.listRuns()
      return json(res, 200, [...persisted.filter(Boolean), ...seed])
    }

    // launch run -> REAL runStepChain (sync stub, key-free, real hash chain)
    if (path === '/runs' && method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}') as {
        title?: string
        brief?: string
        duration_ms?: number
      }
      const runId = `run-${Date.now()}-${randomBytes(3).toString('hex')}`
      const created = new Date().toISOString()
      const result = runStepChain({
        runId,
        clock: (step: number) => new Date(Date.parse(created) + step * 1000).toISOString(),
      })
      const run: PersistedRun = {
        run_id: runId,
        title: body.title ?? 'untitled forge run',
        brief: body.brief ?? '',
        created_at: created,
        events: result.events,
        head_hash: result.headHash,
        final_state: result.finalState,
      }
      await persistRun(run)
      return json(res, 200, { run_id: runId })
    }

    // /runs/:id/events -> REAL (persisted) or mock
    {
      const m = matchPath(path, '/runs/:id/events')
      if (m && method === 'GET') {
        const id = m.id!
        const persisted = await loadRun(id)
        if (persisted) return json(res, 200, persisted.events)
        if (await isFixtureRun(id)) return json(res, 200, mockAdapter.getEventLog(id))
        return json(res, 404, { error: 'run not found' })
      }
    }

    // /runs/:id/stream -> SSE replay of real persisted events
    {
      const m = matchPath(path, '/runs/:id/stream')
      if (m && method === 'GET') {
        const id = m.id!
        const persisted = await loadRun(id)
        const events = persisted
          ? persisted.events
          : (await isFixtureRun(id))
            ? mockAdapter.getEventLog(id)
            : []
        cors(res)
        res.setHeader('content-type', 'text/event-stream')
        res.setHeader('cache-control', 'no-cache')
        res.setHeader('connection', 'keep-alive')
        let i = 0
        const timer = setInterval(() => {
          const ev = (events as { seq: number }[])[i]
          if (!ev) {
            clearInterval(timer)
            res.end()
            return
          }
          res.write(`data: ${JSON.stringify(ev)}\n\n`)
          i++
        }, 700)
        req.on('close', () => clearInterval(timer))
        return
      }
    }

    // /runs/:id/gate -> mock fallback (real gate needs the model-render artifacts)
    {
      const m = matchPath(path, '/runs/:id/gate')
      if (m && method === 'GET') {
        return json(res, 200, mockAdapter.getGate(m.id!))
      }
    }

    // /runs/:id/artifacts/:ref -> minimal (persisted) or mock (fixture)
    {
      const m = matchPath(path, '/runs/:id/artifacts/:ref')
      if (m && method === 'GET') {
        const id = m.id!
        const ref = m.ref!
        const persisted = await loadRun(id)
        if (persisted) {
          const ev = (persisted.events as PersistedEvent[]).find((e) => e.artifact_ref === ref)
          if (ev) return json(res, 200, minimalArtifact(id, ev))
        }
        if (await isFixtureRun(id)) return json(res, 200, mockAdapter.getArtifact(id, ref))
        return json(res, 404, { error: 'artifact not found' })
      }
    }

    // /runs/:id -> detail (persisted real events + minimal artifacts, or mock)
    {
      const m = matchPath(path, '/runs/:id')
      if (m && method === 'GET') {
        const id = m.id!
        const persisted = await loadRun(id)
        if (persisted) {
          const artifacts: Record<string, unknown> = {}
          for (const ev of persisted.events as PersistedEvent[]) {
            if (!artifacts[ev.artifact_ref]) artifacts[ev.artifact_ref] = minimalArtifact(id, ev)
          }
          return json(res, 200, {
            summary: summarizePersisted(persisted),
            source: {
              run_id: id,
              scope: 'STEP_CHAIN_SMOKE',
              artifact_type: 'SourceVideo',
              sha256: persisted.head_hash,
              created_at: persisted.created_at,
              title: persisted.title,
              duration_ms: 0,
              container: 'mp4',
              source_lock: persisted.head_hash,
              brief: persisted.brief,
            },
            events: persisted.events,
            artifacts,
            terminal: null,
            current_state: persisted.final_state,
          })
        }
        if (await isFixtureRun(id)) return json(res, 200, mockAdapter.getRun(id))
        return json(res, 404, { error: 'run not found' })
      }
    }

    json(res, 404, { error: `no route: ${method} ${path}` })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[adapter]', msg)
    json(res, 500, { error: 'adapter error', detail: msg })
  }
}

const server = createServer((req, res) => {
  void handle(req, res)
})

server.listen(PORT, () => {
  console.log(`evoforge-q4 adapter on http://localhost:${PORT}`)
  console.log(`  backend: ${BACKEND}`)
  console.log(`  GET / for route mode (real vs fallback)`)
})
