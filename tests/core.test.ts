import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computeRequirementHash,
  validateRequirementInput
} from "../packages/contracts/src/index.ts";
import {
  FixtureRunSource,
  LiveEvoRunSource,
  LiveSourceUnavailableError
} from "../packages/evo-adapter/src/index.ts";
import { buildProof, compileProof, toProofMetricsApi, validateManifest } from "../services/proof-api/src/index.ts";
import { createManifestFixture, rehashEvents } from "./helpers/manifest-fixture.ts";

async function withFixture(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-core-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("valid fixture verifies bytes, event chain, causal edges, and computes incomplete fixture claims", async () => {
  await withFixture(async (root) => {
    const manifest = await createManifestFixture(root);
    const proof = await compileProof(manifest, root, "2026-07-25T11:03:10.000Z", {
      expectedChainHead: manifest.eventChain.headHash,
      expectedEventCount: manifest.eventChain.eventCount
    });
    assert.equal(proof.valid, true);
    assert.equal(proof.metrics.autonomousRounds, 3);
    assert.equal(proof.metrics.assetRegenerationCount, 1);
    assert.equal(proof.metrics.codeRepairCount, 1);
    assert.equal(proof.metrics.unattendedMinutes, 63);
    assert.equal(proof.metrics.finalGatePassed, 0);
    assert.ok(proof.claims.every((claim) => claim.status === "INCOMPLETE"));
    const apiMetrics = toProofMetricsApi(proof);
    assert.equal(apiMetrics.autonomous_rounds, 3);
    assert.equal(apiMetrics.autonomous_loop_claim_pass, 0);
    assert.equal(apiMetrics.multimodal_asset_repair_claim_pass, 0);
    assert.equal(apiMetrics.interaction_code_repair_claim_pass, 0);
    assert.equal(apiMetrics.long_run_stability_claim_pass, 0);
  });
});

test("metrics serialization forces Fixture gates to zero and guards invalid live claims", async () => {
  await withFixture(async (root) => {
    const manifest = await createManifestFixture(root);
    const fixtureProof = await compileProof(manifest, root, "2026-07-25T11:03:10.000Z");
    const forgedFixture = {
      ...fixtureProof,
      metrics: { ...fixtureProof.metrics, finalGatePassed: 1 },
      claims: fixtureProof.claims.map((claim) => ({ ...claim, status: "PASS" as const }))
    };
    const fixtureMetrics = toProofMetricsApi(forgedFixture);
    assert.equal(fixtureMetrics.final_gate_passed, 0);
    assert.equal(fixtureMetrics.autonomous_loop_claim_pass, 0);
    assert.equal(fixtureMetrics.multimodal_asset_repair_claim_pass, 0);
    assert.equal(fixtureMetrics.interaction_code_repair_claim_pass, 0);
    assert.equal(fixtureMetrics.long_run_stability_claim_pass, 0);

    const invalidLiveMetrics = toProofMetricsApi({
      ...forgedFixture,
      sourceMode: "LIVE",
      valid: false
    });
    assert.equal(invalidLiveMetrics.final_gate_passed, 0);
    assert.equal(invalidLiveMetrics.autonomous_loop_claim_pass, 0);
    assert.equal(invalidLiveMetrics.interaction_code_repair_claim_pass, 0);
  });
});

test("interaction repair claim cannot pass before the final gate", async () => {
  await withFixture(async (root) => {
    const manifest = await createManifestFixture(root);
    const beforeFinal = structuredClone(manifest);
    beforeFinal.mode = "LIVE";
    beforeFinal.status = "ESCALATE";
    const proof = buildProof(beforeFinal, { valid: true, errors: [] }, "2026-07-25T11:03:10.000Z");
    assert.equal(proof.metrics.codeRepairCount, 1);
    assert.ok(proof.metrics.regressionPassCount >= 1);
    assert.equal(proof.metrics.finalGatePassed, 0);
    assert.equal(
      proof.claims.find((claim) => claim.claimKey === "interaction_code_repair")?.status,
      "FAIL"
    );
  });
});

test("FixtureRunSource keeps OFFLINE_FIXTURE permanent and one run id across all views", async () => {
  await withFixture(async (root) => {
    await createManifestFixture(root);
    const source = new FixtureRunSource({ fixtureRoot: root, idFactory: () => "run_fixture_api" });
    const handle = await source.startRun({ requirementText: "做一个天气卡片", styleText: "清晰紧凑" });
    assert.equal(handle.runId, "run_fixture_api");
    assert.equal(handle.mode, "OFFLINE_FIXTURE");
    const manifest = await source.manifest(handle.runId);
    assert.equal(manifest.runId, handle.runId);
    assert.equal(manifest.mode, "OFFLINE_FIXTURE");
    assert.equal(manifest.input.requirementHash, computeRequirementHash({ requirementText: "做一个天气卡片", styleText: "清晰紧凑" }));
    const events = [];
    for await (const event of source.events(handle.runId)) events.push(event);
    assert.ok(events.length > 0);
    assert.ok(events.every((event) => event.runId === handle.runId));
    assert.equal(events.at(-1)?.eventHash, manifest.eventChain.headHash);
  });
});

test("FixtureRunSource rejects ids outside the Manifest runId contract", async () => {
  await withFixture(async (root) => {
    await createManifestFixture(root);
    const source = new FixtureRunSource({
      fixtureRoot: root,
      idFactory: () => "run~fixture"
    });
    await assert.rejects(
      source.startRun({ requirementText: "验证 run id", styleText: "克制" }),
      (error: unknown) => error instanceof TypeError && error.message === "fixture run id is invalid"
    );
  });
});

test("LiveEvoRunSource fails closed when the generic mapping is not configured", async () => {
  const source = new LiveEvoRunSource(join(import.meta.dirname, "..", "SOURCE_LOCK.json"));
  await assert.rejects(
    source.startRun({ requirementText: "合法需求", styleText: "克制" }),
    (error: unknown) => error instanceof LiveSourceUnavailableError && error.code === "LIVE_SOURCE_NOT_IMPLEMENTED"
  );
});

test("input validation counts Unicode code points and rejects over 100", () => {
  assert.equal(validateRequirementInput({ requirementText: "😀".repeat(100), styleText: "清晰" }).requirementText.length, 200);
  assert.throws(() => validateRequirementInput({ requirementText: "😀".repeat(101), styleText: "清晰" }));
});

test("artifact tampering fails closed", async () => {
  await withFixture(async (root) => {
    const manifest = await createManifestFixture(root);
    await writeFile(join(root, manifest.rounds[0]!.artifacts[0]!.relativePath), "tampered\n", "utf8");
    const validation = await validateManifest(manifest, root);
    assert.equal(validation.valid, false);
    assert.ok(validation.errors.some((error) => error.code === "ARTIFACT_HASH_MISMATCH"));
  });
});

test("event reordering and canonical-event tampering fail closed", async () => {
  await withFixture(async (root) => {
    const manifest = await createManifestFixture(root);
    const reordered = structuredClone(manifest);
    [reordered.events[5], reordered.events[6]] = [reordered.events[6]!, reordered.events[5]!];
    const reorderValidation = await validateManifest(reordered, root);
    assert.equal(reorderValidation.valid, false);
    assert.ok(reorderValidation.errors.some((error) => ["EVENT_SEQUENCE_INVALID", "EVENT_LINK_INVALID"].includes(error.code)));

    const tampered = structuredClone(manifest);
    tampered.events[4]!.actor = "HUMAN";
    const tamperValidation = await validateManifest(tampered, root);
    assert.equal(tamperValidation.valid, false);
    assert.ok(tamperValidation.errors.some((error) => error.code === "EVENT_HASH_MISMATCH"));
  });
});

test("an external chain commitment detects a self-consistent tail truncation", async () => {
  await withFixture(async (root) => {
    const manifest = await createManifestFixture(root);
    const truncated = structuredClone(manifest);
    truncated.events = truncated.events.slice(0, -1);
    truncated.eventChain.eventCount = truncated.events.length;
    truncated.eventChain.headHash = truncated.events.at(-1)!.eventHash;
    truncated.status = "RUNNING";
    truncated.stateCoverage.terminal = "RUNNING";
    truncated.stateCoverage.visited = truncated.stateCoverage.visited.slice(0, -1);
    const validation = await validateManifest(truncated, root, {
      expectedChainHead: manifest.eventChain.headHash,
      expectedEventCount: manifest.eventChain.eventCount
    });
    assert.equal(validation.valid, false);
    assert.ok(validation.errors.some((error) => error.code === "EXTERNAL_CHAIN_HEAD_MISMATCH"));
    assert.ok(validation.errors.some((error) => error.code === "EXTERNAL_EVENT_COUNT_MISMATCH"));
  });
});

test("cryptographically consistent illegal transitions and requirement drift fail semantically", async () => {
  await withFixture(async (root) => {
    const manifest = await createManifestFixture(root);
    const illegal = structuredClone(manifest);
    illegal.events[2]!.state = "RENDER";
    illegal.events = rehashEvents(illegal.events);
    illegal.eventChain.headHash = illegal.events.at(-1)!.eventHash;
    illegal.stateCoverage.visited = [...new Set(illegal.events.map((event) => event.state))];
    const transitionValidation = await validateManifest(illegal, root);
    assert.equal(transitionValidation.valid, false);
    assert.ok(transitionValidation.errors.some((error) => error.code === "STATE_TRANSITION_INVALID"));

    const drifted = structuredClone(manifest);
    drifted.longRun.checkpoints[1]!.requirementHash = "f".repeat(64);
    const driftValidation = await validateManifest(drifted, root);
    assert.equal(driftValidation.valid, false);
    assert.ok(driftValidation.errors.some((error) => error.code === "CHECKPOINT_REQUIREMENT_DRIFT"));
  });
});

test("missing causal regression evidence prevents a valid proof", async () => {
  await withFixture(async (root) => {
    const manifest = await createManifestFixture(root);
    manifest.rounds[2]!.regressions[0]!.evidenceRefs = ["missing_trace"];
    const proof = await compileProof(manifest, root, "2026-07-25T11:03:10.000Z");
    assert.equal(proof.valid, false);
    assert.ok(proof.validationErrors.some((error) => error.code === "REGRESSION_EVIDENCE_MISSING"));
    assert.ok(proof.claims.every((claim) => claim.status === "FAIL"));
  });
});

test("declared duration and causal chronology cannot override raw events", async () => {
  await withFixture(async (root) => {
    const manifest = await createManifestFixture(root);
    const durationLie = structuredClone(manifest);
    durationLie.longRun.unattendedMinutes = 600;
    const durationValidation = await validateManifest(durationLie, root);
    assert.ok(durationValidation.errors.some((error) => error.code === "LONG_RUN_DURATION_MISMATCH"));

    const causalLie = structuredClone(manifest);
    causalLie.rounds[2]!.regressions[0]!.createdAt = "2026-07-25T10:30:00.000Z";
    const causalValidation = await validateManifest(causalLie, root);
    assert.ok(causalValidation.errors.some((error) => error.code === "REGRESSION_CAUSAL_ORDER_INVALID"));
  });
});

test("fixture manifest on disk is readable by the source without mutating the template", async () => {
  await withFixture(async (root) => {
    const original = await createManifestFixture(root);
    const before = await readFile(join(root, "run-manifest.v1.json"), "utf8");
    const source = new FixtureRunSource({ fixtureRoot: root, idFactory: () => "run_fixture_copy" });
    await source.startRun({ requirementText: "另一个需求", styleText: "黑白编辑感" });
    const after = await readFile(join(root, "run-manifest.v1.json"), "utf8");
    assert.equal(after, before);
    assert.equal(JSON.parse(after).runId, original.runId);
  });
});

test("the committed production fixture is byte-valid and permanently offline", async () => {
  const root = join(import.meta.dirname, "..", "fixtures", "offline", "run-fixture-core");
  const manifest = JSON.parse(await readFile(join(root, "run-manifest.v1.json"), "utf8"));
  const proof = await compileProof(manifest, root, "2026-07-25T11:03:10.000Z", {
    expectedChainHead: manifest.eventChain.headHash,
    expectedEventCount: manifest.eventChain.eventCount
  });
  assert.equal(proof.valid, true);
  assert.equal(proof.sourceMode, "OFFLINE_FIXTURE");
  assert.equal(proof.metrics.finalGatePassed, 0);
  assert.ok(proof.claims.every((claim) => claim.status === "INCOMPLETE"));
});
