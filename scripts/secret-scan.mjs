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

function decodeUtf16(bytes, byteOrder) {
  let start = 0;
  if (bytes.length >= 2 &&
      ((byteOrder === "le" && bytes[0] === 0xff && bytes[1] === 0xfe) ||
       (byteOrder === "be" && bytes[0] === 0xfe && bytes[1] === 0xff))) {
    start = 2;
  }
  const evenLength = (bytes.length - start) & ~1;
  const source = bytes.subarray(start, start + evenLength);
  if (byteOrder === "le") return source.toString("utf16le");
  const swapped = Buffer.allocUnsafe(source.length);
  for (let index = 0; index < source.length; index += 2) {
    swapped[index] = source[index + 1];
    swapped[index + 1] = source[index];
  }
  return swapped.toString("utf16le");
}

function detectedUtf16ByteOrder(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return "le";
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return "be";

  const sampleLength = Math.min(bytes.length & ~1, 4096);
  const pairs = sampleLength / 2;
  if (pairs < 4) return null;
  let evenNuls = 0;
  let oddNuls = 0;
  for (let index = 0; index < sampleLength; index += 2) {
    if (bytes[index] === 0) evenNuls += 1;
    if (bytes[index + 1] === 0) oddNuls += 1;
  }
  if (oddNuls / pairs >= 0.6 && evenNuls / pairs <= 0.1) return "le";
  if (evenNuls / pairs >= 0.6 && oddNuls / pairs <= 0.1) return "be";
  return null;
}

