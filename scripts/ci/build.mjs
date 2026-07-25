import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
const defaultProjectRoot = path.resolve(scriptRoot, "..", "..");

function compareText(left, right) {
  return left === right ? 0 : left < right ? -1 : 1;
}

async function listFiles(root, relative = "") {
  const directory = path.join(root, relative);
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => compareText(left.name, right.name))) {
    const child = path.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error("build input contains a symbolic link");
    if (entry.isDirectory()) files.push(...await listFiles(root, child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

export async function buildShell(projectRoot = defaultProjectRoot) {
  const sourceRoot = path.join(projectRoot, "apps", "forgeproof-shell", "public");
  const outputRoot = path.join(projectRoot, "dist", "forgeproof-shell");
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });

  const files = await listFiles(sourceRoot);
  const manifest = [];
  for (const relativePath of files) {
    const source = path.join(sourceRoot, relativePath);
    const destination = path.join(outputRoot, relativePath);
    const bytes = await readFile(source);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
    manifest.push({
      path: relativePath.split(path.sep).join("/"),
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex")
    });
  }

  const buildManifest = {
    schemaVersion: "forgeproof.static-build.v1",
    source: "apps/forgeproof-shell/public",
    files: manifest
  };
  await writeFile(
    path.join(outputRoot, "build-manifest.json"),
    `${JSON.stringify(buildManifest, null, 2)}\n`,
    "utf8"
  );
  return buildManifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildShell().then((manifest) => {
    process.stdout.write(`build ok: ${manifest.files.length} static files hashed\n`);
  }).catch((error) => {
    const message = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`build failed: ${message}\n`);
    process.exitCode = 1;
  });
}
