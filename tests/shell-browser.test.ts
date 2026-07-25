import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

interface ShellHooks {
  routeFor(pathname: string): Record<string, unknown>;
  beginPublicResultLoad(slug: string): Promise<void>;
  normalizeOfflinePublicResult(data: unknown, expectedSlug: string): unknown;
  normalizeEvidenceRun(data: unknown): unknown;
  evidenceRunSection(data: unknown): string;
  fetchRecordedEvidenceSummary(): Promise<unknown>;
  beginDemoLoad(): Promise<void>;
  demoEvidencePanel(state: Record<string, unknown>): string;
}

async function createHarness(publicData: Record<string, unknown>, runtimeConfig?: Record<string, unknown>): Promise<{
  app: { innerHTML: string };
  hooks: ShellHooks;
  requests: string[];
  sessionReads: () => number;
}> {
  const path = join(process.cwd(), "apps", "forgeproof-shell", "public", "app.js");
  const source = await readFile(path, "utf8");
  const withoutInitialRender = source.replace(/\brender\(\);\s*$/u, "");
  assert.notEqual(withoutInitialRender, source, "app.js must end with its initial render call");

  const app = { innerHTML: "" };
  const requests: string[] = [];
  let reads = 0;
  const context: Record<string, unknown> = {
    __FORGEPROOF_RUNTIME__: runtimeConfig,
    AbortController,
    Response,
    URL,
    console,
    fetch: async (input: string) => {
      requests.push(input);
      return new Response(JSON.stringify({ data: publicData }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    },
    document: {
      querySelector(selector: string) {
        if (selector === "#app") return app;
        if (["#demo-reset", "#reset-state", "#reset-error"].includes(selector)) {
          return { addEventListener() {}, disabled: false, textContent: "" };
        }
        return null;
      },
      addEventListener() {},
      body: { append() {} },
      createElement() { return { className: "", textContent: "", remove() {} }; }
    },
    sessionStorage: {
      getItem() {
        reads += 1;
        throw new Error("public route must not read sessionStorage");
      },
      setItem() {},
      removeItem() {}
    },
    window: {
      addEventListener() {},
      clearTimeout,
      history: { pushState() {} },
      location: {
        href: "http://forgeproof.local/p/fixture-proof-shell",
        origin: "http://forgeproof.local",
        pathname: "/p/fixture-proof-shell"
      },
      scrollTo() {},
      setTimeout
    }
  };
  vm.runInNewContext(`${withoutInitialRender}\n;globalThis.__shellHooks = { routeFor, beginPublicResultLoad, normalizeOfflinePublicResult, normalizeEvidenceRun, evidenceRunSection, fetchRecordedEvidenceSummary, beginDemoLoad, demoEvidencePanel };`, context);
  return {
    app,
    hooks: context.__shellHooks as ShellHooks,
    requests,
    sessionReads: () => reads
  };
}

function publicFixture(slug = "fixture-proof-shell"): Record<string, unknown> {
  return {
    slug,
    run: {
      runId: "run_fixture_01",
      mode: "OFFLINE_FIXTURE",
      status: "ACCEPT",
      terminalStatus: "ACCEPT",
      round: 1,
      timing: null,
      cost: null,
      findings: []
    },
    finalArtifact: null,
    rounds: [],
    repairs: [],
    longRun: null,
    proof: {
      runId: "run_fixture_01",
      sourceMode: "OFFLINE_FIXTURE",
      manifestHash: "a".repeat(64),
      valid: true,
      metrics: { finalGatePassed: 0 },
      claims: [{ claimKey: "autonomous_loop", status: "INCOMPLETE", ruleVersion: "1", evidenceRefs: [] }],
      validationErrors: []
    },
    passport: null
  };
}

test("public browser route validates slug without substituting a session run", async () => {
  const harness = await createHarness(publicFixture());
  const publicRoute = harness.hooks.routeFor("/p/fixture-proof-shell");
  assert.equal(publicRoute.name, "public");
  assert.equal(publicRoute.slug, "fixture-proof-shell");
  assert.equal(harness.hooks.routeFor("/p/ab").name, "not-found");
  assert.equal(harness.hooks.routeFor("/p/fixture~proof").name, "not-found");

  await harness.hooks.beginPublicResultLoad("fixture-proof-shell");
  assert.deepEqual(harness.requests, ["/api/forgeproof/public/fixture-proof-shell"]);
  assert.equal(harness.sessionReads(), 0);
  assert.match(harness.app.innerHTML, /run_fixture_01/u);
  assert.match(harness.app.innerHTML, /fixture-proof-shell/u);
});

test("public browser normalization binds the response to the requested slug", async () => {
  const harness = await createHarness(publicFixture("different-proof"));
  assert.throws(
    () => harness.hooks.normalizeOfflinePublicResult(publicFixture("different-proof"), "requested-proof"),
    (error: unknown) => typeof error === "object" && error !== null &&
      "code" in error && error.code === "RESPONSE_INVALID"
  );
});

test("recorded result renders durable v4 facts, curve, tail, downloads, and converter rejection", async () => {
  const runtime = {
    schemaVersion: "forgeproof.runtime-config.v1",
    sourceMode: "RECORDED_ACTUAL_RUN",
    evidenceClassification: "RECORDED_ACTUAL_RUN"
  };
  const harness = await createHarness({}, runtime);
  const normalized = harness.hooks.normalizeEvidenceRun({
    classification: "RECORDED_ACTUAL_RUN",
    status: "COMPLETED",
    durationMs: 3_600_007,
    eventCount: 715,
    metricCount: 712,
    recoveryCount: 1,
    maximumObservedGapMs: 10_943,
    totalCost: 0,
    eventHeadHash: "a".repeat(64),
    reportSha256: "b".repeat(64),
    converter: {
      status: "REJECTED",
      code: "EVO_FINAL_CANDIDATE_MISMATCH",
      message: "TerminalRecord points at the initial HTML <not-final>."
    },
    series: [
      { elapsedMs: 0, eventCount: 1, metricCount: 1, recoveryCount: 0 },
      { elapsedMs: 3_600_007, eventCount: 715, metricCount: 712, recoveryCount: 1 }
    ],
    logTail: [
      { seq: 297, kind: "RECOVERY", wallClockMs: 1_000, message: "PID 33824 -> 42500" },
      { seq: 715, kind: "COMPLETED", wallClockMs: 3_600_007, message: "deadline unchanged" }
    ],
    downloads: [
      { label: "原始事件", kind: "JSONL", url: "/api/forgeproof/runs/v4/evidence/events" },
      { label: "外部链接", kind: "BAD", url: "https://evil.invalid/log" }
    ]
  });
  const html = harness.hooks.evidenceRunSection(normalized);

  assert.match(html, /RECORDED_ACTUAL_RUN/u);
  assert.match(html, /3600007 ms/u);
  assert.match(html, /715 \/ 712/u);
  assert.match(html, /EVO_FINAL_CANDIDATE_MISMATCH/u);
  assert.match(html, /CONVERTER REJECTED/u);
  assert.match(html, /60 分钟连续运行与恢复事实/u);
  assert.match(html, /PID 33824 -&gt; 42500/u);
  assert.match(html, /points="/u);
  assert.match(html, /\/api\/forgeproof\/runs\/v4\/evidence\/events/u);
  assert.doesNotMatch(html, /evil\.invalid/u);
  assert.doesNotMatch(html, /<not-final>/u);
  assert.match(html, /&lt;not-final&gt;/u);
  assert.doesNotMatch(html, />VERIFIED</u);
  assert.doesNotMatch(html, /Phase B PASS/u);
});

test("recorded evidence UI rejects wrong classification and unsafe downloads", async () => {
  const runtime = {
    schemaVersion: "forgeproof.runtime-config.v1",
    sourceMode: "RECORDED_ACTUAL_RUN",
    evidenceClassification: "RECORDED_ACTUAL_RUN"
  };
  const harness = await createHarness({}, runtime);
  assert.equal(harness.hooks.normalizeEvidenceRun({ classification: "OFFLINE_FIXTURE" }), null);
  const normalized = harness.hooks.normalizeEvidenceRun({
    classification: "RECORDED_ACTUAL_RUN",
    downloads: [
      { label: "javascript", url: "javascript:alert(1)" },
      { label: "traversal", url: "/api/forgeproof/../../secret" }
    ]
  }) as { downloads: unknown[] };
  assert.deepEqual(normalized.downloads, []);

  const css = await readFile(join(process.cwd(), "apps", "forgeproof-shell", "public", "styles.css"), "utf8");
  assert.match(css, /@media \(max-width: 680px\)[\s\S]*\.evidence-summary-grid,[\s\S]*grid-template-columns: 1fr/u);
  assert.match(css, /\.log-message\s*\{\s*grid-column: 1 \/ -1;/u);
});

test("demo loads rejected v4 summary directly without requiring RecordedActualRunSource", async () => {
  const summary = {
    classification: "RECORDED_ACTUAL_RUN",
    status: "COMPLETED",
    durationMs: 3_600_007,
    eventCount: 715,
    metricCount: 712,
    recoveryCount: 1,
    converter: {
      status: "REJECTED",
      code: "EVO_FINAL_CANDIDATE_MISMATCH",
      message: "Final candidate mismatch"
    },
    series: [
      { elapsedMs: 0, eventCount: 1 },
      { elapsedMs: 3_600_007, eventCount: 715 }
    ],
    logTail: [{ seq: 297, kind: "RECOVERY", message: "PID changed" }],
    downloads: [{ label: "events", kind: "JSONL", url: "/api/forgeproof/recorded-run/events?tail=500" }]
  };
  const harness = await createHarness(summary, {
    schemaVersion: "forgeproof.runtime-config.v1",
    recordedEvidenceAvailable: true
  });
  const evidence = await harness.hooks.fetchRecordedEvidenceSummary();
  const html = harness.hooks.demoEvidencePanel({ phase: "loaded", data: evidence });

  assert.deepEqual(harness.requests, ["/api/forgeproof/recorded-run/summary"]);
  assert.match(html, /v4 连续运行日志/u);
  assert.match(html, /3600007 ms/u);
  assert.match(html, /CONVERTER REJECTED/u);
  assert.match(html, /\/api\/forgeproof\/recorded-run\/events\?tail=500/u);
  assert.doesNotMatch(html, /OFFLINE_FIXTURE 强制|Fixture 数据/u);
});

test("demo skips the recorded evidence API when no evidence source is installed", async () => {
  const harness = await createHarness({});
  await harness.hooks.beginDemoLoad();

  assert.deepEqual(harness.requests, []);
  assert.match(harness.app.innerHTML, /NOT CONFIGURED/u);
  assert.match(harness.app.innerHTML, /role="status"/u);
  assert.doesNotMatch(harness.hooks.demoEvidencePanel({ phase: "unavailable" }), /role="alert"/u);
});

test("demo evidence failure is explicit and never substitutes fixture facts", async () => {
  const harness = await createHarness({ classification: "OFFLINE_FIXTURE", durationMs: 3_600_007 });
  let rejection: unknown;
  try {
    await harness.hooks.fetchRecordedEvidenceSummary();
  } catch (error) {
    rejection = error;
  }
  assert.equal(typeof rejection, "object");
  assert.equal((rejection as { code?: string }).code, "RESPONSE_INVALID");
  const html = harness.hooks.demoEvidencePanel({
    phase: "error",
    error: rejection
  });
  assert.match(html, /v4 日志未配置或读取失败/u);
  assert.match(html, /未使用 Fixture 数据替代/u);
  assert.match(html, /RESPONSE_INVALID/u);
  assert.doesNotMatch(html, /3600007/u);

  const appSource = await readFile(join(process.cwd(), "apps", "forgeproof-shell", "public", "app.js"), "utf8");
  assert.match(appSource, /route\.name === "demo"\) beginDemoLoad\(\)/u);
});
