/* AAK POS offline app shell. Firestore owns data synchronization; this worker only caches static app files. */
const CACHE_NAME = "aak-pos-shell-v5";
const APP_SHELL = [
  "./",
  "./index.html",
  "./firebase-config.js",
  "./icon.svg",
  "./manifest.webmanifest",
  "./vendor/firebase-app-compat.js",
  "./vendor/firebase-auth-compat.js",
  "./vendor/firebase-firestore-compat.js",
  "./vendor/firebase-functions-compat.js",
  "./vendor/qrcode.min.js",
  "./vendor/xlsx.full.min.js"
];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(async cache => {
    // Cache each available shell asset independently. One optional/missing vendor
    // file must not abort installation of the whole offline app shell.
    await Promise.all(APP_SHELL.map(async path => {
      try { await cache.add(path); }
      catch (error) { console.warn("AK shell asset not cached:", path, error); }
    }));
  }).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => (k.startsWith("ak-sale-shell-") || k.startsWith("aak-pos-shell-")) && k !== CACHE_NAME).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  const url = new URL(req.url);
  if (url.pathname.includes("/__/") || /firestore|googleapis|identitytoolkit/i.test(url.pathname)) return;
  // Navigation is network-first so a deployed app update is not hidden by a stale cached index.
  if (req.mode === "navigate") {
    event.respondWith(fetch(req).then(response => {
      if (response && response.ok && response.type === "basic") {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put("./index.html", copy));
      }
      return response;
    }).catch(() => caches.match("./index.html").then(cached =>
      cached || new Response("Offline: app shell is not cached yet.", {status: 503, headers: {"Content-Type":"text/plain; charset=utf-8"}})
    )));
    return;
  }
  event.respondWith(caches.match(req).then(cached => {
    if (cached) return cached;
    return fetch(req).then(response => {
      if (response && response.ok && response.type === "basic") {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
      }
      return response;
    }).catch(() => new Response("Offline: this resource is not cached.", {status: 503, headers: {"Content-Type":"text/plain; charset=utf-8"}}));
  }));
});
