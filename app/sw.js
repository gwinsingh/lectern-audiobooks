// Lectern service worker: keeps only the app shell (page, script, styles, icons), network-first.
// Why: a home-screen app that cannot reach the laptop (Tailscale off, laptop asleep) otherwise opens to a blank
// iOS error page with no way to retry. With the cached shell the app opens and says what is wrong.
// Never touches /api or /lib (books, audio, progress always come from the laptop). Offline audio is a later roadmap item.
const CACHE = "lectern-shell-v3";
const SHELL = ["/", "/app.js", "/app.css", "/manifest.webmanifest", "/icon-180.png", "/icon-192.png", "/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  const nav = e.request.mode === "navigate";
  if (!nav && !SHELL.includes(u.pathname)) return; // api, lib, audio: straight to the network
  e.respondWith(
    fetch(e.request)
      .then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(nav ? "/" : u.pathname, copy)); } return r; })
      .catch(() => caches.match(nav ? "/" : u.pathname))
  );
});
