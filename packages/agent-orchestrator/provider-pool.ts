import {
  PROVIDERS,
  cloneProviderPolicies,
  validateCapabilityReport,
} from "./contract.ts";
import { OrchestratorError } from "./errors.ts";
import type {
  AgentProviderName,
  AgentTask,
  CapabilityReport,
  ProviderPolicy,
  ProviderState,
} from "./types.ts";

export class ProviderPool {
  readonly #policies: Record<AgentProviderName, ProviderPolicy>;
  readonly #states = new Map<AgentProviderName, ProviderState>();

  constructor(policies: Record<AgentProviderName, ProviderPolicy>) {
    this.#policies = cloneProviderPolicies(policies);
    for (const provider of PROVIDERS) {
      this.#states.set(provider, { report: null, failure: "NOT_PROBED" });
    }
  }

  async probe(
    provider: AgentProviderName,
    probe: () => Promise<CapabilityReport>,
  ): Promise<CapabilityReport> {
    this.#assertKnown(provider);
    try {
      const report = await probe();
      this.record(report, provider);
      return structuredClone(report);
    } catch (error) {
      this.#states.set(provider, { report: null, failure: "PROBE_FAILED" });
      throw error;
    }
  }

  record(report: CapabilityReport, expectedProvider = report.provider): void {
    this.#assertKnown(expectedProvider);
    validateCapabilityReport(report);

    if (report.provider !== expectedProvider) {
      this.#states.set(expectedProvider, {
        report: null,
        failure: `REPORT_PROVIDER_MISMATCH: ${report.provider}`,
      });
      throw new OrchestratorError(
        "PROVIDER_UNAVAILABLE",
        `Capability report for ${expectedProvider} identified itself as ${report.provider}`,
      );
    }

    this.#states.set(expectedProvider, {
      report: structuredClone(report),
      failure: report.available ? null : "PROBE_REPORTED_UNAVAILABLE",
    });
  }

  getState(provider: AgentProviderName): Readonly<ProviderState> {
    this.#assertKnown(provider);
    return structuredClone(this.#states.get(provider)!);
  }

  assertCanRun(task: AgentTask): void {
    const state = this.#states.get(task.provider)!;
    if (!state.report || state.failure || !state.report.available) {
      throw new OrchestratorError(
        "PROVIDER_UNAVAILABLE",
        `Provider ${task.provider} is not in the schedulable pool`,
      );
    }

    const policy = this.#policies[task.provider];
    if (!policy.allowedModels.includes(state.report.reportedModel)) {
      throw new OrchestratorError(
        "MODEL_MISMATCH",
        `Provider ${task.provider} reported a model outside its policy`,
      );
    }
    if (state.report.reportedModel !== task.model) {
      throw new OrchestratorError(
        "MODEL_MISMATCH",
        `Task ${task.taskId} requested ${task.model}, provider reported ${state.report.reportedModel}`,
      );
    }

    const required = policy.requiredCapabilities?.[task.kind] ?? [];
    const missing = required.filter((capability) => !state.report!.capabilities.includes(capability));
    if (missing.length > 0) {
      throw new OrchestratorError(
        "CAPABILITY_MISSING",
        `Provider ${task.provider} lacks capabilities: ${missing.join(", ")}`,
      );
    }
  }

  #assertKnown(provider: AgentProviderName): void {
    if (!PROVIDERS.has(provider)) {
      throw new OrchestratorError("INVALID_CONFIGURATION", `Unknown provider ${provider}`);
    }
  }
}
