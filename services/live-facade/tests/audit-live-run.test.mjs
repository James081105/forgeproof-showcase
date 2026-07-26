import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { GATE_NAMES, auditLiveRun } from '../scripts/audit-live-run.mjs'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
}

function seal(value) {
  return { ...value, sha256: sha256(canonical(value)) }
}

function providerCall({ callId, role, sessionId }) {
  return {
    call_id: callId,
    role,
    session_id: sessionId,
    endpoint: 'https://api.stepfun.com/v1/messages',
    request_model: 'step-explore',
    response_model: 'step-explore',
    http_status: 200,
    forbidden_fields: [],
    fallback_used: false,
    policy_pass: true,
    retry_index: 0,
    input_tokens: 10,
    output_tokens: 5,
    started_at: '2026-07-26T00:00:00.000Z',
    ended_at: '2026-07-26T00:00:01.000Z'
  }
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value))
}

async function createPassingRun(root) {
  const runId = 'RUN-AUDIT-ACTUAL-001'
  const runDir = join(root, runId)
  const completionDir = join(runDir, 'completion')
  const artifactsDir = join(completionDir, 'artifacts')
  await mkdir(artifactsDir, { recursive: true })

  const builder = { sessionId: 'builder-live-session', processId: 5101 }
  const verifier = { sessionId: 'verify-live-session', processId: 5201 }
  const controller = { sessionId: 'controller-live-session', processId: 5001 }
  const calls = [
    providerCall({ callId: 'CALL-BUILDER-001', role: 'BUILDER', sessionId: builder.sessionId }),
    providerCall({ callId: 'CALL-VERIFY-001', role: 'VERIFY', sessionId: verifier.sessionId })
  ]
  await writeJson(join(runDir, 'provider', 'round-1', 'provider-call.json'), calls[0])
  await writeJson(join(runDir, 'provider', 'round-1', 'verify', 'provider-call.json'), calls[1])

  const evidence = []
  const events = []
  let previousEventHash = null
  const appendArtifact = async ({ artifactType, fileName, content, state, round, producer }) => {
    const bytes = Buffer.from(JSON.stringify(content), 'utf8')
    const ref = `artifacts/${fileName}`
    const digest = sha256(bytes)
    await writeFile(join(completionDir, ref), bytes)
    const item = {
      kind: 'ARTIFACT',
      artifactType,
      ref,
      bytes,
      byteLength: bytes.byteLength,
      sha256: digest,
      runId,
      round,
      evidenceMode: 'ACTUAL',
      producer: { ...producer },
      parentHashes: evidence.length === 0 ? [] : [evidence.at(-1).sha256],
      mediaType: 'application/json'
    }
    evidence.push(item)
    const preimage = {
      run_id: runId,
      event_type: 'ARTIFACT_COMMIT',
      state,
      artifact_type: artifactType,
      artifact_ref: ref,
      artifact_hash: digest,
      actor: producer.actor,
      created_at: new Date(Date.parse('2026-07-26T00:00:00.000Z') + events.length).toISOString(),
      seq: events.length,
      prev_event_hash: previousEventHash
    }
    const event = { ...preimage, event_hash: sha256(canonical(preimage)) }
    events.push(event)
    previousEventHash = event.event_hash
    return item
  }

  for (let round = 1; round <= 3; round += 1) {
    await appendArtifact({
      artifactType: 'VerificationReport',
      fileName: `round-${round}-verification.json`,
      content: { round, decision: 'FAIL', finding: `DEF-${String(round).padStart(3, '0')}` },
      state: 'VERIFY',
      round,
      producer: { ...verifier, actor: 'VERIFY' }
    })
    await appendArtifact({
      artifactType: 'RepairAttempt',
      fileName: `round-${round}-repair.json`,
      content: { round, defect_id: `DEF-${String(round).padStart(3, '0')}`, before_sha256: String(round).repeat(64), after_sha256: String(round + 1).repeat(64) },
      state: 'REPAIR',
      round,
      producer: { ...builder, actor: 'BUILDER' }
    })
  }

  const providerAudit = await appendArtifact({
    artifactType: 'ProviderAudit',
    fileName: 'provider-audit-final.json',
    content: { audit_id: `AUDIT-${runId}`, run_id: runId, provider_calls: calls, computed_pass: true },
    state: 'CHECKPOINT',
    round: 3,
    producer: { ...controller, actor: 'CONTROLLER' }
  })
  const roleIsolation = await appendArtifact({
    artifactType: 'RoleIsolationEvidence',
    fileName: 'role-isolation.json',
    content: { builder_session_id: builder.sessionId, builder_process_id: builder.processId, verifier_session_id: verifier.sessionId, verifier_process_id: verifier.processId, distinct_session: true, distinct_process: true },
    state: 'CHECKPOINT',
    round: 3,
    producer: { ...controller, actor: 'CONTROLLER' }
  })
  const terminalChecks = Object.fromEntries(GATE_NAMES.map((name) => [name, {
    name,
    pass: true,
    measured: 'recomputed from byte-backed executor evidence',
    threshold: 'PASS',
    command: 'runCompletionGate',
    exit_code: 0,
    output_ref: providerAudit.ref,
    input_hashes: [providerAudit.sha256]
  }]))
  const terminal = await appendArtifact({
    artifactType: 'TerminalRecord',
    fileName: 'terminal.json',
    content: {
      record_id: `TERMINAL-${runId}`,
      type: 'ACCEPT',
      gate_version: 'gate-v2-run',
      checks: terminalChecks,
      meaningful_repair_count: 3,
      role_isolation_ref: roleIsolation.ref,
      provider_audit_ref: providerAudit.ref,
      provider_audit_hash: providerAudit.sha256,
      event_log_ref: 'events.jsonl',
      event_log_head_hash: previousEventHash,
      created_at: '2026-07-26T00:00:01.000Z'
    },
    state: 'CHECKPOINT',
    round: 3,
    producer: { ...controller, actor: 'CONTROLLER' }
  })
  assert.equal(terminal.artifactType, 'TerminalRecord')
  const transitionPreimage = {
    run_id: runId,
    event_type: 'STATE_TRANSITION',
    state: 'ACCEPT',
    artifact_type: null,
    artifact_ref: null,
    artifact_hash: null,
    actor: 'CONTROLLER',
    created_at: new Date(Date.parse('2026-07-26T00:00:00.000Z') + events.length).toISOString(),
    seq: events.length,
    prev_event_hash: previousEventHash
  }
  const transition = { ...transitionPreimage, event_hash: sha256(canonical(transitionPreimage)) }
  events.push(transition)
  previousEventHash = transition.event_hash
  await writeFile(join(completionDir, 'events.jsonl'), `${events.map(JSON.stringify).join('\n')}\n`)
  await writeJson(join(completionDir, 'events.commitment.json'), { headHash: previousEventHash, eventCount: events.length })
  await writeJson(join(completionDir, 'run-metadata.json'), { run_id: runId, evidence_mode: 'ACTUAL', builder, verifier, event_log_ref: 'events.jsonl', commitment_ref: 'events.commitment.json' })

  const gateChecks = GATE_NAMES.map((name) => ({ name, status: 'PASS', reason: 'recomputed from byte-backed executor evidence' }))
  const rounds = [1, 2, 3].map((round) => ({
    round,
    evidence: evidence.filter((item) => item.round === round),
    screenshotHashes: [`${round}`.repeat(64)],
    identifiedDefectIds: [`DEF-${String(round).padStart(3, '0')}`],
    closedDefectIds: [`DEF-${String(round).padStart(3, '0')}`],
    openDefectIds: [],
    humanEventsBetweenRounds: 0
  }))
  await writeJson(join(runDir, 'completion-result.json'), {
    runId,
    evidenceMode: 'ACTUAL',
    finalState: 'ACCEPT',
    visitedStates: ['PREFLIGHT', 'INGEST', 'DECOMPOSE', 'BUILD', 'RENDER', 'VERIFY', 'TRIAGE', 'REPAIR', 'REGRESSION', 'CHECKPOINT', 'ACCEPT'],
    uniqueVisitedStates: ['PREFLIGHT', 'INGEST', 'DECOMPOSE', 'BUILD', 'RENDER', 'VERIFY', 'TRIAGE', 'REPAIR', 'REGRESSION', 'CHECKPOINT', 'ACCEPT'],
    rounds,
    evidence,
    events,
    externalEventCommitment: { headHash: previousEventHash, eventCount: events.length },
    gate: { decision: 'ACCEPT', gateVersion: 'gate-v2-run', evidenceMode: 'ACTUAL', checks: gateChecks, reasons: [], externalEventCommitment: { headHash: previousEventHash, eventCount: events.length } },
    terminalCommitted: true,
    failureReasons: []
  })

  const longDir = join(runDir, 'long-run')
  await mkdir(longDir, { recursive: true })
  const requirementHash = 'a'.repeat(64)
  const started = Date.parse('2026-07-26T01:00:00.000Z')
  const metadata = seal({
    schema_version: 'evoforge.unattended-long-run.v1',
    run_id: runId,
    evidence_mode: 'ACTUAL',
    requirement_hash: requirementHash,
    started_at: new Date(started).toISOString(),
    started_wall_clock_ms: started,
    required_duration_ms: 3_600_000,
    deadline_wall_clock_ms: started + 3_600_000,
    heartbeat_interval_ms: 30_000,
    maximum_gap_ms: 30_000,
    initial_process_id: 5001,
    initial_session_id: 'orchestrator-live-session'
  })
  const rawEvents = []
  const metrics = []
  let longPrevious = null
  const appendLongEvent = (eventType, elapsed, payload, metricValues) => {
    const preimage = {
      run_id: runId,
      seq: rawEvents.length,
      event_type: eventType,
      created_at: new Date(started + elapsed).toISOString(),
      wall_clock_ms: started + elapsed,
      monotonic_ms: elapsed,
      process_id: 5001,
      session_id: 'orchestrator-live-session',
      requirement_hash: requirementHash,
      payload,
      prev_event_hash: longPrevious
    }
    const event = { ...preimage, event_hash: sha256(canonical(preimage)) }
    rawEvents.push(event)
    longPrevious = event.event_hash
    if (metricValues !== undefined) {
      metrics.push({ seq: metrics.length, event_seq: event.seq, event_hash: event.event_hash, kind: eventType, created_at: event.created_at, wall_clock_ms: event.wall_clock_ms, values: metricValues })
    }
  }
  appendLongEvent('START', 0, { required_duration_ms: 3_600_000, deadline_wall_clock_ms: started + 3_600_000 })
  for (let elapsed = 30_000; elapsed < 3_600_000; elapsed += 30_000) {
    appendLongEvent('HEARTBEAT', elapsed, { iteration: metrics.length }, { alive: 1 })
  }
  appendLongEvent('TERMINATION', 3_600_000, { status: 'COMPLETED' })
  await writeFile(join(longDir, 'raw-events.jsonl'), `${rawEvents.map(JSON.stringify).join('\n')}\n`)
  await writeFile(join(longDir, 'metrics.jsonl'), `${metrics.map(JSON.stringify).join('\n')}\n`)
  await writeJson(join(longDir, 'metadata.json'), metadata)
  const checkpoint = seal({
    schema_version: 'evoforge.unattended-long-run-checkpoint.v1',
    run_id: runId,
    evidence_mode: 'ACTUAL',
    requirement_hash: requirementHash,
    started_wall_clock_ms: started,
    required_duration_ms: 3_600_000,
    deadline_wall_clock_ms: started + 3_600_000,
    event_count: rawEvents.length,
    event_log_head_hash: longPrevious,
    last_sequence: rawEvents.at(-1).seq,
    last_created_at: rawEvents.at(-1).created_at,
    last_wall_clock_ms: rawEvents.at(-1).wall_clock_ms,
    total_cost: 0,
    status: 'COMPLETED',
    process_id: 5001,
    session_id: 'orchestrator-live-session',
    updated_at: rawEvents.at(-1).created_at
  })
  await writeJson(join(longDir, 'checkpoint.json'), checkpoint)
  const report = seal({
    schema_version: 'evoforge.unattended-long-run-report.v1',
    run_id: runId,
    evidence_mode: 'ACTUAL',
    requirement_hash: requirementHash,
    status: 'COMPLETED',
    started_at: new Date(started).toISOString(),
    ended_at: rawEvents.at(-1).created_at,
    duration_ms: 3_600_000,
    required_duration_ms: 3_600_000,
    maximum_observed_gap_ms: 30_000,
    event_count: rawEvents.length,
    event_log_head_hash: longPrevious,
    metric_count: metrics.length,
    heartbeat_curve: metrics.map((metric) => ({ wall_clock_ms: metric.wall_clock_ms, event_seq: metric.event_seq })),
    cost_curve: [],
    total_cost: 0,
    recovery_count: 0,
    computed_pass: true,
    raw_events_ref: 'raw-events.jsonl',
    metrics_ref: 'metrics.jsonl',
    checkpoint_ref: 'checkpoint.json'
  })
  await writeJson(join(longDir, 'report.json'), report)
  const health = {
    schema_version: 'evoforge.long-run-log-health.v1',
    sampled_at: rawEvents.at(-1).created_at,
    process_id: 5002,
    run_id: runId,
    checkpoint_status: 'COMPLETED',
    checkpoint_event_count: rawEvents.length,
    raw_event_lines: rawEvents.length,
    expected_metric_lines: metrics.length,
    metric_lines: metrics.length,
    raw_event_bytes: (await readFile(join(longDir, 'raw-events.jsonl'))).byteLength,
    metric_bytes: (await readFile(join(longDir, 'metrics.jsonl'))).byteLength,
    raw_torn_tail: false,
    metric_torn_tail: false,
    checkpoint_stale_ms: 0,
    healthy: true,
    report_exists: true
  }
  await writeFile(join(longDir, 'log-health.jsonl'), `${JSON.stringify(health)}\n`)
  return { runDir, runId }
}