function printableText(text) {
  return text
    .replace(/[^\u0009\u000a\u000d\u0020-\u007e]+/gu, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodedTextFileTexts(bytes) {
  const texts = new Set();
  const utf8Start = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  texts.add(bytes.subarray(utf8Start).toString("utf8"));
  const byteOrder = detectedUtf16ByteOrder(bytes);
  if (byteOrder) texts.add(decodeUtf16(bytes, byteOrder));
  return [...texts];
}

function decodedBinaryTexts(bytes) {
  const texts = new Set();
  for (const decodedText of [
    bytes.toString("latin1"),
    decodeUtf16(bytes, "le"),
    decodeUtf16(bytes, "be")
  ]) {
    const decoded = printableText(decodedText);
    if (decoded.length >= 4) texts.add(decoded);
  }
  return [...texts];
}

function zipExtraCandidates(bytes, label) {
  const candidates = [];
  let cursor = 0;
  let fieldIndex = 0;
  while (cursor < bytes.length) {
    if (cursor + 4 > bytes.length) {
      return { candidates: [{ name: `${label}-raw`, content: bytes }], complete: false };
    }
    const size = bytes.readUInt16LE(cursor + 2);
    const end = cursor + 4 + size;
    if (end > bytes.length) {
      return { candidates: [{ name: `${label}-raw`, content: bytes }], complete: false };
    }
    if (size > 0) {
      candidates.push({
        name: `${label}-${String(fieldIndex + 1).padStart(3, "0")}`,
        content: bytes.subarray(cursor + 4, end)
      });
    }
    fieldIndex += 1;
    cursor = end;
  }
  return { candidates, complete: true };
}

function safeArchiveEntryName(name, index) {
  const fallback = `entry-${String(index + 1).padStart(3, "0")}`;
  const normalized = name.replaceAll("\\", "/");
  if (normalized.length === 0 || normalized.length > 240 || normalized.startsWith("/") || normalized.includes("\0")) {
    return fallback;
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return fallback;
  if (!/^[\u0020-\u007e]+$/u.test(normalized)) return fallback;
  if (scanText("archive-entry-name", normalized).length > 0) return fallback;
  return normalized;
}

function zipEntries(bytes) {
  const entries = [];
  const metadata = [];
  const minimumEocdOffset = Math.max(0, bytes.length - MAX_ARCHIVE_OUTPUT_BYTES - 65_557);
  let eocd = -1;
  for (let cursor = bytes.length - 22; cursor >= minimumEocdOffset; cursor -= 1) {
    if (bytes.readUInt32LE(cursor) !== 0x06054b50) continue;
    const centralSize = bytes.readUInt32LE(cursor + 12);
    const centralOffset = bytes.readUInt32LE(cursor + 16);
    const commentLength = bytes.readUInt16LE(cursor + 20);
    if (centralOffset + centralSize === cursor && cursor + 22 + commentLength <= bytes.length) {
      eocd = cursor;
      break;
    }
  }
  if (eocd < 0) return { entries, metadata, complete: false };

  const diskNumber = bytes.readUInt16LE(eocd + 4);
  const centralDisk = bytes.readUInt16LE(eocd + 6);
  const entriesOnDisk = bytes.readUInt16LE(eocd + 8);
  const declaredEntryCount = bytes.readUInt16LE(eocd + 10);
  const entryCount = Math.min(declaredEntryCount, MAX_ARCHIVE_ENTRIES);
  const centralSize = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  const centralEnd = centralOffset + centralSize;
  const archiveCommentLength = bytes.readUInt16LE(eocd + 20);
  const eocdEnd = eocd + 22 + archiveCommentLength;
  let complete = declaredEntryCount <= MAX_ARCHIVE_ENTRIES &&
    diskNumber === 0 && centralDisk === 0 && entriesOnDisk === declaredEntryCount;
  let cursor = centralOffset;
  let outputBytes = 0;
  const localRanges = [];

  function addMetadata(name, content) {
    if (content.length === 0) return;
    outputBytes += content.length;
    if (outputBytes > MAX_ARCHIVE_OUTPUT_BYTES) {
      complete = false;
      return;
    }
    metadata.push({ name, content });
  }

  function addExtra(prefix, content) {
    const parsed = zipExtraCandidates(content, prefix);
    if (!parsed.complete) complete = false;
    for (const candidate of parsed.candidates) addMetadata(candidate.name, candidate.content);
  }

  addMetadata("archive-comment", bytes.subarray(eocd + 22, eocdEnd));
  addMetadata("trailing-slack", bytes.subarray(eocdEnd));

  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > centralEnd || bytes.readUInt32LE(cursor) !== 0x02014b50) {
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
    const extraEnd = nameEnd + extraLength;
    const commentEnd = extraEnd + commentLength;
    if (commentEnd > centralEnd) {
      complete = false;
      break;
    }
    const centralNameBytes = bytes.subarray(cursor + 46, nameEnd);
    const centralExtra = bytes.subarray(nameEnd, extraEnd);
    const entryComment = bytes.subarray(extraEnd, commentEnd);
    const decodedName = centralNameBytes.toString((flags & 0x800) !== 0 ? "utf8" : "latin1");
    const entryLabel = `entry-${String(index + 1).padStart(3, "0")}`;
    addMetadata(`${entryLabel}-central-name`, centralNameBytes);
    addExtra(`${entryLabel}-central-extra`, centralExtra);
    addMetadata(`${entryLabel}-comment`, entryComment);
    cursor = commentEnd;

    if ((flags & 1) !== 0 || uncompressedSize > MAX_ARCHIVE_OUTPUT_BYTES) {
      complete = false;
      continue;
    }
    if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== 0x04034b50) {
      complete = false;
      continue;
    }
    const localFlags = bytes.readUInt16LE(localOffset + 6);
    const localMethod = bytes.readUInt16LE(localOffset + 8);
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const localNameStart = localOffset + 30;
    const localNameEnd = localNameStart + localNameLength;
    const localExtraEnd = localNameEnd + localExtraLength;
    if (localExtraEnd > centralOffset) {
      complete = false;
      continue;
    }
    const localNameBytes = bytes.subarray(localNameStart, localNameEnd);
    addMetadata(`${entryLabel}-local-name`, localNameBytes);
    addExtra(`${entryLabel}-local-extra`, bytes.subarray(localNameEnd, localExtraEnd));
    if (!localNameBytes.equals(centralNameBytes) || localMethod !== method || (localFlags & 0x801) !== (flags & 0x801)) {
      complete = false;
    }
    const start = localExtraEnd;
    const end = start + compressedSize;
    if (end > centralOffset) {
      complete = false;
      continue;
    }
    localRanges.push({ start: localOffset, end });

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
      if (!decodedName.endsWith("/")) {
        entries.push({ name: safeArchiveEntryName(decodedName, index), content });
      }
    } catch {
      complete = false;
      continue;
    }
  }
  if (cursor !== centralEnd) complete = false;

  localRanges.sort((left, right) => left.start - right.start || left.end - right.end);
  let coveredUntil = 0;
  let gapIndex = 0;
  for (const range of localRanges) {
    if (range.start < coveredUntil) complete = false;
    if (range.start > coveredUntil) {
      addMetadata(`local-gap-${String(++gapIndex).padStart(3, "0")}`, bytes.subarray(coveredUntil, range.start));
    }
    coveredUntil = Math.max(coveredUntil, range.end);
  }
  if (coveredUntil < centralOffset) {
    addMetadata(`local-gap-${String(++gapIndex).padStart(3, "0")}`, bytes.subarray(coveredUntil, centralOffset));
  }
  return { entries, metadata, complete };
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
    for (const metadata of archive.metadata) {
      candidates.push({ path: `${relativePath}!/__metadata/${metadata.name}`, bytes: metadata.content });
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
    for (const text of decodedTextFileTexts(bytes)) {
      findings.push(...scanText(relativePath, text));
    }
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
