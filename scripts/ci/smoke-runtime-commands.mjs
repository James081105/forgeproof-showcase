import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const commands = Object.freeze(["forgeproof:reset", "forgeproof:dev", "forgeproof:demo"]);

function runNpmScript(script, stateDir) {
  const npmCli = process.env.npm_execpath;
  if (!npmCli) throw new Error("runtime command smoke test must be started through npm");

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [npmCli, "run", script], {
      cwd: projectRoot,
      env: {
        ...process.env,
        FORGEPROOF_PORT: "0",
        FORGEPROOF_STATE_DIR: stateDir,
        FORGEPROOF_SMOKE_EXIT: "1"
      },
      stdio: "inherit",
      windowsHide: true
    });
    child.once("error", () => reject(new Error(`${script} could not start`)));
    child.once("exit", (code) => code === 0
      ? resolve()
      : reject(new Error(`${script} failed with exit ${code ?? "unknown"}`)));
  });
}

export async function smokeRuntimeCommands() {
  const stateRoot = await mkdtemp(path.join(os.tmpdir(), "forgeproof runtime smoke "));
  try {
    for (const command of commands) {
      await runNpmScript(command, path.join(stateRoot, command.replace(":", "-")));
    }
    return [...commands];
  } finally {
    await rm(stateRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  smokeRuntimeCommands().then((completed) => {
    process.stdout.write(`runtime command smoke checks passed: ${completed.join(", ")}\n`);
  }).catch((error) => {
    const message = error instanceof Error ? error.message : "unknown runtime command failure";
    process.stderr.write(`runtime command smoke checks failed: ${message}\n`);
    process.exitCode = 1;
  });
}
