import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { LiveRunRuntime, STATES } from './live-run-runtime.mjs'

const HOST = process.env.FORGEPROOF_API_HOST ?? '127.0.0.1'
const PORT = Number(process.env.FORGEPROOF_API_PORT ?? 8787)
let server
let runtime
let unsubscribeLogs
const logSubscribers = new Set()

function cors(response) {
  response.setHeader('Access-Control-Allow-Origin', '*')
  response.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  response.setHeader('Access-Control-Allow-Headers', 'content-type,last-event-id')
}

function sendJson(response, code, payload) {
  cors(response)
  response.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(payload))
}

function sendError(response, code, error, detail) {
  sendJson(response, code, { error, ...(detail ? { detail } : {}) })
}

function sendHtml(response, payload) {
  cors(response)
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-disposition': `inline; filename="${payload.ref.split('/').at(-1) ?? 'forgeproof-output.html'}"`,
    'x-content-sha256': payload.sha256,
    'cache-control': 'no-store'
  })
  response.end(payload.bytes)
}

function startSse(response) {
  cors(response)
  response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' })
  response.write(': connected\n\n')
}

function runIsSettled(detail) {
  return ['ACCEPTED', 'ESCALATED', 'FAILED'].includes(detail.execution?.delivery_status)
}

async function parseBody(request) {
  let raw = ''
  for await (const chunk of request) {
    raw += chunk
    if (raw.length > 32_000) throw new Error('request body too large')
  }
  return raw ? JSON.parse(raw) : {}
}

function match(pathname, pattern) {
  const actual = pathname.split('/').filter(Boolean)
  const expected = pattern.split('/').filter(Boolean)
  if (actual.length !== expected.length) return null
  const params = {}
  for (let index = 0; index < expected.length; index += 1) {
    if (expected[index].startsWith(':')) params[expected[index].slice(1)] = decodeURIComponent(actual[index])
    else if (expected[index] !== actual[index]) return null
  }
  return params
}

function eventLog(event) {
  return { id: `${event.run_id}-${event.seq}`, ts: event.created_at, level: event.state === 'ESCALATE' ? 'ERROR' : event.state === 'VERIFY' ? 'INFO' : 'DEBUG', source: event.actor, message: `${event.state} ${event.event_type}${event.artifact_type ? ` ${event.artifact_type}` : ''}`, run_id: event.run_id, fields: { seq: event.seq, ref: event.artifact_ref } }
}

function emitLog(event) {
  const entry = eventLog(event)
  for (const response of logSubscribers) response.write(`data: ${JSON.stringify(entry)}\n\n`)
}

function stateMachine() {
  return {
    states: STATES,
    transitions: {
      PREFLIGHT: ['INGEST', 'ESCALATE'], INGEST: ['DECOMPOSE', 'ESCALATE'], DECOMPOSE: ['BUILD', 'ESCALATE'], BUILD: ['RENDER', 'ESCALATE'],
      RENDER: ['VERIFY', 'ESCALATE'], VERIFY: ['TRIAGE', 'CHECKPOINT', 'ESCALATE'], TRIAGE: ['REPAIR', 'CHECKPOINT'], REPAIR: ['REGRESSION', 'CHECKPOINT'],
      REGRESSION: ['CHECKPOINT'], CHECKPOINT: ['RENDER', 'ACCEPT', 'ESCALATE'], ACCEPT: [], ESCALATE: []
    },
    terminal: ['ACCEPT', 'ESCALATE'],
    reality: Object.fromEntries(STATES.map((state) => [state, 'real'])),
    wired_path: ['PREFLIGHT', 'INGEST', 'DECOMPOSE', 'BUILD', 'RENDER', 'VERIFY', 'TRIAGE', 'REPAIR', 'REGRESSION', 'CHECKPOINT', 'ACCEPT']
  }
}

