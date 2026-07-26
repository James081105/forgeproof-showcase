#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { lstat, readFile, realpath, readdir } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const GATE_NAMES = [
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
  'budget'
]

const HEX64 = /^[a-f0-9]{64}$/
const MINIMUM_DURATION_MS = 3_600_000
const MAXIMUM_HEARTBEAT_GAP_MS = 30_000

class AuditFailure extends Error {
  constructor(code, message, evidence = null) {
    super(message)
    this.name = 'AuditFailure'
    this.code = code
    this.evidence = evidence
  }
}

function fail(code, message, evidence = null) {
  throw new AuditFailure(code, message, evidence)
}

function requireThat(condition, code, message, evidence = null) {
  if (!condition) fail(code, message, evidence)
}

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function hashRecord(record) {
  return sha256(canonical(record))
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function identityKey(identity) {
  return `${identity.sessionId}:${identity.processId}`
}

function assertIdentity(identity, code, label) {
  requireThat(
    isRecord(identity) &&
      typeof identity.sessionId === 'string' && identity.sessionId.length > 0 &&
      Number.isSafeInteger(identity.processId) && identity.processId > 0,
    code,
    `${label} identity is invalid`
  )
}

function reviveBytes(value) {
  if (Array.isArray(value)) return Buffer.from(value)
  if (isRecord(value) && value.type === 'Buffer' && Array.isArray(value.data)) {
    return Buffer.from(value.data)
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort((left, right) => Number(left) - Number(right))
    if (keys.every((key, index) => key === String(index))) {
      return Buffer.from(keys.map((key) => value[key]))
    }
  }
  fail('EVIDENCE_BYTES_INVALID', 'completion evidence bytes are not a contiguous byte array')
}

async function parseJson(path, code) {
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    fail(code, `required JSON file is unreadable: ${path}`, { cause: error.message })
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(code, `required JSON file is invalid: ${path}`, { cause: error.message })
  }
}

async function parseJsonl(path, code) {
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    fail(code, `required JSONL file is unreadable: ${path}`, { cause: error.message })
  }
  requireThat(text.length > 0, code, `required JSONL file is empty: ${path}`)
  requireThat(text.endsWith('\n'), code, `JSONL file has a torn tail: ${path}`)
  return text
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line, index) => {
      try {
        return JSON.parse(line)
      } catch (error) {
        fail(code, `JSONL line ${index + 1} is invalid: ${path}`, { cause: error.message })
      }
    })
}

async function safeRead(root, ref, code) {
  requireThat(typeof ref === 'string' && ref.length > 0 && !isAbsolute(ref), code, 'artifact ref must be relative', { ref })
  const rootReal = await realpath(root).catch(() => fail(code, `artifact root is unreadable: ${root}`))
  const candidate = resolve(rootReal, ref)
  const fromRoot = relative(rootReal, candidate)
  requireThat(fromRoot !== '..' && !fromRoot.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(fromRoot), code, 'artifact ref leaves completion root', { ref })
  const metadata = await lstat(candidate).catch((error) => fail(code, `artifact is missing: ${ref}`, { cause: error.message }))
  requireThat(metadata.isFile() && !metadata.isSymbolicLink(), code, `artifact is not a regular file: ${ref}`)
  const candidateReal = await realpath(candidate)
  const realFromRoot = relative(rootReal, candidateReal)
  requireThat(realFromRoot !== '..' && !realFromRoot.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(realFromRoot), code, 'artifact resolves outside completion root', { ref })
  return readFile(candidateReal)
}

function verifyEventChain(events, runId, code, label) {
  requireThat(Array.isArray(events) && events.length > 0, code, `${label} is empty`)
  let previous = null
  let previousTime = Number.NEGATIVE_INFINITY
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    requireThat(isRecord(event), code, `${label} event ${index} is not an object`)
    requireThat(event.run_id === runId, code, `${label} event ${index} has a foreign run_id`)
    requireThat(event.seq === index, code, `${label} event ${index} has a non-monotonic seq`)
    requireThat(event.prev_event_hash === previous, code, `${label} event ${index} has a broken previous hash`)
    requireThat(HEX64.test(event.event_hash ?? ''), code, `${label} event ${index} has an invalid hash`)
    const { event_hash: eventHash, ...preimage } = event
    requireThat(hashRecord(preimage) === eventHash, code, `${label} event ${index} hash does not recompute`)
    const time = Date.parse(event.created_at)
    requireThat(Number.isFinite(time) && time >= previousTime, code, `${label} event ${index} timestamp is invalid or moved backwards`)
    previous = eventHash
    previousTime = time
  }
  return { eventCount: events.length, headHash: previous }
}

