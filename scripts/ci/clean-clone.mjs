import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assertCleanTree } from "./check-clean-tree.mjs";

const execRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      stdio: "inherit",
      windowsHide: true
    });
    child.once("error", () => reject(new Error("clean clone command could not start")));
    child.once("exit", (code) => code === 0
      ? resolve()
      : reject(new Error(`clean clone command failed with exit ${code ?? "unknown"}`)));
  });
}

async function capture(command, args, cwd) {
  const chunks = [];
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.once("error", () => reject(new Error("Git metadata command could not start")));
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error("Git metadata command failed")));
  });
  return Buffer.concat(chunks).toString("utf8").trim();
}

export async function verifyCleanClone(sourceRoot = execRoot) {
  await assertCleanTree(sourceRoot);
  const revision = await capture("git", ["rev-parse", "HEAD"], sourceRoot);
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "forgeproof clean clone "));
  const checkout = path.join(temporaryRoot, "repository");
  let completed = false;
  try {
    await run("git", ["clone", "--quiet", "--no-local", sourceRoot, checkout], sourceRoot);
    await run("git", ["checkout", "--quiet", "--detach", revision], checkout);
    if (process.platform === "win32") {
      await run("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", path.join(checkout, "scripts", "ci", "gate.ps1")
      ], checkout);
    } else {
      await run("bash", [path.join(checkout, "scripts", "ci", "gate.sh")], checkout);
    }
    await assertCleanTree(checkout);
    completed = true;
    return revision;
  } finally {
    if (process.env.FORGEPROOF_KEEP_CLEAN_CLONE !== "1") {
      await rm(temporaryRoot, { recursive: true, force: true });
    } else if (!completed) {
      process.stderr.write("clean clone retained for diagnosis\n");
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyCleanClone().then((revision) => {
    process.stdout.write(`clean clone gate ok: ${revision}\n`);
  }).catch((error) => {
    const message = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`clean clone gate failed: ${message}\n`);
    process.exitCode = 1;
  });
}
