import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createGatewayServer } from "../services/gateway/src/index.ts";
// @ts-expect-error The dependency-free production CLI intentionally ships without declarations.
import { formatFinding, scanText, scanTree } from "../scripts/secret-scan.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");

function fixtureCredential(): string {
  return ["runtime", "credential", "material", "for", "redteam"].join("-");
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(entryName: string, content: Buffer): Buffer {
  const name = Buffer.from(entryName, "utf8");
  const checksum = crc32(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28);

  const centralOffset = local.length + name.length + content.length;
  const centralSize = central.length + name.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, name, content, central, name, eocd]);
}

async function temporaryDirectory(context: test.TestContext, prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  context.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("secret scan detects prefixed config keys without flagging disabled or environment-backed values", () => {
  const credential = fixtureCredential();
  const numericValue = 123_456;
  const findings = scanText("config/runtime.yaml", [
    `BPP_TEAM_TOKEN=${credential}`,
    `//registry.example.invalid/:_authToken=${credential}`,
    `password=${numericValue}`,
    JSON.stringify({ clientSecret: credential, password: null, token: false })
  ].join("\n"));
  assert.deepEqual(findings.map((finding: { ruleId: string }) => finding.ruleId), [
    "HARDCODED_SECRET",
    "HARDCODED_SECRET",
    "HARDCODED_SECRET",
    "HARDCODED_SECRET"
  ]);

  const clientSecretKey = ["client", "Secret"].join("");
  assert.equal(scanText("src/runtime.ts", `const ${clientSecretKey} = "x".repeat(32);`).length, 1);

  assert.deepEqual(scanText("config/runtime.ts", [
    "BPP_TEAM_TOKEN=",
    "BPP_TEAM_TOKEN=${BPP_TEAM_TOKEN}",
    "clientSecret: null",
    "token: false",
    "password: process.env.DB_PASSWORD",
    "fencingToken = 7",
    'headers.authorization === "Bearer local-admin"'
  ].join("\n")), []);
});

test("URL rules cover non-HTTP credentials and private IPv4, IPv6, and named endpoints", () => {
  const credential = fixtureCredential();
  const privateV4 = ["10", "42", "7", "9"].join(".");
  const privateV6 = ["fd00", "", "9"].join(":");
  const internalEndpointKey = ["INTERNAL", "API", "URL"].join("_");
  const internalHost = ["proof-service", "internal"].join(".");
  const findings = scanText("config/endpoints.env", [
    `DATABASE_URL=postgresql://service:${credential}@db.example.invalid/app`,
    `QUEUE_URL=amqps://worker:${credential}@mq.example.invalid/vhost`,
    `API_URL=http://${privateV4}:8080/v1`,
    `TRACE_URL=http://[${privateV6}]:9411`,
    `${internalEndpointKey}=https://public.example.invalid/v1`,
    `STATUS_URL=http://${internalHost}/health`
  ].join("\n"));
  assert.deepEqual(findings.map((finding: { ruleId: string }) => finding.ruleId), [
    "URL_CREDENTIAL",
    "URL_CREDENTIAL",
    "PRIVATE_NETWORK_URL",
    "PRIVATE_NETWORK_URL",
    "PRIVATE_NETWORK_URL",
    "PRIVATE_ENDPOINT"
  ]);
  const output = findings.map(formatFinding).join("\n");
  assert.equal(output.includes(credential), false);
  assert.equal(output.includes(privateV4), false);
  assert.equal(output.includes(privateV6), false);

  assert.deepEqual(scanText("config/endpoints.example", [
    "DATABASE_URL=postgresql://service:${DB_PASSWORD}@db.example.invalid/app",
    "PRIVATE_API_URL=http://127.0.0.1:4174",
    "INTERNAL_API_URL=${INTERNAL_API_URL}",
    "DOCS_URL=http://forgeproof.local/reference"
  ].join("\n")), []);
});

test("evidence text and compressed or binary payloads cannot bypass the scan", async (context) => {
  const root = await temporaryDirectory(context, "forgeproof-evidence-redteam-");
  const evidence = path.join(root, "evidence");
  await mkdir(evidence, { recursive: true });
  const credential = fixtureCredential();

  await writeFile(path.join(evidence, "gateway.log"), `BPP_TEAM_TOKEN=${credential}\n`, "utf8");
  await writeFile(
    path.join(evidence, "capture.png"),
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), Buffer.from(`\nSTEPFUN_API_KEY=${credential}\n`)]),
  );
  await writeFile(
    path.join(evidence, "run.gz"),
    gzipSync(Buffer.from(`BPP_TEAM_TOKEN=${credential}\n`, "utf8")),
  );
  await writeFile(
    path.join(evidence, "session.trace"),
    storedZip("network.log", Buffer.from(`STEPFUN_API_KEY=${credential}\n`, "utf8")),
  );
  await writeFile(path.join(evidence, "opaque.trace"), Buffer.from("not-a-zip-archive\n", "utf8"));

  const result = await scanTree(root);
  assert.equal(result.evidenceBinariesScanned, 4);
  assert.equal(result.evidenceBinariesSkipped, 0);
  assert.deepEqual(result.findings.map((finding: { path: string }) => finding.path), [
    "evidence/capture.png",
    "evidence/gateway.log",
    "evidence/opaque.trace",
    "evidence/run.gz!/payload",
    "evidence/session.trace!/network.log"
  ]);
  assert.equal(result.findings.find((finding: { path: string }) => finding.path === "evidence/opaque.trace")?.ruleId, "UNSCANNED_EVIDENCE_ARCHIVE");
  assert.equal(JSON.stringify(result).includes(credential), false);
});

