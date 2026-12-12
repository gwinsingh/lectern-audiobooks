// Lectern server: serves the player app, the library (JSON + audio with Range support), progress and bookmarks.
// No dependencies. Binds to 127.0.0.1 only; reach it from the phone through `tailscale serve` (tailnet-only HTTPS).
//   node server/server.js            (env: LECTERN_HOME=<data folder>, PORT=8780, PYTHON=<venv python>; see docs/SETUP.md)
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const HOME = process.env.LECTERN_HOME || path.join(os.homedir(), "Lectern");
const LIB = path.join(HOME, "library");
const STATE = path.join(HOME, "state");
const INBOX = path.join(HOME, "inbox");
const PORT = +(process.env.PORT || 8780);
const APP = path.join(__dirname, "..", "app");
const PY = process.env.PYTHON || (process.platform === "win32" ? path.join(HOME, "venv", "Scripts", "python.exe") : path.join(HOME, "venv", "bin", "python"));
const PIPE = path.join(__dirname, "..", "pipeline", "lectern.py");
for (const d of [LIB, STATE, INBOX]) fs.mkdirSync(d, { recursive: true });

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".m4a": "audio/mp4", ".m4b": "audio/mp4", ".mp3": "audio/mpeg", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".png": "image/png", ".gif": "image/gif", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".ico": "image/x-icon" };

const readJSON = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const writeJSON = (p, o) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p + ".tmp", JSON.stringify(o)); fs.renameSync(p + ".tmp", p); };
const safeId = (s) => /^[a-z0-9-]{1,80}$/.test(s || "");
const send = (res, code, body, type = "application/json; charset=utf-8", extra = {}) => {
  const b = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", ...extra }); res.end(b);
};
const body = (req, limit = 2e6) => new Promise((ok, bad) => {
  const chunks = []; let n = 0;
  req.on("data", (c) => { n += c.length; if (n > limit) { bad(new Error("too large")); req.destroy(); } else chunks.push(c); });
  req.on("end", () => ok(Buffer.concat(chunks))); req.on("error", bad);
});

function serveFile(req, res, file, cache = "no-cache") {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, { error: "not found" });
    const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
    const etag = `"${st.size}-${st.mtimeMs | 0}"`;
    const head = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": cache, ETag: etag, "Last-Modified": st.mtime.toUTCString() };
    if (req.headers["if-none-match"] === etag) { res.writeHead(304, head); return res.end(); }
    const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (range) {
      let start = range[1] === "" ? st.size - +range[2] : +range[1];
      let end = range[1] !== "" && range[2] !== "" ? +range[2] : st.size - 1;
      if (isNaN(start) || start < 0) start = 0;
      end = Math.min(end, st.size - 1);
      if (start > end) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...head, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
      if (req.method === "HEAD") return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...head, "Content-Length": st.size });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

// ---- worker: one python process that imports the inbox and narrates pending books
let worker = null;
// Highlights -> Obsidian (scripts/vault-export.js), only when LECTERN_VAULT names a vault folder.
// Debounced: one export per book, 10 minutes after the last mark change, so a listening session is one write.
const exportTimers = {};
const VAULT = process.env.LECTERN_VAULT || "";
function vaultExport(id, delay = 10 * 60e3) {
  if (!VAULT) return;
  clearTimeout(exportTimers[id]);
  exportTimers[id] = setTimeout(() => {
    delete exportTimers[id];
    const log = fs.openSync(path.join(STATE, "vault-export.log"), "a");
    fs.writeSync(log, `
${new Date().toISOString()} export ${id}
`);
    const p = spawn(process.execPath, [path.join(__dirname, "..", "scripts", "vault-export.js"), id], { stdio: ["ignore", log, log], windowsHide: true });
    p.on("exit", () => fs.closeSync(log));
  }, delay);
}

function kickWorker() {
  if (worker) return;
  const log = fs.openSync(path.join(STATE, "worker.log"), "a");
  worker = spawn(PY, [PIPE, "work"], { stdio: ["ignore", log, log], windowsHide: true, env: { ...process.env, LECTERN_HOME: HOME, PYTHONIOENCODING: "utf-8" } });
  worker.on("exit", () => { worker = null; });
}

