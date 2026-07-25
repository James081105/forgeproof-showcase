import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { collectRuntimeFailures, expectHealthyLayout, expectNoRuntimeFailures } from "./layout.ts";

const MODE = "OFFLINE_FIXTURE";
const CLASSIFICATION = "NON_COMPETITION";
const PUBLIC_SLUG = "fixture-proof-shell";
const CAPTURE_ENABLED = process.env.FORGEPROOF_DEMO_CAPTURE === "1";
const TARGET_DURATION_MS = 105_000;
const VIDEO_NAME = "forgeproof-offline-fixture-105.webm";
const SIDECAR_NAME = "forgeproof-offline-fixture-105.json";

test("records one continuous 105 second OFFLINE_FIXTURE journey", async ({ browser, baseURL }, testInfo) => {
  test.skip(!CAPTURE_ENABLED, "Run scripts/e2e/capture-demo-105.mjs to create explicit non-competition evidence");
  test.setTimeout(180_000);

  const evidenceDirectory = resolveRequiredEvidenceDirectory();
  const recordingDirectory = testInfo.outputPath("recording");
  if (!baseURL) throw new Error("Playwright baseURL is required for the demo capture");
  await mkdir(recordingDirectory, { recursive: true });
  await mkdir(evidenceDirectory, { recursive: true });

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
  let createRequestCount = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/forgeproof/runs")) {
      createRequestCount += 1;
    }
  });

  const elapsedMs = () => Number(process.hrtime.bigint() - startedNs) / 1_000_000;
  const waitUntil = async (targetMs: number) => {
    const remaining = targetMs - elapsedMs();
    if (remaining > 0) await page.waitForTimeout(remaining);
  };
  const mark = (name: string) => {
    milestones.push({ name, route: new URL(page.url()).pathname, elapsedMs: Math.round(elapsedMs()) });
  };
  const assertMode = async () => {
    await expect(page).toHaveTitle(`ForgeProof · ${MODE}`);
    await expect(page.locator(".mode-banner strong")).toHaveText(MODE);
  };

  try {
    await page.goto("/", { waitUntil: "networkidle" });
    await assertMode();
    await expect(page.getByRole("heading", { level: 1, name: "ForgeProof" })).toHaveCount(1);
    await expect(page.locator("#request-form")).toHaveCount(1);
    await expect(page.locator("#request-form textarea")).toHaveCount(1);
    await expect(page.locator("#request-form input")).toHaveCount(1);
    await expect(page.locator("#request-form .primary-button")).toHaveCount(1);
    await expectHealthyLayout(page);
    mark("single-home-entry");

    await waitUntil(10_000);
    await page.locator("#requirement").fill("制作一个可筛选并收藏活动的青年发现页");
    await page.locator("#style").fill("清晰、克制、适合长期使用");
    mark("two-field-requirement-card");

    await waitUntil(18_000);
    const responsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && response.url().endsWith("/api/forgeproof/runs")
    );
    await page.locator("#create-run").click();
    const response = await responsePromise;
    expect(response.status()).toBe(201);
    const envelope = await response.json() as {
      data: { runId: string; mode: string; resultUrl: string };
    };
    const runId = envelope.data.runId;
    expect(runId).toMatch(/^run_fixture_[a-f0-9]{32}$/u);
    expect(envelope.data).toMatchObject({ mode: MODE, resultUrl: `/runs/${runId}/result` });
    await expect(page).toHaveURL(new RegExp(`/runs/${runId}$`, "u"));
    await assertMode();
    await expect(page.locator(".status-strip")).toContainText(runId);
    mark("one-create-request-one-run-id");

    await waitUntil(30_000);
    await expect(page.locator(".state-track")).toBeVisible();
    await expectHealthyLayout(page);
    mark("fixture-run-structure");

    await waitUntil(44_000);
    await page.locator(`a[href="/runs/${runId}/result"]`).click();
    await expect(page).toHaveURL(new RegExp(`/runs/${runId}/result$`, "u"));
    await assertMode();
    await expect(page.locator(".detail-grid")).toContainText(runId);
    await expect(page.locator(".terminal-state")).toHaveText("INCOMPLETE");
    mark("fixture-result-structure");

    await waitUntil(54_000);
    await scrollSectionIntoView(page, "素材 replacement edge");
    mark("fixture-replacement-edge-structure");

    await waitUntil(66_000);
    await scrollSectionIntoView(page, "修复与回归");
    mark("fixture-repair-regression-structure");

    await waitUntil(76_000);
    await scrollSectionIntoView(page, "Round 轨迹");
    mark("fixture-round-trace-structure");

    await waitUntil(84_000);
    await page.locator(".result-lead").scrollIntoViewIfNeeded();
    await expect(page.locator(".section-stack")).not.toContainText("PUBLISHED");
    mark("fixture-incomplete-terminal-structure");

    await waitUntil(94_000);
    await page.locator(`a[href="/p/${PUBLIC_SLUG}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/p/${PUBLIC_SLUG}$`, "u"));
    await assertMode();
    await expect(page.locator(".readonly-bar")).toContainText(PUBLIC_SLUG);
    await expect(page.locator(".detail-grid")).toContainText(runId);
    await expect(page.locator(".page-actions")).toHaveCount(0);
    mark("read-only-public-projection");

    await waitUntil(102_000);
    await scrollSectionIntoView(page, "Proof Metrics");
    mark("fixture-proof-metrics-structure");

    await waitUntil(TARGET_DURATION_MS);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "auto" }));
    await expectHealthyLayout(page);
    mark("continuous-journey-complete");
    await page.waitForTimeout(1_000);

    expect(createRequestCount).toBe(1);
    expect(new Set(milestones.map((item) => item.route))).toEqual(new Set([
      "/",
      `/runs/${runId}`,
      `/runs/${runId}/result`,
      `/p/${PUBLIC_SLUG}`
    ]));
    expect(milestones.at(-1)?.elapsedMs).toBeGreaterThanOrEqual(TARGET_DURATION_MS);
    expectNoRuntimeFailures(runtimeFailures);

    const endedAt = new Date();
    const wallClockDurationMs = Math.round(elapsedMs());
    await page.close();
    await context.close();

    const temporaryVideoPath = await video!.path();
    const videoBytes = await readFile(temporaryVideoPath);
    const videoDurationSeconds = parseWebmDurationSeconds(videoBytes);
    const browserMediaDurationSeconds = await readBrowserMediaDuration(browser, videoBytes);
    expect(videoDurationSeconds).toBeGreaterThanOrEqual(105);
    expect(videoDurationSeconds).toBeLessThan(115);
    expect(Math.abs(videoDurationSeconds - browserMediaDurationSeconds)).toBeLessThan(0.25);

    const videoPath = join(evidenceDirectory, VIDEO_NAME);
    await writeFile(videoPath, videoBytes);
    const videoSha256 = createHash("sha256").update(videoBytes).digest("hex");
    const repoRoot = resolve(import.meta.dirname, "../..");
    const relativeVideoPath = relative(repoRoot, videoPath).replaceAll("\\", "/");
    const sidecar = {
      schemaVersion: "forgeproof.demo-evidence.v1",
      classification: CLASSIFICATION,
      mode: MODE,
      phaseBGateEligible: false,
      competitionEvidence: false,
      truthBoundary: "This recording demonstrates only the Phase A OFFLINE_FIXTURE shell and cannot substantiate a live or recorded-actual run.",
      capture: {
        startedAt: startedAt.toISOString(),
        endedAt: endedAt.toISOString(),
        wallClockDurationMs,
        expectedDurationSeconds: 105,
        videoPath: relativeVideoPath,
        videoFileName: basename(videoPath),
        videoSha256,
        videoBytes: videoBytes.byteLength,
        videoDurationSeconds,
        videoDurationSource: "WEBM_EBML_TIMECODE_SCALE_AND_DURATION",
        browserMediaDurationSeconds,
        browserDurationSource: "CHROMIUM_HTML_MEDIA_METADATA",
        continuous: true,
        uncut: true,
        viewport: { width: 1440, height: 900 }
      },
      journey: {
        runId,
        publicSlug: PUBLIC_SLUG,
        createRequestCount,
        entryRoute: "/",
        singleEntry: true,
        primaryCtaCount: 1,
        singlePrimaryCta: true,
        resultTerminal: "INCOMPLETE",
        routes: ["/", `/runs/${runId}`, `/runs/${runId}/result`, `/p/${PUBLIC_SLUG}`],
        milestones
      },
      assertions: [
        "one requirement form with two fields",
        "one primary create CTA",
        "one POST /api/forgeproof/runs request",
        "one server-created run_id across Run, Result, and public projection",
        "OFFLINE_FIXTURE mode visible on every route",
        "Fixture result remains INCOMPLETE and contains no PUBLISHED claim",
        "public projection is read-only",
        "video duration independently read from WebM metadata and Chromium media metadata"
      ]
    };
    await writeFile(join(evidenceDirectory, SIDECAR_NAME), `${JSON.stringify(sidecar, null, 2)}\n`, "utf8");
    await testInfo.attach("demo-105-sidecar", {
      body: Buffer.from(JSON.stringify(sidecar, null, 2)),
      contentType: "application/json"
    });
  } finally {
    if (!page.isClosed()) await page.close();
    await context.close();
  }
});

