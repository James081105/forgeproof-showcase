import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { collectRuntimeFailures, expectHealthyLayout, expectNoRuntimeFailures } from "./layout.ts";

const MODE = "OFFLINE_FIXTURE";
const publicSlug = "fixture-proof-shell";
const evidenceRoot = join(import.meta.dirname, "evidence", "non-competition");
const updateEvidence = process.env.FORGEPROOF_E2E_UPDATE_EVIDENCE === "1";

async function saveEvidence(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const screenshot = await page.screenshot({ fullPage: true });
  expect(screenshot.byteLength, `${name} screenshot must not be blank`).toBeGreaterThan(1_024);
  await testInfo.attach(name, { body: screenshot, contentType: "image/png" });
  if (updateEvidence) {
    const projectDirectory = join(evidenceRoot, testInfo.project.name);
    await mkdir(projectDirectory, { recursive: true });
    await writeFile(join(projectDirectory, `${name}.png`), screenshot);
  }
}

test("single server-created run reaches Run, Result, public projection, and reset", async ({ page, request }, testInfo) => {
  const runtimeFailures = collectRuntimeFailures(page);

  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page).toHaveURL(/\/$/u);
  await expect(page).toHaveTitle(`ForgeProof · ${MODE}`);
  await expect(page.locator(".mode-banner strong")).toHaveText(MODE);
  await expect(page.getByRole("heading", { level: 1, name: "ForgeProof" })).toBeVisible();
  await expect(page.locator("#request-form textarea")).toHaveCount(1);
  await expect(page.locator("#request-form input")).toHaveCount(1);
  await expect(page.locator("#request-form .primary-button")).toHaveCount(1);
  await expectHealthyLayout(page);
  await saveEvidence(page, testInfo, "01-home");

  let createRequestCount = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/forgeproof/runs")) {
      createRequestCount += 1;
    }
  });
  await page.locator("#requirement").fill("界".repeat(101));
  await page.locator("#style").fill("清晰、克制、适合长期使用");
  await page.locator("#create-run").click();
  await expect(page.locator("#requirement")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#requirement-error")).toContainText("101");
  await expect(page).toHaveURL(/\/$/u);
  expect(createRequestCount).toBe(0);

  await page.locator("#requirement").fill("做一个可筛选并收藏活动的青年发现页");
  await page.locator("#style").fill("清晰、克制、适合长期使用");
  const createResponsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith("/api/forgeproof/runs")
  );
  await page.locator("#create-run").click();
  const createResponse = await createResponsePromise;
  expect(createResponse.status()).toBe(201);
  const createEnvelope = await createResponse.json() as {
    data: { runId: string; mode: string; resultUrl: string };
  };
  const runId = createEnvelope.data.runId;
  expect(runId).toMatch(/^run_fixture_[a-f0-9]{32}$/u);
  expect(runId).not.toBe("run_fixture_01");
  expect(createEnvelope.data.mode).toBe(MODE);
  expect(createEnvelope.data.resultUrl).toBe(`/runs/${runId}/result`);

  await expect(page).toHaveURL(new RegExp(`/runs/${runId}$`, "u"));
  await expect(page.locator(".status-strip")).toContainText(runId);
  await expect(page.locator(".status-strip")).toContainText(MODE);
  const sessionRunId = await page.evaluate(() => sessionStorage.getItem("forgeproof.runId"));
  expect(sessionRunId).toBe(runId);

  const runResponse = await request.get(`/api/forgeproof/runs/${runId}`);
  expect(runResponse.status()).toBe(200);
  const runEnvelope = await runResponse.json() as { data: { runId: string; mode: string } };
  expect(runEnvelope.data).toMatchObject({ runId, mode: MODE });
  await expectHealthyLayout(page);
  await saveEvidence(page, testInfo, "02-run");

  await page.locator('.page-actions a[href$="/result"]').click();
  await expect(page).toHaveURL(new RegExp(`/runs/${runId}/result$`, "u"));
  await expect(page.getByRole("heading", { level: 1, name: "同一份结果" })).toBeVisible();
  await expect(page.locator(".detail-grid")).toContainText(runId);
  await expect(page.locator(".terminal-state")).toHaveText("INCOMPLETE");
  await expect(page.locator(".section-stack")).not.toContainText("PUBLISHED");

  const resultResponse = await request.get(`/api/forgeproof/runs/${runId}/result`);
  expect(resultResponse.status()).toBe(200);
  const resultEnvelope = await resultResponse.json() as {
    data: { run: { runId: string; mode: string }; proof: { runId: string; sourceMode: string } };
  };
  expect(resultEnvelope.data.run).toMatchObject({ runId, mode: MODE });
  expect(resultEnvelope.data.proof).toMatchObject({ runId, sourceMode: MODE });
  await expectHealthyLayout(page);
  await saveEvidence(page, testInfo, "03-result");

  await page.locator(`a[href="/p/${publicSlug}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/p/${publicSlug}$`, "u"));
  await expect(page.getByRole("heading", { level: 1, name: "外部验证投影" })).toBeVisible();
  await expect(page.locator(".readonly-bar")).toContainText(publicSlug);
  await expect(page.locator(".detail-grid")).toContainText(runId);
  await expect(page.locator(".page-actions")).toHaveCount(0);
  const publicResponse = await request.get(`/api/forgeproof/public/${publicSlug}`);
  expect(publicResponse.status()).toBe(200);
  const publicEnvelope = await publicResponse.json() as { data: { slug: string; run: { runId: string } } };
  expect(publicEnvelope.data).toMatchObject({ slug: publicSlug, run: { runId } });
  await expectHealthyLayout(page);
  await saveEvidence(page, testInfo, "04-public");

  await page.goto("/demo", { waitUntil: "networkidle" });
  await expect(page).toHaveURL(/\/demo$/u);
  await expect(page.locator("#demo-reset")).toBeVisible();
  await expectHealthyLayout(page);
  await saveEvidence(page, testInfo, "05-demo");

  const resetIds = new Set<string>();
  for (let reset = 0; reset < 3; reset += 1) {
    if (reset > 0) await page.goto("/demo", { waitUntil: "networkidle" });
    const resetResponsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && response.url().endsWith("/api/forgeproof/demo/reset")
    );
    await page.locator("#demo-reset").click();
    const resetResponse = await resetResponsePromise;
    expect(resetResponse.status()).toBe(200);
    const resetEnvelope = await resetResponse.json() as {
      data: { healthy: boolean; resetId: string; checks: Record<string, boolean> };
    };
    expect(resetEnvelope.data.healthy).toBe(true);
    expect(resetEnvelope.data.resetId).toMatch(/^reset_\d{13}_[a-f0-9]{32}$/u);
    expect(resetIds.has(resetEnvelope.data.resetId)).toBe(false);
    resetIds.add(resetEnvelope.data.resetId);
    expect(resetEnvelope.data.checks).toMatchObject({
      runsCleared: true,
      proofsCleared: true,
      outboxCleared: true,
      sourceOfflineFixture: true
    });
    await expect(page).toHaveURL(/\/$/u);
    expect((await request.get(`/api/forgeproof/runs/${runId}`)).status()).toBe(404);
    expect((await request.get(`/api/forgeproof/public/${publicSlug}`)).status()).toBe(404);
  }

  expect(resetIds.size).toBe(3);
  expect(await page.evaluate(() => sessionStorage.getItem("forgeproof.runId"))).toBeNull();
  const staleRunResponse = await request.get(`/api/forgeproof/runs/${runId}`);
  expect(staleRunResponse.status()).toBe(404);
  await expect(page.locator(".toast")).toBeHidden({ timeout: 5_000 });
  await expectHealthyLayout(page);
  await saveEvidence(page, testInfo, "06-reset-home");
  expectNoRuntimeFailures(runtimeFailures);
});