// ---- index.html with link-preview (Open Graph) tags. Previews need absolute URLs, so use the host the phone asked for
// (tailscale serve passes it through as Host / X-Forwarded-Host).
const escAttr = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function shell(req, { title = "Lectern", desc = "Private audiobooks with read-along text, narrated on your own laptop.", image = "/og.png", go = null }) {
  const host = req.headers["x-forwarded-host"] || req.headers.host || "127.0.0.1:" + PORT;
  const proto = req.headers["x-forwarded-proto"] || (/^(127\.|localhost)/.test(host) ? "http" : "https");
  const origin = `${proto}://${host}`;
  const abs = (u) => (/^https?:/.test(u) ? u : origin + u);
  const tags = [
    `<meta property="og:type" content="website">`, `<meta property="og:site_name" content="Lectern">`,
    `<meta property="og:title" content="${escAttr(title)}">`, `<meta property="og:description" content="${escAttr(desc)}">`,
    `<meta property="og:image" content="${escAttr(abs(image))}">`, `<meta property="og:url" content="${escAttr(origin + (req.url || "/"))}">`,
    `<meta name="description" content="${escAttr(desc)}">`, `<meta name="twitter:card" content="summary_large_image">`,
    image === "/og.png" ? `<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">` : "",
    go ? `<script>location.replace(${JSON.stringify(go)})</script>` : "",
  ].join("\n");
  const html = fs.readFileSync(path.join(APP, "index.html"), "utf8");
  return html.replace("<title>Lectern</title>", `<title>${escAttr(title)}</title>\n${tags}`);
}

// imports are quick (no GPU), so run them at once instead of waiting for the worker to finish the book it is narrating
let importer = null;
function importNow() {
  if (importer) return;
  const log = fs.openSync(path.join(STATE, "worker.log"), "a");
  importer = spawn(PY, [PIPE, "import-inbox"], { stdio: ["ignore", log, log], windowsHide: true, env: { ...process.env, LECTERN_HOME: HOME, PYTHONIOENCODING: "utf-8" } });
  importer.on("exit", () => { importer = null; kickWorker(); });
}
// files still waiting in the inbox (shown as placeholder cards)
const inboxFiles = () => { try { return fs.readdirSync(INBOX).filter((f) => /\.(epub|pdf|mobi|azw3?)$/i.test(f)); } catch { return []; } };

// ---- library
function listBooks() {
  const prog = readJSON(path.join(STATE, "progress.json"), {});
  return fs.readdirSync(LIB).filter(safeId).map((id) => {
    const b = readJSON(path.join(LIB, id, "book.json"));
    if (!b) return null;
    const st = readJSON(path.join(LIB, id, "status.json"), {});
    const audio = b.chapters.filter((c) => c.kind === "audio");
    // listened seconds (chapters before the saved one + position in it) and finished, so lists need no extra requests
    const pr = prog[id]; const total = audio.reduce((s, c) => s + (c.dur || 0), 0);
    const listened = pr ? b.chapters.filter((c) => c.i < pr.ch && c.kind === "audio").reduce((s, c) => s + (c.dur || 0), 0) + (pr.t || 0) : 0;
    const lastAudio = audio.length ? audio[audio.length - 1].i : -1;
    // articles: chart count, written chart descriptions and section titles (the Articles search looks in them too)
    let art = {};
    if (b.type === "article") {
      const figs = (readJSON(path.join(LIB, id, "figs.json"), {}).figs || []).filter((f) => !f.deco && f.kind === "img");
      const fd = readJSON(path.join(LIB, id, "figdesc.json"), null);
      art = { nfig: figs.length, ndesc: fd ? Object.keys(fd.items || fd).length : 0, secs: b.chapters.slice(1).map((c) => c.title).join(" · ").slice(0, 600) };
    }
    const finished = !!pr && total > 0 && audio.every((c) => c.ready) && (listened >= total - 20 || (pr.ch >= lastAudio && pr.t >= (audio[audio.length - 1].dur || 0) - 5));
    return { id, type: b.type || "book", shelf: b.shelf || null, shelfOrder: b.shelfOrder ?? null, order: b.order ?? null,
      published: b.published || null, ...art, description: b.type === "article" ? (b.description || "").slice(0, 300) : undefined, listened, finished, title: b.title, author: b.author, cover: b.cover ? `/lib/${id}/${b.cover}` : null, voice: b.voice, added: b.added,
      chapters: b.chapters.length, ready: audio.filter((c) => c.ready).length, total: audio.length,
      hours: audio.reduce((s, c) => s + (c.dur || 0), 0) / 3600, words: audio.reduce((s, c) => s + c.words, 0),
      status: st, progress: prog[id] || null };
  }).filter(Boolean).sort((a, b) => ((b.progress?.updated || b.added || "") > (a.progress?.updated || a.added || "") ? 1 : -1));
}

