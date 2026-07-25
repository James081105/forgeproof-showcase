import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

const DIRECT_RULES = [
  ["PRIVATE_KEY", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g],
  ["GITHUB_TOKEN", /\b(?:gh[opsu]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g],
  ["AWS_ACCESS_KEY", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["GOOGLE_API_KEY", /\bAIza[0-9A-Za-z_-]{30,}\b/g],
  ["SLACK_TOKEN", /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g],
  ["GENERIC_SK_TOKEN", /\bsk-[A-Za-z0-9_-]{20,}\b/g],
  ["BEARER_TOKEN", /\bBearer\s+[A-Za-z0-9._~+/-]{20,}={0,2}\b/gi],
  ["URL_CREDENTIAL", /\bhttps?:\/\/[^\s/@:]+:[^\s/@]+@[^\s/]+/gi],
  ["PRIVATE_NETWORK_URL", /\bhttps?:\/\/(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?::\d+)?\b/gi]
];

const SECRET_NAME = "(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|password|passwd|pwd|secret|token)";
const ASSIGNED_VALUE = "(?:[\\\"'][^\\\"'\\r\\n]*[\\\"']|`[^`\\r\\n]*`|\\$\\{[^}\\r\\n]+\\}|<[^>\\r\\n]+>|\\{\\{[^}\\r\\n]+\\}\\}|[A-Za-z0-9_./+~${}():=-]+)";
const SECRET_ASSIGNMENT = new RegExp(
  `(?:["']?\\b${SECRET_NAME}\\b["']?)\\s*(?:=|:)\\s*(${ASSIGNED_VALUE})`,
  "gi"
);
const PRIVATE_ENDPOINT_ASSIGNMENT = new RegExp(
  `(?:["']?\\b(?:private|internal)[_-]?(?:api[_-]?)?(?:endpoint|url)\\b["']?)\\s*(?:=|:)\\s*(${ASSIGNED_VALUE})`,
  "gi"
);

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
      (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function isPlaceholder(value) {
  const normalized = stripQuotes(value).trim();
  if (normalized === "") return true;
  if (/^(?:example|placeholder|redacted|replace[_-]?me|change[_-]?me|your[_-].*|todo)$/i.test(normalized)) return true;
  if (/^(?:<[^>]+>|\$\{[^}]+\}|\{\{[^}]+\}\})$/.test(normalized)) return true;
  if (/^(?:process\.env|import\.meta\.env|Deno\.env|getenv\(|env\.)/i.test(normalized)) return true;
  return false;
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
  return /^(?:[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*|!?\.[A-Za-z_$][\w$]*)+)$/u.test(expression);
}

function isLocalEndpoint(value) {
  const normalized = stripQuotes(value).trim();
  try {
    const url = new URL(normalized);
    return ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  } catch {
    return false;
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

export function scanText(relativePath, text) {
  const findings = [];
  for (const [ruleId, expression] of DIRECT_RULES) {
    addMatches(findings, relativePath, text, ruleId, expression);
  }
  addMatches(
    findings,
    relativePath,
    text,
    "HARDCODED_SECRET",
    SECRET_ASSIGNMENT,
    (match) => !isPlaceholder(match[1]) && !isCodeExpression(relativePath, match[1])
  );
  addMatches(
    findings,
    relativePath,
    text,
    "PRIVATE_ENDPOINT",
    PRIVATE_ENDPOINT_ASSIGNMENT,
    (match) => !isPlaceholder(match[1]) && !isLocalEndpoint(match[1])
  );
  return findings;
}

function isEvidenceBinary(relativePath, bytes) {
  const segments = relativePath.split("/");
  const isEvidence = segments.some((segment) => EVIDENCE_DIRECTORIES.has(segment));
  if (!isEvidence) return false;
  return BINARY_EXTENSIONS.has(path.extname(relativePath).toLowerCase()) || bytes.includes(0);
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
  for (const absolute of await collectFiles(root)) {
    const relativePath = normalizeRelative(path.relative(root, absolute));
    const bytes = await readFile(absolute);
    if (isEvidenceBinary(relativePath, bytes)) {
      evidenceBinariesSkipped += 1;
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
  return { findings, filesScanned, evidenceBinariesSkipped };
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
    `secret scan ok: ${result.filesScanned} text file(s), ${result.evidenceBinariesSkipped} evidence binary file(s) skipped\n`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    process.stderr.write("secret scan failed: scanner error\n");
    process.exitCode = 1;
  });
}
