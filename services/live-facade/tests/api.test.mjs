import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { GATE_NAMES, LiveRunRuntime, projectLongRunStatus, replaceFileWithRetry, verifyEventChain } from '../src/live-run-runtime.mjs'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

test('atomic metadata replacement retries transient sharing violations', async () => {
  let attempts = 0
  const waits = []
  await replaceFileWithRetry('temporary', 'target', {
    maxAttempts: 4,
    renameFile: async () => {
      attempts += 1
      if (attempts < 3) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    },
    wait: async (milliseconds) => { waits.push(milliseconds) }
  })
  assert.equal(attempts, 3)
  assert.deepEqual(waits, [25, 50])
})

test('atomic metadata replacement rejects a non-positive retry budget', async () => {
  await assert.rejects(
    () => replaceFileWithRetry('temporary', 'target', { maxAttempts: 0 }),
    /attempts must be a positive integer/
  )
})

test('a completed checkpoint remains FINALIZING until its report is durable', () => {
  assert.equal(projectLongRunStatus({ status: 'COMPLETED' }, null, 'RUNNING'), 'FINALIZING')
  assert.equal(projectLongRunStatus({ status: 'COMPLETED' }, { computed_pass: true }, 'RUNNING'), 'PASS')
  assert.equal(projectLongRunStatus({ status: 'COMPLETED' }, null, 'COMPLETED'), 'FAIL')
})
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
}

async function fixturePaths(root) {
  const evoforgeDir = join(root, 'evoforge')
  const initialHtml = join(root, 'initial.html')
  const providerCanaryDir = join(root, 'canary')
  await mkdir(join(evoforgeDir, 'scripts'), { recursive: true })
  await mkdir(providerCanaryDir, { recursive: true })
  await writeFile(join(evoforgeDir, 'scripts', 'run-music-phase-b-durable.mjs'), '// TEST_FIXTURE\n')
  await writeFile(initialHtml, '<!doctype html><html><body>TEST_FIXTURE</body></html>')
  await writeFile(join(providerCanaryDir, 'evidence-bundle.json'), '{}')
  await writeFile(join(providerCanaryDir, 'provider-call.json'), JSON.stringify({ call_id: 'TEST_FIXTURE', request_model: 'step-explore', response_model: 'step-explore', http_status: 200 }))
  return { evoforgeDir, initialHtml, providerCanaryDir }
}

async function writePersistedAcceptedRun(dataDir, runId, { report = true, pid = 55001 } = {}) {
  const runDir = join(dataDir, runId)
  const completionDir = join(runDir, 'completion')
  const artifactsDir = join(completionDir, 'artifacts')
  const longRunDir = join(runDir, 'long-run')
  await mkdir(artifactsDir, { recursive: true })
  await mkdir(longRunDir, { recursive: true })
  const createdAt = '2026-07-26T01:00:00.000Z'
  const terminal = { record_id: `TERMINAL-${runId}`, type: 'ACCEPT', meaningful_repair_count: 3, created_at: createdAt }
  const bytes = Buffer.from(JSON.stringify(terminal))
  await writeFile(join(artifactsDir, 'terminal.json'), bytes)
  const preimage = { run_id: runId, event_type: 'ARTIFACT_COMMIT', state: 'ACCEPT', artifact_type: 'TerminalRecord', artifact_ref: 'artifacts/terminal.json', artifact_hash: sha256(bytes), actor: 'CONTROLLER', created_at: createdAt, seq: 0, prev_event_hash: null }
  const event = { ...preimage, event_hash: sha256(canonical(preimage)) }
  await writeFile(join(completionDir, 'events.jsonl'), `${JSON.stringify(event)}\n`)
  await writeFile(join(runDir, 'completion-result.json'), JSON.stringify({ runId, finalState: 'ACCEPT', terminalCommitted: true, gate: { checks: GATE_NAMES.map((name) => ({ name, status: 'PASS', reason: 'persisted pass' })) } }))
  await writeFile(join(longRunDir, 'checkpoint.json'), JSON.stringify({ run_id: runId, status: report ? 'COMPLETED' : 'RUNNING', started_wall_clock_ms: 1_000, last_wall_clock_ms: report ? 3_601_007 : 2_000, required_duration_ms: 3_600_000 }))
  if (report) await writeFile(join(longRunDir, 'report.json'), JSON.stringify({ run_id: runId, computed_pass: true, duration_ms: 3_600_007 }))
  await writeFile(join(runDir, 'run.json'), JSON.stringify({ schema_version: 'forgeproof.live-run.v2', run_id: runId, title: 'Persisted ACCEPT', source: { run_id: runId }, created_at: createdAt, updated_at: createdAt, current_state: 'ACCEPT', terminal, execution: { status: 'RUNNING', pid, long_run_minutes: 60, rounds: 3, audit_status: 'PENDING', delivery_status: 'RUNNING' } }))
  return { runDir, longRunDir }
}