async function scrollSectionIntoView(page: Page, heading: string): Promise<void> {
  const section = page.locator(".section-block").filter({ has: page.getByRole("heading", { name: heading }) });
  await expect(section).toHaveCount(1);
  await section.scrollIntoViewIfNeeded();
  await expect(section).toBeVisible();
}

function resolveRequiredEvidenceDirectory(): string {
  const raw = process.env.FORGEPROOF_DEMO_EVIDENCE_DIR?.trim();
  if (!raw) throw new Error("FORGEPROOF_DEMO_EVIDENCE_DIR is required when capture is enabled");
  return resolve(raw);
}

function parseWebmDurationSeconds(bytes: Buffer): number {
  const segment = findElement(bytes, 0, bytes.length, 0x18538067);
  if (!segment) throw new Error("WebM Segment element is missing");
  const info = findElement(bytes, segment.dataStart, segment.dataEnd, 0x1549a966);
  if (!info) throw new Error("WebM Info element is missing");
  const scaleElement = findElement(bytes, info.dataStart, info.dataEnd, 0x2ad7b1);
  const durationElement = findElement(bytes, info.dataStart, info.dataEnd, 0x4489);
  if (!durationElement) throw new Error("WebM Duration element is missing");
  const timecodeScale = scaleElement ? readUnsigned(bytes, scaleElement.dataStart, scaleElement.dataEnd) : 1_000_000;
  const duration = readFloat(bytes, durationElement.dataStart, durationElement.dataEnd);
  const seconds = duration * timecodeScale / 1_000_000_000;
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("WebM duration is invalid");
  return Number(seconds.toFixed(3));
}

