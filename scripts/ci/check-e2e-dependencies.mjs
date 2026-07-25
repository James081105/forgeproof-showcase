import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
const defaultProjectRoot = path.resolve(scriptRoot, "..", "..");

export async function inspectE2EDependencies(options = {}) {
  const projectRoot = path.resolve(options.projectRoot ?? defaultProjectRoot);
  const requireBrowser = options.requireBrowser ?? true;
  const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
  const errors = [];

  if (typeof packageJson.scripts?.["test:e2e"] !== "string") {
    errors.push("package script test:e2e is missing");
  }
  const declaredVersion = packageJson.devDependencies?.["@playwright/test"];
  if (typeof declaredVersion !== "string") {
    errors.push("devDependency @playwright/test is missing");
  }

  let chromiumPath;
  try {
    const playwright = await import("@playwright/test");
    chromiumPath = playwright.chromium.executablePath();
    if (requireBrowser) await access(chromiumPath);
  } catch {
    errors.push(requireBrowser
      ? "Playwright Chromium is not installed"
      : "@playwright/test cannot be loaded");
  }

  return {
    ok: errors.length === 0,
    packageDeclared: typeof declaredVersion === "string",
    browserInstalled: requireBrowser ? errors.every((error) => error !== "Playwright Chromium is not installed") : undefined,
    errors
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  inspectE2EDependencies().then((result) => {
    if (!result.ok) {
      for (const error of result.errors) process.stderr.write(`e2e dependency check failed: ${error}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write("e2e dependencies ok: @playwright/test and Chromium available\n");
  }).catch(() => {
    process.stderr.write("e2e dependency check failed: dependency inspection error\n");
    process.exitCode = 1;
  });
}
