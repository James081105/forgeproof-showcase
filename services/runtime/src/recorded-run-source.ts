import type { EvoEvent, RequirementInput, RunHandle, RunManifest } from "../../../packages/contracts/src/index.ts";
import {
  RecordedActualRunSource,
  RecordedActualRunSourceError
} from "../../../packages/evo-adapter/src/index.ts";
import type { RuntimeRunSource } from "./runtime.ts";

/**
 * Runtime adapter for an immutable {@link RecordedActualRunSource}.
 *
 * The recorded bundle is treated as read-only evidence: `startRun` attaches to the
 * already-recorded run instead of fabricating a new one, and `reset` re-validates the
 * committed bundle without ever deleting or rewriting it.
 */
export class RecordedRuntimeRunSource implements RuntimeRunSource {
  readonly mode = "RECORDED_ACTUAL_RUN" as const;
  readonly #recorded: RecordedActualRunSource;

  constructor(recorded: RecordedActualRunSource) {
    this.#recorded = recorded;
  }

  get bundleRoot(): string {
    return this.#recorded.bundleRoot;
  }

  async startRun(_input: RequirementInput): Promise<RunHandle> {
    const runId = await this.#recorded.latestRunId();
    if (runId === null) {
      throw new RecordedActualRunSourceError(
        "RECORDED_SOURCE_BLOCKED",
        "no recorded run is available to replay"
      );
    }
    const manifest = await this.#recorded.manifest(runId);
    return { runId, status: "PREFLIGHT", mode: this.mode, createdAt: manifest.timing.startedAt };
  }

  events(runId: string): AsyncIterable<EvoEvent> {
    return this.#recorded.events(runId);
  }

  manifest(runId: string): Promise<RunManifest> {
    return this.#recorded.manifest(runId);
  }

  getRun(runId: string): Promise<Record<string, unknown>> {
    return this.#recorded.getRun(runId);
  }

  latestRunId(): Promise<string | null> {
    return this.#recorded.latestRunId();
  }

  async reset(): Promise<void> {
    // Read-only reset: recorded evidence is immutable, so we only re-validate the
    // committed bundle and never mutate or remove it.
    await this.#recorded.restart();
  }
}
