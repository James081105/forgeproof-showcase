import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { auditLiveRun } from '../scripts/audit-live-run.mjs'

export const STATES = ['PREFLIGHT', 'INGEST', 'DECOMPOSE', 'BUILD', 'RENDER', 'VERIFY', 'TRIAGE', 'REPAIR', 'REGRESSION', 'CHECKPOINT', 'ACCEPT', 'ESCALATE']
export const GATE_NAMES = ['source_lock', 'provider_lock', 'timeline_plan', 'single_html', 'playback_controls', 'duration', 'prohibited_resources', 'narration_subtitles', 'official_priority', 'open_defects', 'meaningful_repairs', 'independent_verify', 'final_mismatch_report', 'evidence_completeness', 'budget']

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const now = () => new Date().toISOString()

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

async function readJsonLines(path) {
  let raw
  try { raw = await readFile(path, 'utf8') } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  return raw.split(/\r?\n/u).filter(Boolean).map((line, index) => {
    try { return JSON.parse(line) } catch { return { parse_error: true, line: index + 1 } }
  })
}

function primitiveFields(value, seed = {}) {
  const fields = { ...seed }
  for (const [key, item] of Object.entries(value ?? {})) {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') fields[key] = item
  }
  return fields
}

const metadataWrites = new Map()
const RETRYABLE_FILE_CODES = new Set(['EACCES', 'EBUSY', 'EEXIST', 'EPERM'])

function fileErrorCode(error) { return error instanceof Error ? error.code : undefined }

export async function replaceFileWithRetry(temporary, target, options = {}) {
  const renameFile = options.renameFile ?? rename
  const wait = options.wait ?? delay
  const maxAttempts = options.maxAttempts ?? 20
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new Error('replacement attempts must be a positive integer')
  let lastError
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await renameFile(temporary, target)
      return
    } catch (error) {
      lastError = error
      const code = fileErrorCode(error)
      if (!RETRYABLE_FILE_CODES.has(code) || attempt === maxAttempts) break
      await wait(Math.min(25 * (2 ** Math.min(attempt - 1, 4)), 250))
    }
  }
  throw lastError
}

async function writeAtomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  const handle = await open(temporary, 'wx', 0o600)
  try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8'); await handle.sync() } finally { await handle.close() }
  try { await replaceFileWithRetry(temporary, path) } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

async function atomicJson(path, value) {
  const previous = metadataWrites.get(path) ?? Promise.resolve()
  const pending = previous.catch(() => undefined).then(() => writeAtomicJson(path, value))
  metadataWrites.set(path, pending)
  try { await pending } finally { if (metadataWrites.get(path) === pending) metadataWrites.delete(path) }
}

async function updateAtomicJson(path, update) {
  const previous = metadataWrites.get(path) ?? Promise.resolve()
  let updated
  const pending = previous.catch(() => undefined).then(async () => {
    const current = await readJson(path)
    updated = update(current)
    await writeAtomicJson(path, updated)
  })
  metadataWrites.set(path, pending)
  try { await pending; return updated } finally { if (metadataWrites.get(path) === pending) metadataWrites.delete(path) }
}

function safeChild(root, ref) {
  if (typeof ref !== 'string' || ref.length === 0 || isAbsolute(ref)) throw new Error('unsafe artifact reference')
  const target = resolve(root, ref)
  const rel = relative(root, target)
  if (rel === '..' || rel.startsWith(`..\\`) || rel.startsWith('../') || isAbsolute(rel)) throw new Error('artifact reference escaped completion root')
  return target
}

function processIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  try {
    if (process.platform === 'win32') {
      const script = `$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if($p){\"$($p.CreationDate.ToUniversalTime().ToString('o'))|$($p.ExecutablePath)|$($p.CommandLine)\"}`
      return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 2_000, windowsHide: true }).trim() || null
    }
    if (existsSync(`/proc/${pid}/stat`)) return readFileSync(`/proc/${pid}/stat`, 'utf8').trim().split(' ').at(21) ?? null
    return execFileSync('ps', ['-p', String(pid), '-o', 'lstart=,command='], { encoding: 'utf8', timeout: 2_000 }).trim() || null
  } catch {
    return null
  }
}

function processExists(pid, expectedIdentity = null) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0) } catch { return false }
  if (expectedIdentity === null || expectedIdentity === undefined) return true
  const actualIdentity = processIdentity(pid)
  return actualIdentity !== null && actualIdentity === expectedIdentity
}

export function verifyEventChain(events, expectedRunId) {
  let previous = null
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event.run_id !== expectedRunId || event.seq !== index || event.prev_event_hash !== previous) throw new Error(`event chain mismatch at seq ${index}`)
    const { event_hash: actual, ...preimage } = event
    if (sha256(canonicalJson(preimage)) !== actual) throw new Error(`event hash mismatch at seq ${index}`)
    previous = actual
  }
  return { headHash: previous, eventCount: events.length }
}

