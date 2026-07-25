import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, inflateRawSync } from "node:zlib";

const EXCLUDED_DIRECTORIES = new Set([".git", "node_modules"]);
const EVIDENCE_DIRECTORIES = new Set([
  ".playwright",
  "artifacts",
  "evidence",
  "runs",
  "screenshots",
  "test-results",
  "traces"
]);
const BINARY_EXTENSIONS = new Set([
  ".7z", ".avi", ".db", ".gif", ".gz", ".ico", ".jpeg", ".jpg",
  ".mov", ".mp3", ".mp4", ".pdf", ".png", ".sqlite", ".trace",
  ".webm", ".webp", ".woff", ".woff2", ".zip"
]);
const MAX_ARCHIVE_ENTRIES = 128;
const MAX_ARCHIVE_OUTPUT_BYTES = 16 * 1024 * 1024;

const DIRECT_RULES = [
  ["PRIVATE_KEY", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g],
  ["GITHUB_TOKEN", /\b(?:gh[opsu]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g],
  ["AWS_ACCESS_KEY", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["GOOGLE_API_KEY", /\bAIza[0-9A-Za-z_-]{30,}\b/g],
  ["SLACK_TOKEN", /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g],
  ["NPM_TOKEN", /\bnpm_[A-Za-z0-9]{30,}\b/g],
  ["GENERIC_SK_TOKEN", /\bsk-[A-Za-z0-9_-]{20,}\b/g],
  ["BEARER_TOKEN", /\bBearer\s+[A-Za-z0-9._~+/-]{20,}={0,2}\b/gi]
];

const ASSIGNED_VALUE = "(?:[\\\"'][^\\\"'\\r\\n]*[\\\"']|`[^`\\r\\n]*`|\\$\\{[^}\\r\\n]+\\}|<[^>\\r\\n]+>|\\{\\{[^}\\r\\n]+\\}\\}|[A-Za-z0-9_./#+~$():=-]+)";
const ASSIGNMENT = new RegExp(
  `(["']?[A-Za-z_$][\\w$.-]*["']?)[ \\t]*(?:=(?!=|>)|:)[ \\t]*(${ASSIGNED_VALUE})`,
  "gi"
);
const URL_CANDIDATE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+/gi;
const SECRET_KEY_SUFFIXES = [
  "apikey",
  "authorization",
  "clientsecret",
  "connectionstring",
  "cookie",
  "credential",
  "dsn",
  "password",
  "passwd",
  "privatekey",
  "pwd",
  "secret",
  "token"
];

function normalizeRelative(filePath) {
  return filePath.split(path.sep).join("/");
}

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) line += 1;
  }
  return line;
}

function stripQuotes(value) {
  if ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith("`") && value.endsWith("`"))) {
    return value.slice(1, -1);
  }
  return value;
}

