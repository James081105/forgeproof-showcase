# EvoForge Q4 · Frontend

> Integration checkout: this copy is wired exclusively to the live ForgeProof
> facade in `../backend`. The fixture adapter and legacy frontend-side server
> were removed; the default API is `http://127.0.0.1:8787`.

A Vue 3 + SCSS observability & control dashboard for the **EvoForge Q4**
controller — the AdventureX 2026 StepFun Q4 unattended self-evolving
front-end factory (讲解视频复刻). It visualizes the deterministic 12-state
controller, its append-only hash-chained event log, sealed artifacts, the
gate-v2 terminal record, and the provider canary/preflight.

- **Stack:** Vue 3 · Vite · TypeScript · Pinia · vue-router · **SCSS only (no Tailwind)**
- **Style:** dark terminal · restrained neon · 8-bit cross + dot-matrix decor · moderate animation
- **Backend:** the sibling `../backend` package provides the persisted ForgeProof
  REST/SSE facade. This integration checkout is live-only and has no fixture
  fallback in its API client.

## Run

```bash
pnpm install
pnpm serve      # ForgeProof facade on http://127.0.0.1:8787
pnpm dev        # frontend on http://127.0.0.1:5173
pnpm build      # vue-tsc type-check + vite build
pnpm preview    # serve the production build
```

## The one file you change to retarget the backend

[`src/api/endpoints.ts`](src/api/endpoints.ts) is the **single unified backend
interface**. It holds, in one place:

- every TypeScript type (lifted 1:1 from the backend's `schemas/contracts.v2.json`),
- the `ENDPOINTS` registry (method + path per call),
- the `request()` fetch client + `streamRunEvents` SSE reader,
- the live API base URL.

Set `VITE_API_BASE` when the facade is not running on its default address (see
[`.env.example`](.env.example)). Everything else — stores, components, and
views — follows the `ENDPOINTS` registry automatically.

## Live backend connection

The sibling `../backend/src/server.mjs` facade serves the contract from
`endpoints.ts`, persists every run under its runtime data directory, and streams
new events and structured logs over SSE:

| Route | Behavior |
|-------|----------|
| `POST /runs` | Creates one persisted run and starts asynchronous execution |
| `GET /runs/:id` | Returns the current snapshot, artifacts, and terminal record |
| `GET /runs/:id/events` · `/stream` | Replays and tails the SHA-256-linked event chain |
| `GET /runs/:id/gate` · `/artifacts/:ref` | Returns data for that exact run |
| `GET /status` · `/logs` · `/logs/stream` | Projects persisted runtime observability |
| `GET /state-machine` · `/canary` | Returns controller metadata and provider preflight |

Run both packages:

```bash
# from integration/frontend
pnpm serve

# then point the frontend at it (separate shell)
pnpm dev
```

`GET http://127.0.0.1:8787/` reports facade health and active runs.


## Project structure

```
src/
  api/            endpoints.ts (★ unified live interface)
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

The UI only displays facts returned by the persisted facade. Provider and image
evidence that was not executed remains `NO-GO`, `FAIL`, or `UNAVAILABLE`; the
frontend does not substitute fixture values. Types faithfully mirror the
backend contract, with UI-derived aggregates marked `[UI]` in `endpoints.ts`.
