importScripts("/runtime-config.js");

const CACHE_NAME = "forgeproof-shell-v1";
const CORE_FILES = ["/", "/index.html", "/runtime-config.js", "/styles.css", "/app.js", "/assets/proof-grid.svg"];
const config = globalThis.__FORGEPROOF_RUNTIME__ || {};
const cacheRecordedApis = config.sourceMode === "RECORDED_ACTUAL_RUN";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("forgeproof-shell-") && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

function isRecordedRead(url, request) {
  return cacheRecordedApis && request.method === "GET" &&
    /^\/api\/forgeproof\/runs\/[^/]+(?:\/result)?$/u.test(url.pathname);
}

async function replayResponse(response) {
  const headers = new Headers(response.headers);
  headers.set("X-ForgeProof-Replay", "service-worker-cache");
  return new Response(await response.arrayBuffer(), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function networkFirst(request, cacheKey = request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(cacheKey, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(cacheKey);
    if (!cached) throw error;
    return replayResponse(cached);
  }
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== "GET") return;
  if (event.request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        return await fetch(event.request);
      } catch {
        const cached = await caches.match("/index.html") || await caches.match("/");
        if (!cached) return Response.error();
        return replayResponse(cached);
      }
    })());
    return;
  }
  if (isRecordedRead(url, event.request)) {
    event.respondWith(networkFirst(event.request));
    return;
  }
  if (CORE_FILES.includes(url.pathname)) event.respondWith(networkFirst(event.request, url.pathname));
});

self.addEventListener("message", (event) => {
  if (event.data?.type !== "CLEAR_RECORDED_API_CACHE") return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const keys = await cache.keys();
    await Promise.all(keys.filter((request) => new URL(request.url).pathname.startsWith("/api/forgeproof/runs/"))
      .map((request) => cache.delete(request)));
  })());
});
