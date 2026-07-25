# AGENTS.md — backend adaptation guide for the EvoForge Q4 frontend

> Read this before touching anything backend-facing. The frontend's contract
> with the backend lives in **one file**: [`src/api/endpoints.ts`](src/api/endpoints.ts).
> That file is the source of truth — match it.

## 0. TL;DR

- The frontend speaks a small REST + SSE contract (see §2). All types + paths
  are declared in [`src/api/endpoints.ts`](src/api/endpoints.ts).
- The backend repo (`AdventureX-Ciallo/evoforge-q4`) is a **headless CLI
  controller** — it has **no HTTP server**. A thin `node:http` adapter lives at
  [`server/index.ts`](server/index.ts) (this repo) and bridges to the real
  backend at `../evoforge-q4-backend`.
- Mock mode is ON by default (`VITE_USE_MOCK=true`) — the full UX runs with no
  backend. To go live: `VITE_USE_MOCK=false` + `VITE_API_BASE=http://host:port`.
- **Already REAL** in the adapter (calls real backend code, key-free):
  `GET /state-machine`, `GET /canary` (preflight), `POST /runs` (sync stub
  chain), `GET /runs/:id/events`, `GET /runs/:id/stream`.
- **Mock fallback today** (needs the model / Chromium for real — see §4):
  `GET /status`, `GET /logs` (+`/logs/stream`), `GET /runs/:id` (rich detail),
  `GET /runs/:id/gate`, `GET /canary` (image part), the real-render path of
  `POST /runs`.

---

## 1. The contract — one file

[`src/api/endpoints.ts`](src/api/endpoints.ts) holds:

1. every TypeScript type (faithful to the backend's `schemas/contracts.v2.json`),
2. the `ENDPOINTS` registry — `{ name: { method, path } }` per call,
3. the `request()` fetch client + `streamRunEvents` / `streamLogs` SSE readers,
4. the `USE_MOCK` toggle.

**To change an endpoint's path/method/shape: edit `endpoints.ts` only.** Stores,
components, and views follow automatically. Mock fixtures live in
[`src/api/fixtures.ts`](src/api/fixtures.ts) and are referenced only in mock
mode — they are **not** a backend interface.

---

## 2. Full endpoint table

| Method | Path | Request | Response | Status | Notes |
|---|---|---|---|---|---|
| GET | `/` | — | health JSON | real | adapter self-report: which routes are real vs fallback |
| GET | `/state-machine` | — | `StateMachineMeta` | **real** | `CONTROLLER_STATES` from `state-machine.ts` |
| GET | `/status` | — | `ControllerStatus` | mock | aggregate KPIs + chart breakdowns (§4) |
| GET | `/logs` | query: `?level=&source=&q=` | `LogEntry[]` | mock | leveled, source-tagged (§4) |
| GET | `/logs/stream` | — (SSE) | `LogEntry` | mock | live tail |
| GET | `/canary` | — | `{ image, preflight }` | preflight **real**, image mock | preflight = `runPreflight()` over vendored contract |
| GET | `/runs` | — | `RunSummary[]` | mixed | persisted (real) + fixture seed |
| POST | `/runs` | `LaunchRunRequest` | `{ run_id }` | **real** (sync stub) | `runStepChain()` — real hash-chained event log |
| GET | `/runs/:id` | — | `RunDetail` | mixed | persisted (real events) / fixture (rich) |
| GET | `/runs/:id/events` | — | `EventRecord[]` | **real** | the persisted hash chain |
| GET | `/runs/:id/artifacts/:ref` | — | `SealedArtifact` | mixed | minimal (persisted) / full (fixture) |
| GET | `/runs/:id/gate` | — | `GateReport` | mock | needs model-render artifacts (§4) |
| GET | `/runs/:id/stream` | — (SSE) | `EventRecord` | **real** | replay of the persisted chain |

`level` / `source` query params on `/logs` are **comma-separated** lists, e.g.
`/logs?level=ERROR,WARN&source=GATE&q=escalate`.

---

## 3. Response shapes

All shapes are TypeScript interfaces in `src/api/endpoints.ts`. The backend
must return JSON matching these (field names are `snake_case`, matching
`contracts.v2.json`). The newly added ones:

### `ControllerStatus` (GET /status)
```ts
interface ControllerStatus {
  mode: 'MOCK' | 'LIVE'
  backend: string                  // API base URL, or 'mock fixtures'
  generated_at: string            // ISO 8601
  health: 'OPERATIONAL' | 'DEGRADED' | 'ESCALATED'
  kpi: {
    total_runs: number
    in_flight: number              // terminal=null & not clean
    escalated: number              // terminal='ESCALATE'
    clean: number                  // state='VERIFY' & terminal=null (happy path)
    events_total: number           // sum of event_count across runs
    gate_pass_rate: number         // round(real_pass / 15 * 100); always < 100
  }
  gate: { pass: number; fail: number; unavailable: number; total: 15; all_pass: false }
  outcomes: { escalated: number; in_flight: number; clean: number }
  state_reality: { real: number; partial: number; not_implemented: number; blocked: number; total: 12 }
  verbs: { verb: string; state: ControllerState; count: number; tone: 'green'|'cyan'|'pink'|'amber' }[]
}
```
`verbs` counts commits per verb across runs: `它写/它画` = BUILD+RENDER,
`它验` = VERIFY, `它修` = TRIAGE+REPAIR+REGRESSION+CHECKPOINT, `gate` = ESCALATE.

### `LogEntry` (GET /logs, /logs/stream)
```ts
type LogLevel  = 'ERROR' | 'WARN' | 'INFO' | 'DEBUG'
type LogSource = 'CONTROLLER' | 'GATE' | 'CANARY' | 'PREFLIGHT' | 'MODEL' | 'ADAPTER' | 'SYSTEM'

interface LogEntry {
  id: string
  ts: string                       // ISO 8601
  level: LogLevel
  source: LogSource
  message: string
  run_id?: string
  fields?: Record<string, string | number | boolean>   // structured k=v, rendered inline
}
```
**The frontend does NOT render plain text.** It parses `level` into a colored
badge (`[ERROR]` pink / `[WARN]` amber / `[INFO]` cyan / `[DEBUG]` grey) with a
left-border accent per level, plus a `source` chip and the structured `fields`.
Send leveled, source-tagged entries — not raw lines.

### Other shapes (already implemented, listed for completeness)
`RunSummary`, `RunDetail`, `EventRecord`, `SealedArtifact`, `GateReport`,
`GateCheckSet`, `TerminalRecord`, `ImageCanaryReport`, `PreflightReport`,
`StateMachineMeta`, `LaunchRunRequest` — see `src/api/endpoints.ts`. All match
`schemas/contracts.v2.json` field-for-field; the few UI-derived aggregates are
marked `[UI]` in that file.

---

## 4. What to implement to go fully real

The adapter (`server/index.ts`) already calls real backend code for the
key-free deterministic paths. To make the rest real, implement these in the
adapter (or a backend HTTP layer). Each maps 1:1 to a backend function.

### `GET /status` (currently mock)
Aggregate from real run data on disk + in-memory:
- walk persisted runs; count terminal/state for `kpi` + `outcomes`.
- `gate` breakdown: recompute the 15 checks once (reuse `runGate`) or cache the
  latest gate result; `total=15`, `all_pass=false` always.
- `state_reality`: count `state-machine.ts` reality (real/partial/not/blocked).
- `verbs`: tally `EventRecord.state` across runs into the four verbs.
- `mode='LIVE'`, `backend=<API base>`, `generated_at=now`, `health` from the
  breakdown (e.g. `DEGRADED` while ≥1 check is UNAVAILABLE).

### `GET /logs` (currently mock)
Derive `LogEntry[]` from real activity:
- each `EventRecord` commit → `INFO` (source `CONTROLLER`), message naming the
  state + artifact_ref; put `ref`/`round` in `fields`.
- a sealed ESCALATE `TerminalRecord` → `ERROR` (source `GATE`), `stop_reason`
  + `open_defects` in `fields`.
- checkpoint verdict ESCALATE → `WARN`; verification defects → `WARN`.
- preflight result → `DEBUG`/`WARN` (source `PREFLIGHT`).
- canary → `INFO` (source `CANARY`).
- boot / mode → `INFO`/`DEBUG` (source `SYSTEM`).
Apply `?level=&source=&q=` server-side (comma-split level/source; `q` is a
substring match over message/source/run_id/fields).

### `GET /logs/stream` (currently mock SSE replay)
Open an SSE channel; emit new `LogEntry` as `data: <json>\n\n` as they occur.
Close on client disconnect. Reuse the controller's event emitter if the backend
grows one; otherwise tail the persisted event log.

### `GET /runs/:id/gate` (currently mock)
A real gate needs the **model-render** artifacts (real checkpoint + repair
attempts + provider audit). Wire `runStepChainWithRender` (inject the StepFun
client — see §5) → produces real artifacts → `runGate(GateInput)` → `GateResult`
→ map to `GateReport`. Requires `STEPFUN_API_KEY`. Without the key, the current
mock fallback is correct and should stay.

### `GET /canary` image part (currently mock)
Real image canary needs **Chromium** (`renderImageCanary` uses `playwright`).
Install Chromium, call `createImageCanarySpec(seed)` + `renderImageCanary(...)`,
map to `ImageCanaryReport`. `canary-live` additionally needs `STEPFUN_API_KEY`.

### `POST /runs` real-render path (currently sync stub)
The current `runStepChain` (sync) is key-free but a **stub** (no model call,
no real terminal). For a real render: `runStepChainWithRender` with an injected
provider that calls StepFun (single-model lock, SSE, attested model). Produces a
real `RenderArtifact` + `ProviderAudit` + a sealed ESCALATE `TerminalRecord`.
Requires `STEPFUN_API_KEY` + Chromium.

---

## 5. Hard rules (inherited from the backend repo — do not violate)

These come from the backend's `AGENTS.md` / `CLAUDE.md` / `contracts.v2.json`.
Any HTTP layer must honor them.

- **Single-model lock.** Only `POST https://api.stepfun.com/v1/messages` with
  `model=step-explore`. No router, alternate model, fallback, alias, or silent
  compatibility shim. A response with a missing/different model is a
  `PROVIDER_VIOLATION` — never retry with another model.
- **SSE attestation.** Read the model from `message_start.message.model`.
- **No secrets in responses/logs/artifacts.** `STEPFUN_API_KEY` lives only in
  the process env. Never echo it, log it, or put it in any JSON the frontend
  receives. Sanitize provider requests before exposing (the backend already does).
- **No `thinking` / `output_config.effort` / `cache_control`** in artifacts.
- **Fail-closed, never crash-open.** A missing/ambiguous proof is failure, never
  a pass. On any error, default to the failing decision (gate → ESCALATE;
  `record: null` if sealing throws). Never return a half-sealed object.
- **Append-only event chain.** `prev_event_hash` → `event_hash`; genesis is
  `'0'.repeat(64)`. `seq` is monotonic from 0.
- **ACCEPT is non-representable.** The gate seals only `ESCALATE`. Do not invent
  an `ACCEPT` path — the three firewalls (TYPE / SCHEMA / NOT-ALL-PASS) block it.
- **External runtime deps stay at 4** (`ajv`, `canonicalize`, `commander`,
  `zod`) in the backend. The adapter adds none (`node:http` only).

---

## 6. Conventions

- **JSON field names:** `snake_case` (match `contracts.v2.json`).
- **Times:** ISO 8601 with offset, e.g. `2026-07-25T09:14:02+08:00`.
- **Hashes:** 64-char lowercase hex (SHA-256) or the all-zero genesis sentinel.
- **Errors:** `{ "error": "<message>", "detail"?: "<detail>" }` with the right
  HTTP status. `401` is surfaced to the frontend as `PROVIDER_VIOLATION`.
- **CORS:** the adapter allows `*` (dev). A real server should allowlist the
  frontend origin.
- **SSE:** `Content-Type: text/event-stream`, frames `data: <json>\n\n`,
  `Cache-Control: no-cache`, `Connection: keep-alive`. Close on client disconnect.

---

## 7. How to run / develop

```bash
# frontend, mock mode (zero backend)
pnpm dev

# the adapter (real bridge) — backend repo must be a sibling, installed once
cd ../evoforge-q4-backend && npm install && cd -
pnpm serve                          # http://localhost:8787

# frontend against the real adapter (separate shell)
VITE_API_BASE=http://localhost:8787 VITE_USE_MOCK=false pnpm dev
```

`GET http://localhost:8787/` reports which routes are real vs fallback. Override
the backend path with `EVOFORGE_BACKEND_PATH=...`; the port with `PORT=...`.

When you change `src/api/endpoints.ts`, run `pnpm build` (vue-tsc type-check +
vite build) — it must stay green. The adapter is not type-checked (run via
`tsx`); exercise it with `curl` after changes.
