const CACHE_NAME = "menucontrol-v3";
const ASSETS = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "foodlog-api.js",
  "foodlog-logic.js",
  "foodlog-ui.js",
  "manifest.json",
  "data/menu_catalog_carbs.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  // Only same-origin GETs (the app's own files) are served from cache.
  // Backend POSTs to script.google.com and anything else go straight to the network.
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  // Network first, so an update shows on the next launch; cache when offline.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }))
  );
});
