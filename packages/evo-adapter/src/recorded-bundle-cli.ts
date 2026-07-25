import { resolve } from "node:path";
import { convertEvoRunToRecordedBundle } from "./recorded-bundle-converter.ts";

function usage(): never {
  throw new Error(
    "usage: node --import tsx packages/evo-adapter/src/recorded-bundle-cli.ts " +
    "--evo-run-root PATH --output-root PATH --evoforge-revision SHA --forgeproof-revision SHA " +
    "[--bpp-revision SHA]"
  );
}

function argumentsOf(argv: string[]): Map<string, string> {
  const result = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (key === undefined || value === undefined || !key.startsWith("--") || value.startsWith("--")) usage();
    if (result.has(key)) throw new Error(`duplicate argument ${key}`);
    result.set(key, value);
  }
  return result;
}

const args = argumentsOf(process.argv.slice(2));
const allowed = new Set([
  "--evo-run-root",
  "--output-root",
  "--evoforge-revision",
  "--forgeproof-revision",
  "--bpp-revision"
]);
for (const key of args.keys()) if (!allowed.has(key)) usage();
const required = (name: string): string => args.get(name) ?? usage();

const result = await convertEvoRunToRecordedBundle({
  evoRunRoot: resolve(required("--evo-run-root")),
  outputRoot: resolve(required("--output-root")),
  evoforgeRevision: required("--evoforge-revision"),
  forgeproofRevision: required("--forgeproof-revision"),
  ...(args.has("--bpp-revision") ? { bppRevision: required("--bpp-revision") } : {})
});

process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