function fixtureLauncher(command, args) {
  const child = new EventEmitter()
  child.pid = 44001
  child.exitCode = null
  child.kill = () => { child.exitCode = 143; child.emit('exit', 143, 'SIGTERM') }
  const option = (name) => args[args.indexOf(name) + 1]
  const outputDir = option('--output-dir')
  const runId = option('--run-id')
  setTimeout(async () => {
    const completionDir = join(outputDir, 'completion')
    const artifactsDir = join(completionDir, 'artifacts')
    await mkdir(artifactsDir, { recursive: true })
    const createdAt = '2026-07-26T01:00:00.000Z'
    const artifacts = [
      ['ProviderAudit', 'provider-audit.json', { scope: 'TEST_FIXTURE', computed_pass: true }],
      ['HtmlArtifact', 'initial.html', '<!doctype html><html><body>TEST_FIXTURE generated frontend</body></html>'],
      ['RepairAttempt', 'repair-1.json', { defect_id: 'D1', before_sha256: '1'.repeat(64), after_sha256: '2'.repeat(64) }],
      ['RepairAttempt', 'repair-2.json', { defect_id: 'D2', before_sha256: '2'.repeat(64), after_sha256: '3'.repeat(64) }],
      ['RepairAttempt', 'repair-3.json', { defect_id: 'D3', before_sha256: '3'.repeat(64), after_sha256: '4'.repeat(64) }],
      ['TerminalRecord', 'terminal.json', { record_id: `TERMINAL-${runId}`, type: 'ACCEPT', checks: Object.fromEntries(GATE_NAMES.map((name) => [name, { name, pass: true, measured: 'TEST_FIXTURE recomputation', threshold: 'PASS', command: 'runCompletionGate', exit_code: 0, output_ref: 'artifacts/evidence-manifest.json', input_hashes: ['a'.repeat(64)] }])), meaningful_repair_count: 3, final_html_ref: 'artifacts/initial.html', provider_audit_ref: 'artifacts/provider-audit.json', provider_audit_hash: 'a'.repeat(64), event_log_head_hash: 'b'.repeat(64), created_at: createdAt }]
    ]
    const eventStates = ['PREFLIGHT', 'BUILD', 'REPAIR', 'REPAIR', 'REPAIR', 'ACCEPT']
    let previous = null
    const events = []
    for (let index = 0; index < artifacts.length; index += 1) {
      const [artifactType, name, content] = artifacts[index]
      const bytes = Buffer.from(typeof content === 'string' ? content : JSON.stringify(content))
      await writeFile(join(artifactsDir, name), bytes)
      const preimage = { run_id: runId, event_type: 'ARTIFACT_COMMIT', state: eventStates[index], artifact_type: artifactType, artifact_ref: `artifacts/${name}`, artifact_hash: sha256(bytes), actor: artifactType === 'HtmlArtifact' || artifactType === 'RepairAttempt' ? 'BUILDER' : 'CONTROLLER', created_at: createdAt, seq: index, prev_event_hash: previous }
      const event = { ...preimage, event_hash: sha256(canonical(preimage)) }
      events.push(event); previous = event.event_hash
    }
    await writeFile(join(completionDir, 'events.jsonl'), `${events.map(JSON.stringify).join('\n')}\n`)
    const gate = { decision: 'ACCEPT', checks: GATE_NAMES.map((name) => ({ name, status: 'PASS', reason: 'TEST_FIXTURE recomputation' })) }
    await writeFile(join(outputDir, 'completion-result.json'), JSON.stringify({ runId, evidenceMode: 'TEST_FIXTURE', finalState: 'ACCEPT', rounds: [{ round: 1 }, { round: 2 }, { round: 3 }], events, gate, terminalCommitted: true }))
    await mkdir(join(outputDir, 'long-run'), { recursive: true })
    await writeFile(join(outputDir, 'long-run', 'checkpoint.json'), JSON.stringify({ run_id: runId, status: 'COMPLETED', started_wall_clock_ms: 1_000, last_wall_clock_ms: 3_601_007, required_duration_ms: 3_600_000, event_count: 715 }))
    await writeFile(join(outputDir, 'long-run', 'report.json'), JSON.stringify({ run_id: runId, status: 'COMPLETED', duration_ms: 3_600_007, computed_pass: true }))
    await writeFile(join(outputDir, 'long-run', 'raw-events.jsonl'), `${JSON.stringify({ run_id: runId, seq: 0, event_type: 'HEARTBEAT', created_at: createdAt, monotonic_ms: 10, payload: { iteration: 1 } })}\n`)
    await writeFile(join(outputDir, 'long-run', 'metrics.jsonl'), `${JSON.stringify({ seq: 0, event_seq: 0, kind: 'HEARTBEAT', created_at: createdAt, values: { alive: 1 } })}\n`)
    await writeFile(join(outputDir, 'long-run', 'log-health.jsonl'), `${JSON.stringify({ sampled_at: createdAt, run_id: runId, raw_event_lines: 1, metric_lines: 1, healthy: true })}\n`)
    child.exitCode = 0
    child.emit('exit', 0, null)
  }, 30)
  return child
}

