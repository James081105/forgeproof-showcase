import { expect, test } from "@playwright/test";

test("clean build serves the single ForgeProof fixture entry", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.name));

  await page.goto("/");
  await expect(page).toHaveTitle(/ForgeProof/u);
  await expect(page.locator(".mode-banner strong")).toHaveText("OFFLINE_FIXTURE");
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("h1")).toContainText("ForgeProof");
  await expect(page.locator("button.primary-button")).toHaveCount(1);
  await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
  assertNoPageErrors(pageErrors);
});

test("clean build preserves SPA routing without a second product entry", async ({ page }) => {
  await page.goto("/demo");
  await expect(page.locator(".mode-banner strong")).toHaveText("OFFLINE_FIXTURE");
  await expect(page.locator("a.brand")).toContainText("ForgeProof");
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator(".mode-banner")).toBeVisible();
});

function assertNoPageErrors(errors: string[]) {
  expect(errors).toEqual([]);
}
