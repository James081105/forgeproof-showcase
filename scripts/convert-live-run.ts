import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { convertEvoRunToRecordedBundle } from "../packages/evo-adapter/src/index.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argumentsList = process.argv.slice(2);

function option(name: string): string | undefined {
  const index = argumentsList.indexOf(name);
  return index < 0 ? undefined : argumentsList[index + 1];
}

function required(name: string): string {
  const value = option(name)?.trim();
  if (!value) throw new TypeError(`${name} is required`);
  return value;
}

function gitRevision(directory: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: directory,
    encoding: "utf8",
    windowsHide: true
  }).trim();
}

try {
  const evoRunRoot = resolve(required("--run-dir"));
  const outputRoot = resolve(required("--output-dir"));
  const evoforgeDir = resolve(option("--evoforge-dir") ?? process.env.EVOFORGE_DIR ?? "../evoforge-q4");
  const result = await convertEvoRunToRecordedBundle({
    evoRunRoot,
    outputRoot,
    evoforgeRevision: option("--evoforge-revision") ?? gitRevision(evoforgeDir),
    forgeproofRevision: option("--forgeproof-revision") ?? gitRevision(repoRoot),
    styleReference: required("--style-reference"),
    ...(option("--requirement-title") ? { requirementTitle: option("--requirement-title") } : {})
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
