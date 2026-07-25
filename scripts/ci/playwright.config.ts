import { defineConfig, devices } from "@playwright/test";
import path from "node:path";

const port = Number(process.env.FORGEPROOF_E2E_PORT ?? "4173");

export default defineConfig({
  testDir: path.resolve(import.meta.dirname, "..", "..", "tests", "e2e"),
  outputDir: path.resolve(import.meta.dirname, "..", "..", "test-results", "playwright"),
  timeout: 20_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: "line",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure"
  },
  projects: [
    { name: "chromium-desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "chromium-mobile", use: { ...devices["Pixel 7"] } }
  ],
  webServer: {
    command: `node scripts/ci/serve-static.mjs --root dist/forgeproof-shell --port ${port}`,
    cwd: path.resolve(import.meta.dirname, "..", ".."),
    url: `http://127.0.0.1:${port}/_health`,
    reuseExistingServer: false,
    timeout: 20_000
  }
});
