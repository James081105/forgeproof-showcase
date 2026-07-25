import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { EvoEvent, RequirementInput, RunHandle, RunManifest } from "../packages/contracts/src/index.ts";
import {
  createForgeProofRuntime,
  type RuntimeComposition,
  type RuntimeRunSource
} from "../services/runtime/src/index.ts";
import { createManifestFixture } from "./helpers/manifest-fixture.ts";

class RecordedTestSource implements RuntimeRunSource {
  readonly mode = "RECORDED_ACTUAL_RUN" as const;
  #active = false;

  constructor(readonly recordedManifest: RunManifest) {}

  async startRun(_input: RequirementInput): Promise<RunHandle> {
    this.#active = true;
    return {
      runId: this.recordedManifest.runId,
      status: "PREFLIGHT",
      mode: this.mode,
      createdAt: this.recordedManifest.timing.startedAt
    };
  }

  async *events(runId: string): AsyncIterable<EvoEvent> {
    assert.equal(runId, this.recordedManifest.runId);
    for (const event of this.recordedManifest.events) yield structuredClone(event);
  }

  async manifest(runId: string): Promise<RunManifest> {
    assert.equal(runId, this.recordedManifest.runId);
    return structuredClone(this.recordedManifest);
  }

  async getRun(runId: string): Promise<Record<string, unknown>> {
    assert.equal(runId, this.recordedManifest.runId);
    return {
      runId,
      status: this.recordedManifest.status,
      mode: this.mode,
      round: this.recordedManifest.rounds.length,
      timing: structuredClone(this.recordedManifest.timing),
      cost: structuredClone(this.recordedManifest.longRun.cost),
      findings: this.recordedManifest.rounds.flatMap((round) => structuredClone(round.findings))
    };
  }

  async latestRunId(): Promise<string | null> {
    return this.#active ? this.recordedManifest.runId : null;
  }

  async reset(): Promise<void> {
    this.#active = false;
  }
}

test("runtime composition accepts an explicit recorded source without weakening the fixture default", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-runtime-source-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runRoot = join(root, "recorded-run");
  const manifest = await createManifestFixture(runRoot, "RECORDED_ACTUAL_RUN");
  const source = new RecordedTestSource(manifest);
  const resetCounts = { proof: 0, projection: 0 };

  const composition: RuntimeComposition = {
    runSource: source,
    proofStore: {
      async getProof() { return null; },
      async reset() { resetCounts.proof += 1; }
    },
    projection: {
      async sync() { return { status: "PENDING" }; },
      async finalize() { return { status: "INCOMPLETE", passport: null }; },
      async getPassport() { return null; },
      async reset() { resetCounts.projection += 1; },
      async journalSnapshot() { return { outbox: {} }; }
    },
    resetChecks: async () => ({ recordedSourceCleared: (await source.latestRunId()) === null })
  };

  const runtime = await createForgeProofRuntime({
    repoRoot: join(import.meta.dirname, ".."),
    stateDir: join(root, "state"),
    port: 0
  }, composition);
  t.after(() => runtime.stop());
  const { url } = await runtime.start();

  const created = await fetch(`${url}/api/forgeproof/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requirementText: "Replay the recorded run", styleText: "Quiet" })
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json() as {
    data: { runId: string; mode: string; resultUrl: string };
  };
  assert.deepEqual({
    runId: createdBody.data.runId,
    mode: createdBody.data.mode,
    resultUrl: createdBody.data.resultUrl
  }, {
    runId: manifest.runId,
    mode: "RECORDED_ACTUAL_RUN",
    resultUrl: `/runs/${manifest.runId}/result`
  });

  const run = await fetch(`${url}/api/forgeproof/runs/${manifest.runId}`);
  assert.equal(run.status, 200);
  const runBody = await run.json() as { data: { runId: string; mode: string } };
  assert.equal(runBody.data.runId, manifest.runId);
  assert.equal(runBody.data.mode, "RECORDED_ACTUAL_RUN");

  const publicMissing = await fetch(`${url}/api/forgeproof/public/not-configured`);
  assert.equal(publicMissing.status, 404);

  const reset = await fetch(`${url}/api/forgeproof/demo/reset`, { method: "POST" });
  assert.equal(reset.status, 200);
  const resetBody = await reset.json() as {
    data: { healthy: boolean; checks: Record<string, boolean> };
  };
  assert.equal(resetBody.data.healthy, true);
  assert.deepEqual(resetBody.data.checks, {
    runsCleared: true,
    proofsCleared: true,
    recordedSourceCleared: true
  });
  assert.deepEqual(resetCounts, { proof: 1, projection: 1 });
});