async function canary() {
  const callPath = resolve(runtime.paths.providerCanaryDir ?? '', 'provider-call.json')
  let call = null
  try { call = JSON.parse(await readFile(callPath, 'utf8')) } catch {}
  const configured = Boolean(process.env.STEPFUN_API_KEY)
  const verified = call?.request_model === 'step-explore' && call?.response_model === 'step-explore' && call?.http_status === 200
  return {
    image: { seed: call?.call_id ?? 'not-run', status: verified ? 'GO' : 'NO-GO', request_model: 'step-explore', request_hash: call?.request_hash ?? null, response_model: call?.response_model, observation: verified ? 'Recorded provider canary returned step-explore with HTTP 200.' : 'Provider canary evidence is unavailable.', evidence: verified ? [{ ref: callPath, sha256: null, kind: 'AUDIT' }] : [], created_at: call?.ended_at ?? new Date().toISOString() },
    preflight: { scope: 'LIVE_PROVIDER_AND_RUNNER', status: configured && verified ? 'GO' : 'NO-GO', endpoint: 'https://api.stepfun.com/v1/messages', model: 'step-explore', session_check: { builder_session_id: 'allocated-per-run', verify_session_id: 'allocated-per-run', differ: true }, notes: [configured ? 'Provider credential is configured server-side.' : 'Provider credential is absent.', verified ? 'Canary response model is verified.' : 'Canary evidence is not verified.'], created_at: new Date().toISOString() }
  }
}

