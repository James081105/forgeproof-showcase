import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import {
  computeEventHash,
  type EvoEvent,
  type RunManifest
} from "../packages/contracts/src/index.ts";
import { compileProof, validateManifest } from "../services/proof-api/src/index.ts";
import { createManifestFixture, rehashEvents } from "./helpers/manifest-fixture.ts";

async function withFixture(run: (root: string, manifest: RunManifest) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-validator-fuzz-"));
  try {
    await run(root, await createManifestFixture(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function codes(result: Awaited<ReturnType<typeof validateManifest>>): Set<string> {
  return new Set(result.errors.map((error) => error.code));
}

function commitEvents(manifest: RunManifest, events: readonly EvoEvent[]): void {
  manifest.events = rehashEvents(events);
  manifest.eventChain.eventCount = manifest.events.length;
  manifest.eventChain.headHash = manifest.events.at(-1)!.eventHash;
}

test("replayed events are rejected even after the attacker rebuilds the chain", async () => {
  await withFixture(async (root, manifest) => {
    const replayed = structuredClone(manifest.events[5]!);
    commitEvents(manifest, [
      ...manifest.events.slice(0, 6),
      replayed,
      ...manifest.events.slice(6)
    ]);

    const result = await validateManifest(manifest, root);
    assert.equal(result.valid, false);
    assert.ok(codes(result).has("DUPLICATE_EVENT_ID"));
  });
});

test("duplicate seq values are rejected even when links and hashes are recomputed", async () => {
  await withFixture(async (root, manifest) => {
    const events = structuredClone(manifest.events);
    events[6]!.seq = events[5]!.seq;
    for (let index = 6; index < events.length; index += 1) {
      events[index]!.prevEventHash = events[index - 1]!.eventHash;
      const { eventHash: _eventHash, ...preimage } = events[index]!;
      events[index]!.eventHash = computeEventHash(preimage);
    }
    manifest.events = events;
    manifest.eventChain.headHash = events.at(-1)!.eventHash;

    const result = await validateManifest(manifest, root);
    assert.equal(result.valid, false);
    assert.ok(codes(result).has("EVENT_SEQUENCE_INVALID"));
  });
});

test("an external head commitment rejects a self-consistent same-length fork", async () => {
  await withFixture(async (root, manifest) => {
    const expectedChainHead = manifest.eventChain.headHash;
    const events = structuredClone(manifest.events);
    events[4]!.eventType = "FORKED_ARTIFACT_COMMIT";
    commitEvents(manifest, events);

    const proof = await compileProof(manifest, root, "2026-07-25T11:04:00.000Z", {
      expectedChainHead,
      expectedEventCount: manifest.eventChain.eventCount
    });
    assert.equal(proof.valid, false);
    assert.equal(proof.metrics.finalGatePassed, 0);
    assert.ok(proof.claims.every((claim) => claim.status === "FAIL"));
    assert.ok(proof.validationErrors.some((error) => error.code === "EXTERNAL_CHAIN_HEAD_MISMATCH"));
  });
});

test("declared event head and length cannot diverge from the embedded chain", async () => {
  await withFixture(async (root, manifest) => {
    const wrongLength = structuredClone(manifest);
    wrongLength.eventChain.eventCount += 1;
    const lengthResult = await validateManifest(wrongLength, root);
    assert.ok(codes(lengthResult).has("EVENT_COUNT_MISMATCH"));

    const wrongHead = structuredClone(manifest);
    wrongHead.eventChain.headHash = "f".repeat(64);
    const headResult = await validateManifest(wrongHead, root);
    assert.ok(codes(headResult).has("EVENT_HEAD_MISMATCH"));
  });
});

test("Windows drive, UNC, device, and ADS artifact paths are rejected", async () => {
  await withFixture(async (root, manifest) => {
    const paths = [
      "C:\\outside\\artifact.js",
      "\\\\server\\share\\artifact.js",
      "\\\\?\\C:\\outside\\artifact.js",
      "artifacts\\round-1\\app-old.js:payload"
    ];

    for (const relativePath of paths) {
      const candidate = structuredClone(manifest);
      candidate.rounds[0]!.artifacts[0]!.relativePath = relativePath;
      const result = await validateManifest(candidate, root);
      assert.equal(result.valid, false, `${relativePath} must fail closed`);
      assert.ok(
        [...codes(result)].some((code) => code === "SCHEMA_INVALID" || code === "ARTIFACT_PATH_UNSAFE"),
        `${relativePath} must be rejected as an unsafe path`
      );
    }
  });
});

test("an intermediate symlink cannot escape the artifact root", async () => {
  const outside = await mkdtemp(join(tmpdir(), "forgeproof-validator-outside-"));
  try {
    await withFixture(async (root, manifest) => {
      const artifact = manifest.rounds[0]!.artifacts[0]!;
      const original = join(root, artifact.relativePath);
      const outsideFile = join(outside, basename(artifact.relativePath));
      await writeFile(outsideFile, await readFile(original));
      const link = join(root, "artifact-link");
      await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
      artifact.relativePath = join("artifact-link", basename(outsideFile));

      const result = await validateManifest(manifest, root);
      assert.equal(result.valid, false);
      assert.ok(codes(result).has("ARTIFACT_PATH_ESCAPE"));
    });
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

test("artifact byte length and same-length byte tampering are independently detected", async () => {
  await withFixture(async (root, manifest) => {
    const wrongSize = structuredClone(manifest);
    wrongSize.rounds[0]!.artifacts[0]!.byteSize += 1;
    const sizeResult = await validateManifest(wrongSize, root);
    assert.ok(codes(sizeResult).has("ARTIFACT_SIZE_MISMATCH"));

    const artifact = manifest.rounds[0]!.artifacts[0]!;
    const path = join(root, artifact.relativePath);
    const bytes = await readFile(path);
    bytes[0] = bytes[0] === 0 ? 1 : bytes[0]! ^ 1;
    await writeFile(path, bytes);
    const hashResult = await validateManifest(manifest, root);
    assert.ok(codes(hashResult).has("ARTIFACT_HASH_MISMATCH"));
    assert.equal(codes(hashResult).has("ARTIFACT_SIZE_MISMATCH"), false);
  });
});

test("event references cannot point to a future causal object", async () => {
  await withFixture(async (root, manifest) => {
    const events = structuredClone(manifest.events);
    events.find((event) => event.eventId === "evt_triage_asset")!.references = ["repair_button"];
    commitEvents(manifest, events);

    const result = await validateManifest(manifest, root);
    assert.equal(result.valid, false);
    assert.ok(codes(result).has("EVENT_REFERENCE_CAUSAL_ORDER_INVALID"));
  });
});

test("all ID-bearing causal object types reject same-type duplicates explicitly", async () => {
  await withFixture(async (root, manifest) => {
    const cases: Array<{
      code: string;
      mutate: (candidate: RunManifest) => void;
    }> = [
      {
        code: "DUPLICATE_ARTIFACT_ID",
        mutate: (candidate) => {
          const artifacts = candidate.rounds.flatMap((round) => round.artifacts);
          artifacts[1]!.artifactId = artifacts[0]!.artifactId;
        }
      },
      {
        code: "DUPLICATE_EVENT_ID",
        mutate: (candidate) => {
          const events = structuredClone(candidate.events);
          events[1]!.eventId = events[0]!.eventId;
          commitEvents(candidate, events);
        }
      },
      {
        code: "DUPLICATE_FINDING_ID",
        mutate: (candidate) => {
          const findings = candidate.rounds.flatMap((round) => round.findings);
          findings[1]!.findingId = findings[0]!.findingId;
        }
      },
      {
        code: "DUPLICATE_REPAIR_ID",
        mutate: (candidate) => {
          const repairs = candidate.rounds.flatMap((round) => round.repairs);
          repairs[1]!.repairId = repairs[0]!.repairId;
        }
      },
      {
        code: "DUPLICATE_REGRESSION_ID",
        mutate: (candidate) => {
          const regressions = candidate.rounds.flatMap((round) => round.regressions);
          regressions[1]!.regressionId = regressions[0]!.regressionId;
        }
      },
      {
        code: "DUPLICATE_CHECKPOINT_ID",
        mutate: (candidate) => {
          candidate.longRun.checkpoints[1]!.checkpointId = candidate.longRun.checkpoints[0]!.checkpointId;
        }
      },
      {
        code: "DUPLICATE_RECOVERY_EVENT_ID",
        mutate: (candidate) => {
          candidate.longRun.recoveryEvents.push({
            ...candidate.longRun.recoveryEvents[0]!,
            createdAt: "2026-07-25T10:41:00.000Z",
            outcome: "FAILED"
          });
        }
      }
    ];

    for (const { code, mutate } of cases) {
      const candidate = structuredClone(manifest);
      mutate(candidate);
      const result = await validateManifest(candidate, root);
      assert.equal(result.valid, false, `${code} collision must fail closed`);
      assert.ok(codes(result).has(code), `${code} must be reported explicitly`);
    }
  });
});

test("cross-type causal object IDs are globally ambiguous and rejected", async () => {
  await withFixture(async (root, manifest) => {
    const cases: Array<(candidate: RunManifest) => void> = [
      (candidate) => {
        const artifact = candidate.rounds.flatMap((round) => round.artifacts)[0]!;
        candidate.rounds.flatMap((round) => round.findings)[0]!.findingId = artifact.artifactId;
      },
      (candidate) => {
        const event = candidate.events[0]!;
        candidate.rounds.flatMap((round) => round.repairs)[0]!.repairId = event.eventId;
      },
      (candidate) => {
        const checkpoint = candidate.longRun.checkpoints[0]!;
        candidate.rounds.flatMap((round) => round.regressions)[0]!.regressionId = checkpoint.checkpointId;
      },
      (candidate) => {
        const artifact = candidate.rounds.flatMap((round) => round.artifacts)[0]!;
        candidate.longRun.recoveryEvents[0]!.eventId = artifact.artifactId;
      }
    ];

    for (const mutate of cases) {
      const candidate = structuredClone(manifest);
      mutate(candidate);
      const result = await validateManifest(candidate, root);
      assert.equal(result.valid, false);
      assert.ok(codes(result).has("AMBIGUOUS_OBJECT_ID"));
    }
  });
});

test("a cross-type collision cannot hide a future event reference", async () => {
  await withFixture(async (root, manifest) => {
    const regression = manifest.rounds.flatMap((round) => round.regressions)
      .find((candidate) => candidate.regressionId === "reg_asset")!;
    regression.regressionId = "repair_button";
    const events = structuredClone(manifest.events);
    events.find((event) => event.eventId === "evt_triage_button")!.references = ["repair_button"];
    commitEvents(manifest, events);

    const result = await validateManifest(manifest, root);
    assert.equal(result.valid, false);
    assert.ok(codes(result).has("AMBIGUOUS_OBJECT_ID"));
    assert.ok(codes(result).has("EVENT_REFERENCE_AMBIGUOUS"));
    assert.equal(codes(result).has("EVENT_REFERENCE_CAUSAL_ORDER_INVALID"), false);
  });
});

test("a duplicate finding cannot replace the future finding used by repair causality", async () => {
  await withFixture(async (root, manifest) => {
    const round = manifest.rounds.find((candidate) =>
      candidate.findings.some((finding) => finding.findingId === "finding_button"))!;
    const futureFinding = round.findings.find((finding) => finding.findingId === "finding_button")!;
    futureFinding.createdAt = "2026-07-25T10:30:00.000Z";
    round.findings.push({
      ...structuredClone(futureFinding),
      createdAt: "2026-07-25T10:24:00.000Z"
    });

    const result = await validateManifest(manifest, root);
    assert.equal(result.valid, false);
    assert.ok(codes(result).has("DUPLICATE_FINDING_ID"));
    assert.ok(codes(result).has("EVENT_REFERENCE_AMBIGUOUS"));
    assert.ok(codes(result).has("REPAIR_FINDING_AMBIGUOUS"));
    assert.equal(codes(result).has("REPAIR_CAUSAL_ORDER_INVALID"), false);
  });
});

test("a repair rerender must commit one of the declared replacement artifacts", async () => {
  await withFixture(async (root, manifest) => {
    manifest.rounds[0]!.repairs[0]!.rerenderEventId = "evt_final_build";
    const result = await validateManifest(manifest, root);
    assert.equal(result.valid, false);
    assert.ok(codes(result).has("REPAIR_RERENDER_ARTIFACT_MISMATCH"));
  });
});

test("checkpoint timestamps and recovery targets cannot drift from the event chain", async () => {
  await withFixture(async (root, manifest) => {
    const drifted = structuredClone(manifest);
    drifted.longRun.checkpoints[1]!.createdAt = "2026-07-25T10:35:00.000Z";
    const driftResult = await validateManifest(drifted, root);
    assert.ok(codes(driftResult).has("CHECKPOINT_EVENT_MISMATCH"));

    const orphaned = structuredClone(manifest);
    orphaned.longRun.recoveryEvents[0]!.checkpointId = "cp_missing";
    const recoveryResult = await validateManifest(orphaned, root);
    assert.ok(codes(recoveryResult).has("RECOVERY_CHECKPOINT_MISSING"));
  });
});

test("round, checkpoint, and metric time reversal fail closed", async () => {
  await withFixture(async (root, manifest) => {
    const reversedRound = structuredClone(manifest);
    reversedRound.rounds[1]!.startedAt = "2026-07-25T10:17:00.000Z";
    const roundResult = await validateManifest(reversedRound, root);
    assert.ok(codes(roundResult).has("ROUND_SEQUENCE_TIMING_INVALID"));

    const reversedCheckpoint = structuredClone(manifest);
    reversedCheckpoint.longRun.checkpoints[1]!.createdAt = "2026-07-25T10:17:00.000Z";
    const checkpointResult = await validateManifest(reversedCheckpoint, root);
    assert.ok(codes(checkpointResult).has("CHECKPOINT_TIME_INVALID"));

    const reversedMetric = structuredClone(manifest);
    reversedMetric.longRun.metricSeries[1]!.timestamp = "2026-07-25T10:09:00.000Z";
    const metricResult = await validateManifest(reversedMetric, root);
    assert.ok(codes(metricResult).has("METRIC_TIME_INVALID"));
  });
});
