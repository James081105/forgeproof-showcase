import { readFile } from "node:fs/promises";
import { join } from "node:path";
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
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class FixtureRunSource implements EvoRunSource {
  readonly mode = "OFFLINE_FIXTURE" as const;
  readonly fixtureRoot: string;
  readonly #idFactory: () => string;
  readonly #runs = new Map<string, RunManifest>();

  constructor(options: FixtureRunSourceOptions) {
    this.fixtureRoot = options.fixtureRoot;
    this.#idFactory = options.idFactory ?? (() => `run_fixture_${randomUUID().replaceAll("-", "")}`);
  }

  async startRun(rawInput: RequirementInput): Promise<RunHandle> {
    const input = validateRequirementInput(rawInput);
    const fixture = JSON.parse(
      await readFile(join(this.fixtureRoot, "run-manifest.v1.json"), "utf8")
    ) as RunManifest;

    if (fixture.mode !== "OFFLINE_FIXTURE") {
      throw new Error("fixture source requires a manifest permanently marked OFFLINE_FIXTURE");
    }

    const runId = this.#idFactory();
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

    this.#runs.set(runId, manifest);
    return {
      runId,
      status: "PREFLIGHT",
      mode: "OFFLINE_FIXTURE",
      createdAt: manifest.timing.startedAt
    };
  }

  async *events(runId: string): AsyncIterable<EvoEvent> {
    const manifest = this.#runs.get(runId);
    if (!manifest) {
      throw new RunNotFoundError(runId);
    }
    for (const event of manifest.events) {
      yield clone(event);
    }
  }

  async manifest(runId: string): Promise<RunManifest> {
    const manifest = this.#runs.get(runId);
    if (!manifest) {
      throw new RunNotFoundError(runId);
    }
    return clone(manifest);
  }
}