function isPlaceholder(value) {
  const normalized = stripQuotes(value).trim();
  if (normalized === "") return true;
  if (/^(?:example|placeholder|redacted|replace[_-]?me|change[_-]?me|your[_-].*|todo)$/i.test(normalized)) return true;
  if (/^(?:Bearer local-admin|fixture_team_credential|must-not-persist|sk-|gh[opsu]_|github_pat_|npm_)$/i.test(normalized)) return true;
  if (/^(?:<[^>]+>|\$\{[^}]+\}|\{\{[^}]+\}\})$/.test(normalized)) return true;
  if (/^(?:\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%|\$env:[A-Za-z_][A-Za-z0-9_]*)$/i.test(normalized)) return true;
  if (/^(?:process\.env|import\.meta\.env|Deno\.env|getenv\(|env[.(]|config[.(])/i.test(normalized)) return true;
  return false;
}

function isDisabledLiteral(value) {
  const normalized = value.trim();
  if (/^["'`]/u.test(normalized)) return false;
  return /^(?:false|nil|none|null|off|true|undefined|~)$/i.test(normalized);
}

function normalizeKey(value) {
  return stripQuotes(value).replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

function isSecretKey(value) {
  const normalized = normalizeKey(value);
  if (normalized.endsWith("fencingtoken")) return false;
  return SECRET_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix)) ||
    /^(?:credential|password|secret|token)value$/u.test(normalized);
}

function isPrivateEndpointKey(value) {
  const normalized = normalizeKey(value);
  return /(?:private|internal).*(?:base|endpoint|host|origin|url)|(?:base|endpoint|host|origin|url).*(?:private|internal)/u.test(normalized);
}

function isCodeExpression(relativePath, value) {
  if (!/\.(?:[cm]?[jt]sx?)$/i.test(relativePath)) return false;
  const normalized = value.trim();
  if ((normalized.startsWith('"') && normalized.endsWith('"')) ||
      (normalized.startsWith("'") && normalized.endsWith("'")) ||
      (normalized.startsWith("`") && normalized.endsWith("`"))) {
    return false;
  }
  if (/^[A-Za-z_$][\w$]*\([^\r\n]*\)[,;]?$/u.test(normalized)) return true;
  const expression = normalized.replace(/[,;):]*$/u, "");
  return /^(?:[A-Za-z_$][\w$]*)(?:\??\.(?:#?[A-Za-z_$][\w$]*))*$/u.test(expression);
}

function isLocalEndpoint(value) {
  const normalized = stripQuotes(value).trim();
  try {
    const url = new URL(normalized);
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function decodeUrlComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function urlContainsCredential(url) {
  const username = decodeUrlComponent(url.username);
  const password = decodeUrlComponent(url.password);
  if (password !== "") return !isPlaceholder(password);
  return username !== "" && !isPlaceholder(username);
}

function isPrivateHostname(hostname) {
  const host = decodeUrlComponent(hostname).toLowerCase().replace(/^\[|\]$/g, "");
  if (["localhost", "127.0.0.1", "::1"].includes(host)) return false;
  if (["host", "target", "example"].includes(host)) return false;
  if (/^(?:\$\{[^}]+\}|\{\{[^}]+\}\})$/u.test(host)) return false;

  const ipv4 = host.split(".");
  if (ipv4.length === 4 && ipv4.every((part) => /^\d{1,3}$/u.test(part) && Number(part) <= 255)) {
    const [first, second] = ipv4.map(Number);
    return first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 169 && second === 254);
  }

  if (/^(?:fc|fd)[0-9a-f]{2}:/u.test(host) || /^fe[89ab][0-9a-f]:/u.test(host)) return true;
  if (host.endsWith(".internal") || host.endsWith(".corp") || host.endsWith(".lan")) return true;
  return !host.includes(".") && host !== "";
}

function trimUrlCandidate(value) {
  return value.replace(/[),.;\]]+$/u, "");
}

function addUrlMatches(findings, relativePath, text) {
  URL_CANDIDATE.lastIndex = 0;
  for (const match of text.matchAll(URL_CANDIDATE)) {
    if (match.index === undefined) continue;
    const raw = trimUrlCandidate(match[0]);
    let url;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    const line = lineNumberAt(text, match.index);
    if (urlContainsCredential(url)) {
      findings.push({ ruleId: "URL_CREDENTIAL", path: relativePath, line });
    }
    if (isPrivateHostname(url.hostname)) {
      findings.push({ ruleId: "PRIVATE_NETWORK_URL", path: relativePath, line });
    }
  }
}

function addMatches(findings, relativePath, text, ruleId, expression, accept = () => true) {
  expression.lastIndex = 0;
  for (const match of text.matchAll(expression)) {
    if (match.index === undefined || !accept(match)) continue;
    findings.push({
      ruleId,
      path: relativePath,
      line: lineNumberAt(text, match.index)
    });
  }
}

function isKnownScannerFixture(relativePath, match) {
  if (relativePath !== "tests/security.test.ts" || normalizeKey(match[1]) !== "configsecret") return false;
  const value = match[2]?.trim() ?? "";
  if (!/^["'][^"']{1,2}["']$/u.test(value)) return false;
  const end = (match.index ?? 0) + match[0].length;
  return /^\.repeat\(\d+\)/u.test(match.input.slice(end));
}

export function scanText(relativePath, text) {
  const findings = [];
  for (const [ruleId, expression] of DIRECT_RULES) {
    addMatches(findings, relativePath, text, ruleId, expression);
  }
  addUrlMatches(findings, relativePath, text);
  addMatches(
    findings,
    relativePath,
    text,
    "HARDCODED_SECRET",
    ASSIGNMENT,
    (match) => isSecretKey(match[1]) &&
      !isPlaceholder(match[2]) &&
      !isDisabledLiteral(match[2]) &&
      !isKnownScannerFixture(relativePath, match) &&
      !isCodeExpression(relativePath, match[2])
  );
  addMatches(
    findings,
    relativePath,
    text,
    "PRIVATE_ENDPOINT",
    ASSIGNMENT,
    (match) => isPrivateEndpointKey(match[1]) &&
      !isPlaceholder(match[2]) &&
      !isDisabledLiteral(match[2]) &&
      !isCodeExpression(relativePath, match[2]) &&
      !isLocalEndpoint(match[2])
  );
  return findings;
}

function isEvidenceBinary(relativePath, bytes) {
  const segments = relativePath.split("/");
  const isEvidence = segments.some((segment) => EVIDENCE_DIRECTORIES.has(segment.toLowerCase()));
  if (!isEvidence) return false;
  return BINARY_EXTENSIONS.has(path.extname(relativePath).toLowerCase()) || bytes.includes(0);
}

function printableText(bytes, encoding) {
  return bytes
    .toString(encoding)
    .replace(/[^\u0009\u000a\u000d\u0020-\u007e]+/gu, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodedBinaryTexts(bytes) {
  const texts = new Set();
  for (const encoding of ["latin1", "utf16le"]) {
    const decoded = printableText(bytes, encoding);
    if (decoded.length >= 4) texts.add(decoded);
  }
  return [...texts];
}

function zipEntries(bytes) {
  const entries = [];
  const minimumEocdOffset = Math.max(0, bytes.length - 65_557);
  let eocd = -1;
  for (let cursor = bytes.length - 22; cursor >= minimumEocdOffset; cursor -= 1) {
    if (bytes.readUInt32LE(cursor) === 0x06054b50) {
      eocd = cursor;
      break;
    }
  }
  if (eocd < 0) return { entries, complete: false };

  const declaredEntryCount = bytes.readUInt16LE(eocd + 10);
  const entryCount = Math.min(declaredEntryCount, MAX_ARCHIVE_ENTRIES);
  let complete = declaredEntryCount <= MAX_ARCHIVE_ENTRIES;
  let cursor = bytes.readUInt32LE(eocd + 16);
  let outputBytes = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50) {
      complete = false;
      break;
    }
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const fileNameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + fileNameLength;
    const name = bytes.subarray(cursor + 46, Math.min(nameEnd, bytes.length)).toString("utf8");
    cursor = nameEnd + extraLength + commentLength;

    if (name.endsWith("/")) continue;
    if ((flags & 1) !== 0 || uncompressedSize > MAX_ARCHIVE_OUTPUT_BYTES) {
      complete = false;
      continue;
    }
    if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== 0x04034b50) {
      complete = false;
      continue;
    }
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const end = start + compressedSize;
    if (end > bytes.length) {
      complete = false;
      continue;
    }

    try {
      const compressed = bytes.subarray(start, end);
      const content = method === 0
        ? Buffer.from(compressed)
        : method === 8
          ? inflateRawSync(compressed, { maxOutputLength: MAX_ARCHIVE_OUTPUT_BYTES - outputBytes })
          : null;
      if (!content || content.length !== uncompressedSize) {
        complete = false;
        continue;
      }
      outputBytes += content.length;
      if (outputBytes > MAX_ARCHIVE_OUTPUT_BYTES) {
        complete = false;
        break;
      }
      entries.push({ name, content });
    } catch {
      complete = false;
      continue;
    }
  }
  return { entries, complete };
}

