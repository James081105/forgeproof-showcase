# Recorded BPP production commands

ForgeProof does not commit a Recorded Actual Run bundle. Until a real bundle and a locked
EvoForge `completionRevision` exist, the production preflight is expected to fail closed.
Tests create bundles marked `TEST_FIXTURE`; those prove integration behavior only.

## Required configuration

- `FORGEPROOF_RECORDED_BUNDLE_ROOT`: read-only bundle directory.
- `FORGEPROOF_RECORDED_BUNDLE_SHA256`: SHA-256 of `recorded-actual-run-bundle.v1.json`.
- `FORGEPROOF_PROJECTION_TARGET_BASE_URL`: public ForgeProof metric endpoint used by BPP.
- `BPP_TARGET_PROFILE_KEY`: BPP `http_json_metric_v1` target profile.
- `BPP_URL` and `BPP_TEAM_TOKEN`: server-side BPP API configuration.
- `BPP_DIR`: clean BPP checkout pinned to `8e83fa9dda72b5a509b39457155eac45da4cebcb`.
- `FORGEPROOF_SOURCE_LOCK`: optional Source Lock path; defaults to `SOURCE_LOCK.json`.

`SOURCE_LOCK.json` must contain a real EvoForge `completionRevision`. Production rejects
`FORGEPROOF_RECORDED_ALLOW_TEST_FIXTURE=1`.

## Commands

```powershell
npm run forgeproof:recorded:verify
npm run forgeproof:recorded
```

The verify command checks the bundle, Manifest and artifact commitments, Source Lock, exact
BPP checkout, BPP credentials, BPP API reachability, projection target and persisted runtime
state without opening a listener. The serve command performs the same preflight and then emits
the single ForgeProof URL. Finalization publishes the immutable BPP Snapshot; both the owner
result route and public slug route render through the unified ForgeProof result page.

The integration test `tests/recorded-bpp-result-e2e.test.ts` uses a `TEST_FIXTURE` bundle and a
frozen-API mock. It covers initial projection, exact replay, a one-shot 5xx, journal/outbox
recovery after restart, one Snapshot, the owner result API and the public Snapshot API.
