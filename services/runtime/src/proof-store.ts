import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ForgeProofProof, RunManifest, SourceMode } from "../../../packages/contracts/src/index.ts";
import { compileProof, type ValidatorOptions } from "../../proof-api/src/index.ts";

export interface ProofManifestSource {
  manifest(runId: string): Promise<RunManifest>;
}

export interface PersistentProofStoreOptions {
  runSource: ProofManifestSource;
  stateDir: string;
  sourceMode: SourceMode;
  runRoot: (manifest: RunManifest) => string;
  validatorOptions?: (manifest: RunManifest) => ValidatorOptions;
}

async function atomicWriteJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  try {
    await rename(temporaryPath, path);
  } catch (error) {
    if (!["EEXIST", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    await unlink(path).catch((unlinkError: NodeJS.ErrnoException) => {
      if (unlinkError.code !== "ENOENT") throw unlinkError;
    });
    await rename(temporaryPath, path);
  }
}

function sameProof(left: ForgeProofProof, right: ForgeProofProof): boolean {
  return left.runId === right.runId &&
    left.sourceMode === right.sourceMode &&
    left.manifestHash === right.manifestHash &&
    left.valid === right.valid &&
    JSON.stringify(left.metrics) === JSON.stringify(right.metrics) &&
    JSON.stringify(left.claims) === JSON.stringify(right.claims) &&
    JSON.stringify(left.validationErrors) === JSON.stringify(right.validationErrors);
}

function isCachedProof(value: unknown, runId: string, sourceMode: SourceMode): value is ForgeProofProof {
  const proof = value as Partial<ForgeProofProof> | null;
  return proof !== null && typeof proof === "object" &&
    proof.schemaVersion === "forgeproof.proof.v1" &&
    proof.runId === runId &&
    proof.sourceMode === sourceMode &&
    typeof proof.manifestHash === "string" && /^[a-f0-9]{64}$/u.test(proof.manifestHash) &&
    typeof proof.computedAt === "string" && Number.isFinite(Date.parse(proof.computedAt)) &&
    Array.isArray(proof.claims) && Array.isArray(proof.validationErrors) &&
    typeof proof.metrics === "object" && proof.metrics !== null;
}

export class PersistentProofStore {
  readonly #runSource: ProofManifestSource;
  readonly #sourceMode: SourceMode;
  readonly #runRoot: (manifest: RunManifest) => string;
  readonly #validatorOptions: (manifest: RunManifest) => ValidatorOptions;
  readonly #proofRoot: string;

  constructor(options: PersistentProofStoreOptions) {
    this.#runSource = options.runSource;
    this.#sourceMode = options.sourceMode;
    this.#runRoot = options.runRoot;
    this.#validatorOptions = options.validatorOptions ?? (() => ({}));
    this.#proofRoot = join(options.stateDir, "proofs");
  }

  async getProof(runId: string): Promise<ForgeProofProof> {
    const manifest = await this.#runSource.manifest(runId);
    const fresh = await compileProof(
      manifest,
      this.#runRoot(manifest),
      new Date().toISOString(),
      this.#validatorOptions(manifest)
    );
    const path = this.#proofPath(runId);
    try {
      const cached = JSON.parse(await readFile(path, "utf8")) as unknown;
      if (isCachedProof(cached, runId, this.#sourceMode) && sameProof(cached, fresh)) {
        return structuredClone(cached);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    await atomicWriteJson(path, fresh);
    return structuredClone(fresh);
  }

  async reset(): Promise<void> {
    await rm(this.#proofRoot, { recursive: true, force: true });
    await mkdir(this.#proofRoot, { recursive: true });
  }

  #proofPath(runId: string): string {
    return join(this.#proofRoot, `${runId}.json`);
  }
}