function uncommittedLauncher(command, args) {
  const child = new EventEmitter()
  child.pid = 44002
  child.exitCode = null
  child.kill = () => { child.exitCode = 143; child.emit('exit', 143, 'SIGTERM') }
  const option = (name) => args[args.indexOf(name) + 1]
  const outputDir = option('--output-dir')
  const runId = option('--run-id')
  setTimeout(async () => {
    const completionDir = join(outputDir, 'completion')
    await mkdir(completionDir, { recursive: true })
    const preimage = { run_id: runId, event_type: 'ATTEMPT_STARTED', state: 'VERIFY', artifact_type: null, artifact_ref: null, artifact_hash: null, actor: 'CONTROLLER', created_at: '2026-07-26T01:00:00.000Z', seq: 0, prev_event_hash: null }
    const event = { ...preimage, event_hash: sha256(canonical(preimage)) }
    await writeFile(join(completionDir, 'events.jsonl'), `${JSON.stringify(event)}\n`)
    await writeFile(join(outputDir, 'completion-result.json'), JSON.stringify({ runId, finalState: 'ESCALATE', terminalCommitted: false, failureReasons: ['TEST_FIXTURE strict verifier failure'] }))
    child.exitCode = 1
    child.emit('exit', 1, null)
  }, 30)
  return child
}

async function waitForDelivery(base, runId) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const detail = await fetch(`${base}/runs/${runId}`).then((response) => response.json())
    if (detail.execution?.delivery_status === 'ACCEPTED') return detail
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('TEST_FIXTURE run did not become deliverable')
}