function verifySealedRecord(record, code, label) {
  requireThat(isRecord(record) && HEX64.test(record.sha256 ?? ''), code, `${label} has no valid sha256`)
  const { sha256: expected, ...preimage } = record
  requireThat(hashRecord(preimage) === expected, code, `${label} sha256 does not recompute`)
}

async function walkFiles(root) {
  const output = []
  async function visit(directory) {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      const path = resolve(directory, entry.name)
      if (entry.isDirectory()) await visit(path)
      else if (entry.isFile()) output.push(path)
    }
  }
  await visit(root)
  return output
}

function normalizeProviderCall(call, source) {
  requireThat(isRecord(call), 'PROVIDER_CALL_INVALID', `ProviderCall is not an object: ${source}`)
  const requestModel = call.request_model ?? call.request
  const responseModel = call.response_model ?? call.response
  const status = call.http_status ?? call.status
  const fallback = call.fallback_used ?? call.fallback
  requireThat(call.role === 'BUILDER' || call.role === 'VERIFY', 'PROVIDER_CALL_INVALID', `ProviderCall role is invalid: ${source}`)
  requireThat(requestModel === 'step-explore', 'PROVIDER_MODEL_INVALID', `ProviderCall request model is not step-explore: ${source}`)
  requireThat(responseModel === 'step-explore', 'PROVIDER_MODEL_INVALID', `ProviderCall response model is not step-explore: ${source}`)
  requireThat(status === 200, 'PROVIDER_HTTP_INVALID', `ProviderCall HTTP status is not 200: ${source}`)
  requireThat(fallback === false, 'PROVIDER_FALLBACK_USED', `ProviderCall used fallback: ${source}`)
  if ('policy_pass' in call) requireThat(call.policy_pass === true, 'PROVIDER_POLICY_INVALID', `ProviderCall policy did not pass: ${source}`)
  if ('forbidden_fields' in call) requireThat(Array.isArray(call.forbidden_fields) && call.forbidden_fields.length === 0, 'PROVIDER_POLICY_INVALID', `ProviderCall contains forbidden fields: ${source}`)
  requireThat(typeof call.session_id === 'string' || typeof call.session === 'string', 'PROVIDER_CALL_INVALID', `ProviderCall session is missing: ${source}`)
  return {
    callId: typeof call.call_id === 'string' ? call.call_id : null,
    role: call.role,
    sessionId: call.session_id ?? call.session,
    source
  }
}

function checkGateSet(items, terminal = false) {
  requireThat(terminal ? isRecord(items) : Array.isArray(items), 'GATE_INVALID', 'gate check set has the wrong shape')
  const values = terminal ? Object.values(items) : items
  requireThat(values.length === GATE_NAMES.length, 'GATE_COUNT_INVALID', `expected ${GATE_NAMES.length} gate checks, found ${values.length}`)
  const names = new Set()
  for (const item of values) {
    requireThat(isRecord(item) && GATE_NAMES.includes(item.name), 'GATE_INVALID', 'gate check name is unknown')
    requireThat(!names.has(item.name), 'GATE_INVALID', `gate check ${item.name} is duplicated`)
    names.add(item.name)
    if (terminal) {
      requireThat(item.pass === true && item.exit_code === 0, 'GATE_FAILED', `terminal gate ${item.name} did not pass`)
    } else {
      requireThat(item.status === 'PASS', 'GATE_FAILED', `completion gate ${item.name} did not pass`)
    }
  }
  requireThat(GATE_NAMES.every((name) => names.has(name)), 'GATE_COUNT_INVALID', 'gate check set is incomplete')
}

