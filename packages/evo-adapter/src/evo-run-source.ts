import type { EvoEvent, RequirementInput, RunHandle, RunManifest } from "../../contracts/src/index.ts";

export interface EvoRunSource {
  startRun(input: RequirementInput): Promise<RunHandle>;
  events(runId: string): AsyncIterable<EvoEvent>;
  manifest(runId: string): Promise<RunManifest>;
}

export class RunNotFoundError extends Error {
  readonly code = "RUN_NOT_FOUND";

  constructor(runId: string) {
    super(`run not found: ${runId}`);
    this.name = "RunNotFoundError";
  }
}