export async function readDurableEvents(runDirectory, runId) {
  const path = join(runDirectory, 'completion', 'events.jsonl')
  let raw
  try { raw = await readFile(path, 'utf8') } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const durable = raw.endsWith('\n') ? raw : raw.slice(0, raw.lastIndexOf('\n') + 1)
  const events = durable.split(/\r?\n/u).filter(Boolean).map((line) => JSON.parse(line))
  verifyEventChain(events, runId)
  return events
}

function defaultPaths(root) {
  const evoCandidates = [
    process.env.EVOFORGE_DIR,
    resolve(root, '..', '..', '..', '..', 'evoforge-worktrees', 'phase-b-integration'),
    resolve(root, '..', '..', '..', '..', 'evoforge-q4')
  ].filter(Boolean)
  const evoforgeDir = evoCandidates.find((path) => existsSync(join(path, 'scripts', 'run-music-phase-b-durable.mjs'))) ?? evoCandidates[0]
  const seedCandidates = [
    process.env.FORGEPROOF_INITIAL_HTML,
    resolve(root, '..', '..', '..', 'apps', 'synesthesia', 'index.html'),
    resolve(root, '..', '..', '..', '..', 'evoforge-runs', 'music-actual', 'phase-b-acceptance-seed', 'index.html')
  ].filter(Boolean)
  const canaryCandidates = [
    process.env.FORGEPROOF_PROVIDER_CANARY_DIR,
    resolve(root, '..', '..', '..', '..', 'evoforge-runs', 'provider-canary-20260725-1832')
  ].filter(Boolean)
  return {
    evoforgeDir,
    initialHtml: seedCandidates.find(existsSync) ?? seedCandidates[0],
    providerCanaryDir: canaryCandidates.find((path) => existsSync(join(path, 'evidence-bundle.json'))) ?? canaryCandidates[0]
  }
}

function failureToDefect(finding, prefix) {
  return {
    id: finding.finding_id ?? finding.id ?? `${prefix}-finding`,
    severity: finding.severity ?? 'MAJOR',
    check: finding.finding_id ?? finding.check ?? prefix,
    message: finding.detail ?? finding.message ?? finding.reason ?? 'verification finding did not pass'
  }
}

function enrichArtifact(base, content) {
  if (base.artifact_type === 'RenderArtifact') {
    const pass = content?.decision === 'PASS'
    return { ...content, ...base, html_ref: content?.candidate?.ref ?? '', html_sha256: content?.candidate?.sha256 ?? base.sha256, checks: [{ name: 'playwright_evaluation', pass, detail: `${content?.decision ?? 'RECORDED'}; ${content?.report_ref ?? base.ref}` }], round: content?.round ?? 0, content }
  }
  if (base.artifact_type === 'VerificationReport') {
    const findings = [...(content?.programmatic?.findings ?? []), ...(content?.multimodal?.findings ?? [])]
    const defects = findings.filter((item) => item.passed === false).map((item) => failureToDefect(item, 'verify'))
    return { ...content, ...base, render_ref: content?.programmatic?.evidence?.desktop_png?.ref ?? '', defects, pass: content?.decision === 'PASS', blocker_count: defects.filter((item) => item.severity === 'BLOCKER').length, major_count: defects.filter((item) => item.severity === 'MAJOR').length, minor_count: defects.filter((item) => item.severity === 'MINOR').length, content }
  }
  if (base.artifact_type === 'PatchPlan') return { ...content, ...base, verification_ref: '', defect_ids: content?.defect_id ? [content.defect_id] : [], patch_summary: content?.action ?? 'verified finding repair', content }
  if (base.artifact_type === 'RepairAttempt') {
    const meaningful = content?.before_sha256 !== content?.after_sha256
    return { ...content, ...base, patch_plan_ref: content?.defect_id ?? '', result: meaningful ? 'APPLIED' : 'NOOP', diff_summary: `${content?.before_sha256 ?? 'unknown'} -> ${content?.after_sha256 ?? 'unknown'}`, meaningful, content }
  }
  if (base.artifact_type === 'Checkpoint') return { ...content, ...base, regression_ref: content?.regression_report ?? '', verdict: 'CONTINUE', round: content?.round ?? 0, content }
  if (base.artifact_type === 'TerminalRecord') {
    return { ...content, ...base, stop_reason: content?.type === 'ACCEPT' ? 'ALL_GATES_PASS' : (content?.stop_reason ?? 'GATE_FAILED'), best_html_ref: content?.final_html_ref ?? content?.best_html_ref ?? null, checkpoint_ref: content?.checkpoint_ref ?? null, open_defects: content?.open_defects ?? [], resume_hint: content?.type === 'ACCEPT' ? 'Run accepted; evidence remains available for replay.' : (content?.resume_hint ?? 'Inspect the failed gates and resume from the durable checkpoint.'), content }
  }
  return { ...(content && typeof content === 'object' ? content : {}), ...base, content }
}

