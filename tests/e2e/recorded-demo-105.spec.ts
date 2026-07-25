import { createHash } from "node:crypto";
import { mkdir, open, readFile, writeFile, type FileHandle } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { parseWebmDurationSeconds } from "../../services/runtime/src/index.ts";
import { collectRuntimeFailures, expectHealthyLayout, expectNoRuntimeFailures } from "./layout.ts";

const CAPTURE_ENABLED = process.env.FORGEPROOF_RECORDED_DEMO_CAPTURE === "1";
const TARGET_DURATION_MS = 105_000;
const VIDEO_NAME = "forgeproof-recorded-actual-run-105.webm";
const SIDECAR_NAME = "forgeproof-recorded-actual-run-105.json";
const LOG_NAME = "raw-events.jsonl";

class DurableJsonlLog {
  readonly path: string;
  #handle: FileHandle | null = null;
  #tail: Promise<void> = Promise.resolve();
  #sequence = 0;

  constructor(path: string) {
    this.path = path;
  }

  async open(): Promise<void> {
    this.#handle = await open(this.path, "wx");
    await this.#handle.sync();
  }

  append(event: string, payload: Record<string, unknown>): Promise<void> {
    const sequence = this.#sequence++;
    this.#tail = this.#tail.then(async () => {
      if (!this.#handle) throw new Error("durable demo log is not open");
      await this.#handle.appendFile(`${JSON.stringify({ sequence, event, ...payload })}\n`, "utf8");
      await this.#handle.sync();
    });
    return this.#tail;
  }

  async close(): Promise<void> {
    await this.#tail;
    if (!this.#handle) return;
    await this.#handle.sync();
    await this.#handle.close();
    this.#handle = null;
  }
}

