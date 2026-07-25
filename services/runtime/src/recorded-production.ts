import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { BppHttpClient } from "../../bpp-sync/index.ts";
// @ts-expect-error The dependency-free upstream verifier intentionally ships as JavaScript.
import { validateSourceLock, verifyCheckout } from "../../../scripts/check-upstreams.mjs";
import { resolveRuntimeOptions } from "./config.ts";
import { createForgeProofRuntime, type ForgeProofRuntime } from "./runtime.ts";

export const FROZEN_BPP_REVISION = "8e83fa9dda72b5a509b39457155eac45da4cebcb";

const REQUIRED_ENVIRONMENT = [
  "FORGEPROOF_RECORDED_BUNDLE_ROOT",
  "FORGEPROOF_RECORDED_BUNDLE_SHA256",
  "FORGEPROOF_PROJECTION_TARGET_BASE_URL",
  "BPP_TARGET_PROFILE_KEY",
  "BPP_URL",
  "BPP_TEAM_TOKEN",
  "BPP_DIR"
] as const;

export function assertRecordedProductionEnvironment(environment: NodeJS.ProcessEnv): void {
  if (environment.FORGEPROOF_RECORDED_ALLOW_TEST_FIXTURE === "1") {
    throw new TypeError("recorded production refuses TEST_FIXTURE bundles");
  }
  for (const name of REQUIRED_ENVIRONMENT) {
    if (typeof environment[name] !== "string" || environment[name]!.trim() === "") {
      throw new TypeError(`recorded production requires ${name}`);
    }
  }
}

async function verifyLockedSources(repoRoot: string, sourceLockPath: string, bppDir: string): Promise<void> {
  const lock = validateSourceLock(JSON.parse(await readFile(sourceLockPath, "utf8")));
  if (lock.phaseBBlocked || typeof lock.evoCompletionRevision !== "string") {
    throw new TypeError("recorded production requires a locked EvoForge completionRevision");
  }
  if (lock.bppRevision !== FROZEN_BPP_REVISION) {
    throw new TypeError(`recorded production requires BPP ${FROZEN_BPP_REVISION}`);
  }
  await verifyCheckout(resolve(repoRoot, bppDir), {
    label: "Build Passport Pro",
    repository: lock.bppRepository,
    requiredRevision: FROZEN_BPP_REVISION
  });
}

export async function openRecordedProductionRuntime(
  repoRoot: string,
  environment: NodeJS.ProcessEnv = process.env
): Promise<ForgeProofRuntime> {
  assertRecordedProductionEnvironment(environment);
  const options = resolveRuntimeOptions({
    repoRoot,
    runSource: "recorded",
    recordedAllowTestFixture: false
  }, environment);
  await verifyLockedSources(repoRoot, options.sourceLockPath, environment.BPP_DIR!);

  const runtime = await createForgeProofRuntime({
    repoRoot: options.repoRoot,
    stateDir: options.stateDir,
    shellRoot: options.shellRoot,
    host: options.host,
    port: options.port,
    runSource: "recorded",
    sourceLockPath: options.sourceLockPath,
    recordedBundleRoot: options.recorded!.bundleRoot,
    recordedBundleSha256: options.recorded!.bundleSha256,
    recordedAllowTestFixture: false,
    bppUrl: options.bppUrl!,
    bppTeamToken: options.bppTeamToken!,
    projectionTargetBaseUrl: options.projectionTargetBaseUrl!,
    bppTargetProfileKey: options.bppTargetProfileKey!
  });

  try {
    await new BppHttpClient({
      baseUrl: options.bppUrl!,
      teamToken: options.bppTeamToken!
    }).readWorkbenchState();
    return runtime;
  } catch (error) {
    await runtime.stop();
    throw error;
  }
}
