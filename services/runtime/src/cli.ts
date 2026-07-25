import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createForgeProofRuntime } from "./runtime.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const command = process.argv[2] ?? "dev";

if (!["dev", "demo", "reset"].includes(command)) {
  process.stderr.write("usage: forgeproof runtime <dev|demo|reset>\n");
  process.exitCode = 2;
} else {
  const runtime = await createForgeProofRuntime({ repoRoot });
  if (command === "reset") {
    process.stdout.write(`${JSON.stringify(await runtime.reset())}\n`);
  } else {
    if (command === "demo") await runtime.reset();
    const address = await runtime.start();
    process.stdout.write(`ForgeProof ${runtime.runSource.mode}: ${address.url}\n`);
    if (process.env.FORGEPROOF_SMOKE_EXIT === "1") {
      const response = await fetch(address.url);
      if (!response.ok) throw new Error(`runtime smoke check failed with HTTP ${response.status}`);
      await response.body?.cancel();
      await runtime.stop();
      process.stdout.write(`ForgeProof ${command} smoke check passed\n`);
      process.exit(0);
    }
    const shutdown = async (): Promise<void> => {
      await runtime.stop();
      process.exit(0);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }
}
