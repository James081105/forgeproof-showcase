import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export async function assertCleanTree(root = projectRoot) {
  const { stdout } = await execFileAsync(
    "git",
    ["-C", root, "status", "--porcelain", "--untracked-files=all"],
    { encoding: "utf8", windowsHide: true }
  );
  if (stdout.trim() !== "") throw new Error("checkout contains tracked or untracked changes");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assertCleanTree().then(() => {
    process.stdout.write("clean checkout ok\n");
  }).catch((error) => {
    const message = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`clean checkout failed: ${message}\n`);
    process.exitCode = 1;
  });
}
