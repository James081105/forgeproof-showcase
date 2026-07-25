import { mkdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  appendHashedEvent,
  computeRequirementHash,
  validateRequirementInput,
  type EvoEvent,
  type RequirementInput,
  type RunHandle,
  type RunManifest
} from "../../contracts/src/index.ts";
import type { EvoRunSource } from "./evo-run-source.ts";
import { RunNotFoundError } from "./evo-run-source.ts";

export interface FixtureRunSourceOptions {
  fixtureRoot: string;
  idFactory?: () => string;
  stateRoot?: string;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const LATEST_RUN_FILE = "latest-run.json";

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

export class FixtureRunSource implements EvoRunSource {
  readonly mode = "OFFLINE_FIXTURE" as const;
  readonly fixtureRoot: string;
  readonly stateRoot: string | undefined;
  readonly #idFactory: () => string;
  readonly #runs = new Map<string, RunManifest>();
  #latestRunId: string | undefined;
  #mutationTail: Promise<void> = Promise.resolve();

  constructor(options: FixtureRunSourceOptions) {
    this.fixtureRoot = options.fixtureRoot;
    this.stateRoot = options.stateRoot ? resolve(options.stateRoot) : undefined;
    this.#idFactory = options.idFactory ?? (() => `run_fixture_${randomUUID().replaceAll("-", "")}`);
  }

  async startRun(rawInput: RequirementInput): Promise<RunHandle> {
    return this.#serialized(async () => {
      const input = validateRequirementInput(rawInput);
      const fixture = JSON.parse(
        await readFile(join(this.fixtureRoot, "run-manifest.v1.json"), "utf8")
      ) as RunManifest;

      if (fixture.mode !== "OFFLINE_FIXTURE") {
        throw new Error("fixture source requires a manifest permanently marked OFFLINE_FIXTURE");
      }
      const runId = this.#idFactory();
      if (!RUN_ID_PATTERN.test(runId)) throw new TypeError("fixture run id is invalid");
      const requirementHash = computeRequirementHash(input);
      let events: EvoEvent[] = [];
      for (const sourceEvent of fixture.events) {
        const { seq: _seq, prevEventHash: _prev, eventHash: _hash, ...event } = sourceEvent;
        events = appendHashedEvent(events, { ...event, runId });
      }

      const manifest: RunManifest = {
        ...clone(fixture),
        runId,
        input: {
          requirementCard: input.requirementText,
          styleReference: input.styleText,
          requirementHash
        },
        longRun: {
          ...clone(fixture.longRun),
          checkpoints: fixture.longRun.checkpoints.map((checkpoint) => ({
            ...checkpoint,
            requirementHash
          }))
        },
        events,
        eventChain: {
          algorithm: "SHA-256",
          eventCount: events.length,
          headHash: events.at(-1)?.eventHash ?? "0".repeat(64)
        }
      };

      if (this.stateRoot) {
        await atomicWriteJson(this.#manifestPath(runId), manifest);
        await atomicWriteJson(join(this.stateRoot, LATEST_RUN_FILE), { runId });
      }
      this.#runs.set(runId, manifest);
      this.#latestRunId = runId;
      return {
        runId,
        status: "PREFLIGHT",
        mode: "OFFLINE_FIXTURE",
        createdAt: manifest.timing.startedAt
      };
    });
  }

  async *events(runId: string): AsyncIterable<EvoEvent> {
    const manifest = await this.#loadManifest(runId);
    for (const event of manifest.events) {
      yield clone(event);
    }
  }

  async manifest(runId: string): Promise<RunManifest> {
    const manifest = await this.#loadManifest(runId);
    return clone(manifest);
  }

  async getRun(runId: string): Promise<Record<string, unknown>> {
    const manifest = await this.#loadManifest(runId);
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
    await this.#mutationTail;
    if (this.#latestRunId) return this.#latestRunId;
    if (!this.stateRoot) return null;
    try {
      const pointer = JSON.parse(
        await readFile(join(this.stateRoot, LATEST_RUN_FILE), "utf8")
      ) as { runId?: unknown };
      if (typeof pointer.runId !== "string" || !RUN_ID_PATTERN.test(pointer.runId)) return null;
      await this.#loadManifest(pointer.runId);
      this.#latestRunId = pointer.runId;
      return pointer.runId;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  async reset(): Promise<void> {
    await this.#serialized(async () => {
      this.#runs.clear();
      this.#latestRunId = undefined;
      if (!this.stateRoot) return;
      const runsRoot = join(this.stateRoot, "runs");
      await rm(runsRoot, { recursive: true, force: true });
      await rm(join(this.stateRoot, LATEST_RUN_FILE), { force: true });
      await mkdir(runsRoot, { recursive: true });
    });
  }

  async #loadManifest(runId: string): Promise<RunManifest> {
    if (!RUN_ID_PATTERN.test(runId)) throw new RunNotFoundError(runId);
    await this.#mutationTail;
    const cached = this.#runs.get(runId);
    if (cached) return cached;
    if (!this.stateRoot) throw new RunNotFoundError(runId);
    try {
      const manifest = JSON.parse(await readFile(this.#manifestPath(runId), "utf8")) as RunManifest;
      if (manifest.runId !== runId || manifest.mode !== "OFFLINE_FIXTURE") throw new RunNotFoundError(runId);
      this.#runs.set(runId, manifest);
      return manifest;
    } catch (error) {
      if (error instanceof RunNotFoundError || (error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new RunNotFoundError(runId);
      }
      throw error;
    }
  }

  #manifestPath(runId: string): string {
    return join(this.stateRoot!, "runs", runId, "run-manifest.v1.json");
  }

  #serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutationTail.then(operation);
    this.#mutationTail = result.then(() => undefined, () => undefined);
    return result;
  }
}
