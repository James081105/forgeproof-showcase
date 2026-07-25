import { defineConfig, devices } from "@playwright/test";

function loopbackOrigin(raw: string): string {
  const url = new URL(raw);
  const port = Number(url.port);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65_535
  ) {
    throw new Error("FORGEPROOF_E2E_BASE_URL must be a loopback HTTP origin with an explicit port");
  }
  return url.origin;
}

const baseURL = loopbackOrigin(process.env.FORGEPROOF_E2E_BASE_URL ?? "http://127.0.0.1:4173");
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
        command: "node --import tsx scripts/e2e/fixture-server.ts",
        cwd: import.meta.dirname,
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