test("browser bundle scan covers the real shell and rejects injected runtime configuration", async (context) => {
  const publicRoot = path.join(projectRoot, "apps", "forgeproof-shell", "public");
  assert.deepEqual((await scanTree(publicRoot)).findings, []);

  const root = await temporaryDirectory(context, "forgeproof-bundle-redteam-");
  const assets = path.join(root, "dist", "assets");
  await mkdir(assets, { recursive: true });
  const credential = fixtureCredential();
  const privateAddress = ["192", "168", "50", "7"].join(".");
  await writeFile(path.join(assets, "app.js"), [
    `window.runtime = ${JSON.stringify({ teamToken: credential })};`,
    `window.apiBase = "http://${privateAddress}:9000";`
  ].join("\n"), "utf8");

  const result = await scanTree(root);
  assert.deepEqual(result.findings.map((finding: { ruleId: string }) => finding.ruleId), [
    "HARDCODED_SECRET",
    "PRIVATE_NETWORK_URL"
  ]);
  assert.equal(JSON.stringify(result).includes(credential), false);
  assert.equal(JSON.stringify(result).includes(privateAddress), false);
});

test("Gateway error envelopes and logs omit headers, query credentials, and dependency details", async (context) => {
  const credential = fixtureCredential();
  const internalPath = ["C:", "private", "gateway.log"].join("\\");
  const logs: Array<{ message: string; context: Record<string, unknown> | undefined }> = [];
  const server = createGatewayServer({
    runSource: {
      async startRun() {
        throw new Error(`upstream failure ${credential} ${internalPath}`);
      },
      async *events() {},
      async manifest() {
        throw new Error("unused");
      }
    },
    proofSource: {
      async getProof() {
        return null;
      }
    },
    projection: {
      async sync() {
        return { status: "ACKNOWLEDGED" };
      },
      async finalize() {
        return { status: "FAILED" };
      }
    },
    logger: {
      error(message, contextValue) {
        logs.push({ message, context: contextValue });
      }
    }
  });
  context.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const headers = new Headers({ "content-type": "application/json" });
  headers.set("authorization", ["Bearer", credential].join(" "));
  const response = await fetch(
    `http://127.0.0.1:${address.port}/api/forgeproof/runs?access_token=${encodeURIComponent(credential)}`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ requirementText: "fixture", styleText: "quiet" })
    }
  );
  const body = await response.text();
  const serializedLogs = JSON.stringify(logs);

  assert.equal(response.status, 500);
  assert.match(body, /INTERNAL_ERROR/u);
  assert.equal(body.includes(credential), false);
  assert.equal(body.includes(internalPath), false);
  assert.equal(serializedLogs.includes(credential), false);
  assert.equal(serializedLogs.includes(internalPath), false);
  assert.equal(serializedLogs.includes("access_token"), false);
  assert.deepEqual(logs, [{
    message: "gateway request failed",
    context: {
      code: "INTERNAL_ERROR",
      method: "POST",
      path: "/api/forgeproof/runs",
      runId: undefined,
      causeName: "Error"
    }
  }]);
});
