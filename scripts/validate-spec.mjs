import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const loadJson = async (relativePath) =>
  JSON.parse(await readFile(path.join(root, relativePath), "utf8"));

const cases = [
  ["schemas/run-manifest.v1.schema.json", "examples/run-manifest.example.json"],
  ["schemas/forgeproof-proof.v1.schema.json", "examples/forgeproof-proof.example.json"],
  ["schemas/task-envelope.v1.schema.json", "examples/task-envelope.example.json"]
];

const ajv = new Ajv2020({ allErrors: true, strict: true });

for (const [schemaPath, examplePath] of cases) {
  const schema = await loadJson(schemaPath);
  const example = await loadJson(examplePath);
  const validate = ajv.compile(schema);
  assert.equal(
    validate(example),
    true,
    `${examplePath} failed ${schemaPath}: ${JSON.stringify(validate.errors)}`
  );
  process.stdout.write(`schema ok: ${examplePath}\n`);
}

const manifest = await loadJson("examples/run-manifest.example.json");
const proof = await loadJson("examples/forgeproof-proof.example.json");
const task = await loadJson("examples/task-envelope.example.json");
const sourceLock = await loadJson("SOURCE_LOCK.json");

const states = [
  "PREFLIGHT", "INGEST", "DECOMPOSE", "BUILD", "RENDER", "VERIFY",
  "TRIAGE", "REPAIR", "REGRESSION", "CHECKPOINT", "ACCEPT", "ESCALATE"
];

assert.equal([...manifest.input.requirementCard].length <= 100, true);
assert.deepEqual(new Set(manifest.stateCoverage.implemented), new Set(states));
assert.equal(manifest.stateCoverage.terminal, "ACCEPT");
assert.equal(new Set(manifest.stateCoverage.visited).size, 11);
assert.equal(manifest.stateCoverage.visited.includes("ESCALATE"), false);
assert.equal(manifest.rounds.length >= 3, true);
assert.equal(manifest.longRun.humanEventsBetweenRounds, 0);
assert.equal(proof.runId, manifest.runId);
assert.equal(proof.sourceMode, "OFFLINE_FIXTURE");
assert.equal(proof.metrics.autonomousRounds, manifest.rounds.length);
assert.equal(proof.metrics.unattendedMinutes, manifest.longRun.unattendedMinutes);
assert.equal(proof.metrics.humanEventsBetweenRounds, 0);
assert.equal(task.maxChildren <= 3, true);
assert.equal(task.model, "gpt-5.6-sol");
assert.equal(
  sourceLock.sources.buildPassportPro.integrationTargetRevision,
  "8e83fa9dda72b5a509b39457155eac45da4cebcb"
);
assert.equal(sourceLock.primaryRepository, "https://github.com/AdventureX-Ciallo/forgeproof");
assert.equal(
  sourceLock.sources.evoforge.developmentRevision,
  "a47168bf074e48964b9cf95065661c1385c4d5b4"
);
assert.equal(
  sourceLock.sources.evoforge.observedReferenceRevision,
  "6ee39f9863b5268a154c4a88e8646fe636a356a6"
);
assert.equal(sourceLock.sources.evoforge.completionRevision, "6ee39f9863b5268a154c4a88e8646fe636a356a6");
assert.equal(sourceLock.sources.evoforge.implementationStatus, "PHASE_B_STATE_CHAIN_COMPLETE");
assert.equal(sourceLock.truthBoundary.currentIntegrationMode, "LIVE");

const markdownFiles = [
  "README.md",
  "AGENTS.md",
  ...(await readdir(path.join(root, "docs"), { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => path.join("docs", entry.name))
];
const localLinkPattern = /\[[^\]]+\]\((?!https?:\/\/|#)([^)#]+)(?:#[^)]+)?\)/g;
for (const markdownPath of markdownFiles) {
  const markdown = await readFile(path.join(root, markdownPath), "utf8");
  for (const match of markdown.matchAll(localLinkPattern)) {
    const target = path.resolve(path.dirname(path.join(root, markdownPath)), match[1]);
    await access(target);
  }
}

process.stdout.write("semantic checks ok\n");
process.stdout.write("markdown links ok\n");
