// Lectern service worker: opens the app with no network, keeps a small cache of library data and covers, and serves
// downloaded books. Design and limits: docs/OFFLINE.md.
//
// Caches (sizes are caps, trimmed oldest-first):
//   shell-<build>  page, script, styles, icons            cache-first, refreshed in the background
//   data           library lists, book/chapter JSON        network-first (3 s), then the last copy
//   img            covers, thumbnails, figure images       cache-first, 300 entries
//   ahead          the playing book's current/next chapter  written by the page, 4 audio files
//   dl             books the user downloaded               written by the page, never trimmed here
// The server writes a build stamp below, so any change to the app files installs a new worker.
const BUILD = "__BUILD__";
const SHELL_CACHE = "lectern-shell-" + BUILD;
const DATA = "lectern-data", IMG = "lectern-img", AHEAD = "lectern-ahead", DL = "lectern-dl";
const KEEP = [SHELL_CACHE, DATA, IMG, AHEAD, DL];
const SHELL = ["/", "/app.js", "/app.css", "/manifest.webmanifest", "/icon-180.png", "/icon-192.png", "/icon-512.png"];
const CAPS = { [DATA]: 600, [IMG]: 300 };
const TIMEOUT = 3000;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("lectern-") && !KEEP.includes(k)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// the server was unreachable a moment ago: answer from the cache at once instead of waiting on every request
let downAt = 0;
const recentlyDown = () => Date.now() - downAt < 15000;

async function trim(name) {
  const cap = CAPS[name]; if (!cap) return;
  const c = await caches.open(name), keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - cap))) await c.delete(k);
}
async function put(name, req, res) {
  const c = await caches.open(name);
  await c.delete(req, { ignoreSearch: true }).catch(() => {});  // one copy per path
  await c.put(req, res);
  trim(name);
}
// a downloaded or prefetched copy wins over the general caches
const fromDl = (req) => caches.open(DL).then((c) => c.match(req, { ignoreSearch: true }))
  .then((r) => r || caches.open(AHEAD).then((c) => c.match(req, { ignoreSearch: true })));

// network first; after TIMEOUT (or when the server was just unreachable) the cached copy, while the request finishes
// in the background and refreshes the cache. A downloaded book's JSON is refreshed in the download cache too.
async function networkFirst(e, req, name) {
  const cached = () => fromDl(req).then((r) => r || caches.match(req, { ignoreSearch: name === IMG }));
  const net = fetch(req).then(async (r) => {
    if (r.ok) {
      downAt = 0;
      const copy = r.clone();
      e.waitUntil((async () => {
        await put(name, req, copy.clone());
        const dl = await caches.open(DL); if (await dl.match(req)) await dl.put(req, copy);
      })());
    }
    return r;
  }, (err) => { downAt = Date.now(); throw err; });
  e.waitUntil(net.catch(() => {}));
  if (recentlyDown()) { const c = await cached(); if (c) return c; }
  const timer = new Promise((ok) => setTimeout(ok, TIMEOUT, null));
  const first = await Promise.race([net.catch(() => null), timer]);
  if (first) return first;
  const c = await cached();
  if (c) { if (!first) downAt = downAt || Date.now(); return c; }
  return net.catch(() => new Response(JSON.stringify({ error: "offline" }), { status: 503, headers: { "Content-Type": "application/json" } }));
}

async function cacheFirst(e, req, name) {
  const hit = (await fromDl(req)) || (await caches.match(req));
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok && r.status === 200) { const copy = r.clone(); e.waitUntil(put(name, req, copy)); }
  return r;
}

// iOS Safari asks for audio in byte ranges (bytes=0-1 first) and wants a 206 back, so cut the range from the cached file
async function ranged(req, res) {
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") || "");
  if (!m) return res;
  const buf = await res.arrayBuffer(), size = buf.byteLength;
  let start = m[1] === "" ? size - +m[2] : +m[1];
  let end = m[1] !== "" && m[2] !== "" ? +m[2] : size - 1;
  start = Math.max(0, start || 0); end = Math.min(end, size - 1);
  if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  return new Response(buf.slice(start, end + 1), { status: 206, headers: {
    "Content-Type": res.headers.get("Content-Type") || "audio/mp4", "Content-Range": `bytes ${start}-${end}/${size}`,
    "Content-Length": String(end - start + 1), "Accept-Ranges": "bytes" } });
}

self.addEventListener("fetch", (e) => {
  const req = e.request, u = new URL(req.url);
  if (req.method !== "GET" || u.origin !== location.origin) return;
  const p = u.pathname;

  if (req.mode === "navigate") {
    // a share link /b/<id> opens that book (the server's link-preview page is only for chat apps)
    const b = /^\/b\/([a-z0-9-]+)\/?$/.exec(p);
    if (b) return e.respondWith(Response.redirect("/#/book/" + b[1], 302));
    // the cached page at once; the network copy refreshes the cache for next time
    return e.respondWith(caches.match("/").then((hit) => {
      const net = fetch(req).then((r) => { if (r.ok) { const c = r.clone(); caches.open(SHELL_CACHE).then((x) => x.put("/", c)); } return r; });
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    }));
  }
  if (SHELL.includes(p)) return e.respondWith(caches.match(p).then((hit) => hit || fetch(req)));

  if (p === "/api/ping" || p.startsWith("/api/offline/") || p === "/api/search") return;  // always live
  if (/^\/api\/(books|shelves|marks|progress)\b/.test(p)) return e.respondWith(networkFirst(e, req, DATA));

  if (p.startsWith("/thumb/") || /^\/lib\/[^/]+\/.+\.(jpe?g|png|gif|svg|webp)$/i.test(p)) return e.respondWith(cacheFirst(e, req, IMG));
  if (/^\/lib\/[^/]+\/.+\.json$/.test(p)) return e.respondWith(networkFirst(e, req, DATA));
  if (/^\/lib\/[^/]+\/.+\.(m4a|m4b|mp3)$/i.test(p) && !p.includes("/export/")) {
    // audio: from a download or the prefetch cache when there (with Range), else straight from the network, uncached
    return e.respondWith(fromDl(req).then((hit) => (hit ? ranged(req, hit) : fetch(req))));
  }
});
