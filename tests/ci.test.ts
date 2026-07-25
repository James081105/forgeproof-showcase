import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// @ts-expect-error The dependency-free CI helper intentionally ships without declarations.
import { buildShell } from "../scripts/ci/build.mjs";
// @ts-expect-error The dependency-free CI helper intentionally ships without declarations.
import { inspectE2EDependencies } from "../scripts/ci/check-e2e-dependencies.mjs";
// @ts-expect-error The dependency-free CI helper intentionally ships without declarations.
import { stages } from "../scripts/ci/run-gate.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");

test("gate includes every required stage in fail-fast order", () => {
  assert.deepEqual(stages.map((stage: { name: string }) => stage.name), [
    "typecheck",
    "tests",
    "dependency-audit",
    "secret-scan",
    "source-lock-metadata",
    "build",
    "runtime-commands",
    "e2e-dependencies",
    "e2e"
  ]);
});

test("CI exposes required gates and runs its checkout from a path containing spaces", async () => {
  const workflow = await readFile(path.join(projectRoot, ".github", "workflows", "spec-ci.yml"), "utf8");

  assert.match(workflow, /path: forgeproof checkout/u);
  assert.match(workflow, /working-directory: forgeproof checkout/u);
  for (const command of [
    "npm test",
    "npm run typecheck",
    "npm run build",
    "npm run audit:ci",
    "npm run scan:secrets",
    "npm run ops:smoke",
    "npm run test:e2e"
  ]) {
    assert.match(workflow, new RegExp(command.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
  }
});

test("static build is deterministic and contains no timestamps", async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "forgeproof-build-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const publicRoot = path.join(root, "apps", "forgeproof-shell", "public");
  await mkdir(path.join(publicRoot, "assets"), { recursive: true });
  await writeFile(path.join(publicRoot, "index.html"), "<!doctype html><title>ForgeProof</title>\n", "utf8");
  await writeFile(path.join(publicRoot, "assets", "app.js"), "export {};\n", "utf8");

  const first = await buildShell(root);
  const firstBytes = await readFile(path.join(root, "dist", "forgeproof-shell", "build-manifest.json"), "utf8");
  const second = await buildShell(root);
  const secondBytes = await readFile(path.join(root, "dist", "forgeproof-shell", "build-manifest.json"), "utf8");

  assert.deepEqual(first, second);
  assert.equal(firstBytes, secondBytes);
  assert.equal("generatedAt" in first, false);
  assert.deepEqual(first.files.map((entry: { path: string }) => entry.path), ["assets/app.js", "index.html"]);
});

test("E2E preflight verifies the declared local runner without exposing paths", async () => {
  const result = await inspectE2EDependencies({ projectRoot, requireBrowser: false });
  assert.equal(result.ok, true);
  assert.equal(result.packageDeclared, true);
  assert.deepEqual(result.errors, []);
  assert.equal(JSON.stringify(result).includes(os.homedir()), false);
});

test("private upstream checkout fails clearly without the dedicated read token", async () => {
  const workflow = await readFile(path.join(projectRoot, ".github", "workflows", "spec-ci.yml"), "utf8");
  const tokenReferences = workflow.match(/secrets\.UPSTREAM_REPO_TOKEN/gu) ?? [];

  assert.equal(tokenReferences.length, 3);
  assert.match(workflow, /Require read access to private upstream repositories/u);
  assert.match(workflow, /UPSTREAM_REPO_TOKEN must grant read-only Contents access/u);
  assert.doesNotMatch(workflow, /token:\s*\$\{\{\s*github\.token\s*\}\}/u);
});
