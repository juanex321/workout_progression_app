// Service worker: keeps the app itself (pages, scripts, styles) on the phone
// so it opens with no signal. API calls are not handled here; the app's
// outbox and saved workout copy (src/lib/offline) take care of data.

const VERSION = "v1";
const PAGES = `pages-${VERSION}`;
const ASSETS = `assets-${VERSION}`;
const APP_PAGES = ["/", "/straight-sets"];
const NAVIGATION_TIMEOUT_MS = 4000;
const MAX_ASSETS = 150;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(PAGES)
      .then((cache) =>
        Promise.all(
          APP_PAGES.map((path) =>
            fetch(path, { credentials: "same-origin" })
              .then((response) => (response.ok && !response.redirected ? cache.put(path, response) : null))
              .catch(() => null),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== PAGES && key !== ASSETS).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(key);
}

// Pages: network first (always the newest app when online), the saved copy
// after a few seconds without an answer or with no network at all.
async function handleNavigation(request) {
  const cache = await caches.open(PAGES);
  const url = new URL(request.url);
  const network = fetch(request).then((response) => {
    if (response.ok && !response.redirected) cache.put(url.pathname, response.clone());
    return response;
  });
  const fallback = () =>
    cache.match(url.pathname).then((hit) => hit || cache.match("/straight-sets") || cache.match("/"));

  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), NAVIGATION_TIMEOUT_MS);
  });
  try {
    const first = await Promise.race([network, timeout]);
    if (first) return first;
    const saved = await fallback();
    return saved || (await network);
  } catch {
    const saved = await fallback();
    if (saved) return saved;
    throw new Error("offline and no saved copy of the app");
  } finally {
    clearTimeout(timer);
  }
}

// Build assets have content hashes in their names: a saved copy never goes stale.
async function handleAsset(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
    void trim(ASSETS, MAX_ASSETS);
  }
  return response;
}

// Other files (manifest, icons): the saved copy at once, refreshed in the background.
async function handleStatic(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);
  return hit || (await network) || Response.error();
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
  } else if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(handleAsset(request));
  } else if (!url.search) {
    event.respondWith(handleStatic(request));
  }
});