function findElement(bytes: Buffer, start: number, end: number, wantedId: number) {
  let cursor = start;
  while (cursor < end) {
    const id = readVint(bytes, cursor, true);
    const size = readVint(bytes, cursor + id.length, false);
    const dataStart = cursor + id.length + size.length;
    const availableEnd = size.unknown ? end : dataStart + Number(size.value);
    const dataEnd = Math.min(availableEnd, end);
    if (dataStart > end || dataEnd < dataStart) throw new Error("Malformed WebM element boundary");
    if (Number(id.value) === wantedId) return { dataStart, dataEnd };
    cursor = dataEnd;
  }
  return null;
}

function readVint(bytes: Buffer, offset: number, keepMarker: boolean) {
  if (offset >= bytes.length) throw new Error("Unexpected end of WebM vint");
  const first = bytes[offset]!;
  let length = 1;
  let marker = 0x80;
  while (length <= 8 && (first & marker) === 0) {
    marker >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > bytes.length) throw new Error("Invalid WebM vint");
  let value = BigInt(keepMarker ? first : first & (marker - 1));
  for (let index = 1; index < length; index += 1) value = (value << 8n) | BigInt(bytes[offset + index]!);
  const unknownValue = (1n << BigInt(7 * length)) - 1n;
  return { length, value, unknown: !keepMarker && value === unknownValue };
}

function readUnsigned(bytes: Buffer, start: number, end: number): number {
  let value = 0n;
  for (let index = start; index < end; index += 1) value = (value << 8n) | BigInt(bytes[index]!);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error("WebM unsigned integer exceeds the safe range");
  return number;
}

function readFloat(bytes: Buffer, start: number, end: number): number {
  if (end - start === 4) return bytes.readFloatBE(start);
  if (end - start === 8) return bytes.readDoubleBE(start);
  throw new Error("WebM Duration must be a 32-bit or 64-bit float");
}

async function readBrowserMediaDuration(browser: Browser, bytes: Buffer): Promise<number> {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    const dataUrl = `data:video/webm;base64,${bytes.toString("base64")}`;
    await page.setContent(`<video id="evidence-video" preload="metadata" src="${dataUrl}"></video>`);
    const duration = await page.locator("#evidence-video").evaluate((element: HTMLVideoElement) => new Promise<number>((resolveDuration, reject) => {
      if (Number.isFinite(element.duration)) {
        resolveDuration(element.duration);
        return;
      }
      element.addEventListener("loadedmetadata", () => resolveDuration(element.duration), { once: true });
      element.addEventListener("error", () => reject(new Error("Chromium could not read recorded WebM metadata")), { once: true });
    }));
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Chromium returned an invalid media duration");
    return Number(duration.toFixed(3));
  } finally {
    await context.close();
  }
}
