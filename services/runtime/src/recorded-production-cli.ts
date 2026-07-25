import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openRecordedProductionRuntime } from "./recorded-production.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const command = process.argv[2] ?? "serve";

if (command !== "serve" && command !== "verify") {
  process.stderr.write("usage: forgeproof recorded-production <serve|verify>\n");
  process.exitCode = 2;
} else {
  try {
    const runtime = await openRecordedProductionRuntime(repoRoot);
    if (command === "verify") {
      await runtime.stop();
      process.stdout.write("ForgeProof recorded production preflight ok\n");
    } else {
      const address = await runtime.start();
      process.stdout.write(`ForgeProof RECORDED_ACTUAL_RUN: ${address.url}\n`);
      const shutdown = async (): Promise<void> => {
        await runtime.stop();
        process.exit(0);
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`recorded production preflight failed: ${message}\n`);
    process.exitCode = 1;
  }
}
