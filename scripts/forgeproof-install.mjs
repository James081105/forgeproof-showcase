import { spawnSync } from "node:child_process";

const major = Number(process.versions.node.split(".")[0]);
if (!Number.isSafeInteger(major) || major < 24) {
  process.stderr.write("ForgeProof requires Node.js 24 or newer.\n");
  process.exit(1);
}

const npmCli = process.env.npm_execpath;
if (!npmCli) {
  process.stderr.write("ForgeProof install must be started through npm.\n");
  process.exit(1);
}
const result = spawnSync(process.execPath, [npmCli, "ci"], { cwd: process.cwd(), stdio: "inherit" });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
