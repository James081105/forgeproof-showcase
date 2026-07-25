import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import {
  sha256Bytes,
  type RunManifest
} from "../packages/contracts/src/index.ts";
import {
  RECORDED_BUNDLE_FILE,
  RECORDED_BUNDLE_SCHEMA_VERSION,
  RecordedActualRunSource,
  RecordedActualRunSourceError,
  type RecordedActualRunBundle,
  type RecordedActualRunSourceOptions
} from "../packages/evo-adapter/src/index.ts";
import { validateManifest } from "../services/proof-api/src/index.ts";
import { createManifestFixture, rehashEvents } from "./helpers/manifest-fixture.ts";

const COMPLETION_REVISION = "c".repeat(40);
const RUN_ID = "run_recorded_test_fixture";

interface TestBundleState {
  root: string;
  runRoot: string;
  sourceLockPath: string;
  manifestPath: string;
  manifest: RunManifest;
  bundle: RecordedActualRunBundle;
  bundleSha256: string;
}

async function writeJson(path: string, value: unknown): Promise<string> {
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  await writeFile(path, bytes);
  return sha256Bytes(bytes);
}

async function persistManifest(state: TestBundleState): Promise<void> {
  state.bundle.runs[0]!.manifestSha256 = await writeJson(state.manifestPath, state.manifest);
}

async function persistBundle(state: TestBundleState, value: unknown = state.bundle): Promise<string> {
  state.bundleSha256 = await writeJson(join(state.root, RECORDED_BUNDLE_FILE), value);
  return state.bundleSha256;
}

async function writeSourceLock(path: string, completionRevision: string | null = COMPLETION_REVISION): Promise<void> {
  await writeJson(path, {
    schemaVersion: "forgeproof.source-lock.v1",
    sources: { evoforge: { completionRevision } }
  });
}

async function createTestBundle(root: string): Promise<TestBundleState> {
  const runRoot = join(root, "runs", RUN_ID);
  await mkdir(runRoot, { recursive: true });
  const manifest = await createManifestFixture(runRoot, "RECORDED_ACTUAL_RUN");
  manifest.runId = RUN_ID;
  manifest.source.evoforgeRevision = COMPLETION_REVISION;
  manifest.events = rehashEvents(manifest.events.map((event) => ({ ...event, runId: RUN_ID })));
  manifest.eventChain = {
    algorithm: "SHA-256",
    eventCount: manifest.events.length,
    headHash: manifest.events.at(-1)!.eventHash
  };
  const manifestPath = join(runRoot, "run-manifest.v1.json");
  const manifestSha256 = await writeJson(manifestPath, manifest);
  const sourceLockPath = join(root, "SOURCE_LOCK.TEST_FIXTURE.json");
  await writeSourceLock(sourceLockPath);
  const bundle: RecordedActualRunBundle = {
    schemaVersion: RECORDED_BUNDLE_SCHEMA_VERSION,
    bundleKind: "TEST_FIXTURE",
    latestRunId: RUN_ID,
    runs: [{
      runId: RUN_ID,
      runPath: `runs/${RUN_ID}`,
      manifestPath: `runs/${RUN_ID}/run-manifest.v1.json`,
      manifestSha256,
      eventCommitment: {
        algorithm: "SHA-256",
        eventCount: manifest.eventChain.eventCount,
        headHash: manifest.eventChain.headHash
      }
    }]
  };
  const state: TestBundleState = {
    root,
    runRoot,
    sourceLockPath,
    manifestPath,
    manifest,
    bundle,
    bundleSha256: ""
  };
  await persistBundle(state);
  return state;
}

function sourceOptions(
  state: TestBundleState,
  overrides: Partial<RecordedActualRunSourceOptions> = {}
): RecordedActualRunSourceOptions {
  return {
    bundleRoot: state.root,
    bundleSha256: state.bundleSha256,
    sourceLockPath: state.sourceLockPath,
    validateManifest,
    allowTestFixture: true,
    ...overrides
  };
}