async function readArtifact(runDirectory, event) {
  const completionRoot = join(runDirectory, 'completion')
  const path = safeChild(completionRoot, event.artifact_ref)
  const bytes = await readFile(path)
  if (sha256(bytes) !== event.artifact_hash) throw new Error(`artifact hash mismatch: ${event.artifact_ref}`)
  const mediaType = path.endsWith('.html') ? 'text/html' : path.endsWith('.png') ? 'image/png' : 'application/json'
  const base = { run_id: event.run_id, scope: 'EVOFORGE_COMPLETION_ACTUAL', artifact_type: event.artifact_type, ref: event.artifact_ref, sha256: event.artifact_hash, created_at: event.created_at, media_type: mediaType, byte_length: bytes.byteLength }
  if (mediaType === 'text/html') return { ...base, html: bytes.toString('utf8') }
  if (mediaType === 'image/png') return base
  let content
  try { content = JSON.parse(bytes.toString('utf8')) } catch { content = { parse_error: true } }
  return enrichArtifact(base, content)
}

function pendingGate(terminal = null) {
  const checks = Object.fromEntries(GATE_NAMES.map((name) => [name, { name, pass: false, status: 'UNAVAILABLE', measured: 'completion evidence pending', threshold: 'PASS', command: 'runCompletionGate', exit_code: 1, output_ref: '', input_hashes: [] }]))
  return { checks, pass_count: 0, fail_count: 0, unavailable_count: 15, firewalls: [{ id: 'TYPE', label: 'terminal type', kind: 'TYPE', detail: 'ACCEPT and ESCALATE are mutually exclusive' }, { id: 'CHAIN', label: 'event commitment', kind: 'HASH', detail: 'events are projected without rehashing' }, { id: 'ALL-PASS', label: 'all checks', kind: 'RUNTIME', detail: 'every gate must pass for ACCEPT' }], terminal }
}

function gateFromTerminal(terminal) {
  if (!terminal?.checks) return pendingGate(terminal ?? null)
  const checks = Object.fromEntries(GATE_NAMES.map((name) => {
    const item = terminal.checks[name]
    if (!item) return [name, { name, pass: false, status: 'FAIL', measured: 'missing terminal check', threshold: 'PASS', command: 'runCompletionGate', exit_code: 1, output_ref: '', input_hashes: [] }]
    return [name, { ...item, status: item.pass ? 'PASS' : 'FAIL' }]
  }))
  const values = Object.values(checks)
  return { checks, pass_count: values.filter((item) => item.status === 'PASS').length, fail_count: values.filter((item) => item.status === 'FAIL').length, unavailable_count: 0, firewalls: pendingGate().firewalls, terminal }
}

function gateFromEvidence(result, terminal) {
  const gateChecks = Array.isArray(result?.gate?.checks) ? result.gate.checks : null
  if (!gateChecks) return gateFromTerminal(terminal)
  const byName = new Map(gateChecks.map((item) => [item?.name, item]))
  const checks = Object.fromEntries(GATE_NAMES.map((name) => {
    const item = byName.get(name)
    const status = item?.status === 'PASS' ? 'PASS' : 'FAIL'
    return [name, {
      name,
      pass: status === 'PASS',
      status,
      measured: typeof item?.reason === 'string' ? item.reason : 'missing completion gate result',
      threshold: 'PASS',
      command: 'runCompletionGate',
      exit_code: status === 'PASS' ? 0 : 1,
      output_ref: 'completion-result.json',
      input_hashes: []
    }]
  }))
  const values = Object.values(checks)
  return { checks, pass_count: values.filter((item) => item.status === 'PASS').length, fail_count: values.filter((item) => item.status === 'FAIL').length, unavailable_count: 0, firewalls: pendingGate().firewalls, terminal }
}

export function projectLongRunStatus(checkpoint, report, executionStatus) {
  if (report?.computed_pass === true) return 'PASS'
  if (checkpoint?.status === 'FAILED' || checkpoint?.status === 'INTERRUPTED') return 'FAIL'
  if (checkpoint?.status === 'COMPLETED') return executionStatus === 'COMPLETED' ? 'FAIL' : 'FINALIZING'
  return 'RUNNING'
}

export class LiveRunRuntime {
  constructor(options = {}) {
    this.root = resolve(options.root ?? dirname(fileURLToPath(import.meta.url)))
    this.dataDir = resolve(options.dataDir ?? process.env.FORGEPROOF_DATA_DIR ?? join(this.root, '..', 'runtime', 'runs'))
    this.paths = { ...defaultPaths(this.root), ...options.paths }
    this.durationMinutes = Number(options.durationMinutes ?? process.env.FORGEPROOF_LONGRUN_MINUTES ?? 60)
    this.rounds = Number(options.rounds ?? process.env.FORGEPROOF_MIN_ROUNDS ?? 3)
    this.launcher = options.launcher ?? ((command, args, spawnOptions) => spawn(command, args, spawnOptions))
    this.auditRun = options.auditRun ?? auditLiveRun
    this.isProcessRunning = options.processExists ?? processExists
    this.pollMs = Number(options.pollMs ?? 300)
    this.executions = new Map()
    this.pendingSyncs = new Set()
    this.subscribers = new Map()
    this.globalSubscribers = new Set()
  }

