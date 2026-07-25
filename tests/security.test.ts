import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

// @ts-expect-error The dependency-free production CLI intentionally ships without declarations.
import { formatFinding, scanText, scanTree } from "../scripts/secret-scan.mjs";
// @ts-expect-error The dependency-free production CLI intentionally ships without declarations.
import { validateSourceLock, verifyCheckout } from "../scripts/check-upstreams.mjs";

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(import.meta.dirname, "..");

interface SecretFinding {
  ruleId: string;
  path: string;
  line: number;
}

async function temporaryDirectory(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

function utf16be(value: string): Buffer {
  const bytes = Buffer.from(value, "utf16le");
  for (let index = 0; index < bytes.length; index += 2) {
    const first = bytes[index]!;
    bytes[index] = bytes[index + 1]!;
    bytes[index + 1] = first;
  }
  return bytes;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipExtra(fieldId: number, content: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt16LE(fieldId, 0);
  header.writeUInt16LE(content.length, 2);
  return Buffer.concat([header, content]);
}

function metadataZip(value: string): Buffer {
  const name = Buffer.from(`sk-${"q".repeat(24)}.txt`, "utf8");
  const content = Buffer.from("benign fixture\n", "utf8");
  const localExtra = zipExtra(0xcafe, Buffer.from(`BPP_TEAM_TOKEN=${value}`, "utf8"));
  const centralExtra = zipExtra(0xbeef, Buffer.from(`STEPFUN_API_KEY=${value}`, "utf8"));
  const entryComment = Buffer.from(`password=${value}`, "utf8");
  const archiveComment = Buffer.from(`clientSecret=${value}`, "utf8");
  const trailingSlack = Buffer.from(`authorization=${value}`, "utf8");
  const checksum = crc32(content);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x800, 6);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(localExtra.length, 28);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x800, 8);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt16LE(centralExtra.length, 30);
  central.writeUInt16LE(entryComment.length, 32);

  const centralOffset = local.length + name.length + localExtra.length + content.length;
  const centralSize = central.length + name.length + centralExtra.length + entryComment.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  eocd.writeUInt16LE(archiveComment.length, 20);

  return Buffer.concat([
    local, name, localExtra, content,
    central, name, centralExtra, entryComment,
    eocd, archiveComment, trailingSlack
  ]);
}

async function createRepository(root: string, slug: string): Promise<string> {
  await mkdir(root, { recursive: true });
  await execFileAsync("git", ["init", "--quiet", root], { windowsHide: true });
  await execFileAsync("git", ["-C", root, "config", "user.name", "ForgeProof Test"], { windowsHide: true });
  await execFileAsync("git", ["-C", root, "config", "user.email", "test@invalid.example"], { windowsHide: true });
  await writeFile(path.join(root, "README.md"), "fixture\n", "utf8");
  await execFileAsync("git", ["-C", root, "add", "README.md"], { windowsHide: true });
  await execFileAsync("git", ["-C", root, "commit", "--quiet", "-m", "fixture"], { windowsHide: true });
  await execFileAsync("git", ["-C", root, "remote", "add", "origin", `https://github.com/${slug}.git`], { windowsHide: true });
  const { stdout } = await execFileAsync("git", ["-C", root, "rev-parse", "HEAD"], {
    encoding: "utf8",
    windowsHide: true
  });
  return stdout.trim();
}

test("secret scan is deterministic, redacted, and scans browser code plus config", async (context) => {
  const root = await temporaryDirectory("forgeproof-secret-scan-");
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".git"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "package"), { recursive: true });
  await mkdir(path.join(root, "dist", "assets"), { recursive: true });
  await mkdir(path.join(root, "config"), { recursive: true });
  await mkdir(path.join(root, "evidence", "screenshots"), { recursive: true });

  const browserSecret = "sk-" + "a".repeat(24);
  const configSecret = "b".repeat(32);
  const privateAddress = ["192", "168", "1", "8"].join(".");
  const sensitiveName = ["to", "ken"].join("");
  await writeFile(path.join(root, ".git", "ignored.txt"), `${sensitiveName}=${"c".repeat(32)}\n`, "utf8");
  await writeFile(path.join(root, "node_modules", "package", "ignored.js"), `${sensitiveName}=${"d".repeat(32)}\n`, "utf8");
  await writeFile(
    path.join(root, "dist", "assets", "browser.js"),
    `window.key="${browserSecret}";\nwindow.api="http://${privateAddress}:9000";\n`,
    "utf8"
  );
  await writeFile(path.join(root, "config", "runtime.json"), `${JSON.stringify({ [sensitiveName]: configSecret })}\n`, "utf8");
  await writeFile(path.join(root, "evidence", "screenshots", "capture.png"), Buffer.from([0, 1, 2, 3]));

  const first = await scanTree(root);
  const second = await scanTree(root);
  assert.deepEqual(first, second);
  assert.equal(first.evidenceBinariesSkipped, 1);
  assert.deepEqual(first.findings.map((finding: SecretFinding) => finding.path), [
    "config/runtime.json",
    "dist/assets/browser.js",
    "dist/assets/browser.js"
  ]);
  const output = first.findings.map(formatFinding).join("\n");
  assert.equal(output.includes(browserSecret), false);
  assert.equal(output.includes(configSecret), false);
  assert.equal(JSON.stringify(first).includes(browserSecret), false);
  assert.equal(JSON.stringify(first).includes(configSecret), false);

  const cli = spawnSync(process.execPath, [path.join(projectRoot, "scripts", "secret-scan.mjs"), root], {
    encoding: "utf8",
    windowsHide: true
  });
  assert.equal(cli.status, 1);
  assert.equal(cli.stderr.includes(browserSecret), false);
  assert.equal(cli.stderr.includes(configSecret), false);
  assert.match(cli.stderr, /secret scan failed: 3 finding\(s\)/);
});