async function handle(request, response, apiUrl) {
  const url = new URL(request.url ?? '/', apiUrl)
  const method = request.method ?? 'GET'
  if (method === 'OPTIONS') { cors(response); response.writeHead(204); return response.end() }
  try {
    if (method === 'GET' && url.pathname === '/') return sendJson(response, 200, { ok: true, service: 'forgeproof-live-facade', mode: 'LIVE', data_dir: runtime.dataDir, active_runs: runtime.executions.size, workload: 'music-visualization', routes: { real: ['state-machine', 'status', 'logs', 'logs-stream', 'canary', 'runs', 'events-stream', 'artifacts', 'gate', 'output'], mock: [] } })
    if (method === 'GET' && url.pathname === '/state-machine') return sendJson(response, 200, stateMachine())
    if (method === 'GET' && url.pathname === '/status') return sendJson(response, 200, await runtime.status(apiUrl))
    if (method === 'GET' && url.pathname === '/canary') return sendJson(response, 200, await canary())
    if (method === 'GET' && url.pathname === '/runs') return sendJson(response, 200, await runtime.list())
    if (method === 'POST' && url.pathname === '/runs') {
      const input = await parseBody(request)
      if (typeof input.title !== 'string' || input.title.trim().length < 2 || input.title.trim().length > 120) return sendError(response, 400, 'INPUT_INVALID', 'title must contain 2-120 characters')
      if (typeof input.brief !== 'string' || input.brief.trim().length < 8 || input.brief.trim().length > 12_000) return sendError(response, 400, 'INPUT_INVALID', 'brief must contain 8-12000 characters')
      const runId = await runtime.create(input)
      return sendJson(response, 202, { run_id: runId })
    }
    if (method === 'GET' && url.pathname === '/logs') {
      const levels = new Set((url.searchParams.get('level') ?? '').split(',').filter(Boolean))
      const sources = new Set((url.searchParams.get('source') ?? '').split(',').filter(Boolean))
      const query = (url.searchParams.get('q') ?? '').toLowerCase()
      const logs = (await runtime.logs()).filter((entry) => (!levels.size || levels.has(entry.level)) && (!sources.size || sources.has(entry.source)) && (!query || JSON.stringify(entry).toLowerCase().includes(query)))
      return sendJson(response, 200, logs)
    }
    if (method === 'GET' && url.pathname === '/logs/stream') {
      startSse(response); logSubscribers.add(response)
      const heartbeat = setInterval(() => response.write(': heartbeat\n\n'), 15_000)
      request.on('close', () => { clearInterval(heartbeat); logSubscribers.delete(response) })
      return
    }
    const eventsMatch = match(url.pathname, '/runs/:id/events')
    if (method === 'GET' && eventsMatch) { const detail = await runtime.get(eventsMatch.id); return detail ? sendJson(response, 200, detail.events) : sendError(response, 404, 'RUN_NOT_FOUND') }
    const resumeMatch = match(url.pathname, '/runs/:id/resume')
    if (method === 'POST' && resumeMatch) {
      const resumed = await runtime.resume(resumeMatch.id)
      return resumed ? sendJson(response, 202, { run_id: resumeMatch.id, resumed: true }) : sendError(response, 404, 'RUN_NOT_FOUND')
    }
    const streamMatch = match(url.pathname, '/runs/:id/stream')
    if (method === 'GET' && streamMatch) {
      const detail = await runtime.get(streamMatch.id)
      if (!detail) return sendError(response, 404, 'RUN_NOT_FOUND')
      startSse(response)
      const lastId = Number(request.headers['last-event-id'] ?? url.searchParams.get('lastEventId') ?? -1)
      let unsubscribe = () => {}
      let heartbeat
      const send = (event) => {
        if (event.seq > lastId) response.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`)
      }
      for (const event of detail.events) send(event)
      if (runIsSettled(detail) || response.writableEnded) return response.end()
      unsubscribe = runtime.subscribe(streamMatch.id, send)
      heartbeat = setInterval(async () => {
        const latest = await runtime.get(streamMatch.id)
        if (!latest || runIsSettled(latest)) return response.end()
        response.write(': heartbeat\n\n')
      }, 1_000)
      request.on('close', () => { clearInterval(heartbeat); unsubscribe() })
      return
    }
    const gateMatch = match(url.pathname, '/runs/:id/gate')
    if (method === 'GET' && gateMatch) { const gate = await runtime.gate(gateMatch.id); return gate ? sendJson(response, 200, gate) : sendError(response, 404, 'RUN_NOT_FOUND') }
    const outputMatch = match(url.pathname, '/runs/:id/output')
    if (method === 'GET' && outputMatch) { const output = await runtime.output(outputMatch.id); return output ? sendHtml(response, output) : sendError(response, 404, 'OUTPUT_NOT_FOUND') }
    const artifactMatch = match(url.pathname, '/runs/:id/artifacts/:ref')
    if (method === 'GET' && artifactMatch) { const artifact = await runtime.artifact(artifactMatch.id, artifactMatch.ref); return artifact ? sendJson(response, 200, artifact) : sendError(response, 404, 'ARTIFACT_NOT_FOUND') }
    const runMatch = match(url.pathname, '/runs/:id')
    if (method === 'GET' && runMatch) { const detail = await runtime.get(runMatch.id); return detail ? sendJson(response, 200, detail) : sendError(response, 404, 'RUN_NOT_FOUND') }
    return sendError(response, 404, 'NOT_FOUND')
  } catch (error) {
    return sendError(response, 500, 'INTERNAL_ERROR', error instanceof Error ? error.message : String(error))
  }
}

export async function startServer({ port = PORT, host = HOST, runtimeOptions = {} } = {}) {
  runtime = new LiveRunRuntime(runtimeOptions)
  await runtime.init()
  unsubscribeLogs = runtime.subscribeAll(emitLog)
  server = createServer((request, response) => { void handle(request, response, `http://${host}:${server.address()?.port ?? port}`) })
  await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(port, host, resolveListen) })
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  process.stdout.write(`ForgeProof live facade listening on http://${host}:${actualPort}\n`)
  return { server, runtime, host, port: actualPort }
}

export async function stopServer({ terminateChildren = false } = {}) {
  unsubscribeLogs?.()
  for (const response of logSubscribers) response.end()
  logSubscribers.clear()
  await runtime?.close({ terminateChildren })
  if (server) await new Promise((resolveClose) => server.close(() => resolveClose()))
  server = undefined
  runtime = undefined
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await startServer()
  const shutdown = async () => { await stopServer(); process.exit(0) }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}