test('live REST and SSE project a persisted upstream ACCEPT chain without rehashing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-api-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dataDir = join(root, 'runs')
  const paths = await fixturePaths(root)
  process.env.STEPFUN_API_KEY = String(Date.now())
  const { startServer, stopServer } = await import(`../src/server.mjs?test=${Date.now()}`)
  const started = await startServer({ port: 0, host: '127.0.0.1', runtimeOptions: { dataDir, paths, durationMinutes: 60, rounds: 3, pollMs: 5, launcher: fixtureLauncher, auditRun: async () => ({ pass: true, errors: [] }) } })
  const base = `http://127.0.0.1:${started.port}`
  try {
    const health = await fetch(`${base}/`).then((response) => response.json())
    assert.equal(health.mode, 'LIVE')
    assert.deepEqual(health.routes.mock, [])

    const launched = await fetch(`${base}/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Music visualization', brief: 'TEST_FIXTURE execute three autonomous rounds.' }) })
    assert.equal(launched.status, 202)
    const { run_id: runId } = await launched.json()

    const stream = await fetch(`${base}/runs/${runId}/stream`)
    const streamText = await stream.text()
    assert.match(streamText, /TerminalRecord/)
    assert.match(streamText, /"state":"ACCEPT"/)

    const detail = await waitForDelivery(base, runId)
    assert.equal(detail.summary.terminal, 'ACCEPT')
    assert.equal(detail.summary.meaningful_repair_count, 3)
    assert.equal(detail.events.length, 6)
    assert.deepEqual(verifyEventChain(detail.events, runId), { headHash: detail.events.at(-1).event_hash, eventCount: 6 })
    assert.equal(detail.events[0].prev_event_hash, null)
    assert.equal(detail.execution.delivery_status, 'ACCEPTED')
    assert.equal(detail.execution.long_run_status, 'PASS')
    assert.equal(detail.execution.audit_status, 'PASS')
    assert.ok(Object.values(detail.artifacts).some((artifact) => artifact.artifact_type === 'HtmlArtifact' && artifact.html.includes('generated frontend')))

    const artifactRef = detail.events.find((event) => event.artifact_type === 'HtmlArtifact').artifact_ref
    const artifact = await fetch(`${base}/runs/${runId}/artifacts/${encodeURIComponent(artifactRef)}`).then((response) => response.json())
    assert.equal(artifact.sha256, detail.artifacts[artifactRef].sha256)

    const output = await fetch(`${base}/runs/${runId}/output`)
    assert.equal(output.status, 200)
    assert.equal(output.headers.get('x-content-sha256'), detail.artifacts[artifactRef].sha256)
    assert.match(await output.text(), /TEST_FIXTURE generated frontend/)

    const gate = await fetch(`${base}/runs/${runId}/gate`).then((response) => response.json())
    assert.equal(gate.pass_count, 15)
    assert.equal(gate.fail_count, 0)
    assert.equal(gate.unavailable_count, 0)
    assert.equal(gate.terminal.type, 'ACCEPT')

    const logs = await fetch(`${base}/logs`).then((response) => response.json())
    assert.ok(logs.some((entry) => entry.run_id === runId && entry.message === 'LONG_RUN HEARTBEAT'))
    assert.ok(logs.some((entry) => entry.run_id === runId && entry.message === 'METRIC HEARTBEAT'))
    assert.ok(logs.some((entry) => entry.run_id === runId && entry.message === 'LOG_HEALTH HEALTHY'))

    const persisted = JSON.parse(await readFile(join(dataDir, runId, 'run.json'), 'utf8'))
    assert.equal(persisted.run_id, runId)
    assert.equal(persisted.execution.rounds, 3)
    assert.equal(persisted.execution.long_run_minutes, 60)
  } finally {
    await stopServer({ terminateChildren: true })
    delete process.env.STEPFUN_API_KEY
  }
})

test('launch validation rejects invalid input before provider preflight', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-api-invalid-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { startServer, stopServer } = await import(`../src/server.mjs?invalid=${Date.now()}`)
  const started = await startServer({ port: 0, host: '127.0.0.1', runtimeOptions: { dataDir: join(root, 'runs') } })
  try {
    const response = await fetch(`http://127.0.0.1:${started.port}/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x', brief: 'short' }) })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, 'INPUT_INVALID')
  } finally {
    await stopServer({ terminateChildren: true })
  }
})

