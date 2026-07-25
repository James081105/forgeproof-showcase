import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  parseWebmDurationSeconds,
  resolveRuntimeOptions,
  runtimeShellFiles,
  stageRuntimeShell
} from "../services/runtime/src/index.ts";

const repoRoot = resolve(import.meta.dirname, "..");
const sourceRoot = join(repoRoot, "apps", "forgeproof-shell", "public");
const committedVideo = join(
  repoRoot,
  "evidence",
  "demo",
  "non-competition",
  "offline-fixture-105",
  "forgeproof-offline-fixture-105.webm"
);

test("runtime shell emits an authoritative source mode without mutating static source files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-runtime-shell-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const originalConfig = await readFile(join(sourceRoot, runtimeShellFiles.config), "utf8");

  const staged = await stageRuntimeShell({
    sourceRoot,
    stateDir: root,
    sourceMode: "RECORDED_ACTUAL_RUN",
    evidenceClassification: "TEST_FIXTURE",
    latestRunId: "run_recorded_shell_test",
    requirementCard: "Recorded music synesthesia request",
    styleReference: "Focused and accessible"
  });

  const generated = await readFile(join(staged.shellRoot, runtimeShellFiles.config), "utf8");
  assert.match(generated, /RECORDED_ACTUAL_RUN/u);
  assert.match(generated, /TEST_FIXTURE/u);
  assert.match(generated, /run_recorded_shell_test/u);
  assert.equal((await readFile(join(sourceRoot, runtimeShellFiles.config), "utf8")), originalConfig);
  assert.equal(staged.config.demoBackup.available, false);
  assert.equal(staged.config.recordedEvidenceAvailable, false);
});

test("runtime shell publishes recorded evidence availability only when explicitly enabled", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-runtime-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const staged = await stageRuntimeShell({
    sourceRoot,
    stateDir: root,
    sourceMode: "OFFLINE_FIXTURE",
    evidenceClassification: "OFFLINE_FIXTURE",
    latestRunId: null,
    recordedEvidenceAvailable: true
  });

  assert.equal(staged.config.recordedEvidenceAvailable, true);
  const generated = await readFile(join(staged.shellRoot, runtimeShellFiles.config), "utf8");
  assert.match(generated, /"recordedEvidenceAvailable":true/u);
});

test("pre-recorded backup is independently duration/hash bound and remains a TEST_FIXTURE in tests", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "forgeproof-runtime-backup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const videoBytes = await readFile(committedVideo);
  const duration = parseWebmDurationSeconds(videoBytes);
  const digest = createHash("sha256").update(videoBytes).digest("hex");
  assert.ok(duration >= 105);

  const sidecarPath = join(root, "recorded-test-fixture-sidecar.json");
  const sidecar = {
    schemaVersion: "forgeproof.demo-evidence.v1",
    classification: "TEST_FIXTURE",
    mode: "RECORDED_ACTUAL_RUN",
    capture: {
      videoSha256: digest,
      videoDurationSeconds: duration,
      continuous: true,
      uncut: true
    },
    journey: { runId: "run_recorded_backup_test" }
  };
  await writeFile(sidecarPath, `${JSON.stringify(sidecar)}\n`, "utf8");

  const staged = await stageRuntimeShell({
    sourceRoot,
    stateDir: join(root, "state"),
    sourceMode: "RECORDED_ACTUAL_RUN",
    evidenceClassification: "TEST_FIXTURE",
    latestRunId: "run_recorded_backup_test",
    backup: { videoPath: committedVideo, sidecarPath }
  });
  assert.equal(staged.config.demoBackup.available, true);
  assert.equal(staged.config.demoBackup.sha256, digest);
  assert.equal(staged.config.demoBackup.durationSeconds, duration);
  assert.deepEqual(
    await readFile(join(staged.shellRoot, "assets", runtimeShellFiles.backupVideo)),
    videoBytes
  );

  await writeFile(sidecarPath, `${JSON.stringify({
    ...sidecar,
    journey: { runId: "run_different" }
  })}\n`, "utf8");
  await assert.rejects(
    stageRuntimeShell({
      sourceRoot,
      stateDir: join(root, "rejected"),
      sourceMode: "RECORDED_ACTUAL_RUN",
      evidenceClassification: "TEST_FIXTURE",
      latestRunId: "run_recorded_backup_test",
      backup: { videoPath: committedVideo, sidecarPath }
    }),
    /does not match/u
  );
});

test("backup environment variables are an atomic configuration pair", () => {
  assert.throws(
    () => resolveRuntimeOptions({ repoRoot }, {
      FORGEPROOF_DEMO_BACKUP_VIDEO: committedVideo
    } as NodeJS.ProcessEnv),
    /must be configured together/u
  );
  const resolved = resolveRuntimeOptions({ repoRoot }, {
    FORGEPROOF_DEMO_BACKUP_VIDEO: committedVideo,
    FORGEPROOF_DEMO_BACKUP_SIDECAR: join(repoRoot, "backup.json")
  } as NodeJS.ProcessEnv);
  assert.equal(resolved.demoBackup?.videoPath, committedVideo);
  assert.equal(resolved.demoBackup?.sidecarPath, join(repoRoot, "backup.json"));
});