test("secret scan accepts empty and environment-backed example settings", () => {
  const teamToken = ["BPP_TEAM_", "TOKEN"].join("");
  const apiKey = ["STEPFUN_API_", "KEY"].join("");
  const privateEndpoint = ["PRIVATE_", "ENDPOINT"].join("");
  const findings = scanText(".env.example", [
    `${teamToken}=`,
    `${apiKey}=\${${apiKey}}`,
    `const credential = process.env.${teamToken};`,
    `${privateEndpoint}=http://127.0.0.1:4174`
  ].join("\n"));
  assert.deepEqual(findings, []);
});

test("secret scan distinguishes runtime lease tokens from hardcoded string values", () => {
  const secretName = ["to", "ken"].join("");
  const hardcodedValue = ["hardcoded", "browser", "credential", "value"].join("-");
  assert.deepEqual(scanText("lease.ts", [
    "interface Lease { token: string }",
    "const lease = { token: randomUUID() };",
    'const headers = { "x-bpp-token": this.#teamToken };',
    "function renew(token: string) { return token; }"
  ].join("\n")), []);
  assert.equal(scanText("browser.js", `const ${secretName} = ${JSON.stringify(hardcodedValue)};`).length, 1);
  assert.equal(scanText(".env", `${secretName.toUpperCase()}=${"a".repeat(32)}`).length, 1);
});

test("secret scan decodes bounded UTF-16 text variants outside evidence directories", async (context) => {
  const root = await temporaryDirectory("forgeproof-secret-utf16-");
  context.after(() => rm(root, { recursive: true, force: true }));
  const config = path.join(root, "config");
  await mkdir(config, { recursive: true });
  const key = ["BPP", "TEAM", "TOKEN"].join("_");
  const value = ["utf16", "credential", "fixture", "material"].join("-");
  const text = `${key}=${value}\n`;

  await writeFile(
    path.join(config, "bom-le.env"),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")])
  );
  await writeFile(
    path.join(config, "bom-be.env"),
    Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be(text)])
  );
  await writeFile(path.join(config, "heuristic-le.env"), Buffer.from(text, "utf16le"));
  await writeFile(path.join(config, "heuristic-be.env"), utf16be(text));
  await writeFile(path.join(config, "binary-control.dat"), Buffer.from([0, 1, 0, 2, 0, 3, 0, 4]));

  const result = await scanTree(root);
  assert.deepEqual(result.findings.map((finding: SecretFinding) => finding.path), [
    "config/bom-be.env",
    "config/bom-le.env",
    "config/heuristic-be.env",
    "config/heuristic-le.env"
  ]);
  assert.ok(result.findings.every((finding: SecretFinding) => finding.ruleId === "HARDCODED_SECRET"));
  assert.equal(JSON.stringify(result).includes(value), false);
});

test("secret scan covers structured ZIP metadata and trailing slack without leaking filenames", async (context) => {
  const root = await temporaryDirectory("forgeproof-secret-zip-metadata-");
  context.after(() => rm(root, { recursive: true, force: true }));
  const evidence = path.join(root, "evidence");
  await mkdir(evidence, { recursive: true });
  const value = ["zip", "metadata", "credential", "fixture"].join("-");
  const sensitiveName = `sk-${"q".repeat(24)}.txt`;
  await writeFile(path.join(evidence, "session.trace"), metadataZip(value));

  const result = await scanTree(root);
  assert.equal(result.evidenceBinariesScanned, 1);
  assert.equal(result.evidenceBinariesSkipped, 0);
  assert.deepEqual(result.findings.map((finding: SecretFinding) => finding.path), [
    "evidence/session.trace!/__metadata/archive-comment",
    "evidence/session.trace!/__metadata/entry-001-central-extra-001",
    "evidence/session.trace!/__metadata/entry-001-central-name",
    "evidence/session.trace!/__metadata/entry-001-comment",
    "evidence/session.trace!/__metadata/entry-001-local-extra-001",
    "evidence/session.trace!/__metadata/entry-001-local-name",
    "evidence/session.trace!/__metadata/trailing-slack"
  ]);
  assert.equal(result.findings.some((finding: SecretFinding) => finding.path.includes(sensitiveName)), false);
  assert.equal(JSON.stringify(result).includes(value), false);
  assert.equal(JSON.stringify(result).includes(sensitiveName), false);
});