test('uncommitted controller failure preserves durable state and closes SSE', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-api-uncommitted-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dataDir = join(root, 'runs')
  const paths = await fixturePaths(root)
  process.env.STEPFUN_API_KEY = String(Date.now())
  const { startServer, stopServer } = await import(`../src/server.mjs?uncommitted=${Date.now()}`)
  const started = await startServer({ port: 0, host: '127.0.0.1', runtimeOptions: { dataDir, paths, durationMinutes: 60, rounds: 3, pollMs: 5, launcher: uncommittedLauncher } })
  const base = `http://127.0.0.1:${started.port}`
  try {
    const launched = await fetch(`${base}/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Failure projection', brief: 'TEST_FIXTURE strict verifier failure.' }) })
    const { run_id: runId } = await launched.json()
    const stream = await fetch(`${base}/runs/${runId}/stream`)
    const streamText = await stream.text()
    assert.match(streamText, /"state":"VERIFY"/)
    assert.doesNotMatch(streamText, /"state":"ESCALATE"/)

    const detail = await fetch(`${base}/runs/${runId}`).then((response) => response.json())
    assert.equal(detail.current_state, 'VERIFY')
    assert.equal(detail.terminal, null)
    assert.equal(detail.execution.status, 'FAILED')
    assert.equal(detail.execution.completion_status, 'FAILED_UNCOMMITTED')
    assert.match(detail.execution.completion_error, /strict verifier failure/)

    const status = await fetch(`${base}/status`).then((response) => response.json())
    assert.equal(status.kpi.in_flight, 0)
    assert.equal(status.outcomes.failed_uncommitted, 1)
    assert.equal(status.health, 'ESCALATED')
  } finally {
    await stopServer({ terminateChildren: true })
    delete process.env.STEPFUN_API_KEY
  }
})

test('ESCALATE without terminal checks projects the real completion gate result', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-api-escalate-gate-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dataDir = join(root, 'runs')
  const runId = 'run-escalate-gate-test'
  const runDir = join(dataDir, runId)
  const completionDir = join(runDir, 'completion')
  const artifactsDir = join(completionDir, 'artifacts')
  await mkdir(artifactsDir, { recursive: true })
  const terminal = { record_id: `TERMINAL-${runId}`, type: 'ESCALATE', stop_reason: 'NOT_CONVERGING', open_defects: ['DEF-001'], created_at: '2026-07-26T01:00:00.000Z' }
  const bytes = Buffer.from(JSON.stringify(terminal))
  await writeFile(join(artifactsDir, 'terminal.json'), bytes)
  const preimage = { run_id: runId, event_type: 'ARTIFACT_COMMIT', state: 'CHECKPOINT', artifact_type: 'TerminalRecord', artifact_ref: 'artifacts/terminal.json', artifact_hash: sha256(bytes), actor: 'CONTROLLER', created_at: terminal.created_at, seq: 0, prev_event_hash: null }
  const event = { ...preimage, event_hash: sha256(canonical(preimage)) }
  await writeFile(join(completionDir, 'events.jsonl'), `${JSON.stringify(event)}\n`)
  const checks = GATE_NAMES.map((name, index) => ({ name, status: index < 11 ? 'PASS' : 'FAIL', reason: index < 11 ? 'recomputed pass' : 'recomputed failure' }))
  await writeFile(join(runDir, 'completion-result.json'), JSON.stringify({ runId, finalState: 'ESCALATE', terminalCommitted: true, gate: { decision: 'ESCALATE', checks } }))
  await writeFile(join(runDir, 'run.json'), JSON.stringify({ schema_version: 'forgeproof.live-run.v2', run_id: runId, title: 'Escalate gate', source: { run_id: runId }, created_at: terminal.created_at, updated_at: terminal.created_at, current_state: 'ESCALATE', terminal, execution: { status: 'COMPLETED', pid: null } }))

  const runtime = new LiveRunRuntime({ dataDir })
  await runtime.init()
  t.after(() => runtime.close())
  const gate = await runtime.gate(runId)
  assert.equal(gate.pass_count, 11)
  assert.equal(gate.fail_count, 4)
  assert.equal(gate.unavailable_count, 0)
  assert.equal((await runtime.get(runId)).execution.delivery_status, 'ESCALATED')
})

test('startup marks an orphaned live run as failed without inventing a terminal state', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-api-orphaned-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dataDir = join(root, 'runs')
  const runId = 'run-orphaned-test'
  const runDir = join(dataDir, runId)
  const completionDir = join(runDir, 'completion')
  await mkdir(completionDir, { recursive: true })
  const createdAt = '2026-07-26T01:00:00.000Z'
  const preimage = { run_id: runId, event_type: 'ATTEMPT_STARTED', state: 'REPAIR', artifact_type: null, artifact_ref: null, artifact_hash: null, actor: 'CONTROLLER', created_at: createdAt, seq: 0, prev_event_hash: null }
  const event = { ...preimage, event_hash: sha256(canonical(preimage)) }
  await writeFile(join(completionDir, 'events.jsonl'), `${JSON.stringify(event)}\n`)
  await writeFile(join(runDir, 'run.json'), JSON.stringify({
    schema_version: 'forgeproof.live-run.v2',
    run_id: runId,
    title: 'Orphaned run',
    created_at: createdAt,
    updated_at: createdAt,
    current_state: 'REPAIR',
    terminal: null,
    execution: { status: 'RUNNING', pid: 2147483647, error: null }
  }))

  const runtime = new LiveRunRuntime({ dataDir })
  await runtime.init()
  t.after(() => runtime.close())
  const detail = await runtime.get(runId)
  assert.equal(detail.current_state, 'REPAIR')
  assert.equal(detail.terminal, null)
  assert.equal(detail.execution.status, 'FAILED')
  assert.equal(detail.execution.pid, null)
  assert.equal(detail.execution.completion_status, 'FAILED_UNCOMMITTED')
  assert.match(detail.execution.error, /launcher process is not running/)
})

test('startup resumes a recent interrupted long run after ACCEPT was durably committed', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-api-resume-'))
  const dataDir = join(root, 'runs')
  const runId = 'run-resume-test'
  const runDir = join(dataDir, runId)
  await mkdir(join(runDir, 'long-run'), { recursive: true })
  await mkdir(join(runDir, 'input'), { recursive: true })
  await writeFile(join(runDir, 'input', 'requirement-card.txt'), 'TEST_FIXTURE resumable requirement')
  await writeFile(join(runDir, 'completion-result.json'), JSON.stringify({
    runId,
    evidenceMode: 'ACTUAL',
    finalState: 'ACCEPT',
    terminalCommitted: true
  }))
  await writeFile(join(runDir, 'long-run', 'checkpoint.json'), JSON.stringify({
    run_id: runId,
    status: 'INTERRUPTED',
    started_wall_clock_ms: Date.now() - 5_000,
    last_wall_clock_ms: Date.now()
  }))
  await writeFile(join(runDir, 'run.json'), JSON.stringify({
    schema_version: 'forgeproof.live-run.v2',
    run_id: runId,
    title: 'Resume run',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    current_state: 'ACCEPT',
    terminal: { type: 'ACCEPT' },
    execution: { status: 'INTERRUPTED', pid: null, long_run_minutes: 60, rounds: 3, resume_attempts: 0 }
  }))
  const paths = await fixturePaths(root)
  let launchedArgs
  const launcher = (command, args) => {
    launchedArgs = args
    const child = new EventEmitter()
    child.pid = 44003
    child.exitCode = null
    child.kill = () => undefined
    return child
  }
  process.env.STEPFUN_API_KEY = String(Date.now())
  const runtime = new LiveRunRuntime({ dataDir, paths, durationMinutes: 60, rounds: 3, launcher })
  await runtime.init()
  t.after(async () => {
    await runtime.close()
    delete process.env.STEPFUN_API_KEY
    await rm(root, { recursive: true, force: true })
  })
  assert.ok(launchedArgs.includes('--resume'))
  assert.equal(launchedArgs.includes('--run-id'), false)
  const persisted = JSON.parse(await readFile(join(runDir, 'run.json'), 'utf8'))
  assert.equal(persisted.execution.status, 'RESUMING')
  assert.equal(persisted.execution.resume_attempts, 1)
})

test('startup reconciles durable ACCEPT evidence before declaring an orphan failed', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-api-settle-'))
  const dataDir = join(root, 'runs')
  const runId = 'run-settle-test'
  await writePersistedAcceptedRun(dataDir, runId)
  const runtime = new LiveRunRuntime({ dataDir, processExists: () => false, auditRun: async () => ({ pass: true }) })
  await runtime.init()
  t.after(async () => {
    await runtime.close()
    await rm(root, { recursive: true, force: true })
  })
  const detail = await runtime.get(runId)
  assert.equal(detail.execution.status, 'COMPLETED')
  assert.equal(detail.execution.long_run_status, 'PASS')
  assert.equal(detail.execution.audit_status, 'PASS')
  assert.equal(detail.execution.delivery_status, 'ACCEPTED')
  assert.equal(detail.execution.error, null)
})

test('facade polls a detached pid and settles the same run when durable evidence appears', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-api-detached-'))
  const dataDir = join(root, 'runs')
  const runId = 'run-detached-test'
  const { longRunDir } = await writePersistedAcceptedRun(dataDir, runId, { report: false })
  let alive = true
  const runtime = new LiveRunRuntime({ dataDir, pollMs: 10, processExists: () => alive, auditRun: async () => ({ pass: true }) })
  await runtime.init()
  t.after(async () => {
    await runtime.close()
    await rm(root, { recursive: true, force: true })
  })
  assert.equal((await runtime.get(runId)).execution.delivery_status, 'RUNNING')
  await writeFile(join(longRunDir, 'checkpoint.json'), JSON.stringify({ run_id: runId, status: 'COMPLETED', started_wall_clock_ms: 1_000, last_wall_clock_ms: 3_601_007, required_duration_ms: 3_600_000 }))
  await writeFile(join(longRunDir, 'report.json'), JSON.stringify({ run_id: runId, computed_pass: true, duration_ms: 3_600_007 }))
  alive = false
  const deadline = Date.now() + 2_000
  let detail
  while (Date.now() < deadline) {
    detail = await runtime.get(runId)
    if (detail.execution.delivery_status === 'ACCEPTED') break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(detail.execution.status, 'COMPLETED')
  assert.equal(detail.execution.delivery_status, 'ACCEPTED')
})