async function withTestBundle(run: (state: TestBundleState) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-recorded-TEST_FIXTURE-"));
  try {
    await run(await createTestBundle(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function hasCode(code: RecordedActualRunSourceError["code"]): (error: unknown) => boolean {
  return (error) => error instanceof RecordedActualRunSourceError && error.code === code;
}

test("RecordedActualRunSource is read-only, restartable, and returns isolated TEST_FIXTURE views", async () => {
  await withTestBundle(async (state) => {
    const forbidden = new RecordedActualRunSource({
      ...sourceOptions(state),
      allowTestFixture: false
    });
    await assert.rejects(forbidden.latestRunId(), hasCode("RECORDED_TEST_FIXTURE_FORBIDDEN"));

    let validatorCalls = 0;
    let observedRoot = "";
    let observedCommitment = { expectedChainHead: "", expectedEventCount: 0 };
    const source = new RecordedActualRunSource(sourceOptions(state, {
      validateManifest: async (manifest, root, commitment) => {
        validatorCalls += 1;
        observedRoot = root;
        observedCommitment = commitment;
        return validateManifest(manifest, root, commitment);
      }
    }));

    await assert.rejects(
      source.startRun({ requirementText: "TEST_FIXTURE", styleText: "TEST_FIXTURE" }),
      hasCode("RECORDED_SOURCE_READ_ONLY")
    );
    await source.restart();
    assert.equal(await source.latestRunId(), RUN_ID);
    const first = await source.manifest(RUN_ID);
    first.input.requirementCard = "mutated caller copy";
    assert.notEqual((await source.manifest(RUN_ID)).input.requirementCard, "mutated caller copy");

    const events = [];
    for await (const event of source.events(RUN_ID)) events.push(event);
    assert.equal(events.length, state.manifest.eventChain.eventCount);
    assert.equal(events.at(-1)?.eventHash, state.manifest.eventChain.headHash);
    const run = await source.getRun(RUN_ID);
    assert.equal(run.runId, RUN_ID);
    assert.equal(run.mode, "RECORDED_ACTUAL_RUN");
    assert.equal(run.terminalStatus, "ACCEPT");
    assert.equal(observedRoot, await realpath(state.runRoot));
    assert.deepEqual(observedCommitment, {
      expectedChainHead: state.manifest.eventChain.headHash,
      expectedEventCount: state.manifest.eventChain.eventCount
    });
    assert.ok(validatorCalls >= 5);

    const afterProcessRestart = new RecordedActualRunSource(sourceOptions(state));
    await afterProcessRestart.restart();
    assert.equal((await afterProcessRestart.manifest(RUN_ID)).runId, RUN_ID);
  });
});

test("RecordedActualRunSource requires a locked completion revision matching the Manifest", async () => {
  await withTestBundle(async (state) => {
    await writeSourceLock(state.sourceLockPath, null);
    await assert.rejects(
      new RecordedActualRunSource(sourceOptions(state)).manifest(RUN_ID),
      hasCode("RECORDED_SOURCE_BLOCKED")
    );

    await writeSourceLock(state.sourceLockPath, "d".repeat(40));
    await assert.rejects(
      new RecordedActualRunSource(sourceOptions(state)).manifest(RUN_ID),
      hasCode("RECORDED_RUN_INVALID")
    );

    await writeFile(state.sourceLockPath, "null\n", "utf8");
    await assert.rejects(
      new RecordedActualRunSource(sourceOptions(state)).manifest(RUN_ID),
      hasCode("RECORDED_SOURCE_BLOCKED")
    );
  });
});

test("RecordedActualRunSource rejects mode and run identity relabeling", async (context) => {
  await context.test("mode relabel", async () => {
    await withTestBundle(async (state) => {
      state.manifest.mode = "OFFLINE_FIXTURE";
      await persistManifest(state);
      await persistBundle(state);
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).manifest(RUN_ID),
        hasCode("RECORDED_RUN_INVALID")
      );
    });
  });

  await context.test("runId relabel", async () => {
    await withTestBundle(async (state) => {
      state.manifest.runId = "run_other_test_fixture";
      await persistManifest(state);
      await persistBundle(state);
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).manifest(RUN_ID),
        hasCode("RECORDED_RUN_INVALID")
      );
    });
  });
});

test("RecordedActualRunSource checks the bundle, Manifest bytes, and external event commitment", async (context) => {
  await context.test("bundle bytes", async () => {
    await withTestBundle(async (state) => {
      await writeFile(join(state.root, RECORDED_BUNDLE_FILE), "{}\n", "utf8");
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).latestRunId(),
        hasCode("RECORDED_BUNDLE_TAMPERED")
      );
    });
  });

  await context.test("Manifest bytes", async () => {
    await withTestBundle(async (state) => {
      await writeFile(state.manifestPath, `${JSON.stringify(state.manifest)}\n`, "utf8");
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).manifest(RUN_ID),
        hasCode("RECORDED_RUN_INVALID")
      );
    });
  });

  await context.test("event count and head", async () => {
    await withTestBundle(async (state) => {
      state.bundle.runs[0]!.eventCommitment.eventCount += 1;
      state.bundle.runs[0]!.eventCommitment.headHash = "e".repeat(64);
      await persistBundle(state);
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).manifest(RUN_ID),
        (error: unknown) => error instanceof RecordedActualRunSourceError &&
          error.code === "RECORDED_RUN_INVALID" &&
          /EXTERNAL_CHAIN_HEAD_MISMATCH|EXTERNAL_EVENT_COUNT_MISMATCH/u.test(error.message)
      );
    });
  });
});

