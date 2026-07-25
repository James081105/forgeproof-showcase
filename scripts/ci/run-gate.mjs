import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const npm = "npm";

export const stages = Object.freeze([
  { name: "typecheck", command: npm, args: ["run", "typecheck"] },
  { name: "tests", command: npm, args: ["test"] },
  { name: "dependency-audit", command: npm, args: ["run", "audit:ci"] },
  { name: "secret-scan", command: npm, args: ["run", "scan:secrets"] },
  { name: "source-lock-metadata", command: npm, args: ["run", "source:lock"] },
  { name: "build", command: npm, args: ["run", "build"] },
  { name: "runtime-commands", command: npm, args: ["run", "ops:smoke"] },
  { name: "e2e-dependencies", command: npm, args: ["run", "e2e:deps"] },
  { name: "e2e", command: npm, args: ["run", "test:e2e"] }
]);

function runStage(stage) {
  return new Promise((resolve, reject) => {
    process.stdout.write(`\n[gate] ${stage.name}\n`);
    const command = process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : stage.command;
    const args = process.platform === "win32"
      ? ["/d", "/s", "/c", [stage.command, ...stage.args].join(" ")]
      : stage.args;
    const child = spawn(command, args, {
      cwd: projectRoot,
      env: process.env,
      stdio: "inherit",
      windowsHide: true
    });
    child.once("error", () => reject(new Error(`${stage.name} could not start`)));
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${stage.name} failed (${signal ? "terminated" : `exit ${code ?? "unknown"}`})`));
    });
  });
}

export async function runGate(selectedStages = stages) {
  const completed = [];
  for (const stage of selectedStages) {
    await runStage(stage);
    completed.push(stage.name);
  }
  return completed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runGate().then((completed) => {
    process.stdout.write(`\nGate passed: ${completed.join(", ")}\n`);
    process.stdout.write("Upstream source tests are not asserted by this gate.\n");
  }).catch((error) => {
    const message = error instanceof Error ? error.message : "unknown stage failed";
    process.stderr.write(`\nGate failed: ${message}\n`);
    process.exitCode = 1;
  });
}
