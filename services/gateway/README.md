# ForgeProof Gateway

Framework-free Node HTTP facade for the public ForgeProof routes. The module exports
`createGatewayHandler` and `createGatewayServer`; it does not read environment variables or
construct upstream clients.

Integration Owner wiring:

- Adapt `packages/evo-adapter/src/index.ts` to `GatewayRunSource`.
- Adapt proof compilation/storage from `services/proof-api/src/index.ts` to
  `GatewayProofSource`.
- Inject `GatewayPublicEvidenceSource` to resolve an exact public slug to its server-owned
  `runId`. The browser never supplies or recovers that `runId` from session state.
- Inject BPP journal/outbox behavior as `GatewayProjectionService`.
- Inject an authorizer for `sync`, `finalize`, and demo reset. Missing authorization fails
  closed.
- Optionally pass `staticFiles: { root, indexFile, spaFallback }` to serve a built shell.

The mutation routes accept no request body except `POST /api/forgeproof/runs`, whose JSON
object must contain exactly `requirementText` and `styleText`. Proof metrics and publication
state are only read from injected server-side dependencies. `OFFLINE_FIXTURE` proof can be
projected for Phase A integration, but finalize is blocked and every sync response remains
unpublished.

`GET /api/forgeproof/public/:slug` returns the same read-only Result projection after the
server resolves the slug. Phase A accepts only `OFFLINE_FIXTURE` Manifest/Proof pairs on this
route and always returns `passport: null`, `finalGatePassed: 0`, and `INCOMPLETE` Claims.
