import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { GatewayHttpError } from "./errors.ts";
import type { StaticFilesOptions } from "./types.ts";

const mediaTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
};

function isInside(root: string, target: string): boolean {
  const relation = relative(root, target);
  return relation === "" || (!relation.startsWith(`..${sep}`) && relation !== ".." && !isAbsolute(relation));
}

async function resolvePublicFile(
  root: string,
  pathname: string,
  indexFile: string
): Promise<{ path: string; size: number } | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new GatewayHttpError(400, "INPUT_INVALID", "Request path is invalid");
  }
  if (decoded.includes("\0") || decoded.includes("\\") || decoded.split("/").includes("..")) {
    throw new GatewayHttpError(400, "INPUT_INVALID", "Request path is invalid");
  }

  const realRoot = await realpath(root);
  let candidate = resolve(realRoot, `.${decoded}`);
  if (!isInside(realRoot, candidate)) {
    throw new GatewayHttpError(400, "INPUT_INVALID", "Request path is invalid");
  }

  try {
    let stat = await lstat(candidate);
    if (stat.isDirectory()) {
      candidate = join(candidate, indexFile);
      stat = await lstat(candidate);
    }
    if (!stat.isFile()) return null;
    const realCandidate = await realpath(candidate);
    if (!isInside(realRoot, realCandidate)) {
      throw new GatewayHttpError(400, "INPUT_INVALID", "Request path is invalid");
    }
    return { path: realCandidate, size: stat.size };
  } catch (error) {
    if (error instanceof GatewayHttpError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function serveStaticFile(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  options: StaticFilesOptions
): Promise<boolean> {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const indexFile = options.indexFile ?? "index.html";
  let file = await resolvePublicFile(options.root, pathname, indexFile);
  if (!file && options.spaFallback && request.headers.accept?.includes("text/html")) {
    file = await resolvePublicFile(options.root, `/${indexFile}`, indexFile);
  }
  if (!file) return false;

  response.writeHead(200, {
    "Cache-Control": "no-cache",
    "Content-Length": file.size,
    "Content-Type": mediaTypes[extname(file.path).toLowerCase()] ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff"
  });
  if (request.method === "HEAD") {
    response.end();
    return true;
  }
  await pipeline(createReadStream(file.path), response);
  return true;
}