function scanEvidenceBinary(relativePath, bytes) {
  const candidates = [];
  const archiveFindings = [];
  const extension = path.extname(relativePath).toLowerCase();
  if (extension === ".gz") {
    try {
      candidates.push({
        path: `${relativePath}!/payload`,
        bytes: gunzipSync(bytes, { maxOutputLength: MAX_ARCHIVE_OUTPUT_BYTES })
      });
    } catch {
      archiveFindings.push({ ruleId: "UNSCANNED_EVIDENCE_ARCHIVE", path: relativePath, line: 1 });
    }
  }
  if (extension === ".zip" || extension === ".trace") {
    const archive = zipEntries(bytes);
    for (const entry of archive.entries) {
      candidates.push({ path: `${relativePath}!/${entry.name}`, bytes: entry.content });
    }
    if (!archive.complete) {
      archiveFindings.push({ ruleId: "UNSCANNED_EVIDENCE_ARCHIVE", path: relativePath, line: 1 });
    }
  }
  if (candidates.length === 0) candidates.push({ path: relativePath, bytes });

  const findings = [...archiveFindings];
  let inspectedText = false;
  for (const candidate of candidates) {
    for (const text of decodedBinaryTexts(candidate.bytes)) {
      inspectedText = true;
      findings.push(...scanText(candidate.path, text));
    }
  }
  const deduplicated = new Map();
  for (const finding of findings) {
    deduplicated.set(`${finding.ruleId}\0${finding.path}\0${finding.line}`, finding);
  }
  return { findings: [...deduplicated.values()], inspectedText };
}

