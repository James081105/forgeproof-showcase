# E2E server runner

`node scripts/e2e/run-server.mjs` starts the production `createForgeProofRuntime` composition
root. It uses the committed `OFFLINE_FIXTURE`, a temporary state directory, and a loopback port.
It does not represent a live EvoForge run or competition evidence.

Run `npm run test:e2e` for the standard desktop and mobile suite. The CI wrapper passes one
`FORGEPROOF_E2E_BASE_URL` to the root Playwright config and Runtime server. To target an existing
loopback server, set `FORGEPROOF_E2E_SKIP_WEBSERVER=1` together with
`FORGEPROOF_E2E_BASE_URL=http://127.0.0.1:PORT`.

The suite captures nonblank screenshots for each journey step. Tracked non-competition UI
references are updated only when `FORGEPROOF_E2E_UPDATE_EVIDENCE=1` is set.
