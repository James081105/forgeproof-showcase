import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const IMPLEMENTATION_STATUSES = new Set(["IMPLEMENTED", "PARTIAL", "NOT_IMPLEMENTED", "EXTERNAL_INPUT_REQUIRED"]);
const EVIDENCE_STATUSES = new Set(["VERIFIED_IMPLEMENTATION", "REAL_EVIDENCE", "FIXTURE_ONLY", "MISSING", "BLOCKED", "待官方确认"]);
const ACCEPTANCE_STATUSES = new Set(["IMPLEMENTED", "UNPROVEN", "FAIL", "BLOCKED", "待官方确认"]);
const REAL_CLASSES = new Set(["REAL_RUN", "HUMAN_ATTESTATION", "OFFICIAL_RECORD"]);
const NON_REAL_CLASSES = new Set(["OFFLINE_FIXTURE", "TEST_FIXTURE", "NON_COMPETITION", "SOURCE_FACT"]);
const PROMOTION_FORBIDDEN_CLASSES = new Set(["OFFLINE_FIXTURE", "TEST_FIXTURE", "NON_COMPETITION"]);

export async function validateEvidenceIndex({ repoRoot, indexPath = resolve(repoRoot, "evidence", "index.json") }) {
  const errors = [];
  let index;
  try {
    index = JSON.parse(await readFile(indexPath, "utf8"));
  } catch (error) {
    return [`index is unreadable or invalid JSON: ${error.message}`];
  }

  if (index.schemaVersion !== "forgeproof.evidence-index.v2") errors.push("schemaVersion must be forgeproof.evidence-index.v2");
  if (!/^[a-f0-9]{40}$/u.test(index.baseRevision ?? "")) errors.push("baseRevision must be a full 40-character commit SHA");
  if (!Array.isArray(index.artifacts) || index.artifacts.length === 0) errors.push("artifacts must be a non-empty array");

  const artifactMap = new Map();
  for (const artifact of index.artifacts ?? []) {
    if (!artifact?.id || artifactMap.has(artifact.id)) {
      errors.push(`artifact id is missing or duplicated: ${artifact?.id ?? "<missing>"}`);
      continue;
    }
    artifactMap.set(artifact.id, artifact);
    if (typeof artifact.path !== "string" || artifact.path.length === 0) {
      errors.push(`${artifact.id}: path is required`);
      continue;
    }
    if (isAbsolute(artifact.path) || artifact.path.split(/[\\/]/u).includes("..")) {
      errors.push(`${artifact.id}: path must be repository-relative and may not escape`);
      continue;
    }
    if (!/^[a-f0-9]{64}$/u.test(artifact.sha256 ?? "")) errors.push(`${artifact.id}: sha256 is required and must be 64 lowercase hex characters`);
    if (!NON_REAL_CLASSES.has(artifact.evidenceClass) && !REAL_CLASSES.has(artifact.evidenceClass)) {
      errors.push(`${artifact.id}: unsupported evidenceClass ${artifact.evidenceClass ?? "<missing>"}`);
    }
    const absolutePath = resolve(repoRoot, artifact.path);
    const escaped = relative(repoRoot, absolutePath);
    if (escaped.startsWith(`..${sep}`) || escaped === "..") {
      errors.push(`${artifact.id}: resolved path escapes repository`);
      continue;
    }
    try {
      const metadata = await stat(absolutePath);
      if (!metadata.isFile()) {
        errors.push(`${artifact.id}: path must identify a file, not a directory`);
        continue;
      }
      const bytes = await readFile(absolutePath);
      let hashInput;
      if (artifact.hashMode === "RAW_BYTES") hashInput = bytes;
      else if (artifact.hashMode === "UTF8_LF") hashInput = Buffer.from(bytes.toString("utf8").replace(/\r\n?/gu, "\n"), "utf8");
      else {
        errors.push(`${artifact.id}: hashMode must be RAW_BYTES or UTF8_LF`);
        continue;
      }
      const digest = createHash("sha256").update(hashInput).digest("hex");
      if (digest !== artifact.sha256) errors.push(`${artifact.id}: sha256 mismatch for ${artifact.path}`);
    } catch (error) {
      errors.push(`${artifact.id}: missing or unreadable path ${artifact.path}: ${error.message}`);
    }
  }

  let sourceLock;
  try {
    sourceLock = JSON.parse(await readFile(resolve(repoRoot, "SOURCE_LOCK.json"), "utf8"));
  } catch (error) {
    errors.push(`SOURCE_LOCK.json is unreadable: ${error.message}`);
  }

  const ledgers = [
    ["implementationLedger", index.implementationLedger],
    ["trackLedger", index.trackLedger],
    ["officialConfirmations", index.officialConfirmations]
  ];
  const ids = new Set();
  for (const [ledgerName, entries] of ledgers) {
    if (!Array.isArray(entries)) {
      errors.push(`${ledgerName} must be an array`);
      continue;
    }
    for (const entry of entries) {
      const label = entry?.id ?? `${ledgerName}:<missing>`;
      if (!entry?.id || ids.has(entry.id)) errors.push(`${label}: id is missing or duplicated`);
      else ids.add(entry.id);
      if (!IMPLEMENTATION_STATUSES.has(entry.implementationStatus)) errors.push(`${label}: invalid implementationStatus`);
      if (!EVIDENCE_STATUSES.has(entry.evidenceStatus)) errors.push(`${label}: invalid evidenceStatus`);
      if (!ACCEPTANCE_STATUSES.has(entry.acceptanceStatus)) errors.push(`${label}: invalid acceptanceStatus`);
      if (!Array.isArray(entry.evidenceRefs)) errors.push(`${label}: evidenceRefs must be an array`);
      const artifacts = (entry.evidenceRefs ?? []).map((ref) => {
        if (!artifactMap.has(ref)) errors.push(`${label}: unknown evidence reference ${ref}`);
        return artifactMap.get(ref);
      }).filter(Boolean);
      if (["VERIFIED_IMPLEMENTATION", "REAL_EVIDENCE"].includes(entry.evidenceStatus) && artifacts.length === 0) {
        errors.push(`${label}: ${entry.evidenceStatus} requires at least one hash-bound evidence file`);
      }
      if (entry.evidenceStatus === "REAL_EVIDENCE" && !artifacts.some((artifact) => REAL_CLASSES.has(artifact.evidenceClass))) {
        errors.push(`${label}: REAL_EVIDENCE requires REAL_RUN, HUMAN_ATTESTATION, or OFFICIAL_RECORD evidence`);
      }
      if (entry.evidenceStatus === "REAL_EVIDENCE" && artifacts.some((artifact) => PROMOTION_FORBIDDEN_CLASSES.has(artifact.evidenceClass))) {
        errors.push(`${label}: fixture and non-competition files cannot be promoted to REAL_EVIDENCE`);
      }
      if (entry.acceptanceStatus === "IMPLEMENTED" && entry.evidenceStatus !== "VERIFIED_IMPLEMENTATION") {
        errors.push(`${label}: IMPLEMENTED acceptance must be backed by VERIFIED_IMPLEMENTATION`);
      }
      if (entry.acceptanceStatus === "BLOCKED" && (!Array.isArray(entry.blockedBy) || entry.blockedBy.length === 0)) {
        errors.push(`${label}: BLOCKED requires blockedBy`);
      }
      if (entry.acceptanceStatus === "待官方确认" && entry.evidenceStatus !== "待官方确认") {
        errors.push(`${label}: pending official confirmation must use the same evidence status`);
      }
      if (entry.evidenceStatus === "REAL_EVIDENCE" && Array.isArray(entry.requiredEvidenceTypes)) {
        for (const requiredType of entry.requiredEvidenceTypes) {
          if (!artifacts.some((artifact) => artifact.evidenceType === requiredType)) errors.push(`${label}: missing required real evidence type ${requiredType}`);
        }
      }
    }
  }

  const completionRevision = sourceLock?.sources?.evoforge?.completionRevision;
  if (completionRevision == null) {
    for (const entry of index.trackLedger ?? []) {
      if (entry.requiresCompletionRevision && (entry.evidenceStatus === "REAL_EVIDENCE" || entry.acceptanceStatus === "IMPLEMENTED")) {
        errors.push(`${entry.id}: completionRevision is null, so live evidence or acceptance cannot be claimed`);
      }
    }
  }

  const expectedIndexHash = index.integrity?.indexSha256;
  if (!/^[a-f0-9]{64}$/u.test(expectedIndexHash ?? "")) {
    errors.push("integrity.indexSha256 is required");
  } else {
    const canonical = structuredClone(index);
    delete canonical.integrity.indexSha256;
    const actualIndexHash = createHash("sha256").update(`${JSON.stringify(canonical, null, 2)}\n`).digest("hex");
    if (actualIndexHash !== expectedIndexHash) errors.push("integrity.indexSha256 mismatch");
  }
  return errors;
}

async function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const errors = await validateEvidenceIndex({ repoRoot });
  if (errors.length > 0) {
    process.stderr.write(`evidence index validation failed (${errors.length}):\n${errors.map((error) => `- ${error}`).join("\n")}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write("evidence index validation passed: paths, hashes, classifications, references, and source-lock gates are consistent\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
