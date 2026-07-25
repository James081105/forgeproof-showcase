import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DurableJsonlLog,
  DurableRawLog,
  durableJson,
  fileDigest
} from "../scripts/e2e/durable-capture-log.mjs";

test("durable capture logs preserve exact unbounded bytes and atomic status", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "forgeproof-durable-capture-"));
  const rawPath = path.join(root, "stdout.log");
  const eventsPath = path.join(root, "events.jsonl");
  const statusPath = path.join(root, "capture-status.json");
  const raw = new DurableRawLog(rawPath);
  const events = new DurableJsonlLog(eventsPath);
  await Promise.all([raw.open(), events.open()]);

  const first = Buffer.from("  leading whitespace\n", "utf8");
  const second = Buffer.alloc(32_768, 0x61);
  await Promise.all([
    raw.append(first),
    raw.append(second),
    events.append("stdout", { bytes: first.byteLength }),
    events.append("stdout", { bytes: second.byteLength })
  ]);
  await Promise.all([raw.close(), events.close()]);
  await durableJson(statusPath, { status: "FAILED", logsPreserved: true });
  await durableJson(statusPath, { status: "SUCCEEDED", logsPreserved: true });

  assert.deepEqual(await readFile(rawPath), Buffer.concat([first, second]));
  const lines = (await readFile(eventsPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((line) => line.sequence), [0, 1]);
  assert.deepEqual(JSON.parse(await readFile(statusPath, "utf8")), {
    status: "SUCCEEDED",
    logsPreserved: true
  });
  assert.equal((await fileDigest(rawPath)).bytes, first.byteLength + second.byteLength);
  assert.ok((await stat(statusPath)).size > 0);
});