  runDirectory(id) { return join(this.dataDir, id) }
  metaPath(id) { return join(this.runDirectory(id), 'run.json') }

  async init() {
    await mkdir(this.dataDir, { recursive: true })
    const entries = await readdir(this.dataDir, { withFileTypes: true })
    for (const entry of entries.filter((item) => item.isDirectory())) {
      const meta = await readJson(this.metaPath(entry.name))
      if (!meta) continue
      if (await this.settlePersistedOutcome(meta.run_id)) {
        continue
      } else if (this.isProcessRunning(meta.execution?.pid)) {
        this.watch(meta.run_id, null)
      } else if (await this.canResume(meta.run_id)) {
        await this.start(meta.run_id, true)
      } else if (!['COMPLETED', 'FAILED'].includes(meta.execution?.status)) {
        await updateAtomicJson(this.metaPath(meta.run_id), (latest) => ({
          ...latest,
          updated_at: now(),
          execution: {
            ...latest.execution,
            status: 'FAILED',
            pid: null,
            ended_at: now(),
            error: latest.execution?.error ?? 'launcher process is not running after facade startup'
          }
        }))
        await this.sync(meta.run_id)
      }
    }
  }

  async assertReady() {
    const required = [
      ['EvoForge runner', join(this.paths.evoforgeDir ?? '', 'scripts', 'run-music-phase-b-durable.mjs')],
      ['music initial HTML', this.paths.initialHtml],
      ['provider canary', join(this.paths.providerCanaryDir ?? '', 'evidence-bundle.json')]
    ]
    for (const [label, path] of required) if (!path || !existsSync(path)) throw new Error(`${label} is unavailable at ${path ?? '<unset>'}`)
    if (!process.env.STEPFUN_API_KEY) throw new Error('STEPFUN_API_KEY is not configured in the backend process')
    if (!Number.isFinite(this.durationMinutes) || this.durationMinutes < 60) throw new Error('FORGEPROOF_LONGRUN_MINUTES must be at least 60')
    if (!Number.isSafeInteger(this.rounds) || this.rounds < 3) throw new Error('FORGEPROOF_MIN_ROUNDS must be at least 3')
  }

  async create(input) {
    await this.assertReady()
    const runId = `run-${Date.now()}-${randomBytes(3).toString('hex')}`
    const runDirectory = this.runDirectory(runId)
    const createdAt = now()
    const sourceSeed = { run_id: runId, title: input.title.trim(), brief: input.brief.trim(), source_ref: input.source_ref ?? null, workload: 'music-visualization' }
    const sourceLock = sha256(canonicalJson(sourceSeed))
    const source = { run_id: runId, scope: 'LIVE_ACTUAL_RUN', artifact_type: 'SourceVideo', sha256: sourceLock, created_at: createdAt, title: sourceSeed.title, duration_ms: this.durationMinutes * 60_000, container: 'generated-html', source_lock: sourceLock, brief: sourceSeed.brief }
    const requirementPath = join(runDirectory, 'input', 'requirement-card.txt')
    await mkdir(dirname(requirementPath), { recursive: true })
    await writeFile(requirementPath, sourceSeed.brief, { encoding: 'utf8', flag: 'wx' })
    const meta = { schema_version: 'forgeproof.live-run.v2', run_id: runId, title: sourceSeed.title, brief: sourceSeed.brief, source, created_at: createdAt, updated_at: createdAt, current_state: 'PREFLIGHT', terminal: null, execution: { status: 'QUEUED', pid: null, pid_identity: null, exit_code: null, error: null, evidence_dir: runDirectory, evoforge_dir: this.paths.evoforgeDir, long_run_minutes: this.durationMinutes, rounds: this.rounds, resume_attempts: 0, audit_status: 'PENDING', delivery_status: 'RUNNING' } }
    await atomicJson(this.metaPath(runId), meta)
    await this.start(runId, false)
    return runId
  }

