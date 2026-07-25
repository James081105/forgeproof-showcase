import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";

const types = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml; charset=utf-8"]
]);

function options(args) {
  const parsed = { root: "dist/forgeproof-shell", port: 4173 };
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--root") parsed.root = args[++index];
    else if (args[index] === "--port") parsed.port = Number(args[++index]);
    else throw new Error("unknown command-line argument");
  }
  if (!Number.isSafeInteger(parsed.port) || parsed.port < 1 || parsed.port > 65535) {
    throw new Error("port must be an integer from 1 to 65535");
  }
  parsed.root = path.resolve(parsed.root);
  return parsed;
}

const configured = options(process.argv.slice(2));

async function fileFor(requestUrl) {
  const url = new URL(requestUrl ?? "/", "http://127.0.0.1");
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  const requested = pathname === "/" || !path.extname(pathname)
    ? "index.html"
    : pathname.replace(/^\/+/, "");
  const absolute = path.resolve(configured.root, requested);
  const relative = path.relative(configured.root, absolute);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  try {
    return (await stat(absolute)).isFile() ? absolute : null;
  } catch {
    return null;
  }
}

const server = createServer(async (request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  if (request.url === "/_health") {
    response.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end("ok\n");
    return;
  }
  const file = await fileFor(request.url);
  if (!file) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("not found\n");
    return;
  }
  response.writeHead(200, {
    "content-type": types.get(path.extname(file).toLowerCase()) ?? "application/octet-stream",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  if (request.method === "HEAD") response.end();
  else createReadStream(file).pipe(response);
});

server.listen(configured.port, "127.0.0.1", () => {
  process.stdout.write(`static server ready: http://127.0.0.1:${configured.port}\n`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
