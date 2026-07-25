import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  FROZEN_BPP_REVISION,
  assertRecordedProductionEnvironment
} from "../services/runtime/src/recorded-production.ts";

function productionEnvironment(): NodeJS.ProcessEnv {
  return {
    FORGEPROOF_RECORDED_BUNDLE_ROOT: "C:/recorded-bundle",
    FORGEPROOF_RECORDED_BUNDLE_SHA256: "a".repeat(64),
    FORGEPROOF_PROJECTION_TARGET_BASE_URL: "https://metrics.example.test",
    BPP_TARGET_PROFILE_KEY: "forgeproof_recorded",
    BPP_URL: "http://127.0.0.1:1101",
    BPP_TEAM_TOKEN: "${BPP_TEAM_TOKEN}",
    BPP_DIR: "../build-passport-pro",
    FORGEPROOF_RECORDED_ALLOW_TEST_FIXTURE: "0"
  };
}

test("recorded production command pins the frozen BPP revision", () => {
  assert.equal(FROZEN_BPP_REVISION, "8e83fa9dda72b5a509b39457155eac45da4cebcb");
});

test("recorded production requires every server-side projection input", () => {
  const environment = productionEnvironment();
  assert.doesNotThrow(() => assertRecordedProductionEnvironment(environment));

  for (const name of [
    "FORGEPROOF_RECORDED_BUNDLE_ROOT",
    "FORGEPROOF_RECORDED_BUNDLE_SHA256",
    "FORGEPROOF_PROJECTION_TARGET_BASE_URL",
    "BPP_TARGET_PROFILE_KEY",
    "BPP_URL",
    "BPP_TEAM_TOKEN",
    "BPP_DIR"
  ]) {
    const candidate = { ...environment, [name]: "" };
    assert.throws(
      () => assertRecordedProductionEnvironment(candidate),
      new RegExp(`requires ${name}`, "u")
    );
  }
});

test("recorded production command refuses TEST_FIXTURE opt-in", () => {
  assert.throws(
    () => assertRecordedProductionEnvironment({
      ...productionEnvironment(),
      FORGEPROOF_RECORDED_ALLOW_TEST_FIXTURE: "1"
    }),
    /refuses TEST_FIXTURE/u
  );
});

test("recorded production commands load the repository .env file", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  for (const name of ["forgeproof:recorded", "forgeproof:recorded:verify"]) {
    assert.match(packageJson.scripts[name], /--env-file-if-exists=\.env/u);
  }
});
