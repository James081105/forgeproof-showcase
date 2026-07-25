# Phase A Public Gateway Task Evidence

- Base SHA: `266c47a14b44a372a9e10eaf8fc83a8eb63f1116`
- Branch: `codex/phase-a-gateway-public`
- Provider: OpenAI Codex
- Reported model: `gpt-5.6-sol` (repository-configured model; runtime API metadata was not independently exposed to the task process)
- Started: `2026-07-25T15:39:10+08:00`
- Completed: `2026-07-25T15:55:53+08:00`

## Files Read

The six direct implementation inputs were:

- `package.json`
- `services/gateway/src/gateway.ts`
- `services/gateway/src/types.ts`
- `services/gateway/src/validation.ts`
- `tests/gateway.test.ts`
- `apps/forgeproof-shell/public/app.js`

Supporting reads included `AGENTS.md`, Gateway index/static/error modules and README, the
Manifest schema and shared contracts, the Fixture run source, acceptance/API documentation,
the BPP projection journal contract, and the secret scanner.

## Files Changed

- `apps/forgeproof-shell/public/app.js`
- `services/gateway/README.md`
- `services/gateway/src/gateway.ts`
- `services/gateway/src/types.ts`
- `services/gateway/TASK_EVIDENCE_PUBLIC.md`
- `tests/gateway.test.ts`
- `tests/shell-browser.test.ts`

## Commands And Results

- `npm ci`: passed; installed the versions pinned by `package-lock.json` without changing it.
- `npm run typecheck`: passed.
- `node --check apps/forgeproof-shell/public/app.js`: passed.
- `node --import tsx --test tests/gateway.test.ts tests/shell-browser.test.ts`: passed, 17 tests, 0 failures.
- `npm test`: schema/semantic/link checks passed; unit suite passed 60 of 61 tests. The only
  failure was `the committed production fixture is byte-valid and permanently offline` in
  `tests/core.test.ts`, where the Windows worktree CRLF checkout changed fixture bytes. This is
  the independently confirmed repository baseline issue owned by the runtime Writer; this task
  did not change Fixture bytes, the validator, the Manifest, or `.gitattributes`.
- `node scripts/secret-scan.mjs`: passed, 87 text files scanned and 0 evidence binaries skipped.
- `git diff --check`: passed.

## Evidence Paths

- Gateway API coverage: `tests/gateway.test.ts`
- Browser routing/fetch coverage: `tests/shell-browser.test.ts`
- Public Gateway contract and enforcement: `services/gateway/src/types.ts` and
  `services/gateway/src/gateway.ts`
- Browser public-page integration: `apps/forgeproof-shell/public/app.js`

## Risks

- The integration owner must inject a persistent `GatewayPublicEvidenceSource` that maps an
  exact public slug to the server-owned run ID. An absent mapping fails closed with 404.
- Phase A public evidence intentionally rejects non-Fixture records. Enabling recorded or live
  public evidence requires a later truth-boundary change with its own acceptance evidence.
- The known Windows CRLF/hash baseline prevents a fully green `npm test` until the runtime-owned
  line-ending fix is integrated.

## Output Hash

- Implementation hash: `233b63a3c0dbe352793b8da4ef8f41be1b05c57c`
- Definition: Git blob-hash lines for the six implementation/test files, in lexical path order,
  hashed with `git hash-object --stdin`. This evidence record is excluded to avoid a
  self-referential hash.