test('audit accepts a complete hash-consistent ACTUAL run', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-live-audit-pass-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { runDir, runId } = await createPassingRun(root)
  const result = await auditLiveRun(runDir)
  assert.equal(result.pass, true)
  assert.equal(result.run_id, runId)
  assert.equal(result.summary.passed_checks, 6)
  assert.equal(result.summary.gate_pass_count, 15)
  assert.equal(result.summary.duration_ms, 3_600_000)

  const script = resolve('scripts/audit-live-run.mjs')
  const cli = spawnSync(process.execPath, [script, '--run-dir', runDir], { encoding: 'utf8' })
  assert.equal(cli.status, 0, cli.stderr)
  assert.equal(JSON.parse(cli.stdout).pass, true)
})

test('audit accepts one honest checkpoint bootstrap sample before healthy observations', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-live-audit-bootstrap-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { runDir } = await createPassingRun(root)
  const healthPath = join(runDir, 'long-run', 'log-health.jsonl')
  const healthy = JSON.parse((await readFile(healthPath, 'utf8')).trim())
  const bootstrap = {
    schema_version: 'evoforge.long-run-log-health.v1',
    sampled_at: '2026-07-26T01:00:00.000Z',
    process_id: 5002,
    healthy: false,
    error_name: 'Error',
    error_message: 'ENOENT: no such file or directory, open checkpoint.json'
  }
  await writeFile(healthPath, `${JSON.stringify(bootstrap)}\n${JSON.stringify(healthy)}\n`)
  const result = await auditLiveRun(runDir)
  assert.equal(result.pass, true)
  const check = result.checks.find((item) => item.name === 'long_run_60_minutes')
  assert.equal(check.details.bootstrap_samples, 1)
  assert.equal(check.details.healthy_samples, 1)
})

test('audit fails when a committed artifact is tampered', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-live-audit-tamper-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { runDir } = await createPassingRun(root)
  await writeFile(join(runDir, 'completion', 'artifacts', 'round-2-repair.json'), '{"tampered":true}')
  const result = await auditLiveRun(runDir)
  assert.equal(result.pass, false)
  assert.ok(result.errors.some((error) => error.code === 'ARTIFACT_HASH_MISMATCH'))
})

test('audit emits JSON and exits nonzero for an incomplete run', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forgeproof-live-audit-incomplete-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { runDir } = await createPassingRun(root)
  await rm(join(runDir, 'long-run', 'report.json'))
  const script = resolve('scripts/audit-live-run.mjs')
  const cli = spawnSync(process.execPath, [script, '--run-dir', runDir], { encoding: 'utf8' })
  assert.equal(cli.status, 1)
  const result = JSON.parse(cli.stdout)
  assert.equal(result.pass, false)
  assert.ok(result.errors.some((error) => error.code === 'LONG_RUN_REPORT_MISSING'))
})