  async start(runId, resume) {
    const meta = await readJson(this.metaPath(runId))
    if (!meta) throw new Error(`run ${runId} does not exist`)
    if (this.executions.has(runId) || this.isProcessRunning(meta.execution?.pid, meta.execution?.pid_identity)) throw new Error(`run ${runId} is already executing`)
    const durationMinutes = Number(meta.execution?.long_run_minutes ?? this.durationMinutes)
    const rounds = Number(meta.execution?.rounds ?? this.rounds)
    const args = [join(this.paths.evoforgeDir, 'scripts', 'run-music-phase-b-durable.mjs'), '--output-dir', this.runDirectory(runId), '--requirement-card', join(this.runDirectory(runId), 'input', 'requirement-card.txt'), '--initial-html', this.paths.initialHtml, '--provider-canary-dir', this.paths.providerCanaryDir, '--duration-minutes', String(durationMinutes), '--rounds', String(rounds), '--terminal-mode', 'ACCEPT']
    if (resume) args.push('--resume'); else args.push('--run-id', runId)
    const child = this.launcher(process.execPath, args, { cwd: this.paths.evoforgeDir, env: process.env, stdio: 'ignore', windowsHide: true })
    const pidIdentity = child.spawnfile ? processIdentity(child.pid) : null
    meta.execution = { ...meta.execution, status: resume ? 'RESUMING' : 'RUNNING', pid: child.pid ?? null, pid_identity: pidIdentity, started_at: now(), exit_code: null, error: null, projection_error: null, resume_attempts: (meta.execution?.resume_attempts ?? 0) + (resume ? 1 : 0) }
    meta.updated_at = now()
    await atomicJson(this.metaPath(runId), meta)
    this.watch(runId, child)
    child.once?.('exit', async (code, signal) => {
      await updateAtomicJson(this.metaPath(runId), (latest) => ({
        ...latest,
        execution: { ...latest.execution, pid: null, pid_identity: null, exit_code: code, signal, ended_at: now(), status: code === 0 ? 'COMPLETED' : 'FAILED' },
        updated_at: now()
      }))
      await this.sync(runId)
      this.unwatch(runId)
    })
  }

  async canResume(runId) {
    const [checkpoint, result, report] = await Promise.all([
      readJson(join(this.runDirectory(runId), 'long-run', 'checkpoint.json')),
      readJson(join(this.runDirectory(runId), 'completion-result.json')),
      readJson(join(this.runDirectory(runId), 'long-run', 'report.json'))
    ])
    if (report?.computed_pass === true || result?.terminalCommitted !== true || result?.finalState !== 'ACCEPT') return false
    if (result?.runId !== runId || checkpoint?.run_id !== runId) return false
    if (!['RUNNING', 'FAILED', 'INTERRUPTED'].includes(checkpoint?.status)) return false
    const maximumGap = Number(checkpoint.maximum_gap_ms ?? 30_000)
    const lastWall = Number(checkpoint.last_wall_clock_ms ?? checkpoint.started_wall_clock_ms)
    return Number.isFinite(lastWall) && Date.now() - lastWall <= maximumGap
  }

  async resume(runId) {
    const meta = await readJson(this.metaPath(runId))
    if (!meta) return false
    if (!await this.canResume(runId)) throw new Error(`run ${runId} has no resumable ACCEPT checkpoint`)
    await this.start(runId, true)
    return true
  }

  async settlePersistedOutcome(runId) {
    const [result, checkpoint, report] = await Promise.all([
      readJson(join(this.runDirectory(runId), 'completion-result.json')),
      readJson(join(this.runDirectory(runId), 'long-run', 'checkpoint.json')),
      readJson(join(this.runDirectory(runId), 'long-run', 'report.json'))
    ])
    const controllerCommitted = result?.terminalCommitted === true && result?.runId === runId
    const controllerEscalated = controllerCommitted && result?.finalState === 'ESCALATE'
    const acceptedDeliveryFinished = controllerCommitted && result?.finalState === 'ACCEPT' && checkpoint?.run_id === runId && checkpoint?.status === 'COMPLETED' && report?.computed_pass === true
    if (!controllerEscalated && !acceptedDeliveryFinished) return false
    await updateAtomicJson(this.metaPath(runId), (latest) => ({
      ...latest,
      updated_at: now(),
      execution: {
        ...latest.execution,
        status: 'COMPLETED',
        pid: null,
        pid_identity: null,
        exit_code: latest.execution?.exit_code ?? 0,
        ended_at: latest.execution?.ended_at ?? now(),
        error: null
      }
    }))
    await this.sync(runId)
    this.unwatch(runId)
    return true
  }

  scheduleDetachedReconcile(runId) {
    const execution = this.executions.get(runId)
    if (!execution || execution.child !== null || execution.reconciling) return
    execution.reconciling = true
    const pending = this.reconcileDetached(runId).finally(() => {
      const current = this.executions.get(runId)
      if (current) current.reconciling = false
      this.pendingSyncs.delete(pending)
    })
    this.pendingSyncs.add(pending)
  }

