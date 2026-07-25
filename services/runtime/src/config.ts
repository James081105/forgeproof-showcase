import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HEX_64 = /^[a-f0-9]{64}$/u;

export type RunSourceKind = "fixture" | "recorded";

export interface RecordedRunSourceConfig {
  bundleRoot: string;
  bundleSha256: string;
  allowTestFixture: boolean;
}

export interface ForgeProofRuntimeOptions {
  repoRoot: string;
  stateDir?: string;
  fixtureRoot?: string;
  shellRoot?: string;
  host?: string;
  port?: number;
  bppUrl?: string;
  bppTeamToken?: string;
  projectionTargetBaseUrl?: string;
  bppTargetProfileKey?: string;
  runSource?: RunSourceKind;
  sourceLockPath?: string;
  recordedBundleRoot?: string;
  recordedBundleSha256?: string;
  recordedAllowTestFixture?: boolean;
  recordedRunRoot?: string;
  demoBackupVideoPath?: string;
  demoBackupSidecarPath?: string;
}

export interface ResolvedForgeProofRuntimeOptions {
  repoRoot: string;
  stateDir: string;
  fixtureRoot: string;
  shellRoot: string;
  host: "127.0.0.1" | "::1";
  port: number;
  bppUrl?: string;
  bppTeamToken?: string;
  projectionTargetBaseUrl?: string;
  bppTargetProfileKey?: string;
  runSource: RunSourceKind;
  sourceLockPath: string;
  recorded?: RecordedRunSourceConfig;
  recordedRunRoot?: string;
  demoBackup?: {
    videoPath: string;
    sidecarPath: string;
  };
}

function resolveDemoBackup(
  options: ForgeProofRuntimeOptions,
  environment: NodeJS.ProcessEnv
): { videoPath: string; sidecarPath: string } | undefined {
  const videoPath = options.demoBackupVideoPath ?? environment.FORGEPROOF_DEMO_BACKUP_VIDEO;
  const sidecarPath = options.demoBackupSidecarPath ?? environment.FORGEPROOF_DEMO_BACKUP_SIDECAR;
  if (!videoPath && !sidecarPath) return undefined;
  if (typeof videoPath !== "string" || videoPath.trim() === "" ||
      typeof sidecarPath !== "string" || sidecarPath.trim() === "") {
    throw new TypeError(
      "FORGEPROOF_DEMO_BACKUP_VIDEO and FORGEPROOF_DEMO_BACKUP_SIDECAR must be configured together"
    );
  }
  return { videoPath: resolve(videoPath), sidecarPath: resolve(sidecarPath) };
}

function defaultStateDir(environment: NodeJS.ProcessEnv): string {
  if (environment.FORGEPROOF_STATE_DIR) return resolve(environment.FORGEPROOF_STATE_DIR);
  if (environment.LOCALAPPDATA) return join(environment.LOCALAPPDATA, "ForgeProof", "runtime");
  const home = homedir();
  return home ? join(home, ".local", "state", "forgeproof") : join(tmpdir(), "forgeproof-runtime");
}

function portFrom(value: number | string | undefined): number {
  const port = value === undefined ? 4174 : typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
    throw new TypeError("ForgeProof port must be an integer between 0 and 65535");
  }
  return port;
}

function resolveRunSourceKind(
  options: ForgeProofRuntimeOptions,
  environment: NodeJS.ProcessEnv
): RunSourceKind {
  const raw = options.runSource ?? environment.FORGEPROOF_RUN_SOURCE;
  if (raw === undefined || raw === "") return "fixture";
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "fixture" || normalized === "offline_fixture") return "fixture";
  if (normalized === "recorded" || normalized === "recorded_actual_run") return "recorded";
  throw new TypeError(
    `FORGEPROOF_RUN_SOURCE must be "fixture" or "recorded" (received ${JSON.stringify(raw)})`
  );
}

function resolveRecorded(
  options: ForgeProofRuntimeOptions,
  environment: NodeJS.ProcessEnv
): RecordedRunSourceConfig {
  const bundleRoot = options.recordedBundleRoot ?? environment.FORGEPROOF_RECORDED_BUNDLE_ROOT;
  if (typeof bundleRoot !== "string" || bundleRoot.trim() === "") {
    throw new TypeError(
      "FORGEPROOF_RUN_SOURCE=recorded requires FORGEPROOF_RECORDED_BUNDLE_ROOT to be set"
    );
  }
  const bundleSha256 = options.recordedBundleSha256 ?? environment.FORGEPROOF_RECORDED_BUNDLE_SHA256;
  if (typeof bundleSha256 !== "string" || !HEX_64.test(bundleSha256)) {
    throw new TypeError(
      "FORGEPROOF_RUN_SOURCE=recorded requires a 64-character FORGEPROOF_RECORDED_BUNDLE_SHA256"
    );
  }
  const allowTestFixture =
    options.recordedAllowTestFixture ?? environment.FORGEPROOF_RECORDED_ALLOW_TEST_FIXTURE === "1";
  return { bundleRoot: resolve(bundleRoot), bundleSha256, allowTestFixture };
}

