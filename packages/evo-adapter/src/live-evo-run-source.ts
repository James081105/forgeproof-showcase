import { readFile } from "node:fs/promises";
import type { EvoEvent, RequirementInput, RunHandle, RunManifest } from "../../contracts/src/index.ts";
import type { EvoRunSource } from "./evo-run-source.ts";

interface SourceLock {
  sources?: { evoforge?: { completionRevision?: string | null } };
}

export class LiveSourceUnavailableError extends Error {
  readonly code: "LIVE_SOURCE_BLOCKED" | "LIVE_SOURCE_NOT_IMPLEMENTED";

  constructor(code: LiveSourceUnavailableError["code"], message: string) {
    super(message);
    this.name = "LiveSourceUnavailableError";
    this.code = code;
  }
}

export class LiveEvoRunSource implements EvoRunSource {
  constructor(private readonly sourceLockPath: string) {}

  async #assertReady(): Promise<never> {
    const sourceLock = JSON.parse(await readFile(this.sourceLockPath, "utf8")) as SourceLock;
    const revision = sourceLock.sources?.evoforge?.completionRevision;
    if (typeof revision !== "string" || !/^[a-f0-9]{40}$/.test(revision)) {
      throw new LiveSourceUnavailableError(
        "LIVE_SOURCE_BLOCKED",
        "Live EvoRunSource is blocked until SOURCE_LOCK.json contains a real 40-character completionRevision"
      );
    }
    throw new LiveSourceUnavailableError(
      "LIVE_SOURCE_NOT_IMPLEMENTED",
      `Live EvoRunSource mapping has not been implemented for completion revision ${revision}`
    );
  }

  async startRun(_input: RequirementInput): Promise<RunHandle> {
    return this.#assertReady();
  }

  async *events(_runId: string): AsyncIterable<EvoEvent> {
    await this.#assertReady();
  }

  async manifest(_runId: string): Promise<RunManifest> {
    return this.#assertReady();
  }
}
