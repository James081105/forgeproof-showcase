# E2E server runner

`node scripts/e2e/run-server.mjs` starts the Phase A composition server by default. It wires the
committed `OFFLINE_FIXTURE` source, proof compiler, Gateway, reset dependency, and static Shell;
it does not represent a live EvoForge run or competition evidence.

When the root runtime is integrated, set `FORGEPROOF_E2E_SERVER_COMMAND` to its start command.
The Playwright configuration waits for `FORGEPROOF_E2E_BASE_URL` before running. To point tests
at an already running server, set `FORGEPROOF_E2E_SKIP_WEBSERVER=1` and the same base URL.