export function resolveRuntimeOptions(
  options: ForgeProofRuntimeOptions,
  environment: NodeJS.ProcessEnv = process.env
): ResolvedForgeProofRuntimeOptions {
  const repoRoot = resolve(options.repoRoot);
  const requestedHost = options.host ?? environment.FORGEPROOF_HOST ?? "127.0.0.1";
  const host = requestedHost === "localhost" ? "127.0.0.1" : requestedHost;
  if (host !== "127.0.0.1" && host !== "::1") {
    throw new TypeError("ForgeProof runtime must bind to a loopback address");
  }

  const bppUrl = options.bppUrl ?? environment.BPP_URL;
  const bppTeamToken = options.bppTeamToken ?? environment.BPP_TEAM_TOKEN;
  if ((bppUrl && !bppTeamToken) || (!bppUrl && bppTeamToken)) {
    throw new TypeError("BPP_URL and BPP_TEAM_TOKEN must be configured together");
  }

  const runSource = resolveRunSourceKind(options, environment);
  const projectionTargetBaseUrl =
    options.projectionTargetBaseUrl ?? environment.FORGEPROOF_PROJECTION_TARGET_BASE_URL;
  const bppTargetProfileKey = options.bppTargetProfileKey ?? environment.BPP_TARGET_PROFILE_KEY;
  if ((projectionTargetBaseUrl && !bppTargetProfileKey) || (!projectionTargetBaseUrl && bppTargetProfileKey)) {
    throw new TypeError(
      "FORGEPROOF_PROJECTION_TARGET_BASE_URL and BPP_TARGET_PROFILE_KEY must be configured together"
    );
  }
  if (projectionTargetBaseUrl) {
    let target: URL;
    try {
      target = new URL(projectionTargetBaseUrl);
    } catch {
      throw new TypeError("FORGEPROOF_PROJECTION_TARGET_BASE_URL must be an HTTP(S) URL");
    }
    if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) {
      throw new TypeError("FORGEPROOF_PROJECTION_TARGET_BASE_URL must be an HTTP(S) URL without credentials");
    }
  }
  if (bppTargetProfileKey && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(bppTargetProfileKey)) {
    throw new TypeError("BPP_TARGET_PROFILE_KEY is invalid");
  }
  if (runSource === "recorded" && bppUrl && (!projectionTargetBaseUrl || !bppTargetProfileKey)) {
    throw new TypeError(
      "recorded BPP projection requires FORGEPROOF_PROJECTION_TARGET_BASE_URL and BPP_TARGET_PROFILE_KEY"
    );
  }
  const sourceLockPath = resolve(
    options.sourceLockPath ?? environment.FORGEPROOF_SOURCE_LOCK ?? join(repoRoot, "SOURCE_LOCK.json")
  );
  const demoBackup = resolveDemoBackup(options, environment);
  const configuredRecordedRunRoot = options.recordedRunRoot ?? environment.FORGEPROOF_RECORDED_RUN_ROOT;
  if (configuredRecordedRunRoot !== undefined && configuredRecordedRunRoot.trim() === "") {
    throw new TypeError("FORGEPROOF_RECORDED_RUN_ROOT must be a non-empty path");
  }

  return {
    repoRoot,
    stateDir: resolve(options.stateDir ?? defaultStateDir(environment)),
    fixtureRoot: resolve(options.fixtureRoot ?? join(repoRoot, "fixtures", "offline", "run-fixture-core")),
    shellRoot: resolve(options.shellRoot ?? join(repoRoot, "apps", "forgeproof-shell", "public")),
    host,
    port: portFrom(options.port ?? environment.FORGEPROOF_PORT),
    runSource,
    sourceLockPath,
    ...(configuredRecordedRunRoot ? { recordedRunRoot: resolve(configuredRecordedRunRoot) } : {}),
    ...(demoBackup ? { demoBackup } : {}),
    ...(bppUrl && bppTeamToken ? { bppUrl, bppTeamToken } : {}),
    ...(projectionTargetBaseUrl && bppTargetProfileKey
      ? { projectionTargetBaseUrl, bppTargetProfileKey }
      : {}),
    ...(runSource === "recorded" ? { recorded: resolveRecorded(options, environment) } : {})
  };
}
