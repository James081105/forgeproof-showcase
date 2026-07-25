import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type {
  EvoEvent,
  RequirementInput,
  RunHandle,
  RunManifest,
  ValidationResult
} from "../../contracts/src/index.ts";
import type { EvoRunSource } from "./evo-run-source.ts";
import { RunNotFoundError } from "./evo-run-source.ts";
import {
  RECORDED_BUNDLE_FILE,
  RecordedActualRunSourceError,
  assertCompletionRevision,
  parseRecordedBundle,
  readCommittedJsonFile,
  type RecordedActualRunBundle,
  type RecordedRunBundleEntry
} from "./recorded-bundle.ts";

export interface RecordedManifestValidatorOptions {
  expectedChainHead: string;
  expectedEventCount: number;
}

export type RecordedManifestValidator = (
  manifest: unknown,
  runRoot: string,
  options: RecordedManifestValidatorOptions
) => Promise<ValidationResult>;

export interface RecordedActualRunSourceOptions {
  bundleRoot: string;
  bundleSha256: string;
  sourceLockPath: string;
  validateManifest: RecordedManifestValidator;
  allowTestFixture?: boolean;
}

interface SourceLockShape {
  sources?: { evoforge?: { completionRevision?: unknown } };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isContained(root: string, target: string): boolean {
  const fromRoot = relative(root, target);
  return fromRoot === "" || (!fromRoot.startsWith("..") && !isAbsolute(fromRoot));
}

function invalid(message: string): never {
  throw new RecordedActualRunSourceError("RECORDED_RUN_INVALID", message);
}

export class RecordedActualRunSource implements EvoRunSource {
  readonly mode = "RECORDED_ACTUAL_RUN" as const;
  readonly bundleRoot: string;
  readonly #bundleSha256: string;
  readonly #sourceLockPath: string;
  readonly #validateManifest: RecordedManifestValidator;
  readonly #allowTestFixture: boolean;
  readonly #observedIdentities = new Map<string, string>();

  constructor(options: RecordedActualRunSourceOptions) {
    if (typeof options.validateManifest !== "function") {
      throw new TypeError("RecordedActualRunSource requires an injected Manifest validator");
    }
    this.bundleRoot = resolve(options.bundleRoot);
    this.#bundleSha256 = options.bundleSha256;
    this.#sourceLockPath = resolve(options.sourceLockPath);
    this.#validateManifest = options.validateManifest;
    this.#allowTestFixture = options.allowTestFixture === true;
  }

  async startRun(_input: RequirementInput): Promise<RunHandle> {
    throw new RecordedActualRunSourceError(
      "RECORDED_SOURCE_READ_ONLY",
      "RecordedActualRunSource is read-only and cannot create a run"
    );
  }

  async *events(runId: string): AsyncIterable<EvoEvent> {
    const manifest = await this.manifest(runId);
    for (const event of manifest.events) yield clone(event);
  }

  async manifest(runId: string): Promise<RunManifest> {
    const bundle = await this.#bundle();
    const entry = bundle.runs.find((candidate) => candidate.runId === runId);
    if (!entry) throw new RunNotFoundError(runId);
    return clone(await this.#validatedManifest(entry));
  }

  async getRun(runId: string): Promise<Record<string, unknown>> {
    const manifest = await this.manifest(runId);
    const lastEvent = manifest.events.at(-1);
    return {
      runId,
      status: lastEvent?.state ?? manifest.status,
      terminalStatus: manifest.status,
      mode: manifest.mode,
      round: lastEvent?.round ?? 0,
      timing: clone(manifest.timing),
      cost: clone(manifest.longRun.cost),
      findings: manifest.rounds.flatMap((round) => clone(round.findings))
    };
  }

  async latestRunId(): Promise<string | null> {
    const bundle = await this.#bundle();
    await this.#validatedManifest(bundle.runs.find((entry) => entry.runId === bundle.latestRunId)!);
    return bundle.latestRunId;
  }

  async restart(): Promise<void> {
    const bundle = await this.#bundle();
    for (const entry of bundle.runs) await this.#validatedManifest(entry);
  }

  async #bundle(): Promise<RecordedActualRunBundle> {
    const { bytes } = await readCommittedJsonFile(
      this.bundleRoot,
      RECORDED_BUNDLE_FILE,
      this.#bundleSha256,
      "RECORDED_BUNDLE_TAMPERED"
    );
    let input: unknown;
    try {
      input = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new RecordedActualRunSourceError("RECORDED_BUNDLE_INVALID", "recorded bundle is not valid JSON");
    }
    const bundle = parseRecordedBundle(input);
    if (bundle.bundleKind === "TEST_FIXTURE" && !this.#allowTestFixture) {
      throw new RecordedActualRunSourceError(
        "RECORDED_TEST_FIXTURE_FORBIDDEN",
        "TEST_FIXTURE recorded bundles require an explicit test-only opt-in"
      );
    }
    return bundle;
  }