  async reconcileDetached(runId) {
    const meta = await readJson(this.metaPath(runId))
    if (!meta || this.isProcessRunning(meta.execution?.pid, meta.execution?.pid_identity)) return
    this.unwatch(runId)
    if (await this.settlePersistedOutcome(runId)) return
    if (await this.canResume(runId)) {
      await this.start(runId, true)
      return
    }
    if (['COMPLETED', 'FAILED'].includes(meta.execution?.status)) return
    await updateAtomicJson(this.metaPath(runId), (latest) => ({
      ...latest,
      updated_at: now(),
      execution: {
        ...latest.execution,
        status: 'FAILED',
        pid: null,
        pid_identity: null,
        ended_at: now(),
        error: latest.execution?.error ?? 'detached launcher process exited without resumable or complete evidence'
      }
    }))
    await this.sync(runId)
  }

  watch(runId, child) {
    if (this.executions.has(runId)) return
    const timer = setInterval(() => {
      this.scheduleSync(runId)
      if (child === null) this.scheduleDetachedReconcile(runId)
    }, this.pollMs)
    timer.unref?.()
    this.executions.set(runId, { child, timer, lastSeq: -1, reconciling: false })
    this.scheduleSync(runId)
    if (child === null) this.scheduleDetachedReconcile(runId)
  }

  scheduleSync(runId) {
    const pending = this.sync(runId).finally(() => this.pendingSyncs.delete(pending))
    this.pendingSyncs.add(pending)
  }

  unwatch(runId) {
    const execution = this.executions.get(runId)
    if (execution) clearInterval(execution.timer)
    this.executions.delete(runId)
  }

  async sync(runId) {
    let meta = await readJson(this.metaPath(runId))
    if (!meta) return null
    try {
      const events = await readDurableEvents(this.runDirectory(runId), runId)
      const [result, longRunCheckpoint, longRunReport] = await Promise.all([
        readJson(join(this.runDirectory(runId), 'completion-result.json')),
        readJson(join(this.runDirectory(runId), 'long-run', 'checkpoint.json')),
        readJson(join(this.runDirectory(runId), 'long-run', 'report.json'))
      ])
      const terminalEvent = [...events].reverse().find((event) => event.artifact_type === 'TerminalRecord')
      const terminal = terminalEvent ? await readArtifact(this.runDirectory(runId), terminalEvent) : null
      const committed = result?.terminalCommitted === true && terminal?.type === result.finalState
      const failedUncommitted = result !== null && !committed
      meta.current_state = committed ? result.finalState : events.at(-1)?.state ?? meta.current_state
      meta.terminal = committed ? terminal : null
      meta.updated_at = events.at(-1)?.created_at ?? meta.updated_at
      const elapsedMs = Math.max(0, Number(longRunCheckpoint?.last_wall_clock_ms ?? longRunCheckpoint?.started_wall_clock_ms ?? 0) - Number(longRunCheckpoint?.started_wall_clock_ms ?? 0))
      const requiredMs = Number(longRunCheckpoint?.required_duration_ms ?? (meta.execution?.long_run_minutes ?? this.durationMinutes) * 60_000)
      const longRunStatus = projectLongRunStatus(longRunCheckpoint, longRunReport, meta.execution?.status)
      let auditStatus = meta.execution?.audit_status ?? 'PENDING'
      let auditError = meta.execution?.audit_error ?? null
      if (meta.execution?.status === 'COMPLETED' && committed && result.finalState === 'ACCEPT' && longRunStatus === 'PASS' && auditStatus === 'PENDING') {
        try {
          const audit = await this.auditRun(this.runDirectory(runId))
          auditStatus = audit?.pass === true ? 'PASS' : 'FAIL'
          auditError = audit?.pass === true ? null : JSON.stringify(audit?.errors ?? ['live run audit failed'])
        } catch (error) {
          auditStatus = 'FAIL'
          auditError = error instanceof Error ? error.message : String(error)
        }
      }
      const deliveryStatus = terminal?.type === 'ESCALATE'
        ? 'ESCALATED'
        : failedUncommitted || meta.execution?.status === 'FAILED' || longRunStatus === 'FAIL' || auditStatus === 'FAIL'
          ? 'FAILED'
          : terminal?.type === 'ACCEPT' && meta.execution?.status === 'COMPLETED' && longRunStatus === 'PASS' && auditStatus === 'PASS'
            ? 'ACCEPTED'
            : 'RUNNING'
      const executionProjection = {
        completion_status: result
          ? committed ? result.finalState : 'FAILED_UNCOMMITTED'
          : meta.execution?.status === 'FAILED' ? 'FAILED_UNCOMMITTED' : 'RUNNING',
        completion_error: failedUncommitted
          ? result.failureReasons?.join('\n') || 'controller stopped without a committed terminal record'
          : null,
        completion_event_count: events.length,
        long_run_status: longRunStatus,
        long_run_progress: requiredMs > 0 ? Math.min(1, elapsedMs / requiredMs) : 0,
        long_run_elapsed_ms: elapsedMs,
        long_run_required_ms: requiredMs,
        long_run_event_count: Number(longRunCheckpoint?.event_count ?? 0),
        audit_status: auditStatus,
        audit_error: auditError,
        delivery_status: deliveryStatus,
        projection_error: null
      }
      meta.execution = { ...meta.execution, ...executionProjection }
      const projected = meta
      meta = await updateAtomicJson(this.metaPath(runId), (latest) => ({
        ...latest,
        current_state: projected.current_state,
        terminal: projected.terminal,
        updated_at: projected.updated_at,
        execution: { ...latest.execution, ...executionProjection }
      }))
      const execution = this.executions.get(runId)
      const lastSeq = execution?.lastSeq ?? -1
      for (const event of events.filter((item) => item.seq > lastSeq)) this.emit(runId, event)
      if (execution) execution.lastSeq = events.at(-1)?.seq ?? lastSeq
      return { meta, events, result, terminal }
    } catch (error) {
      meta.execution = { ...meta.execution, projection_error: error instanceof Error ? error.message : String(error) }
      await atomicJson(this.metaPath(runId), meta)
      return { meta, events: [], result: null, terminal: null }
    }
  }

