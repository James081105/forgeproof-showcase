import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import {
  computeRequirementHash,
  sha256Bytes,
  type RunManifest
} from "../../packages/contracts/src/index.ts";
import {
  RECORDED_BUNDLE_FILE,
  RECORDED_BUNDLE_SCHEMA_VERSION,
  type RecordedActualRunBundle
} from "../../packages/evo-adapter/src/index.ts";
import {
  createForgeProofRuntime,
  type ForgeProofRuntime
} from "../../services/runtime/src/index.ts";
import { createManifestFixture, rehashEvents } from "../helpers/manifest-fixture.ts";
import { collectRuntimeFailures, expectHealthyLayout, expectNoRuntimeFailures } from "./layout.ts";

const RUN_ID = "run_music_recorded_resilience";
const COMPLETION_REVISION = "c".repeat(40);
const REQUIREMENT = "音乐可视化：画笔和声音双向可逆，支持多轨复调、确定性音频反解和往返测试";
const STYLE = "克制、清晰、可现场演示";
const updateEvidence = process.env.FORGEPROOF_E2E_UPDATE_EVIDENCE === "1";
const evidenceRoot = join(import.meta.dirname, "evidence", "test-fixture", "recorded-resilience");

interface RecordedRuntimeFixture {
  root: string;
  stateDir: string;
  bundleRoot: string;
  bundleSha256: string;
  sourceLockPath: string;
}

async function writeJson(path: string, value: unknown): Promise<string> {
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  await writeFile(path, bytes);
  return sha256Bytes(bytes);
}

async function createRecordedRuntimeFixture(): Promise<RecordedRuntimeFixture> {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-recorded-e2e-"));
  const bundleRoot = join(root, "bundle");
  const runRoot = join(bundleRoot, "runs", RUN_ID);
  await mkdir(runRoot, { recursive: true });
  const manifest = await createManifestFixture(runRoot, "RECORDED_ACTUAL_RUN");
  const requirementHash = computeRequirementHash({ requirementText: REQUIREMENT, styleText: STYLE });
  manifest.runId = RUN_ID;
  manifest.input = { requirementCard: REQUIREMENT, styleReference: STYLE, requirementHash };
  manifest.source.evoforgeRevision = COMPLETION_REVISION;
  manifest.longRun.checkpoints = manifest.longRun.checkpoints.map((checkpoint) => ({
    ...checkpoint,
    requirementHash
  }));
  manifest.events = rehashEvents(manifest.events.map((event) => ({ ...event, runId: RUN_ID })));
  manifest.eventChain = {
    algorithm: "SHA-256",
    eventCount: manifest.events.length,
    headHash: manifest.events.at(-1)!.eventHash
  };
  const manifestSha256 = await writeJson(join(runRoot, "run-manifest.v1.json"), manifest);
  const sourceLockPath = join(root, "SOURCE_LOCK.TEST_FIXTURE.json");
  await writeJson(sourceLockPath, {
    schemaVersion: "forgeproof.source-lock.v1",
    sources: { evoforge: { completionRevision: COMPLETION_REVISION } }
  });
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
  const bundleSha256 = await writeJson(join(bundleRoot, RECORDED_BUNDLE_FILE), bundle);
  return {
    root,
    stateDir: join(root, "state"),
    bundleRoot,
    bundleSha256,
    sourceLockPath
  };
}

async function openRuntime(fixture: RecordedRuntimeFixture, port: number): Promise<ForgeProofRuntime> {
  const runtime = await createForgeProofRuntime({
    repoRoot: join(import.meta.dirname, "../.."),
    stateDir: fixture.stateDir,
    host: "127.0.0.1",
    port,
    runSource: "recorded",
    recordedBundleRoot: fixture.bundleRoot,
    recordedBundleSha256: fixture.bundleSha256,
    sourceLockPath: fixture.sourceLockPath,
    recordedAllowTestFixture: true
  });
  await runtime.start();
  return runtime;
}