export async function auditLiveRun(rawRunDir) {
  const runDir = resolve(rawRunDir)
  const completionDir = resolve(runDir, 'completion')
  const checks = []
  const errors = []
  const state = {}

  async function runCheck(name, operation) {
    try {
      const details = await operation()
      checks.push({ name, pass: true, details: details ?? null })
    } catch (error) {
      const failure = error instanceof AuditFailure
        ? error
        : new AuditFailure('AUDIT_INTERNAL_ERROR', error instanceof Error ? error.message : String(error))
      checks.push({ name, pass: false, details: null })
      errors.push({ check: name, code: failure.code, message: failure.message, evidence: failure.evidence })
    }
  }

  await runCheck('completion_result', async () => {
    const completion = await parseJson(resolve(runDir, 'completion-result.json'), 'COMPLETION_RESULT_MISSING')
    requireThat(isRecord(completion), 'COMPLETION_RESULT_INVALID', 'completion-result is not an object')
    requireThat(typeof completion.runId === 'string' && completion.runId.length > 0, 'COMPLETION_RESULT_INVALID', 'completion-result runId is invalid')
    requireThat(completion.evidenceMode === 'ACTUAL', 'COMPLETION_NOT_ACTUAL', 'completion-result is not ACTUAL evidence')
    requireThat(completion.finalState === 'ACCEPT', 'COMPLETION_NOT_ACCEPTED', 'completion finalState is not ACCEPT')
    requireThat(completion.terminalCommitted === true, 'TERMINAL_NOT_COMMITTED', 'completion terminalCommitted is not true')
    requireThat(Array.isArray(completion.events) && Array.isArray(completion.evidence) && Array.isArray(completion.rounds), 'COMPLETION_RESULT_INVALID', 'completion-result collections are missing')
    state.completion = completion
    state.runId = completion.runId
    return { run_id: completion.runId, evidence_mode: completion.evidenceMode, final_state: completion.finalState }
  })

  await runCheck('completion_event_chain_and_artifacts', async () => {
    requireThat(state.completion !== undefined, 'DEPENDENCY_FAILED', 'completion result was not loaded')
    const events = await parseJsonl(resolve(completionDir, 'events.jsonl'), 'EVENT_LOG_MISSING')
    const commitment = verifyEventChain(events, state.runId, 'EVENT_CHAIN_INVALID', 'completion event log')
    requireThat(state.completion.events.length === events.length, 'EVENT_RESULT_MISMATCH', 'completion-result event count differs from events.jsonl')
    requireThat(state.completion.events.every((event, index) => event.event_hash === events[index].event_hash), 'EVENT_RESULT_MISMATCH', 'completion-result event chain differs from events.jsonl')
    const storedCommitment = await parseJson(resolve(completionDir, 'events.commitment.json'), 'EVENT_COMMITMENT_MISSING')
    requireThat(storedCommitment.eventCount === commitment.eventCount && storedCommitment.headHash === commitment.headHash, 'EVENT_COMMITMENT_INVALID', 'stored event commitment differs from events.jsonl')
    requireThat(state.completion.externalEventCommitment?.eventCount === commitment.eventCount && state.completion.externalEventCommitment?.headHash === commitment.headHash, 'EVENT_COMMITMENT_INVALID', 'completion-result commitment differs from events.jsonl')

    const evidenceByRef = new Map()
    const seenEvidenceHashes = new Set()
    for (const [index, evidence] of state.completion.evidence.entries()) {
      requireThat(isRecord(evidence) && evidence.runId === state.runId, 'EVIDENCE_INVALID', `evidence ${index} is invalid`)
      requireThat(typeof evidence.ref === 'string' && HEX64.test(evidence.sha256 ?? ''), 'EVIDENCE_INVALID', `evidence ${index} ref/hash is invalid`)
      requireThat(!evidenceByRef.has(evidence.ref), 'EVIDENCE_INVALID', `evidence ref is duplicated: ${evidence.ref}`)
      requireThat(!seenEvidenceHashes.has(evidence.sha256), 'EVIDENCE_INVALID', `evidence hash is duplicated: ${evidence.sha256}`)
      const bytes = await safeRead(completionDir, evidence.ref, 'ARTIFACT_INVALID')
      requireThat(bytes.byteLength === evidence.byteLength && sha256(bytes) === evidence.sha256, 'ARTIFACT_HASH_MISMATCH', `evidence file differs from completion metadata: ${evidence.ref}`)
      const embedded = reviveBytes(evidence.bytes)
      requireThat(embedded.byteLength === bytes.byteLength && sha256(embedded) === evidence.sha256, 'EVIDENCE_BYTES_MISMATCH', `embedded evidence bytes differ from disk: ${evidence.ref}`)
      for (const parentHash of evidence.parentHashes ?? []) {
        requireThat(seenEvidenceHashes.has(parentHash), 'EVIDENCE_CAUSALITY_INVALID', `evidence has a missing or forward parent: ${evidence.ref}`)
      }
      evidenceByRef.set(evidence.ref, evidence)
      seenEvidenceHashes.add(evidence.sha256)
    }

    for (const event of events.filter((item) => item.event_type === 'ARTIFACT_COMMIT')) {
      const bytes = await safeRead(completionDir, event.artifact_ref, 'ARTIFACT_INVALID')
      requireThat(sha256(bytes) === event.artifact_hash, 'ARTIFACT_HASH_MISMATCH', `event artifact hash differs from disk: ${event.artifact_ref}`)
      const evidence = evidenceByRef.get(event.artifact_ref)
      requireThat(evidence !== undefined && evidence.sha256 === event.artifact_hash, 'ARTIFACT_EVIDENCE_MISMATCH', `committed artifact is absent from completion evidence: ${event.artifact_ref}`)
    }

    const terminalEvents = events.filter((event) => event.event_type === 'ARTIFACT_COMMIT' && event.artifact_type === 'TerminalRecord')
    requireThat(terminalEvents.length === 1, 'TERMINAL_RECORD_INVALID', `expected one committed TerminalRecord, found ${terminalEvents.length}`)
    const terminalEvent = terminalEvents[0]
    requireThat(terminalEvent.actor === 'CONTROLLER' && terminalEvent.state === 'CHECKPOINT', 'TERMINAL_RECORD_INVALID', 'TerminalRecord has invalid actor or state')
    const terminalBytes = await safeRead(completionDir, terminalEvent.artifact_ref, 'TERMINAL_RECORD_INVALID')
    let terminal
    try { terminal = JSON.parse(terminalBytes.toString('utf8')) } catch { fail('TERMINAL_RECORD_INVALID', 'TerminalRecord is not JSON') }
    requireThat(terminal.type === 'ACCEPT' && terminal.gate_version === 'gate-v2-run', 'TERMINAL_RECORD_INVALID', 'TerminalRecord is not gate-v2-run ACCEPT')
    requireThat(terminal.record_id === `TERMINAL-${state.runId}`, 'TERMINAL_RECORD_INVALID', 'TerminalRecord run identity is invalid')
    requireThat(events.at(-1)?.event_type === 'STATE_TRANSITION' && events.at(-1)?.state === 'ACCEPT', 'TERMINAL_RECORD_INVALID', 'event chain does not terminate with ACCEPT transition')
    state.events = events
    state.commitment = commitment
    state.terminal = terminal
    state.evidenceByRef = evidenceByRef
    return { event_count: commitment.eventCount, event_log_head_hash: commitment.headHash, evidence_count: evidenceByRef.size, terminal_ref: terminalEvent.artifact_ref }
  })

  await runCheck('rounds_and_role_isolation', async () => {
    requireThat(state.completion !== undefined && state.evidenceByRef !== undefined, 'DEPENDENCY_FAILED', 'completion evidence was not verified')
    const rounds = state.completion.rounds
    requireThat(rounds.length >= 3, 'ROUND_COUNT_INVALID', `expected at least 3 rounds, found ${rounds.length}`)
    const roundNumbers = new Set()
    const builderIdentities = new Map()
    const verifierIdentities = new Map()
    for (const round of rounds) {
      requireThat(Number.isSafeInteger(round.round) && round.round > 0 && !roundNumbers.has(round.round), 'ROUND_INVALID', 'round numbers are invalid or duplicated')
      roundNumbers.add(round.round)
      requireThat(round.humanEventsBetweenRounds === 0, 'HUMAN_EVENT_DETECTED', `round ${round.round} has human events between rounds`)
      requireThat(Array.isArray(round.openDefectIds) && round.openDefectIds.length === 0, 'ROUND_OPEN_DEFECTS', `round ${round.round} has open defects`)
      requireThat(Array.isArray(round.identifiedDefectIds) && round.identifiedDefectIds.length > 0, 'ROUND_DEFECT_PROVENANCE_INVALID', `round ${round.round} has no identified defect`)
      requireThat(Array.isArray(round.closedDefectIds) && round.closedDefectIds.length > 0, 'ROUND_DEFECT_PROVENANCE_INVALID', `round ${round.round} has no closed defect`)
      const evidence = state.completion.evidence.filter((item) => item.round === round.round)
      const repairs = evidence.filter((item) => item.artifactType === 'RepairAttempt' && item.producer?.actor === 'BUILDER')
      const verifications = evidence.filter((item) => item.artifactType === 'VerificationReport' && item.producer?.actor === 'VERIFY')
      requireThat(repairs.length > 0, 'BUILDER_EVIDENCE_MISSING', `round ${round.round} has no BUILDER RepairAttempt`)
      requireThat(verifications.length > 0, 'VERIFY_EVIDENCE_MISSING', `round ${round.round} has no VERIFY VerificationReport`)
      for (const item of repairs) {
        assertIdentity(item.producer, 'BUILDER_IDENTITY_INVALID', `round ${round.round} BUILDER`)
        builderIdentities.set(identityKey(item.producer), item.producer)
      }
      for (const item of verifications) {
        assertIdentity(item.producer, 'VERIFY_IDENTITY_INVALID', `round ${round.round} VERIFY`)
        verifierIdentities.set(identityKey(item.producer), item.producer)
      }
    }
    for (const builder of builderIdentities.values()) {
      for (const verifier of verifierIdentities.values()) {
        requireThat(builder.sessionId !== verifier.sessionId && builder.processId !== verifier.processId, 'ROLE_ISOLATION_INVALID', 'BUILDER and VERIFY reuse a PID or session')
      }
    }
    const metadata = await parseJson(resolve(completionDir, 'run-metadata.json'), 'ROLE_METADATA_MISSING')
    requireThat(metadata.run_id === state.runId, 'ROLE_METADATA_INVALID', 'run metadata run_id differs from completion')
    assertIdentity(metadata.builder, 'ROLE_METADATA_INVALID', 'run metadata BUILDER')
    assertIdentity(metadata.verifier, 'ROLE_METADATA_INVALID', 'run metadata VERIFY')
    requireThat(metadata.builder.sessionId !== metadata.verifier.sessionId && metadata.builder.processId !== metadata.verifier.processId, 'ROLE_ISOLATION_INVALID', 'run metadata reuses BUILDER/VERIFY identity')
    requireThat(builderIdentities.has(identityKey(metadata.builder)), 'ROLE_METADATA_INVALID', 'run metadata BUILDER is not evidence-backed')
    requireThat(verifierIdentities.has(identityKey(metadata.verifier)), 'ROLE_METADATA_INVALID', 'run metadata VERIFY is not evidence-backed')
    state.builderIdentities = builderIdentities
    state.verifierIdentities = verifierIdentities
    return { rounds: rounds.length, human_events_between_rounds: 0, builder_identities: [...builderIdentities.keys()], verifier_identities: [...verifierIdentities.keys()] }
  })

  await runCheck('provider_calls', async () => {
    requireThat(state.events !== undefined, 'DEPENDENCY_FAILED', 'completion artifacts were not verified')
    const normalized = []
    const providerFiles = (await walkFiles(resolve(runDir, 'provider'))).filter((path) => path.endsWith('provider-call.json'))
    for (const path of providerFiles) normalized.push(normalizeProviderCall(await parseJson(path, 'PROVIDER_CALL_INVALID'), path))
    const providerAuditEvents = state.events.filter((event) => event.event_type === 'ARTIFACT_COMMIT' && event.artifact_type === 'ProviderAudit')
    let finalAuditPassed = false
    for (const event of providerAuditEvents) {
      const bytes = await safeRead(completionDir, event.artifact_ref, 'PROVIDER_AUDIT_INVALID')
      let audit
      try { audit = JSON.parse(bytes.toString('utf8')) } catch { fail('PROVIDER_AUDIT_INVALID', `ProviderAudit is not JSON: ${event.artifact_ref}`) }
      if (audit.computed_pass === true) finalAuditPassed = true
      const calls = [
        ...(isRecord(audit.provider_call) ? [audit.provider_call] : []),
        ...(Array.isArray(audit.provider_calls) ? audit.provider_calls : []),
        ...(Array.isArray(audit.calls) ? audit.calls : [])
      ]
      for (let index = 0; index < calls.length; index += 1) {
        normalized.push(normalizeProviderCall(calls[index], `${event.artifact_ref}#${index}`))
      }
    }
    requireThat(normalized.length > 0, 'PROVIDER_CALL_MISSING', 'no ProviderCall evidence was found')
    requireThat(finalAuditPassed, 'PROVIDER_AUDIT_INVALID', 'no committed ProviderAudit has computed_pass=true')
    requireThat(normalized.some((call) => call.role === 'BUILDER'), 'PROVIDER_ROLE_MISSING', 'no BUILDER ProviderCall was found')
    requireThat(normalized.some((call) => call.role === 'VERIFY'), 'PROVIDER_ROLE_MISSING', 'no VERIFY ProviderCall was found')
    const byId = new Map()
    for (const call of normalized.filter((item) => item.callId !== null)) {
      const prior = byId.get(call.callId)
      if (prior !== undefined) {
        requireThat(prior.role === call.role && prior.sessionId === call.sessionId, 'PROVIDER_CALL_CONFLICT', `ProviderCall ${call.callId} has conflicting records`)
      } else {
        byId.set(call.callId, call)
      }
    }
    return { provider_call_records: normalized.length, unique_call_ids: byId.size, provider_files: providerFiles.length, model: 'step-explore', fallback_count: 0 }
  })

  await runCheck('gate_15_of_15', async () => {
    requireThat(state.completion !== undefined && state.terminal !== undefined, 'DEPENDENCY_FAILED', 'completion or TerminalRecord was not verified')
    requireThat(state.completion.gate?.decision === 'ACCEPT', 'GATE_FAILED', 'completion gate decision is not ACCEPT')
    requireThat(state.completion.gate?.gateVersion === 'gate-v2-run', 'GATE_INVALID', 'completion gate version is not gate-v2-run')
    checkGateSet(state.completion.gate.checks, false)
    checkGateSet(state.terminal.checks, true)
    return { pass_count: GATE_NAMES.length, fail_count: 0, gate_version: 'gate-v2-run' }
  })

  await runCheck('long_run_60_minutes', async () => {
    requireThat(state.runId !== undefined, 'DEPENDENCY_FAILED', 'completion run_id was not loaded')
    const longDir = resolve(runDir, 'long-run')
    const [metadata, checkpoint, report, rawEvents, metrics, health] = await Promise.all([
      parseJson(resolve(longDir, 'metadata.json'), 'LONG_RUN_METADATA_MISSING'),
      parseJson(resolve(longDir, 'checkpoint.json'), 'LONG_RUN_CHECKPOINT_MISSING'),
      parseJson(resolve(longDir, 'report.json'), 'LONG_RUN_REPORT_MISSING'),
      parseJsonl(resolve(longDir, 'raw-events.jsonl'), 'LONG_RUN_RAW_MISSING'),
      parseJsonl(resolve(longDir, 'metrics.jsonl'), 'LONG_RUN_METRICS_MISSING'),
      parseJsonl(resolve(longDir, 'log-health.jsonl'), 'LONG_RUN_HEALTH_MISSING')
    ])
    verifySealedRecord(metadata, 'LONG_RUN_METADATA_INVALID', 'long-run metadata')
    verifySealedRecord(checkpoint, 'LONG_RUN_CHECKPOINT_INVALID', 'long-run checkpoint')
    verifySealedRecord(report, 'LONG_RUN_REPORT_INVALID', 'long-run report')
    requireThat(metadata.run_id === state.runId && checkpoint.run_id === state.runId && report.run_id === state.runId, 'LONG_RUN_IDENTITY_INVALID', 'long-run run_id differs from completion')
    requireThat(metadata.evidence_mode === 'ACTUAL' && checkpoint.evidence_mode === 'ACTUAL' && report.evidence_mode === 'ACTUAL', 'LONG_RUN_NOT_ACTUAL', 'long-run evidence is not ACTUAL')
    requireThat(metadata.requirement_hash === checkpoint.requirement_hash && metadata.requirement_hash === report.requirement_hash, 'LONG_RUN_IDENTITY_INVALID', 'long-run requirement hash changed')
    requireThat(report.status === 'COMPLETED' && checkpoint.status === 'COMPLETED' && report.computed_pass === true, 'LONG_RUN_NOT_COMPLETE', 'long-run is not completed and passing')
    requireThat(report.duration_ms >= MINIMUM_DURATION_MS && report.required_duration_ms >= MINIMUM_DURATION_MS, 'LONG_RUN_TOO_SHORT', `long-run duration ${report.duration_ms}ms is below ${MINIMUM_DURATION_MS}ms`)
    requireThat(metadata.required_duration_ms >= MINIMUM_DURATION_MS && checkpoint.required_duration_ms >= MINIMUM_DURATION_MS, 'LONG_RUN_TOO_SHORT', 'long-run frozen duration is below 60 minutes')

    const rawCommitment = verifyEventChain(rawEvents, state.runId, 'LONG_RUN_CHAIN_INVALID', 'long-run raw event log')
    requireThat(rawEvents.at(-1)?.event_type === 'TERMINATION', 'LONG_RUN_CHAIN_INVALID', 'long-run does not end with TERMINATION')
    let maximumGap = 0
    for (let index = 1; index < rawEvents.length; index += 1) {
      const gap = rawEvents[index].wall_clock_ms - rawEvents[index - 1].wall_clock_ms
      requireThat(Number.isFinite(gap) && gap >= 0, 'LONG_RUN_CHAIN_INVALID', `long-run wall clock is invalid at event ${index}`)
      maximumGap = Math.max(maximumGap, gap)
    }
    requireThat(maximumGap <= MAXIMUM_HEARTBEAT_GAP_MS && maximumGap <= metadata.maximum_gap_ms, 'LONG_RUN_HEARTBEAT_GAP', `long-run maximum gap ${maximumGap}ms exceeds threshold`)
    requireThat(report.maximum_observed_gap_ms === maximumGap, 'LONG_RUN_REPORT_INVALID', 'long-run maximum gap does not recompute')
    requireThat(report.event_count === rawEvents.length && report.event_log_head_hash === rawCommitment.headHash, 'LONG_RUN_REPORT_INVALID', 'long-run report event commitment differs from raw log')
    requireThat(checkpoint.event_count === rawEvents.length && checkpoint.event_log_head_hash === rawCommitment.headHash && checkpoint.last_sequence === rawEvents.at(-1).seq, 'LONG_RUN_CHECKPOINT_INVALID', 'long-run checkpoint differs from raw log')
    requireThat(report.duration_ms === rawEvents.at(-1).wall_clock_ms - metadata.started_wall_clock_ms, 'LONG_RUN_REPORT_INVALID', 'long-run duration does not recompute')

    for (let index = 0; index < metrics.length; index += 1) {
      const metric = metrics[index]
      requireThat(metric.seq === index, 'LONG_RUN_METRICS_INVALID', `metric ${index} has a non-monotonic seq`)
      const event = rawEvents[metric.event_seq]
      requireThat(event !== undefined && event.event_hash === metric.event_hash && event.event_type === metric.kind, 'LONG_RUN_METRICS_INVALID', `metric ${index} is not bound to its raw event`)
      requireThat(metric.wall_clock_ms === event.wall_clock_ms && metric.created_at === event.created_at, 'LONG_RUN_METRICS_INVALID', `metric ${index} time differs from raw event`)
      requireThat(isRecord(metric.values) && Object.values(metric.values).every(Number.isFinite), 'LONG_RUN_METRICS_INVALID', `metric ${index} has invalid values`)
    }
    requireThat(report.metric_count === metrics.length, 'LONG_RUN_REPORT_INVALID', 'long-run report metric count differs from metrics.jsonl')

    // The observer can sample once during process bootstrap before the runner
    // has created checkpoint.json. Preserve that honest observation, but only
    // allow the exact first-sample ENOENT shape; every later sample must be
    // bound to this run and healthy.
    const bootstrapSample = health[0]
    const isExpectedBootstrap = health.length > 1
      && bootstrapSample?.healthy === false
      && bootstrapSample?.run_id === undefined
      && bootstrapSample?.error_name === 'Error'
      && typeof bootstrapSample?.error_message === 'string'
      && bootstrapSample.error_message.includes('ENOENT')
      && bootstrapSample.error_message.includes('checkpoint.json')
    const observedHealth = isExpectedBootstrap ? health.slice(1) : health
    requireThat(observedHealth.length > 0 && observedHealth.every((item) => item.run_id === state.runId && item.healthy === true && item.raw_torn_tail === false && item.metric_torn_tail === false), 'LONG_RUN_HEALTH_INVALID', 'long-run log-health contains an unhealthy sample')
    const finalHealth = health.at(-1)
    requireThat(finalHealth.report_exists === true && finalHealth.checkpoint_status === 'COMPLETED', 'LONG_RUN_HEALTH_INVALID', 'final log-health sample does not observe completed report')
    requireThat(finalHealth.checkpoint_event_count === rawEvents.length && finalHealth.raw_event_lines === rawEvents.length && finalHealth.metric_lines === metrics.length, 'LONG_RUN_HEALTH_INVALID', 'final log-health counts differ from durable logs')
    return { duration_ms: report.duration_ms, required_duration_ms: report.required_duration_ms, event_count: rawEvents.length, metric_count: metrics.length, maximum_observed_gap_ms: maximumGap, healthy_samples: observedHealth.length, bootstrap_samples: isExpectedBootstrap ? 1 : 0, recovery_count: report.recovery_count }
  })

  return {
    schema_version: 'forgeproof.live-run-audit.v1',
    run_dir: runDir,
    run_id: state.runId ?? null,
    pass: errors.length === 0,
    checks,
    errors,
    summary: {
      passed_checks: checks.filter((check) => check.pass).length,
      failed_checks: checks.filter((check) => !check.pass).length,
      gate_pass_count: checks.find((check) => check.name === 'gate_15_of_15' && check.pass)?.details?.pass_count ?? 0,
      duration_ms: checks.find((check) => check.name === 'long_run_60_minutes' && check.pass)?.details?.duration_ms ?? null
    }
  }
}

function parseArguments(argv) {
  if (argv.length !== 2 || argv[0] !== '--run-dir' || argv[1].length === 0) {
    fail('ARGUMENT_INVALID', 'usage: node scripts/audit-live-run.mjs --run-dir RUN_DIR')
  }
  return argv[1]
}

async function main() {
  try {
    const result = await auditLiveRun(parseArguments(process.argv.slice(2)))
    process.stdout.write(`${JSON.stringify(result)}\n`)
    if (!result.pass) process.exitCode = 1
  } catch (error) {
    const failure = error instanceof AuditFailure
      ? error
      : new AuditFailure('AUDIT_INTERNAL_ERROR', error instanceof Error ? error.message : String(error))
    process.stdout.write(`${JSON.stringify({ schema_version: 'forgeproof.live-run-audit.v1', run_dir: null, run_id: null, pass: false, checks: [], errors: [{ check: 'arguments', code: failure.code, message: failure.message, evidence: failure.evidence }], summary: { passed_checks: 0, failed_checks: 1, gate_pass_count: 0, duration_ms: null } })}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main()
}