async function collectFiles(root, current = root) {
  const entries = await readdir(current, { withFileTypes: true });
  entries.sort((left, right) => compareText(left.name, right.name));
  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory() && EXCLUDED_DIRECTORIES.has(entry.name)) continue;
    const absolute = path.join(current, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectFiles(root, absolute));
    } else if (entry.isFile()) {
      files.push(absolute);
    }
  }
  return files;
}

export async function scanTree(rootPath) {
  const root = await realpath(path.resolve(rootPath));
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory()) throw new Error("scan root must be a directory");

  const findings = [];
  let filesScanned = 0;
  let evidenceBinariesSkipped = 0;
  let evidenceBinariesScanned = 0;
  for (const absolute of await collectFiles(root)) {
    const relativePath = normalizeRelative(path.relative(root, absolute));
    const bytes = await readFile(absolute);
    if (isEvidenceBinary(relativePath, bytes)) {
      evidenceBinariesScanned += 1;
      const binaryResult = scanEvidenceBinary(relativePath, bytes);
      findings.push(...binaryResult.findings);
      if (!binaryResult.inspectedText) evidenceBinariesSkipped += 1;
      continue;
    }
    filesScanned += 1;
    findings.push(...scanText(relativePath, bytes.toString("utf8")));
  }
  findings.sort((left, right) =>
    compareText(left.path, right.path) ||
    left.line - right.line ||
    compareText(left.ruleId, right.ruleId)
  );
  return { findings, filesScanned, evidenceBinariesScanned, evidenceBinariesSkipped };
}

export function formatFinding(finding) {
  return `${finding.ruleId} ${JSON.stringify(finding.path)}:${finding.line}`;
}

async function main() {
  const root = process.argv[2] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = await scanTree(root);
  if (result.findings.length > 0) {
    process.stderr.write(`secret scan failed: ${result.findings.length} finding(s)\n`);
    for (const finding of result.findings) process.stderr.write(`${formatFinding(finding)}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `secret scan ok: ${result.filesScanned} text file(s), ${result.evidenceBinariesScanned} evidence binary file(s) inspected, ${result.evidenceBinariesSkipped} opaque\n`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    process.stderr.write("secret scan failed: scanner error\n");
    process.exitCode = 1;
  });
}
