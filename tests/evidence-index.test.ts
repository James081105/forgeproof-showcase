import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
// @ts-expect-error The validator intentionally stays plain Node.js so it can run before dependencies are installed.
import { validateEvidenceIndex } from "../scripts/validate-evidence-index.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
const committedIndexPath = resolve(repoRoot, "evidence", "index.json");

test("committed evidence index is hash-bound and fail-closed", async () => {
  assert.deepEqual(await validateEvidenceIndex({ repoRoot }), []);
});

test("missing evidence path fails validation", async () => {
  const index = await loadIndex();
  index.artifacts[0].path = "evidence/missing-proof.json";
  const errors = await validateMutation(index);
  assert.ok(errors.some((error) => error.includes("missing or unreadable path")));
});

test("evidence hash mismatch fails validation", async () => {
  const index = await loadIndex();
  index.artifacts[0].sha256 = "0".repeat(64);
  const errors = await validateMutation(index);
  assert.ok(errors.some((error) => error.includes("sha256 mismatch")));
});

test("missing evidence hash fails validation", async () => {
  const index = await loadIndex();
  delete index.artifacts[0].sha256;
  const errors = await validateMutation(index);
  assert.ok(errors.some((error) => error.includes("sha256 is required")));
});

test("fixture evidence cannot be promoted to real evidence", async () => {
  const index = await loadIndex();
  const entry = index.trackLedger.find((item: { id: string }) => item.id === "TRACK-STEP-06");
  entry.evidenceStatus = "REAL_EVIDENCE";
  entry.evidenceRefs = ["EV-OFFLINE-DEMO-SIDECAR"];
  const errors = await validateMutation(index);
  assert.ok(errors.some((error) => error.includes("cannot be promoted to REAL_EVIDENCE")));
});

test("pinned completion revision removes the null-revision promotion blocker", async () => {
  const index = await loadIndex();
  const entry = index.trackLedger.find((item: { id: string }) => item.id === "TRACK-STEP-09");
  entry.acceptanceStatus = "IMPLEMENTED";
  entry.evidenceStatus = "VERIFIED_IMPLEMENTATION";
  entry.evidenceRefs = ["EV-RECORDED-SOURCE-TEST"];
  const errors = await validateMutation(index);
  assert.equal(errors.some((error) => error.includes("completionRevision is null")), false);
});

async function loadIndex(): Promise<any> {
  return JSON.parse(await readFile(committedIndexPath, "utf8"));
}

async function validateMutation(index: any): Promise<string[]> {
  index.integrity.indexSha256 = "0".repeat(64);
  const directory = await mkdtemp(resolve(tmpdir(), "forgeproof-evidence-index-"));
  const indexPath = resolve(directory, "index.json");
  await writeFile(indexPath, `${JSON.stringify(index, null, 2)}\n`, "utf8");
  return validateEvidenceIndex({ repoRoot, indexPath });
}