test("the repository passes its own secret scan", async () => {
  const result = await scanTree(projectRoot);
  assert.deepEqual(result.findings, []);
});

test("source lock keeps Phase A available while an unpinned completion blocks Phase B", () => {
  const developmentRevision = "a".repeat(40);
  const observedRevision = "c".repeat(40);
  const lock = validateSourceLock({
    schemaVersion: "forgeproof.source-lock.v1",
    sources: {
      evoforge: {
        repository: "https://github.com/example/evoforge",
        observedReferenceRevision: observedRevision,
        developmentRevision,
        completionRevision: null
      },
      buildPassportPro: {
        repository: "https://github.com/example/build-passport",
        integrationTargetRevision: "b".repeat(40)
      }
    }
  });
  assert.equal(lock.phaseBBlocked, true);
  assert.equal(lock.evoDevelopmentRevision, developmentRevision);
  assert.equal(lock.evoObservedRevision, observedRevision);
});

test("source lock rejects a malformed observed EvoForge revision", () => {
  assert.throws(() => validateSourceLock({
    schemaVersion: "forgeproof.source-lock.v1",
    sources: {
      evoforge: {
        repository: "https://github.com/example/evoforge",
        observedReferenceRevision: "not-a-git-sha",
        developmentRevision: "c".repeat(40),
        completionRevision: null
      },
      buildPassportPro: {
        repository: "https://github.com/example/build-passport",
        integrationTargetRevision: "b".repeat(40)
      }
    }
  }), /observedReferenceRevision must be a lowercase 40-character Git SHA/);
});

test("upstream checkout verifies directory identity, origin, and exact HEAD", async (context) => {
  const parent = await temporaryDirectory("forgeproof-upstream-");
  context.after(() => rm(parent, { recursive: true, force: true }));
  const repository = path.join(parent, "evoforge");
  const revision = await createRepository(repository, "example/evoforge");

  await verifyCheckout(repository, {
    label: "EvoForge",
    repository: "example/evoforge",
    requiredRevision: revision
  });
  await assert.rejects(() => verifyCheckout(repository, {
    label: "EvoForge",
    repository: "example/other",
    requiredRevision: revision
  }), /origin does not match SOURCE_LOCK/);
  await assert.rejects(() => verifyCheckout(repository, {
    label: "EvoForge",
    repository: "example/evoforge",
    requiredRevision: "f".repeat(40)
  }), /Git repository check failed/);
});

test("upstream checkout rejects tracked changes but permits unrelated untracked files", async (context) => {
  const parent = await temporaryDirectory("forgeproof-upstream-clean-");
  context.after(() => rm(parent, { recursive: true, force: true }));
  const repository = path.join(parent, "evoforge");
  const revision = await createRepository(repository, "example/evoforge");
  const expected = {
    label: "EvoForge",
    repository: "example/evoforge",
    requiredRevision: revision
  };

  await writeFile(path.join(repository, "README.md"), "tracked change\n", "utf8");
  await assert.rejects(() => verifyCheckout(repository, expected), /checkout has tracked changes/);

  await writeFile(path.join(repository, "README.md"), "fixture\n", "utf8");
  await writeFile(path.join(repository, "local-notes.txt"), "untracked and unrelated\n", "utf8");
  await verifyCheckout(repository, expected);
});

test("upstream CLI reports Phase B ready for live-gate validation when pinned", async () => {
  const { stdout } = await execFileAsync(process.execPath, [
    "scripts/check-upstreams.mjs",
    "--metadata-only"
  ], {
    cwd: projectRoot,
    encoding: "utf8",
    windowsHide: true
  });
  assert.match(stdout, /Phase A: READY FOR UPSTREAM CHECK/);
  assert.match(stdout, /Phase B: READY FOR LIVE-GATE VALIDATION \(completion revision is pinned\)/);

  const sourceLock = await readFile(path.join(projectRoot, "SOURCE_LOCK.json"), "utf8");
  assert.equal(stdout.includes(sourceLock), false);
});
