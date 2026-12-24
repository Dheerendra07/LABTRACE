// Opens the app from this device, so it appears at once even while the server
// wakes up or there is no signal. The server puts VERSION and FILES above.
// Only the app itself is kept here. Research is never cached.
const CACHE = `labtrace-${VERSION}`;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(FILES.map(async (file) => {
      const response = await fetch(file, { cache: "reload" });
      // Mid-release, an older server may still answer. Never mix two versions.
      if (!response.ok || response.headers.get("X-Labtrace-Shell") !== VERSION) throw new Error(`Not ready: ${file}`);
      await cache.put(file, response);
    }));
    await self.skipWaiting();
  })().catch(async (error) => { await caches.delete(CACHE); throw error; }));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith("labtrace-") && name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith("/console/")) return;
  const file = request.mode === "navigate" ? "/console/" : url.pathname;
  event.respondWith(caches.open(CACHE).then((cache) => cache.match(file)).then((kept) => kept || fetch(request)));
});
