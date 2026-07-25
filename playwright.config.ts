import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.FORGEPROOF_E2E_BASE_URL ?? "http://127.0.0.1:4173";
const skipWebServer = process.env.FORGEPROOF_E2E_SKIP_WEBSERVER === "1";
const chromiumPath = process.env.FORGEPROOF_E2E_CHROMIUM_PATH?.trim();

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [["line"]],
  outputDir: "test-results/playwright",
  use: {
    baseURL,
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure"
  },
  webServer: skipWebServer
    ? undefined
    : {
        command: "node scripts/e2e/run-server.mjs",
        url: baseURL,
        reuseExistingServer: false,
        timeout: 30_000,
        stdout: "pipe",
        stderr: "pipe"
      },
  projects: [
    {
      name: "desktop-chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 }
      }
    },
    {
      name: "mobile-chromium",
      use: {
        ...devices["Pixel 7"]
      }
    }
  ]
});