async function saveEvidence(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const screenshot = await page.screenshot({ fullPage: true });
  expect(screenshot.byteLength).toBeGreaterThan(1_024);
  await testInfo.attach(name, { body: screenshot, contentType: "image/png" });
  if (updateEvidence) {
    const directory = join(evidenceRoot, testInfo.project.name);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${name}.png`), screenshot);
  }
}

async function waitForServiceWorkerControl(page: Page): Promise<void> {
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  if (!await page.evaluate(() => Boolean(navigator.serviceWorker.controller))) {
    await page.reload({ waitUntil: "networkidle" });
  }
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
}

test("RECORDED_ACTUAL_RUN keeps one run through offline replay, three resets, and cold start", async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = await createRecordedRuntimeFixture();
  let runtime = await openRuntime(fixture, 0);
  let address = runtime.server.address();
  if (!address || typeof address === "string") throw new Error("recorded runtime did not expose a TCP address");
  const port = address.port;
  const origin = `http://127.0.0.1:${port}`;
  const runtimeFailures = collectRuntimeFailures(page);
  testInfo.annotations.push({
    type: "truth-boundary",
    description: "Browser resilience only; generated bundle is permanently TEST_FIXTURE and is not Phase B evidence."
  });

  try {
    await page.goto(origin, { waitUntil: "networkidle" });
    await expect(page.locator(".mode-banner strong")).toHaveText("RECORDED_ACTUAL_RUN · TEST_FIXTURE");
    await expect(page.locator("#requirement")).toHaveValue(REQUIREMENT);
    await expect(page.locator("#style")).toHaveValue(STYLE);
    await expect(page.locator("#request-form .primary-button")).toHaveCount(1);
    await expectHealthyLayout(page);
    await waitForServiceWorkerControl(page);

    let createRequests = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/api/forgeproof/runs")) createRequests += 1;
    });
    await page.locator("#create-run").click();
    await expect(page).toHaveURL(new RegExp(`/runs/${RUN_ID}$`, "u"));
    await expect(page.locator(".status-strip")).toContainText(RUN_ID);
    await page.getByRole("link", { name: "查看统一结果" }).click();
    await expect(page).toHaveURL(new RegExp(`/runs/${RUN_ID}/result$`, "u"));
    await expect(page.locator(".terminal-state")).toHaveText("ACCEPT");
    await expect(page.locator(".detail-grid")).toContainText(RUN_ID);
    await expect(page.locator(".page-actions a")).toHaveCount(1);
    expect(createRequests).toBe(0);
    await saveEvidence(page, testInfo, "01-recorded-result-online");

    const beforeColdStart = await (await fetch(`${origin}/api/forgeproof/runs/${RUN_ID}/result`)).json() as {
      data: { proof: { manifestHash: string } };
    };
    await runtime.stop();
    runtime = await openRuntime(fixture, port);
    const afterColdStartResponse = await fetch(`${origin}/api/forgeproof/runs/${RUN_ID}/result?cold-start=1`);
    expect(afterColdStartResponse.status).toBe(200);
    const afterColdStart = await afterColdStartResponse.json() as { data: { proof: { manifestHash: string } } };
    expect(afterColdStart.data.proof.manifestHash).toBe(beforeColdStart.data.proof.manifestHash);
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator(".detail-grid")).toContainText(RUN_ID);

    await context.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator(".replay-notice")).toContainText("断网回放");
    await expect(page.locator(".detail-grid")).toContainText(RUN_ID);
    await expect(page.locator(".mode-banner strong")).toHaveText("RECORDED_ACTUAL_RUN · TEST_FIXTURE");
    await expectHealthyLayout(page);
    await saveEvidence(page, testInfo, "02-recorded-result-offline");
    await context.setOffline(false);

    const resetIds = new Set<string>();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await page.goto(`${origin}/demo`, { waitUntil: "networkidle" });
      const resetResponsePromise = page.waitForResponse((response) =>
        response.request().method() === "POST" && response.url().endsWith("/api/forgeproof/demo/reset")
      );
      await page.locator("#demo-reset").click();
      const resetResponse = await resetResponsePromise;
      expect(resetResponse.status()).toBe(200);
      const reset = await resetResponse.json() as {
        data: { resetId: string; checks: Record<string, boolean> };
      };
      expect(resetIds.has(reset.data.resetId)).toBe(false);
      resetIds.add(reset.data.resetId);
      expect(reset.data.checks).toMatchObject({
        runsCleared: true,
        proofsCleared: true,
        outboxCleared: true,
        sourceRecordedActualRun: true,
        recordedEvidenceIntact: true
      });
      expect(await page.evaluate(() => sessionStorage.getItem("forgeproof.runId"))).toBeNull();
      await page.locator("#create-run").click();
      await expect(page).toHaveURL(new RegExp(`/runs/${RUN_ID}$`, "u"));
      expect(await page.evaluate(() => sessionStorage.getItem("forgeproof.runId"))).toBe(RUN_ID);
    }
    expect(resetIds.size).toBe(3);
    expect(createRequests).toBe(0);
    await page.getByRole("link", { name: "查看统一结果" }).click();
    await expect(page.locator(".detail-grid")).toContainText(RUN_ID);
    await expect(page.locator(".toast")).toBeHidden({ timeout: 5_000 });
    await expectHealthyLayout(page);
    await saveEvidence(page, testInfo, "03-recorded-after-three-resets");
    expectNoRuntimeFailures(runtimeFailures);

    const evidenceDigest = createHash("sha256")
      .update(JSON.stringify({ runId: RUN_ID, resetIds: [...resetIds].sort(), manifestHash: afterColdStart.data.proof.manifestHash }))
      .digest("hex");
    const summary = {
      schemaVersion: "forgeproof.recorded-resilience-test.v1",
      classification: "TEST_FIXTURE",
      runId: RUN_ID,
      createRequests,
      coldStartManifestHash: afterColdStart.data.proof.manifestHash,
      resetIds: [...resetIds].sort(),
      resets: resetIds.size,
      offlineReplay: true,
      viewportProject: testInfo.project.name,
      outputHash: evidenceDigest
    };
    if (updateEvidence) {
      const directory = join(evidenceRoot, testInfo.project.name);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
    }
    await testInfo.attach("recorded-resilience-summary", {
      body: Buffer.from(`${JSON.stringify(summary, null, 2)}\n`),
      contentType: "application/json"
    });
  } finally {
    await context.setOffline(false).catch(() => {});
    await runtime.stop();
    await rm(fixture.root, { recursive: true, force: true });
  }
});
