# Playwright E2E task evidence

- Base SHA: `266c47a14b44a372a9e10eaf8fc83a8eb63f1116`
- Branch: `codex/phase-a-playwright-e2e`
- Provider: Codex
- Reported model: `gpt-5.6-sol`
- Started at: `2026-07-25T07:43:01.8274300Z`
- Recorded at: `2026-07-25T08:09:19.5705250Z`
- Output SHA-256: `bf5daaa8633fa4012954998ca62a6fe05fcd917ab2ffc13aa7c9105d08c249fc`

## Files read

- `AGENTS.md`
- `README.md`
- `SOURCE_LOCK.json`
- `docs/00-scope-and-assumptions.md`
- `docs/07-five-hour-runbook.md`
- `docs/08-testing-and-acceptance.md`
- `package.json`, `tsconfig.json`, `.gitignore`
- `apps/forgeproof-shell/public/index.html`, `app.js`, `styles.css`
- `packages/evo-adapter/src/fixture-run-source.ts`, `evo-run-source.ts`
- `services/gateway/src/gateway.ts`, `static-files.ts`, `types.ts`, `README.md`
- `services/proof-api/src/index.ts`, `proof.ts`
- `tests/core.test.ts`, `tests/gateway.test.ts`

## Files changed

- `package.json`
- `playwright.config.ts`
- `scripts/e2e/README.md`, `fixture-server.ts`, `run-server.mjs`
- `tests/e2e/forgeproof-journey.spec.ts`, `layout.ts`, `TASK_EVIDENCE.md`
- `tests/e2e/evidence/README.md`
- `tests/e2e/evidence/non-competition/{desktop-chromium,mobile-chromium}/*.png` (12 files)

## Commands and results

- `npm run test:e2e`: 2/2 passed in an isolated checkout with `core.eol=lf`; desktop and mobile each covered Home create, server `runId`, Run, Result, public projection, and three Demo resets.
- `npm test`: 54/54 passed in the same LF checkout.
- `npm run typecheck`: passed in the Writer worktree and LF verification checkout.
- `node scripts/secret-scan.mjs`: passed; 93 text files scanned and 12 evidence PNGs skipped as binary.
- `node --check apps/forgeproof-shell/public/app.js`: passed.
- Visual review: desktop and mobile Home, Result, public, and Demo screenshots checked; no blank page, clipping, incoherent overlap, or wrong-route state observed.
- Windows Writer worktree baseline: `npm test` passed 53/54 and E2E reached Result before failing closed with `MANIFEST_INVALID`; the only cause was CRLF checkout drift in committed fixture artifacts.

## Evidence

All screenshots under `tests/e2e/evidence/non-competition/` are UI regression facts for the Phase A `OFFLINE_FIXTURE` composition. They are not live-run or competition evidence.

## Risks

- Base `.gitattributes` does not force LF for hash-bound fixture artifacts. The Integration Owner must include the runtime Writer's `eol=lf` fix before running this suite in a Windows checkout.
- `package-lock.json` is owned by the Integration Owner and was not changed. It must be refreshed when this `package.json` change is integrated.
- The base public Shell view is session-backed. The separate public-Gateway change must be integrated and this journey rerun against its slug endpoint.
- The root runtime was not present at the base SHA. `scripts/e2e/run-server.mjs` uses the real Phase A composition fallback and can launch the integrated runtime through `FORGEPROOF_E2E_SERVER_COMMAND`.
