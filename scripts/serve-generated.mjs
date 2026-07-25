import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "synesthesia");
const index = await readFile(join(root, "index.html"));
const port = Number.parseInt(process.env.GENERATED_PORT ?? "4181", 10);

const server = createServer((request, response) => {
  if (request.method !== "GET" || !["/", "/index.html"].includes(request.url ?? "")) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }
  response.writeHead(200, {
    "cache-control": "no-store",
    "content-type": "text/html; charset=utf-8"
  });
  response.end(index);
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`Generated frontend: http://127.0.0.1:${port}\n`);
});
