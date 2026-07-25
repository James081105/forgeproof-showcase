import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

interface ShellHooks {
  routeFor(pathname: string): Record<string, unknown>;
  beginPublicResultLoad(slug: string): Promise<void>;
  normalizeOfflinePublicResult(data: unknown, expectedSlug: string): unknown;
}

async function createHarness(publicData: Record<string, unknown>): Promise<{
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
      querySelector(selector: string) { return selector === "#app" ? app : null; },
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
  vm.runInNewContext(`${withoutInitialRender}\n;globalThis.__shellHooks = { routeFor, beginPublicResultLoad, normalizeOfflinePublicResult };`, context);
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