  async #completionRevision(): Promise<string> {
    let input: unknown;
    try {
      input = JSON.parse(await readFile(this.#sourceLockPath, "utf8"));
    } catch {
      throw new RecordedActualRunSourceError("RECORDED_SOURCE_BLOCKED", "SOURCE_LOCK.json cannot be read");
    }
    if (!isRecord(input)) {
      throw new RecordedActualRunSourceError("RECORDED_SOURCE_BLOCKED", "SOURCE_LOCK.json is invalid");
    }
    const sourceLock = input as SourceLockShape;
    const revision = sourceLock.sources?.evoforge?.completionRevision;
    assertCompletionRevision(revision);
    return revision;
  }

  async #validatedManifest(entry: RecordedRunBundleEntry): Promise<RunManifest> {
    const bundleRealPath = await realpath(this.bundleRoot).catch(() => invalid("recorded bundle root does not exist"));
    const runRoot = resolve(bundleRealPath, entry.runPath);
    if (!isContained(bundleRealPath, runRoot)) invalid("recorded run root escapes the bundle");
    const runStat = await lstat(runRoot).catch(() => invalid(`recorded run ${entry.runId} is missing`));
    if (runStat.isSymbolicLink() || !runStat.isDirectory()) invalid("recorded run root must be a real directory");
    const runRealPath = await realpath(runRoot).catch(() => invalid("recorded run root cannot be resolved"));
    if (!isContained(bundleRealPath, runRealPath)) invalid("recorded run root resolves outside the bundle");

    const manifestRelativeToRun = "run-manifest.v1.json";
    const { bytes } = await readCommittedJsonFile(
      runRealPath,
      manifestRelativeToRun,
      entry.manifestSha256,
      "RECORDED_RUN_INVALID"
    );
    let input: unknown;
    try {
      input = JSON.parse(bytes.toString("utf8"));
    } catch {
      invalid(`recorded manifest for ${entry.runId} is not valid JSON`);
    }
    if (!isRecord(input)) invalid(`recorded manifest for ${entry.runId} must be an object`);
    if (input.mode !== "RECORDED_ACTUAL_RUN") invalid("recorded manifest mode must be RECORDED_ACTUAL_RUN");
    if (input.runId !== entry.runId) invalid("recorded manifest runId does not match its bundle entry");
    const completionRevision = await this.#completionRevision();
    if (!isRecord(input.source) || input.source.evoforgeRevision !== completionRevision) {
      invalid("recorded manifest EvoForge revision does not match completionRevision");
    }

    let validation: ValidationResult;
    try {
      validation = await this.#validateManifest(input, runRealPath, {
        expectedChainHead: entry.eventCommitment.headHash,
        expectedEventCount: entry.eventCommitment.eventCount
      });
    } catch {
      invalid("recorded manifest validator failed");
    }
    if (!isRecord(validation) || typeof validation.valid !== "boolean" || !Array.isArray(validation.errors)) {
      invalid("recorded manifest validator returned an invalid result");
    }
    if (!validation.valid || validation.errors.length !== 0) {
      const codes = validation.errors.map((error) => error.code).join(",") || "UNKNOWN_VALIDATION_ERROR";
      invalid(`recorded manifest failed validation: ${codes}`);
    }

    const identity = [
      entry.manifestSha256,
      entry.eventCommitment.eventCount,
      entry.eventCommitment.headHash,
      completionRevision
    ].join(":");
    const prior = this.#observedIdentities.get(entry.runId);
    if (prior !== undefined && prior !== identity) {
      throw new RecordedActualRunSourceError(
        "RECORDED_RUN_CONFLICT",
        `recorded runId ${entry.runId} changed its committed content`
      );
    }
    this.#observedIdentities.set(entry.runId, identity);
    return input as unknown as RunManifest;
  }
}
