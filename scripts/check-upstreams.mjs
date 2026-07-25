import { appendFile, readFile, realpath, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const SHA_PATTERN = /^[0-9a-f]{40}$/;

function assertSha(value, field) {
  if (typeof value !== "string" || !SHA_PATTERN.test(value)) {
    throw new Error(`${field} must be a lowercase 40-character Git SHA`);
  }
  return value;
}

function repositorySlug(value, field) {
  if (typeof value !== "string") throw new Error(`${field} must be a repository URL`);
  let pathname;
  try {
    pathname = new URL(value).pathname;
  } catch {
    throw new Error(`${field} must be a repository URL`);
  }
  const slug = pathname.replace(/^\/+/, "").replace(/\.git$/, "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) {
    throw new Error(`${field} must identify an owner/repository pair`);
  }
  return slug;
}

export function validateSourceLock(lock) {
  if (lock?.schemaVersion !== "forgeproof.source-lock.v1") {
    throw new Error("unsupported SOURCE_LOCK schemaVersion");
  }
  const evo = lock?.sources?.evoforge;
  const bpp = lock?.sources?.buildPassportPro;
  if (!evo || !bpp) throw new Error("SOURCE_LOCK is missing required sources");

  const developmentRevision = assertSha(evo.developmentRevision, "evoforge.developmentRevision");
  const observedRevision = assertSha(evo.observedReferenceRevision, "evoforge.observedReferenceRevision");
  const completionRevision = evo.completionRevision;
  if (completionRevision !== null) assertSha(completionRevision, "evoforge.completionRevision");

  return {
    evoRepository: repositorySlug(evo.repository, "evoforge.repository"),
    evoDevelopmentRevision: developmentRevision,
    evoObservedRevision: observedRevision,
    evoCompletionRevision: completionRevision,
    bppRepository: repositorySlug(bpp.repository, "buildPassportPro.repository"),
    bppRevision: assertSha(bpp.integrationTargetRevision, "buildPassportPro.integrationTargetRevision"),
    phaseBBlocked: completionRevision === null
  };
}

async function git(repoPath, args) {
  try {
    const { stdout } = await execFileAsync("git", ["-C", repoPath, ...args], {
      encoding: "utf8",
      windowsHide: true
    });
    return stdout.trim();
  } catch {
    throw new Error("Git repository check failed");
  }
}

function normalizedRemoteSlug(remote) {
  const withoutCredentials = remote.replace(/^(https?:\/\/)[^/@]+@/i, "$1");
  if (/^[^@]+@[^:]+:.+$/.test(withoutCredentials)) {
    return withoutCredentials.slice(withoutCredentials.indexOf(":") + 1).replace(/\.git$/, "");
  }
  try {
    return new URL(withoutCredentials).pathname.replace(/^\/+/, "").replace(/\.git$/, "");
  } catch {
    return "";
  }
}

export async function verifyCheckout(repoPath, expected) {
  const resolved = path.resolve(repoPath);
  let repoStat;
  try {
    repoStat = await stat(resolved);
  } catch {
    throw new Error(`${expected.label} directory is missing`);
  }
  if (!repoStat.isDirectory()) throw new Error(`${expected.label} path is not a directory`);

  const actualRoot = await realpath(await git(resolved, ["rev-parse", "--show-toplevel"]));
  const requestedRoot = await realpath(resolved);
  const samePath = process.platform === "win32"
    ? actualRoot.toLowerCase() === requestedRoot.toLowerCase()
    : actualRoot === requestedRoot;
  if (!samePath) throw new Error(`${expected.label} path is not the repository root`);

  const remote = await git(resolved, ["remote", "get-url", "origin"]);
  if (normalizedRemoteSlug(remote).toLowerCase() !== expected.repository.toLowerCase()) {
    throw new Error(`${expected.label} origin does not match SOURCE_LOCK`);
  }

  await git(resolved, ["cat-file", "-e", `${expected.requiredRevision}^{commit}`]);
  for (const revision of expected.additionalRevisions ?? []) {
    await git(resolved, ["cat-file", "-e", `${revision}^{commit}`]);
  }
  const head = await git(resolved, ["rev-parse", "HEAD"]);
  if (head !== expected.requiredRevision) {
    throw new Error(`${expected.label} HEAD does not match SOURCE_LOCK`);
  }

  const trackedChanges = await git(resolved, ["status", "--porcelain", "--untracked-files=no"]);
  if (trackedChanges !== "") {
    throw new Error(`${expected.label} checkout has tracked changes`);
  }
}

async function loadLock(root, sourceLockPath) {
  const absolute = path.resolve(root, sourceLockPath);
  return validateSourceLock(JSON.parse(await readFile(absolute, "utf8")));
}

function parseArguments(args) {
  const options = {
    root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    sourceLock: "SOURCE_LOCK.json",
    metadataOnly: false,
    githubOutput: undefined
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--metadata-only") options.metadataOnly = true;
    else if (argument === "--root") options.root = path.resolve(args[++index]);
    else if (argument === "--source-lock") options.sourceLock = args[++index];
    else if (argument === "--github-output") options.githubOutput = args[++index];
    else throw new Error("unknown command-line argument");
  }
  return options;
}

async function writeGithubOutput(outputPath, lock) {
  const values = [
    `evo_repository=${lock.evoRepository}`,
    `evo_revision=${lock.evoCompletionRevision ?? lock.evoObservedRevision}`,
    `bpp_repository=${lock.bppRepository}`,
    `bpp_revision=${lock.bppRevision}`
  ];
  await appendFile(outputPath, `${values.join("\n")}\n`, "utf8");
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const lock = await loadLock(options.root, options.sourceLock);
  if (options.githubOutput) await writeGithubOutput(options.githubOutput, lock);

  if (!options.metadataOnly) {
    const evoDir = path.resolve(options.root, process.env.EVOFORGE_DIR ?? "../evoforge-q4");
    const bppDir = path.resolve(options.root, process.env.BPP_DIR ?? "../build-passport-pro");
    const evoRequiredRevision = lock.evoCompletionRevision ?? lock.evoObservedRevision;
    const evoAdditionalRevisions = [...new Set([
      lock.evoDevelopmentRevision,
      lock.evoObservedRevision
    ])].filter((revision) => revision !== evoRequiredRevision);
    await verifyCheckout(evoDir, {
      label: "EvoForge",
      repository: lock.evoRepository,
      requiredRevision: evoRequiredRevision,
      additionalRevisions: evoAdditionalRevisions
    });
    await verifyCheckout(bppDir, {
      label: "Build Passport Pro",
      repository: lock.bppRepository,
      requiredRevision: lock.bppRevision
    });
    process.stdout.write("upstream check ok: EvoForge and Build Passport Pro revisions verified\n");
  }

  process.stdout.write(
    options.metadataOnly
      ? "Phase A: READY FOR UPSTREAM CHECK (SOURCE_LOCK metadata is valid)\n"
      : "Phase A: READY (locked upstream revisions are verified)\n"
  );
  process.stdout.write(
    lock.phaseBBlocked
      ? "Phase B: BLOCKED (EvoForge completionRevision is null)\n"
      : "Phase B: READY FOR LIVE-GATE VALIDATION (completion revision is pinned)\n"
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`upstream check failed: ${message}\n`);
    process.exitCode = 1;
  });
}