test("records one continuous 105 second RECORDED_ACTUAL_RUN journey with durable logs", async ({ browser, baseURL }, testInfo) => {
  test.skip(!CAPTURE_ENABLED, "Run scripts/e2e/capture-recorded-demo-105.mjs with a real recorded bundle");
  test.setTimeout(210_000);
  if (!baseURL) throw new Error("Playwright baseURL is required for recorded demo capture");
  const evidenceDirectory = requiredEvidenceDirectory();
  const recordingDirectory = testInfo.outputPath("recording");
  await mkdir(recordingDirectory, { recursive: true });
  await mkdir(evidenceDirectory, { recursive: true });
  const log = new DurableJsonlLog(join(evidenceDirectory, LOG_NAME));
  await log.open();

  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: recordingDirectory, size: { width: 1440, height: 900 } }
  });
  const page = await context.newPage();
  const video = page.video();
  expect(video).not.toBeNull();
  const runtimeFailures = collectRuntimeFailures(page);
  const startedAt = new Date();
  const startedNs = process.hrtime.bigint();
  const milestones: Array<{ name: string; route: string; elapsedMs: number }> = [];
  const seenRunIds = new Set<string>();
  let createRequestCount = 0;
  const elapsedMs = () => Number(process.hrtime.bigint() - startedNs) / 1_000_000;
  const logEvent = (event: string, payload: Record<string, unknown> = {}) => log.append(event, {
    createdAt: new Date().toISOString(),
    elapsedMs: Math.round(elapsedMs()),
    ...payload
  });

  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/forgeproof/runs")) createRequestCount += 1;
    void logEvent("browser.request", {
      method: request.method(),
      path: new URL(request.url()).pathname,
      resourceType: request.resourceType()
    });
  });
  page.on("response", (response) => {
    void logEvent("browser.response", {
      method: response.request().method(),
      path: new URL(response.url()).pathname,
      status: response.status()
    });
  });
  page.on("console", (message) => {
    void logEvent("browser.console", { level: message.type(), text: message.text().slice(0, 1_000) });
  });
  page.on("pageerror", (error) => {
    void logEvent("browser.pageerror", { name: error.name, message: error.message.slice(0, 1_000) });
  });

  const waitUntil = async (targetMs: number) => {
    const remaining = targetMs - elapsedMs();
    if (remaining > 0) await page.waitForTimeout(remaining);
  };
  const mark = async (name: string) => {
    const milestone = { name, route: new URL(page.url()).pathname, elapsedMs: Math.round(elapsedMs()) };
    milestones.push(milestone);
    await logEvent("demo.milestone", milestone);
  };

  let logClosed = false;
  try {
    await logEvent("demo.capture.started", { baseUrlOrigin: new URL(baseURL).origin });
    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.locator(".mode-banner strong")).toHaveText("RECORDED_ACTUAL_RUN");
    await expect(page.locator("#request-form .primary-button")).toHaveCount(1);
    await expect(page.locator("#requirement")).not.toHaveValue("");
    await expectHealthyLayout(page);
    await mark("single-recorded-entry");

    await waitUntil(12_000);
    await page.locator("#create-run").click();
    await expect(page).toHaveURL(/\/runs\/[^/]+$/u);
    const runId = new URL(page.url()).pathname.split("/").at(-1)!;
    seenRunIds.add(runId);
    await expect(page.locator(".status-strip")).toContainText(runId);
    await mark("attached-read-only-run");

    await waitUntil(28_000);
    await page.getByRole("link", { name: "查看统一结果" }).click();
    await expect(page).toHaveURL(new RegExp(`/runs/${runId}/result$`, "u"));
    await expect(page.locator(".detail-grid")).toContainText(runId);
    await expect(page.locator(".terminal-state")).toHaveText(/ACCEPT|ESCALATE/u);
    await mark("unified-result");

    await waitUntil(43_000);
    await section(page, "Round 轨迹");
    await mark("round-trace");
    await waitUntil(58_000);
    await section(page, "素材 replacement edge");
    await mark("asset-replacement");
    await waitUntil(72_000);
    await section(page, "修复与回归");
    await mark("repair-regression");
    await waitUntil(84_000);
    await section(page, "长程结构数据");
    await mark("long-run-evidence");

    await waitUntil(94_000);
    await page.getByRole("link", { name: "ForgeProof 首页" }).click();
    await expect(page).toHaveURL(/\/$/u);
    await page.goto("/demo", { waitUntil: "networkidle" });
    await expect(page.locator(".mode-banner strong")).toHaveText("RECORDED_ACTUAL_RUN");
    await expect(page.locator("#demo-reset")).toHaveCount(1);
    await mark("single-demo-control");

    await waitUntil(101_000);
    await page.goto(`/runs/${runId}/result`, { waitUntil: "networkidle" });
    await expect(page.locator(".detail-grid")).toContainText(runId);
    await mark("same-unified-result-return");
    await waitUntil(TARGET_DURATION_MS);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "auto" }));
    await expectHealthyLayout(page);
    await mark("continuous-journey-complete");
    await page.waitForTimeout(1_000);

    expect(createRequestCount).toBe(0);
    expect(seenRunIds).toEqual(new Set([runId]));
    expect(milestones.at(-1)?.elapsedMs).toBeGreaterThanOrEqual(TARGET_DURATION_MS);
    expectNoRuntimeFailures(runtimeFailures);
    await logEvent("demo.capture.completed", { runId, createRequestCount, milestoneCount: milestones.length });
    await log.close();
    logClosed = true;

    const endedAt = new Date();
    const wallClockDurationMs = Math.round(elapsedMs());
    await page.close();
    await context.close();
    const temporaryVideoPath = await video!.path();
    const videoBytes = await readFile(temporaryVideoPath);
    const videoDurationSeconds = parseWebmDurationSeconds(videoBytes);
    const browserMediaDurationSeconds = await readBrowserMediaDuration(browser, videoBytes);
    expect(videoDurationSeconds).toBeGreaterThanOrEqual(105);
    expect(videoDurationSeconds).toBeLessThan(120);
    expect(Math.abs(videoDurationSeconds - browserMediaDurationSeconds)).toBeLessThan(0.25);

    const videoPath = join(evidenceDirectory, VIDEO_NAME);
    await writeFile(videoPath, videoBytes);
    const logBytes = await readFile(log.path);
    const logText = logBytes.toString("utf8").trim();
    const logLines = logText ? logText.split("\n").length : 0;
    expect(logLines).toBeGreaterThan(20);
    const repoRoot = resolve(import.meta.dirname, "../..");
    const sidecar = {
      schemaVersion: "forgeproof.demo-evidence.v1",
      classification: "RECORDED_ACTUAL_RUN",
      mode: "RECORDED_ACTUAL_RUN",
      phaseBGateEligible: true,
      competitionEvidence: true,
      capture: {
        startedAt: startedAt.toISOString(),
        endedAt: endedAt.toISOString(),
        wallClockDurationMs,
        expectedDurationSeconds: 105,
        videoPath: relative(repoRoot, videoPath).replaceAll("\\", "/"),
        videoFileName: basename(videoPath),
        videoSha256: createHash("sha256").update(videoBytes).digest("hex"),
        videoBytes: videoBytes.byteLength,
        videoDurationSeconds,
        videoDurationSource: "WEBM_EBML_TIMECODE_SCALE_AND_DURATION",
        browserMediaDurationSeconds,
        browserDurationSource: "CHROMIUM_HTML_MEDIA_METADATA",
        continuous: true,
        uncut: true,
        viewport: { width: 1440, height: 900 }
      },
      log: {
        path: relative(repoRoot, log.path).replaceAll("\\", "/"),
        fileName: basename(log.path),
        sha256: createHash("sha256").update(logBytes).digest("hex"),
        bytes: logBytes.byteLength,
        lines: logLines,
        fsyncPerRecord: true
      },
      journey: {
        runId,
        createRequestCount,
        entryRoute: "/",
        singleEntry: true,
        primaryCtaCount: 1,
        singlePrimaryCta: true,
        routes: [...new Set(milestones.map((item) => item.route))],
        milestones
      }
    };
    await writeFile(join(evidenceDirectory, SIDECAR_NAME), `${JSON.stringify(sidecar, null, 2)}\n`, "utf8");
    await testInfo.attach("recorded-demo-105-sidecar", {
      body: Buffer.from(JSON.stringify(sidecar, null, 2)),
      contentType: "application/json"
    });
  } finally {
    if (!logClosed) {
      await logEvent("demo.capture.aborted", { route: page.isClosed() ? null : new URL(page.url()).pathname }).catch(() => {});
      await log.close().catch(() => {});
    }
    if (!page.isClosed()) await page.close();
    await context.close().catch(() => {});
  }
});