  async get(runId) {
    const synced = await this.sync(runId)
    if (!synced) return null
    const artifacts = {}
    for (const event of synced.events) {
      if (event.event_type !== 'ARTIFACT_COMMIT' || !event.artifact_ref) continue
      artifacts[event.artifact_ref] = await readArtifact(this.runDirectory(runId), event)
    }
    const gate = gateFromEvidence(synced.result, synced.terminal)
    const meaningful = Object.values(artifacts).filter((item) => item.artifact_type === 'RepairAttempt' && item.meaningful).length
    const summary = { run_id: runId, title: synced.meta.title, state: synced.meta.current_state, terminal: synced.meta.terminal?.type ?? null, event_count: synced.events.length, meaningful_repair_count: meaningful, gate_pass: gate.pass_count, gate_unavailable: gate.unavailable_count, gate_fail: gate.fail_count, created_at: synced.meta.created_at, updated_at: synced.meta.updated_at, execution_status: synced.meta.execution?.status ?? null, completion_status: synced.meta.execution?.completion_status ?? null, delivery_status: synced.meta.execution?.delivery_status ?? 'RUNNING', long_run_status: synced.meta.execution?.long_run_status ?? 'RUNNING' }
    return { summary, source: synced.meta.source, events: synced.events, artifacts, terminal: synced.meta.terminal, current_state: synced.meta.current_state, execution: synced.meta.execution, gate }
  }

