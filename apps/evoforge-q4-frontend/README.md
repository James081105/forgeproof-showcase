# EvoForge Q4 · Frontend

A Vue 3 + SCSS observability & control dashboard for the **EvoForge Q4**
controller — the AdventureX 2026 StepFun Q4 unattended self-evolving
front-end factory (讲解视频复刻). It visualizes the deterministic 12-state
controller, its append-only hash-chained event log, sealed artifacts, the
gate-v2 terminal record, and the provider canary/preflight.

- **Stack:** Vue 3 · Vite · TypeScript · Pinia · vue-router · **SCSS only (no Tailwind)**
- **Style:** dark terminal · restrained neon · 8-bit cross + dot-matrix decor · moderate animation
- **Backend:** the EvoForge Q4 repo is a **headless CLI controller** (not an
  HTTP server). This frontend ships with a faithful mock so it runs with zero
  backend; a thin adapter (`server/`) calls the **real** backend code for the
  key-free deterministic paths - flip one env var to use it.

## Run

```bash
pnpm install
pnpm dev        # mock mode, zero backend
pnpm build      # vue-tsc type-check + vite build
pnpm preview    # serve the production build
```

## The one file you change to retarget the backend

[`src/api/endpoints.ts`](src/api/endpoints.ts) is the **single unified backend
interface**. It holds, in one place:

- every TypeScript type (lifted 1:1 from the backend's `schemas/contracts.v2.json`),
- the `ENDPOINTS` registry (method + path per call),
- the `request()` fetch client + `streamRunEvents` SSE reader,
- the mock toggle.

To go live: set `VITE_API_BASE` and `VITE_USE_MOCK=false` (see
[`.env.example`](.env.example)), and adjust paths in `ENDPOINTS` if your server
differs. Everything else — stores, components, views — follows automatically.

Mock fixtures live in [`src/api/fixtures.ts`](src/api/fixtures.ts) (a complete
run with a linked event chain, 15 gate checks, and an ESCALATE terminal record);
referenced only in mock mode.

## Real backend connection (the `server/` adapter)

The backend repo has **no HTTP server**, so "connecting" means a thin
`node:http` bridge that imports the real controller and serves the
`endpoints.ts` contract. [`server/index.ts`](server/index.ts) does exactly that:

| Route | Real (key-free) | Mock fallback |
|-------|:---:|:---:|
| `GET /state-machine` | ✅ `CONTROLLER_STATES` from `state-machine.ts` | |
| `GET /canary` (preflight) | ✅ `runPreflight()` over the vendored contract | |
| `POST /runs` | ✅ `runStepChain()` - real hash-chained event log | |
| `GET /runs/:id/events` · `/stream` | ✅ the real persisted chain | |
| `GET /runs` · `/runs/:id` · `/gate` · `/artifacts` | | ✅ fixture-backed |
| `GET /canary` (image part) | | ✅ needs Chromium |

A real gate / canary-live needs the StepFun model (`STEPFUN_API_KEY`) +
Chromium; those stay mock-fallback until a keyed path is wired.

Run it (the backend repo must be a sibling, installed once):

```bash
# one-time: install the backend's deps
cd ../evoforge-q4-backend && npm install && cd -

# start the adapter
pnpm serve                       # http://localhost:8787

# then point the frontend at it (separate shell)
VITE_API_BASE=http://localhost:8787 VITE_USE_MOCK=false pnpm dev
```

`GET /` on the adapter reports which routes are real vs fallback. Override the
backend path with `EVOFORGE_BACKEND_PATH=...`; the port with `PORT=...`.


## Project structure

```
src/
  api/            endpoints.ts (★ unified interface) + fixtures.ts (mock)
  stores/         runs.ts (runs + live stream) · machine.ts (state-machine meta)
  composables/    useClipboard
  utils/          hash.ts (shortHash, shortTime, reality labels)
  components/     StateMachine · EventChain · GateGrid · ArtifactCard ·
                  HashBadge · VerbBadge · StatusDot · StatBlock · TerminalText ·
                  Panel · DotGrid · AppHeader · AppFooter · LaunchRunForm
  views/          Overview · Runs · RunDetail · Machine · Gate · Canary · About
  styles/         _tokens · _decor · _base · _components · _animations · index
```

## Routes

| Path | View |
|------|------|
| `/` | overview — hero, 12-state mini-map, four verbs, latest terminal record |
| `/runs` | run list + launch form |
| `/status` | controller status - KPIs, gate donut, run-outcome bars, verb + reality charts |
| `/log` | structured leveled log - `[ERROR]`/`[WARN]`/`[INFO]`/`[DEBUG]` badges, filters, live tail |
| `/runs/:id` | run detail — live event chain (replay), sealed artifacts, terminal record |
| `/machine` | 12-state diagram, transition table, three ACCEPT firewalls |
| `/gate` | 15 gate checks (PASS/FAIL/UNAVAILABLE), terminal record |
| `/canary` | image canary + provider preflight + honest scope |
| `/about` | four verbs, source-lock, dependency rules, fail-closed, reality |

## Design system

Tokens live in [`src/styles/_tokens.scss`](src/styles/_tokens.scss) — the four
accents map to the four verbs / status families: green (写/画 · PASS), cyan
(验 · active), pink (修 · ESCALATE/FAIL), amber (partial/UNAVAILABLE).
Decoration (dot-grid, `+` cross, bracket corners, scanlines) is in
`_decor.scss` and applied sparingly. All animations are
`prefers-reduced-motion` aware.

## Honesty

This is a **frontend**. The mock mode runs the full UX with no backend — it
does not imply the controller is real. Types faithfully mirror
`contracts.v2.json`; the few UI-derived aggregates (e.g. `RunSummary`) are
marked `[UI]` in `endpoints.ts`.