test("RecordedActualRunSource delegates artifact byte, path, and symlink validation", async (context) => {
  await context.test("artifact bytes", async () => {
    await withTestBundle(async (state) => {
      const artifact = state.manifest.rounds[0]!.artifacts[0]!;
      await writeFile(join(state.runRoot, artifact.relativePath), "tampered TEST_FIXTURE bytes\n", "utf8");
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).manifest(RUN_ID),
        (error: unknown) => error instanceof RecordedActualRunSourceError && /ARTIFACT_(HASH|SIZE)_MISMATCH/u.test(error.message)
      );
    });
  });

  await context.test("unsafe artifact path", async () => {
    await withTestBundle(async (state) => {
      state.manifest.rounds[0]!.artifacts[0]!.relativePath = "../outside-TEST_FIXTURE.js";
      await persistManifest(state);
      await persistBundle(state);
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).manifest(RUN_ID),
        (error: unknown) => error instanceof RecordedActualRunSourceError && /SCHEMA_INVALID|ARTIFACT_PATH_UNSAFE/u.test(error.message)
      );
    });
  });

  await context.test("intermediate symlink escape", async () => {
    await withTestBundle(async (state) => {
      const artifact = state.manifest.rounds[0]!.artifacts[0]!;
      const originalPath = join(state.runRoot, artifact.relativePath);
      const outside = join(state.root, "outside-TEST_FIXTURE");
      await mkdir(outside, { recursive: true });
      const outsideFile = join(outside, basename(originalPath));
      await rename(originalPath, outsideFile);
      const link = join(state.runRoot, "artifact-link-TEST_FIXTURE");
      await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
      artifact.relativePath = `artifact-link-TEST_FIXTURE/${basename(outsideFile)}`;
      await persistManifest(state);
      await persistBundle(state);
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).manifest(RUN_ID),
        (error: unknown) => error instanceof RecordedActualRunSourceError && /ARTIFACT_PATH_ESCAPE/u.test(error.message)
      );
    });
  });
});

test("RecordedActualRunSource fails closed on unknown fields, canonical path drift, and run conflicts", async (context) => {
  await context.test("unknown bundle field", async () => {
    await withTestBundle(async (state) => {
      const value = { ...state.bundle, unknownTestFixtureFact: true };
      await persistBundle(state, value);
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).latestRunId(),
        hasCode("RECORDED_BUNDLE_INVALID")
      );
    });
  });

  await context.test("missing bundle commitment", async () => {
    await withTestBundle(async (state) => {
      const entry = { ...state.bundle.runs[0] } as Partial<(typeof state.bundle.runs)[number]>;
      delete entry.eventCommitment;
      await persistBundle(state, { ...state.bundle, runs: [entry] });
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).latestRunId(),
        hasCode("RECORDED_BUNDLE_INVALID")
      );
    });
  });

  await context.test("canonical run path", async () => {
    await withTestBundle(async (state) => {
      state.bundle.runs[0]!.runPath = `runs/../runs/${RUN_ID}`;
      await persistBundle(state);
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).latestRunId(),
        hasCode("RECORDED_BUNDLE_INVALID")
      );
    });
  });

  await context.test("same runId conflict", async () => {
    await withTestBundle(async (state) => {
      state.bundle.runs.push({
        ...structuredClone(state.bundle.runs[0]!),
        manifestSha256: "f".repeat(64)
      });
      await persistBundle(state);
      await assert.rejects(
        new RecordedActualRunSource(sourceOptions(state)).latestRunId(),
        hasCode("RECORDED_RUN_CONFLICT")
      );
    });
  });

  await context.test("validator exception", async () => {
    await withTestBundle(async (state) => {
      const source = new RecordedActualRunSource(sourceOptions(state, {
        validateManifest: async () => { throw new Error("private validator path"); }
      }));
      await assert.rejects(
        source.manifest(RUN_ID),
        (error: unknown) => error instanceof RecordedActualRunSourceError &&
          error.code === "RECORDED_RUN_INVALID" && !/private validator path/u.test(error.message)
      );
    });
  });
});