// full-text search over the articles (the Articles page): every sentence of every article chapter, cached per book.json
// change. Returns { id: { n, hits: [{ ch, sid, x }] } } with up to 3 hits per article, articles with most hits first.
const textCache = new Map();
function articleText(id) {
  const bj = path.join(LIB, id, "book.json");
  let mt = 0; try { mt = fs.statSync(bj).mtimeMs; } catch { return null; }
  const c = textCache.get(id); if (c && c.mt === mt) return c.sents;
  const b = readJSON(bj); if (!b || b.type !== "article") return null;
  const sents = [];
  for (const ch of b.chapters) {
    const j = readJSON(path.join(LIB, id, "ch", String(ch.i).padStart(3, "0") + ".json"));
    (j?.sents || []).forEach((s, k) => sents.push({ ch: ch.i, sid: k, x: s.x, l: s.x.toLowerCase() }));
  }
  textCache.set(id, { mt, sents }); return sents;
}
function searchArticles(q) {
  const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 1).slice(0, 8);
  const out = {};
  if (!words.length) return out;
  for (const id of fs.readdirSync(LIB).filter(safeId)) {
    const sents = articleText(id); if (!sents) continue;
    const hits = sents.filter((s) => words.every((w) => s.l.includes(w)));
    if (hits.length) out[id] = { n: hits.length, hits: hits.slice(0, 3).map(({ ch, sid, x }) => ({ ch, sid, x: x.slice(0, 260) })) };
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    const p = decodeURIComponent(url.pathname);
    const m = (re) => re.exec(p);
    let r;

    if (p === "/api/books" && req.method === "GET") {
      const pending = inboxFiles();
      if (pending.length) importNow();
      const failed = (() => { try { const d = path.join(INBOX, "failed"); return fs.readdirSync(d).filter((f) => f.endsWith(".err.txt") && Date.now() - fs.statSync(path.join(d, f)).mtimeMs < 3 * 864e5)
        .map((f) => ({ id: null, pending: true, failed: fs.readFileSync(path.join(d, f), "utf8"), title: f.replace(/\.err\.txt$/, "").replace(/\.(epub|pdf|mobi|azw3?)$/i, ""), author: "Could not import" })); } catch { return []; } })();
      return send(res, 200, [...pending.map((f) => ({ id: null, pending: true, title: f.replace(/\.(epub|pdf|mobi|azw3?)$/i, ""), author: "Importing…" })), ...failed, ...listBooks()]);
    }

    // article search, and folder summaries for the Articles page (state/shelves.json, optional: see docs/ARTICLES.md)
    if (p === "/api/search" && req.method === "GET") return send(res, 200, searchArticles(String(url.searchParams.get("q") || "").slice(0, 120)));
    if (p === "/api/shelves" && req.method === "GET") return send(res, 200, readJSON(path.join(STATE, "shelves.json"), { tops: {}, subs: {} }));

    if ((r = m(/^\/api\/books\/([a-z0-9-]+)$/)) && req.method === "GET") {
      if (!safeId(r[1])) return send(res, 400, {});
      const b = readJSON(path.join(LIB, r[1], "book.json"));
      if (!b) return send(res, 404, { error: "no book" });
      b.status = readJSON(path.join(LIB, r[1], "status.json"), {});
      b.samples = readJSON(path.join(LIB, r[1], "samples", "index.json"), null);
      // chapter notes (summary + key points), written by `lectern.py notes` / Claude: notes/NNN.json
      b.notes = {};
      const nd = path.join(LIB, r[1], "notes");
      try { for (const f of fs.readdirSync(nd)) { const k = /^(\d+)\.json$/.exec(f); if (k) { const n = readJSON(path.join(nd, f)); if (n) b.notes[+k[1]] = n; } } } catch {}
      return send(res, 200, b);
    }

    // progress: { ch, t, speed, updated }  (last writer wins, by client timestamp)
    if ((r = m(/^\/api\/progress\/([a-z0-9-]+)$/))) {
      const f = path.join(STATE, "progress.json");
      const all = readJSON(f, {});
      if (req.method === "GET") return send(res, 200, all[r[1]] || null);
      if (req.method === "DELETE") { delete all[r[1]]; writeJSON(f, all); return send(res, 200, { ok: true }); }  // "mark as not heard"
      if (req.method === "PUT") {
        const v = JSON.parse((await body(req)).toString() || "{}");
        const cur = all[r[1]];
        if (!cur || !cur.updated || (v.updated || "") >= cur.updated) {
          all[r[1]] = { ch: +v.ch || 0, t: +v.t || 0, sid: Number.isInteger(v.sid) ? v.sid : null, audio: String(v.audio || "").slice(0, 80),
            speed: +v.speed || 1, updated: v.updated || new Date().toISOString(), device: String(v.device || "").slice(0, 40) };
          writeJSON(f, all);
        }
        return send(res, 200, all[r[1]]);
      }
    }

    // bookmarks / highlights: [{ id, ch, sid, t, text, note, kind, created }]
    if ((r = m(/^\/api\/marks\/([a-z0-9-]+)$/))) {
      const f = path.join(LIB, r[1], "marks.json");
      if (!fs.existsSync(path.join(LIB, r[1]))) return send(res, 404, {});
      const marks = readJSON(f, []);
      if (req.method === "GET") return send(res, 200, marks);
      if (req.method === "POST") {
        const v = JSON.parse((await body(req)).toString() || "{}");
        const mk = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ch: +v.ch || 0, sid: v.sid ?? null, t: +v.t || 0,
          text: String(v.text || "").slice(0, 2000), note: String(v.note || "").slice(0, 4000), kind: v.kind === "highlight" ? "highlight" : "bookmark",
          created: new Date().toISOString() };
        marks.push(mk); writeJSON(f, marks); vaultExport(r[1]); return send(res, 200, mk);
      }
      if (req.method === "DELETE") {
        const id = url.searchParams.get("id");
        writeJSON(f, marks.filter((x) => x.id !== id)); vaultExport(r[1]); return send(res, 200, { ok: true });
      }
      if (req.method === "PATCH") {
        const v = JSON.parse((await body(req)).toString() || "{}");
        const mk = marks.find((x) => x.id === v.id); if (mk) { mk.note = String(v.note || "").slice(0, 4000); writeJSON(f, marks); vaultExport(r[1]); }
        return send(res, 200, mk || {});
      }
    }

    // export marks to the Obsidian vault now (otherwise it runs 10 min after the last mark change)
    if ((r = m(/^\/api\/export\/([a-z0-9-]+)$/)) && req.method === "POST") {
      if (!safeId(r[1])) return send(res, 400, {});
      if (!VAULT) return send(res, 409, { error: "No Obsidian vault is set (LECTERN_VAULT)" });
      vaultExport(r[1], 0); return send(res, 200, { ok: true });
    }

    // build (or reuse) library/<id>/export/<title>.m4b and return its URL
    if ((r = m(/^\/api\/m4b\/([a-z0-9-]+)$/)) && req.method === "POST") {
      if (!safeId(r[1])) return send(res, 400, {});
      const exp = path.join(LIB, r[1], "export");
      const bj = path.join(LIB, r[1], "book.json");
      const have = (() => { try { return fs.readdirSync(exp).find((f) => f.endsWith(".m4b")); } catch { return null; } })();
      if (have && fs.statSync(path.join(exp, have)).mtimeMs > fs.statSync(bj).mtimeMs) return send(res, 200, { url: `/lib/${r[1]}/export/${encodeURIComponent(have)}` });
      const out = await new Promise((ok) => {
        const pr = spawn(PY, [PIPE, "m4b", r[1]], { windowsHide: true, env: { ...process.env, LECTERN_HOME: HOME, PYTHONIOENCODING: "utf-8" } });
        let so = "", se = ""; pr.stdout.on("data", (d) => (so += d)); pr.stderr.on("data", (d) => (se += d));
        pr.on("exit", (code) => ok({ code, so, se }));
      });
      if (out.code !== 0) return send(res, 409, { error: (out.se || out.so).trim().split(/\r?\n/).pop() });
      const f = path.basename(out.so.trim().split(/\r?\n/).pop());
      return send(res, 200, { url: `/lib/${r[1]}/export/${encodeURIComponent(f)}` });
    }

    // change narrator voice: re-narrates the whole book in the background
    if ((r = m(/^\/api\/voice\/([a-z0-9-]+)$/)) && req.method === "POST") {
      const v = JSON.parse((await body(req)).toString() || "{}");
      if (!/^[ab][fm]_[a-z]+$/.test(v.voice || "")) return send(res, 400, { error: "bad voice" });
      const f = path.join(LIB, r[1], "book.json"); const b = readJSON(f); if (!b) return send(res, 404, {});
      b.voice = v.voice; for (const c of b.chapters) c.ready = false; writeJSON(f, b);
      kickWorker(); return send(res, 200, { ok: true });
    }

    // upload a book file (raw body); ?name=file.epub
    if (p === "/api/upload" && req.method === "POST") {
      const name = path.basename(url.searchParams.get("name") || "").replace(/[^\w .,()&'-]/g, "_");
      console.log(new Date().toISOString(), "upload", name, req.headers["content-length"] || "?", "bytes");
      if (!/\.(epub|pdf|mobi|azw3?)$/i.test(name)) return send(res, 400, { error: "send an EPUB, PDF, MOBI or AZW3 file" });
      const data = await body(req, 300e6);
      fs.writeFileSync(path.join(INBOX, name), data); importNow();
      return send(res, 200, { ok: true, name });
    }

    // subscribe to a podcast: { url } (RSS); the newest 3 episodes are downloaded and transcribed
    if (p === "/api/podcast" && req.method === "POST") {
      const v = JSON.parse((await body(req)).toString() || "{}");
      if (!/^https?:\/\/\S+$/i.test(v.url || "")) return send(res, 400, { error: "give the podcast's RSS feed URL (https://…)" });
      const r = await pyRun(["podcast-add", v.url]);
      if (r.code !== 0) return send(res, 400, { error: "could not read that feed: " + (r.se.split(/\r?\n/).pop() || "").slice(0, 200) });
      kickWorker(); return send(res, 200, { id: r.so.split(/\s+/)[0] });
    }

    if (p === "/api/work" && req.method === "POST") { kickWorker(); return send(res, 200, { ok: true, running: !!worker }); }

    if ((r = m(/^\/lib\/([a-z0-9-]+)\/(.+)$/))) {
      const file = path.resolve(LIB, r[1], r[2]);
      if (!file.startsWith(path.resolve(LIB, r[1]) + path.sep)) return send(res, 403, {});
      if (/\.json$/.test(file) && !/[\\/]ch[\\/]\d+\.json$|samples[\\/]index\.json$|[\\/]figs\.json$|[\\/]figdesc\.json$/.test(file)) return send(res, 403, {});
      return serveFile(req, res, file, /\.json$/.test(file) ? "no-cache" : "public, max-age=86400");
    }

    // share link for one book: /b/<id> -> link preview with the book's title + cover, then opens it in the app
    if ((r = m(/^\/b\/([a-z0-9-]+)\/?$/))) {
      const b = readJSON(path.join(LIB, r[1], "book.json"));
      if (!b) return send(res, 404, { error: "no book" });
      const hours = b.chapters.reduce((s, c) => s + (c.dur || 0), 0) / 3600;
      return send(res, 200, shell(req, { title: `${b.title} — Lectern`, desc: `${b.author}${hours ? ` · ${hours.toFixed(1)} h audiobook` : ""} · read-along`,
        image: b.cover ? `/lib/${b.id}/${b.cover}` : "/og.png", go: `/#/book/${b.id}` }), "text/html; charset=utf-8");
    }

    // app shell
    if (p === "/" || p === "/index.html") return send(res, 200, shell(req, {}), "text/html; charset=utf-8");
    let f = path.resolve(APP, "." + p);
    if (!f.startsWith(path.resolve(APP))) return send(res, 403, {});
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(res, 200, shell(req, {}), "text/html; charset=utf-8");
    return serveFile(req, res, f);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: String(e.message || e) });
  }
});

// podcasts: check every feed for new episodes at start and every 6 h; the worker then downloads + transcribes them
function pyRun(args) {
  return new Promise((ok) => {
    const pr = spawn(PY, [PIPE, ...args], { windowsHide: true, env: { ...process.env, LECTERN_HOME: HOME, PYTHONIOENCODING: "utf-8" } });
    let so = "", se = ""; pr.stdout.on("data", (d) => (so += d)); pr.stderr.on("data", (d) => (se += d));
    pr.on("exit", (code) => ok({ code, so: so.trim(), se: se.trim() }));
  });
}
async function refreshPodcasts() { const r = await pyRun(["podcasts"]); if (r.so) console.log(r.so); kickWorker(); }

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Lectern on http://127.0.0.1:${PORT}  (library ${LIB})`);
  kickWorker(); // pick up anything pending
  setTimeout(refreshPodcasts, 60e3); setInterval(refreshPodcasts, 6 * 3600e3);
});
