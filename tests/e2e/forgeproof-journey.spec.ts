import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { collectRuntimeFailures, expectHealthyLayout, expectNoRuntimeFailures } from "./layout.ts";

const MODE = "OFFLINE_FIXTURE";
const publicSlug = "fixture-proof-shell";
const evidenceRoot = join(import.meta.dirname, "evidence", "non-competition");

async function saveEvidence(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const projectDirectory = join(evidenceRoot, testInfo.project.name);
  await mkdir(projectDirectory, { recursive: true });
  await page.screenshot({ path: join(projectDirectory, `${name}.png`), fullPage: true });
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
  expect(runId).toMatch(/^run_fixture_e2e_\d{4}$/u);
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
  await expectHealthyLayout(page);
  await saveEvidence(page, testInfo, "04-public");

  await page.goto("/demo", { waitUntil: "networkidle" });
  await expect(page).toHaveURL(/\/demo$/u);
  await expect(page.locator("#demo-reset")).toBeVisible();
  await expectHealthyLayout(page);
  await saveEvidence(page, testInfo, "05-demo");

  for (let reset = 0; reset < 3; reset += 1) {
    if (reset > 0) await page.goto("/demo", { waitUntil: "networkidle" });
    const resetResponsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && response.url().endsWith("/api/forgeproof/demo/reset")
    );
    await page.locator("#demo-reset").click();
    const resetResponse = await resetResponsePromise;
    expect(resetResponse.status()).toBe(200);
    const resetEnvelope = await resetResponse.json() as { data: { healthy: boolean; resetId: string } };
    expect(resetEnvelope.data.healthy).toBe(true);
    expect(resetEnvelope.data.resetId).toMatch(/^e2e-reset-\d{3}$/u);
    await expect(page).toHaveURL(/\/$/u);
  }

  expect(await page.evaluate(() => sessionStorage.getItem("forgeproof.runId"))).toBeNull();
  const staleRunResponse = await request.get(`/api/forgeproof/runs/${runId}`);
  expect(staleRunResponse.status()).toBe(404);
  await expect(page.locator(".toast")).toBeHidden({ timeout: 5_000 });
  await expectHealthyLayout(page);
  await saveEvidence(page, testInfo, "06-reset-home");
  expectNoRuntimeFailures(runtimeFailures);
});
