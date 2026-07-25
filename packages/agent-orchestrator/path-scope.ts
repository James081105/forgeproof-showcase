import { OrchestratorError } from "./errors.ts";

export function normalizeScope(scope: string): string {
  if (typeof scope !== "string" || scope.trim().length === 0) {
    throw new OrchestratorError("INVALID_TASK", "writeScope entries must be non-empty strings");
  }
  let normalized = scope.trim().replaceAll("\\", "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  normalized = normalized.replace(/\/{2,}/g, "/").replace(/\/$/, "");
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split("/").includes("..")
  ) {
    throw new OrchestratorError("INVALID_TASK", `Unsafe writeScope entry ${scope}`);
  }
  return normalized;
}

export function pathMatchesScope(path: string, scope: string): boolean {
  let normalizedPath: string;
  try {
    normalizedPath = normalizeScope(path);
  } catch {
    throw new OrchestratorError("INVALID_RESULT", `Unsafe changed file path ${path}`);
  }

  const normalizedScope = normalizeScope(scope);
  const escaped = normalizedScope.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const regexSource = escaped
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${regexSource}$`).test(normalizedPath);
}

export function scopePatternsOverlap(left: string, right: string): boolean {
  const a = normalizeScope(left);
  const b = normalizeScope(right);
  if (a === b || pathMatchesScope(a, b) || pathMatchesScope(b, a)) return true;

  const aPrefix = staticScopePrefix(a);
  const bPrefix = staticScopePrefix(b);
  const aHasGlob = aPrefix !== a;
  const bHasGlob = bPrefix !== b;
  if (!aHasGlob && !bHasGlob) {
    return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  }
  if (aPrefix === "" || bPrefix === "") return true;
  return (
    aPrefix === bPrefix ||
    aPrefix.startsWith(`${bPrefix}/`) ||
    bPrefix.startsWith(`${aPrefix}/`)
  );
}

function staticScopePrefix(scope: string): string {
  const wildcard = scope.search(/[?*]/);
  if (wildcard === -1) return scope;
  return scope.slice(0, wildcard).replace(/\/$/, "");
}
