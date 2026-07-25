import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

export interface ForgeProofRuntimeOptions {
  repoRoot: string;
  stateDir?: string;
  fixtureRoot?: string;
  shellRoot?: string;
  host?: string;
  port?: number;
  bppUrl?: string;
  bppTeamToken?: string;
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

  return {
    repoRoot,
    stateDir: resolve(options.stateDir ?? defaultStateDir(environment)),
    fixtureRoot: resolve(options.fixtureRoot ?? join(repoRoot, "fixtures", "offline", "run-fixture-core")),
    shellRoot: resolve(options.shellRoot ?? join(repoRoot, "apps", "forgeproof-shell", "public")),
    host,
    port: portFrom(options.port ?? environment.FORGEPROOF_PORT),
    ...(bppUrl && bppTeamToken ? { bppUrl, bppTeamToken } : {})
  };
}