  async list() {
    const entries = await readdir(this.dataDir, { withFileTypes: true })
    const details = await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) => this.get(entry.name)))
    return details.filter(Boolean).map((detail) => detail.summary).sort((a, b) => b.created_at.localeCompare(a.created_at))
  }

  async gate(runId) { const detail = await this.get(runId); return detail?.gate ?? null }
  async artifact(runId, ref) { const detail = await this.get(runId); return detail?.artifacts[ref] ?? null }
  async output(runId) {
    const detail = await this.get(runId)
    if (!detail?.terminal) return null
    const ref = detail.terminal.final_html_ref ?? detail.terminal.best_html_ref
    if (typeof ref !== 'string') return null
    const event = detail.events.find((item) => item.artifact_type === 'HtmlArtifact' && item.artifact_ref === ref)
    if (!event) throw new Error('terminal HTML is not committed in the event chain')
    const bytes = await readFile(safeChild(join(this.runDirectory(runId), 'completion'), ref))
    if (sha256(bytes) !== event.artifact_hash) throw new Error('terminal HTML hash does not match the event chain')
    return { bytes, ref, sha256: event.artifact_hash }
  }

  subscribe(runId, listener) {
    const listeners = this.subscribers.get(runId) ?? new Set()
    listeners.add(listener); this.subscribers.set(runId, listeners)
    return () => { listeners.delete(listener); if (!listeners.size) this.subscribers.delete(runId) }
  }
  emit(runId, event) {
    for (const listener of this.subscribers.get(runId) ?? []) listener(event)
    for (const listener of this.globalSubscribers) listener(event)
  }
  subscribeAll(listener) { this.globalSubscribers.add(listener); return () => this.globalSubscribers.delete(listener) }

  async logs() {
    const summaries = await this.list()
    const all = []
    for (const summary of summaries) {
      const detail = await this.get(summary.run_id)
      for (const event of detail.events) all.push({ id: `${event.run_id}-${event.seq}`, ts: event.created_at, level: event.state === 'ESCALATE' ? 'ERROR' : event.state === 'VERIFY' ? 'INFO' : 'DEBUG', source: event.actor, message: `${event.state} ${event.event_type}${event.artifact_type ? ` ${event.artifact_type}` : ''}`, run_id: event.run_id, fields: { seq: event.seq, ref: event.artifact_ref } })
      const longRunDir = join(this.runDirectory(summary.run_id), 'long-run')
      const [rawEvents, metrics, healthSamples] = await Promise.all([
        readJsonLines(join(longRunDir, 'raw-events.jsonl')),
        readJsonLines(join(longRunDir, 'metrics.jsonl')),
        readJsonLines(join(longRunDir, 'log-health.jsonl'))
      ])
      for (const event of rawEvents) {
        const level = event.parse_error || event.event_type === 'ERROR' ? 'ERROR' : event.event_type === 'RECOVERY' ? 'WARN' : event.event_type === 'HEARTBEAT' ? 'DEBUG' : 'INFO'
        all.push({ id: `${summary.run_id}-long-event-${event.seq ?? event.line}`, ts: event.created_at ?? summary.updated_at, level, source: 'RUNNER', message: `LONG_RUN ${event.event_type ?? 'PARSE_ERROR'}`, run_id: summary.run_id, fields: primitiveFields(event.payload, { seq: event.seq ?? event.line ?? -1, monotonic_ms: event.monotonic_ms ?? -1 }) })
      }
      for (const metric of metrics) all.push({ id: `${summary.run_id}-metric-${metric.seq ?? metric.line}`, ts: metric.created_at ?? summary.updated_at, level: metric.parse_error ? 'ERROR' : 'DEBUG', source: 'SYSTEM', message: `METRIC ${metric.kind ?? 'PARSE_ERROR'}`, run_id: summary.run_id, fields: primitiveFields(metric.values, { seq: metric.seq ?? metric.line ?? -1, event_seq: metric.event_seq ?? -1 }) })
      for (let index = 0; index < healthSamples.length; index += 1) {
        const sample = healthSamples[index]
        const healthy = sample.healthy === true && !sample.parse_error
        all.push({ id: `${summary.run_id}-log-health-${index}`, ts: sample.sampled_at ?? summary.updated_at, level: healthy ? 'INFO' : 'ERROR', source: 'SYSTEM', message: `LOG_HEALTH ${healthy ? 'HEALTHY' : 'UNHEALTHY'}`, run_id: summary.run_id, fields: primitiveFields(sample, { sample: index }) })
      }
    }
    return all.sort((a, b) => b.ts.localeCompare(a.ts))
  }

  async status(apiUrl) {
    const runs = await this.list()
    const escalated = runs.filter((item) => item.delivery_status === 'ESCALATED').length
    const accepted = runs.filter((item) => item.delivery_status === 'ACCEPTED').length
    const failedUncommitted = runs.filter((item) => item.completion_status === 'FAILED_UNCOMMITTED').length
    const failedDelivery = runs.filter((item) => item.delivery_status === 'FAILED' && item.completion_status !== 'FAILED_UNCOMMITTED').length
    const inFlight = runs.filter((item) => item.delivery_status === 'RUNNING').length
    const pass = runs[0]?.gate_pass ?? 0
    return { mode: 'LIVE', backend: apiUrl, generated_at: now(), health: escalated || failedUncommitted || failedDelivery ? 'ESCALATED' : inFlight ? 'DEGRADED' : 'OPERATIONAL', kpi: { total_runs: runs.length, in_flight: inFlight, escalated, clean: accepted, events_total: runs.reduce((sum, item) => sum + item.event_count, 0), gate_pass_rate: Math.round(pass / 15 * 100) }, gate: { pass, fail: runs[0]?.gate_fail ?? 0, unavailable: runs[0]?.gate_unavailable ?? 15, total: 15, all_pass: pass === 15 }, outcomes: { escalated, failed_uncommitted: failedUncommitted, failed_delivery: failedDelivery, in_flight: inFlight, clean: accepted }, state_reality: { real: 12, partial: 0, not_implemented: 0, blocked: 0, total: 12 }, verbs: [{ verb: 'BUILD / RENDER', state: 'BUILD', count: 0, tone: 'green' }, { verb: 'VERIFY', state: 'VERIFY', count: 0, tone: 'cyan' }, { verb: 'REPAIR', state: 'REPAIR', count: 0, tone: 'amber' }, { verb: 'GATE', state: accepted ? 'ACCEPT' : inFlight ? 'RUNNING' : 'ESCALATE', count: accepted + escalated + failedUncommitted + failedDelivery, tone: accepted && !escalated && !failedUncommitted && !failedDelivery ? 'green' : inFlight ? 'cyan' : 'pink' }] }
  }

  async close({ terminateChildren = false } = {}) {
    for (const [runId, execution] of this.executions) {
      clearInterval(execution.timer)
      if (terminateChildren && execution.child && execution.child.exitCode === null) execution.child.kill('SIGTERM')
      this.executions.delete(runId)
    }
    await Promise.all([...this.pendingSyncs].map((pending) => pending.catch(() => undefined)))
    await Promise.all([...metadataWrites.values()].map((pending) => pending.catch(() => undefined)))
    this.subscribers.clear()
    this.globalSubscribers.clear()
  }
}
