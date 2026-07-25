# Agent Orchestrator

Phase A in-memory control plane for ForgeProof logical agent tasks.

## Invariants

- The graph admits at most 500 logical tasks and at most three direct children per task.
- A task has zero or one parent. Parent existence and depth are checked on insertion, so cycles cannot enter the graph.
- Provider probes, reported models, and task-kind capabilities are checked before a lease is issued.
- Token reservations stop graph expansion when the configured budget is exhausted.
- Writer leases atomically cover normalized `writeScope` patterns. Expiry releases the paths and a monotonic fencing token prevents an older writer from submitting.
- Results are validated against `forgeproof.agent-result.v1` and the leased task before a successful writer can enter the merge queue.

This package schedules no provider calls and records no live-run facts. Phase A tests use deterministic local inputs only; they do not change the repository's `OFFLINE_FIXTURE` truth boundary.