async function section(page: Page, heading: string): Promise<void> {
  const target = page.locator(".section-block").filter({ has: page.getByRole("heading", { name: heading }) });
  await expect(target).toHaveCount(1);
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible();
}

function requiredEvidenceDirectory(): string {
  const raw = process.env.FORGEPROOF_RECORDED_DEMO_EVIDENCE_DIR?.trim();
  if (!raw) throw new Error("FORGEPROOF_RECORDED_DEMO_EVIDENCE_DIR is required when capture is enabled");
  return resolve(raw);
}

async function readBrowserMediaDuration(browser: Browser, bytes: Buffer): Promise<number> {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    const dataUrl = `data:video/webm;base64,${bytes.toString("base64")}`;
    await page.setContent(`<video id="evidence-video" preload="metadata" src="${dataUrl}"></video>`);
    const duration = await page.locator("#evidence-video").evaluate((element: HTMLVideoElement) => new Promise<number>((resolveDuration, reject) => {
      if (Number.isFinite(element.duration)) return resolveDuration(element.duration);
      element.addEventListener("loadedmetadata", () => resolveDuration(element.duration), { once: true });
      element.addEventListener("error", () => reject(new Error("Chromium could not read recorded WebM metadata")), { once: true });
    }));
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Chromium returned an invalid media duration");
    return Number(duration.toFixed(3));
  } finally {
    await context.close();
  }
}
