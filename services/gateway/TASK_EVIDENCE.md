# Phase A Gateway Task Evidence

- Base SHA: `ffe6798a44874a6c155e60d80e5c8fb1f38f0017`
- Branch: `codex/phase-a-gateway`
- Provider: OpenAI Codex
- Reported model: `gpt-5.6-sol` (repository-configured model; runtime API metadata was not independently exposed to the task process)
- Started: `2026-07-25T14:49:07+08:00`
- Completed: `2026-07-25T15:03:00+08:00`

## Files Read

- `AGENTS.md`
- `README.md`
- `SOURCE_LOCK.json`
- `package.json`
- `.env.example`
- `docs/00-scope-and-assumptions.md` through `docs/11-sources-and-source-lock.md`
- In the Phase A core worktree: `packages/contracts/src/{index,input,types}.ts`
- In the Phase A core worktree: `packages/evo-adapter/src/{index,evo-run-source,fixture-run-source,live-evo-run-source}.ts`
- In the Phase A core worktree: `services/proof-api/src/{index,proof,validator}.ts`

## Files Changed

- `services/gateway/README.md`
- `services/gateway/TASK_EVIDENCE.md`
- `services/gateway/src/errors.ts`
- `services/gateway/src/gateway.ts`
- `services/gateway/src/index.ts`
- `services/gateway/src/static-files.ts`
- `services/gateway/src/types.ts`
- `services/gateway/src/validation.ts`
- `tests/gateway.test.ts`

## Commands And Results

- `node --check services/gateway/src/*.ts`: passed for every Gateway source file.
- `node --test tests/gateway.test.ts`: passed, 10 tests, 0 failures.
- `npm test` in the isolated worktree: could not start because that worktree has no `node_modules/ajv`; no install was run because package and lockfile edits are outside write scope.
- `npm test` in the main checkout with its existing dependencies: passed all schema, semantic, and Markdown link checks. This validates unchanged repository specifications, not the Gateway tests.
- `npx --no-install tsc --version`: unavailable because TypeScript is not installed in the repository.
- `git diff --check`: passed.

## Evidence And Output Hash

- Gateway test evidence: `node --test tests/gateway.test.ts` console result recorded above.
- Spec evidence: `node scripts/validate-spec.mjs` reported three schemas, semantic checks, and Markdown links as OK.
- Implementation manifest hash: `4503aa9a36050a94be0256393fe61b3f7c4b8459`.
- Hash definition: Git blob-hash lines for the seven Gateway implementation/readme files plus `tests/gateway.test.ts`, in lexical path order, hashed with `git hash-object --stdin`. The task evidence file is intentionally excluded to avoid a self-referential hash.

## Risks

- The core adapter and proof API were still uncommitted in a separate worktree. The Gateway uses structural injected contracts; the Integration Owner must wire the final exports after merging both branches.
- No repository TypeScript compiler is installed. Node 24 syntax checks and native TypeScript test execution passed, but a future shared strict `tsconfig` may require type-only adjustments.
- Live SSE lifetime, BPP outbox durability, and real admin-token validation remain properties of injected services and require integration tests after those implementations merge.
- Fixture projection is allowed for Phase A integration, but the Gateway forcibly reports it as unpublished and rejects Fixture finalize.
