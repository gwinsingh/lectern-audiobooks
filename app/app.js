// Lectern player: library + read-along audiobook player. Vanilla JS, no build step.
"use strict";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const audio = $("#audio");
const app = $("#app");
const LS = {
  get: (k, d) => { try { const v = localStorage.getItem("lectern." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => localStorage.setItem("lectern." + k, JSON.stringify(v)),
};
const settings = Object.assign({ theme: "light", fs: 19, back: 10, fwd: 10, smartRewind: true, artNext: true, figures: "dock", figPause: "none", figDesc: "auto", figLock: true, figWake: true }, LS.get("settings", {}));
const saveSettings = () => { LS.set("settings", settings); applySettings(); };
function applySettings() {
  document.documentElement.dataset.theme = settings.theme;
  document.documentElement.style.setProperty("--fs", settings.fs + "px");
  const tc = { light: "#f6f1e7", sepia: "#ede0c8", dark: "#16150f" }[settings.theme];
  $('meta[name="theme-color"]').setAttribute("content", tc);
}
applySettings();
let deviceId = LS.get("device", null);
if (!deviceId) { deviceId = (/iPhone|iPad/.test(navigator.userAgent) ? "iphone-" : "web-") + Math.random().toString(36).slice(2, 7); LS.set("device", deviceId); }

const api = async (url, opt = {}) => {
  const r = await fetch(url, { ...opt, headers: { "Content-Type": "application/json", ...(opt.headers || {}) } });
  if (!r.ok) throw new Error((await r.text()) || r.status);
  return r.json();
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmt = (sec) => { sec = Math.max(0, Math.floor(sec || 0)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`; };
const fmtHM = (sec) => { sec = Math.max(0, sec || 0); const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60); return h ? `${h} h ${m} m` : `${m} m`; };
let toastT;
function toast(msg, ms = 2200) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms); }

const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 3.5v3.7h3.7"/></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 3.5v3.7h-3.7"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M6 5v14"/><path d="M18 6l-8 6 8 6z"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M18 5v14"/><path d="M6 6l8 6-8 6z"/></svg>',
};

// ====================================================================== sheets
function openSheet(html, onMount) {
  const sh = $("#sheet"), bd = $("#sheet-backdrop");
  sh.innerHTML = '<div class="grab"></div>' + html; sh.hidden = false; bd.hidden = false;
  bd.onclick = closeSheet; if (onMount) onMount(sh);
}
function closeSheet() { $("#sheet").hidden = true; $("#sheet-backdrop").hidden = true; $("#sheet").innerHTML = ""; }

// ====================================================================== library
let libTimer;
async function showLibrary() {
  stopUiLoop();
  clearInterval(libTimer);
  const all = await getBooks(() => { if (!location.hash) showLibrary(); });
  const books = all.filter((b) => b.type !== "article");
  const arts = all.filter((b) => b.type === "article" && b.shelf);
  const cont = all.find((b) => b.progress && !b.finished) || all.find((b) => b.progress);
  const cover = (b, eager) => coverImg(b, eager);
  const pct = (b) => { if (!b.progress || !b.hours) return 0; return Math.min(100, (bookPos(b) / (b.hours * 3600)) * 100); };
  const status = (b) => {
    if (b.failed) return `<div class="bs" title="${esc(b.failed)}">⚠ ${esc(b.failed)}</div>`;
    if (b.pending) return `<div class="bs">Uploaded · importing…</div>`;
    const st = b.status || {};
    if (st.state === "narrating" || (b.ready < b.total && st.state !== "error"))
      return `<div class="bs">${b.type === "podcast" ? "Transcribing" : "Narrating"} ${b.ready}/${b.total}${st.eta_s ? " · ~" + fmtHM(st.eta_s) + " left" : ""}</div>`;
    if (st.state === "error") return `<div class="bs">Narration error</div>`;
    return `<div class="ba">${b.hours.toFixed(1)} h${b.progress ? " · " + Math.round(pct(b)) + "%" : ""}</div>`;
  };
  app.innerHTML = `<div class="lib">
    <div class="lib-head has-act"><h1><img class="mark" src="/icon-180.png" alt="">Lectern</h1>
      <div class="lib-act"><label class="pill primary">+ Book<input type="file" accept=".epub,application/epub+zip,.pdf,.mobi,.azw3" hidden id="up"></label>
      <button class="pill" id="addpod">+ Podcast</button>
      <button class="pill" id="set" aria-label="Settings">Aa</button></div></div>
    ${offBar()}
    ${a2hsHint() ? `<div class="a2hs" id="a2hs"><div><b>Add Lectern to your Home Screen</b><br>Tap <b>Share</b> <span class="shr">⬆︎</span> below, then <b>Add to Home Screen</b>. It then opens full screen like an app, with lock-screen controls.</div><button class="ib" id="a2hsx" aria-label="Dismiss">✕</button></div>` : ""}
    ${cont ? `<div class="continue" data-id="${cont.id}">${cover(cont, true)}<div class="meta"><div class="k">Continue listening</div>
      <div class="t">${esc(cont.title)}</div><div class="s">${esc(cont.shelf ? cont.shelf.join(" › ") : cont.author)} · ${Math.round(pct(cont))}% · ${fmtHM(cont.hours * 3600 - bookPos(cont))} left</div></div>
      <button class="play" aria-label="Play">▶</button></div>` : ""}
    ${arts.length ? `<div class="section-t">Collections</div>${hubTile(arts)}` : ""}
    <div class="section-t">Library</div>
    <div class="grid">${books.map((b, k) => `<button class="bk${b.id && !onPhone(b.id) ? " na" : ""}" data-id="${b.id}"><div class="cv">${cover(b, k < 6)}
      ${b.progress ? `<div class="bar"><i style="width:${pct(b)}%"></i></div>` : ""}${b.id ? `<span class="dlb" data-dl="${b.id}">${dlBadge(b.id)}</span>` : ""}</div>
      <div class="bt">${esc(b.title)}</div><div class="ba">${esc(b.author)}</div>${status(b)}</button>`).join("")}</div>
    ${books.length ? "" : '<p style="color:var(--ink2)">No books yet. Add an EPUB, or drop files into the inbox folder on the computer that runs Lectern.</p>'}
  </div>`;
  const hb = $("#hub"); if (hb) hb.onclick = () => (location.hash = "#/tr");
  $$(".bk").forEach((el) => (el.onclick = () => { if (el.dataset.id !== "null") location.hash = "#/book/" + el.dataset.id; else toast("Still importing, a few seconds"); }));
  const c = $(".continue"); if (c) c.onclick = () => { autoplayNext = true; location.hash = "#/book/" + c.dataset.id; };
  $("#set").onclick = () => settingsSheet();
  bindOffBar();
  const hx = $("#a2hsx"); if (hx) hx.onclick = () => { LS.set("a2hsDone", 1); $("#a2hs").remove(); };
  $("#addpod").onclick = () => openSheet(`<h3>Add a podcast</h3>
    <p class="sub" style="color:var(--ink2)">Paste the show's RSS feed URL (on the show's website, or search "<show> RSS feed"). The newest 3 episodes are downloaded and transcribed on the laptop for read-along; new episodes are checked every 6 hours.</p>
    <input id="podurl" type="url" placeholder="https://…/feed.xml" style="width:100%;padding:10px;border-radius:8px;border:1px solid var(--line);font-size:16px;background:var(--card);color:var(--ink)">
    <div class="row2"><button class="pill primary" id="podgo">Subscribe</button><button class="pill ghost" id="podx">Cancel</button></div>`, () => {
    $("#podx").onclick = closeSheet;
    $("#podgo").onclick = async () => {
      const url = $("#podurl").value.trim(); if (!url) return;
      $("#podgo").textContent = "Reading feed…";
      const r = await fetch("/api/podcast", { method: "POST", body: JSON.stringify({ url }), headers: { "Content-Type": "application/json" } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { $("#podgo").textContent = "Subscribe"; return toast(j.error || "Could not add it", 5000); }
      closeSheet(); toast("Subscribed. Episodes appear as they are transcribed."); booksMem = null; showLibrary();
    };
  });
  $("#up").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    toast("Uploading " + f.name + " …", 60000);
    try {
      const r = await fetch("/api/upload?name=" + encodeURIComponent(f.name), { method: "POST", body: f });
      if (!r.ok) { let m = r.status; try { m = (await r.json()).error || m; } catch {} return toast("Not added: " + m, 6000); }
      toast("Uploaded. It appears in the library in a few seconds."); setTimeout(() => { booksMem = null; showLibrary(); }, 800);
    } catch (err) { toast("Upload failed: " + err.message); }
  };
  if (all.some((b) => (b.pending && !b.failed) || b.ready < b.total))
    libTimer = setInterval(() => { if (!location.hash) showLibrary(); }, all.some((b) => b.pending && !b.failed) ? 4000 : 15000);
}

// ====================================================================== Articles (books of type "article", on shelves)
// book.json of an article carries shelf [top, sub], shelfOrder, order (docs/ARTICLES.md). Home shows ONE tile,
// "Articles": folders inside, a clear map of what is where, search, heard / not heard.
//   #/tr                 the hub: search, heard filter, continue card, every folder with its summary and progress
//   #/shelf/<top>/<sub>  one folder: its articles in order (a series can be grouped by theme)
// At the end of an article the next unfinished one in the same folder plays on (setting "Play the next article").
const ART_LOGO = `<svg class="trlogo" viewBox="0 0 48 48" aria-hidden="true">
  <rect width="48" height="48" rx="11" fill="#5b1f2b"/><rect x="1.5" y="1.5" width="45" height="45" rx="9.5" fill="none" stroke="#d9b36c" stroke-opacity=".4"/>
  <path d="M13 15h22M13 22h22M13 29h22M13 36h13" stroke="#f3e6c8" stroke-width="3" stroke-linecap="round"/></svg>`;
let shelfMeta = null;                                     // /api/shelves: folder summaries + series themes
const hubState = { q: "", filter: LS.get("hubFilter", "all") };
function shelfTree(arts) {
  const tops = {};
  for (const b of arts) {
    if (!b.shelf) continue;
    const [t, sub] = b.shelf;
    const T = (tops[t] ||= { name: t, order: Math.floor((b.shelfOrder ?? 9900) / 100), subs: {} });
    const S = (T.subs[sub] ||= { name: sub, order: b.shelfOrder ?? 9999, items: [] });
    S.items.push(b);
  }
  return Object.values(tops).sort((a, b) => a.order - b.order).map((T) => ({ ...T,
    subs: Object.values(T.subs).sort((a, b) => a.order - b.order).map((S) => ({ ...S, items: S.items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) })) }));
}
const artPct = (b) => (b.hours ? Math.min(100, (b.listened / (b.hours * 3600)) * 100) : 0);
const inProgress = (b) => !b.finished && b.listened > 5;
const shelfStats = (items) => {
  const done = items.filter((b) => b.finished).length, ready = items.filter((b) => b.total && b.ready === b.total).length;
  const hours = items.reduce((s, b) => s + (b.hours || 0), 0), left = items.reduce((s, b) => s + (b.finished ? 0 : Math.max(0, (b.hours || 0) * 3600 - (b.listened || 0))), 0);
  return { n: items.length, done, ready, hours, left, going: items.filter(inProgress).length, charts: items.reduce((s, b) => s + (b.nfig || 0), 0) };
};
const FILTERS = [["all", "All"], ["new", "Not heard"], ["going", "In progress"], ["done", "Heard"]];
const passes = (b, f) => f === "all" || (f === "done" ? b.finished : f === "going" ? inProgress(b) : !b.finished && !inProgress(b));
const statLine = (st) => `${st.n} ${st.n === 1 ? "article" : "articles"} · ${st.done} heard${st.going ? ` · ${st.going} in progress` : ""}${st.ready < st.n ? ` · ${st.n - st.ready} narrating` : ""}${st.left ? ` · ${fmtHM(st.left)} left` : ""}`;
async function loadShelfMeta() { if (!shelfMeta) shelfMeta = await api("/api/shelves").catch(() => ({ tops: {}, subs: {} })); return shelfMeta; }

// the single home-screen tile
function hubTile(arts) {
  const st = shelfStats(arts), tree = shelfTree(arts);
  return `<button class="hubtile" id="hub">${ART_LOGO}<div class="sm"><div class="st">Articles</div>
    <div class="ss">${tree.map((T) => `${esc(T.name)} <b>${T.subs.reduce((s, S) => s + S.items.length, 0)}</b>`).join(" · ")}</div>
    <div class="sn">${st.done} heard of ${st.n}${st.going ? ` · ${st.going} in progress` : ""} · ${fmtHM(st.left)} to listen</div>
    <div class="sbar"><i style="width:${st.n ? (st.done / st.n) * 100 : 0}%"></i></div></div><span class="chev">›</span></button>`;
}
function artState(b) {
  if (b.finished) return `<span class="ok">✓ Heard</span>`;
  if (!b.total) return `<span class="q">Text only</span>`;
  if (b.ready < b.total) return b.status?.state === "narrating" ? `<span class="q">Narrating ${b.ready}/${b.total}</span>` : `<span class="q">In the queue</span>`;
  if (b.listened > 5) return `<span class="pc">${Math.round(artPct(b))}%</span> · ${fmtHM(Math.max(0, b.hours * 3600 - b.listened))} left`;
  return `<span class="nw">●</span> ${Math.max(1, Math.round(b.hours * 60))} min`;
}
function artRow(b, k, crumb, extra = "") {
  const charts = b.nfig ? `<span class="ac" title="${b.ndesc ? b.ndesc + " described aloud" : ""}">▦ ${b.nfig} chart${b.nfig > 1 ? "s" : ""}${b.ndesc ? " · 🔊" : ""}</span>` : "";
  return `<li><div class="art${b.finished ? " done" : ""}${onPhone(b.id) ? "" : " na"}" data-id="${b.id}" role="button" tabindex="0">
    ${k != null ? `<span class="no">${k}</span>` : ""}<span class="am">${crumb ? `<span class="acr">${esc(crumb)}</span>` : ""}<span class="at">${esc(b.title)}</span>
    ${b.description ? `<span class="ad">${esc(b.description)}</span>` : ""}
    <span class="as">${artState(b)}${charts}<span class="dlb" data-dl="${b.id}">${dlBadge(b.id)}</span></span>${extra}</span>
    <button class="ib amore" data-more="${b.id}" aria-label="More">⋯</button>
    ${inProgress(b) && b.hours ? `<span class="ab"><i style="width:${artPct(b)}%"></i></span>` : ""}</div></li>`;
}
function filterChips(items) {
  return `<div class="fchips">${FILTERS.map(([k, l]) => `<button class="fchip${hubState.filter === k ? " on" : ""}" data-f="${k}">${l} <b>${items.filter((b) => passes(b, k)).length}</b></button>`).join("")}</div>`;
}
function bindArts(all, rerender) {
  $$(".art").forEach((el) => (el.onclick = (e) => { if (e.target.closest(".amore")) return; location.hash = "#/book/" + el.dataset.id; }));
  $$(".amore").forEach((el) => (el.onclick = (e) => { e.stopPropagation(); artMenu(all.find((b) => b.id === el.dataset.more), rerender); }));
  $$(".fchip").forEach((el) => (el.onclick = () => { hubState.filter = el.dataset.f; LS.set("hubFilter", hubState.filter); rerender(); }));
}
// ⋯ on an article: play, mark heard / not heard, the web page
function artMenu(b, rerender) {
  if (!b) return;
  openSheet(`<h3>${esc(b.title)}</h3><div class="ss" style="margin:-4px 0 12px">${esc(b.shelf.join(" › "))} · ${artState(b)}</div>
    <div class="sheet-list">
      <button class="row" data-a="play">▶ ${inProgress(b) ? "Continue" : b.finished ? "Listen again" : "Play"}</button>
      ${b.finished || inProgress(b) ? `<button class="row" data-a="unheard">○ Mark as not heard (start over)</button>` : ""}
      ${!b.finished ? `<button class="row" data-a="heard">✓ Mark as heard</button>` : ""}
      ${b.nfig ? `<button class="row" data-a="charts">▦ See its ${b.nfig} chart${b.nfig > 1 ? "s" : ""}</button>` : ""}
      ${dlRow(b.id)}
    </div>`, (sh) => {
    sh.querySelectorAll("[data-a]").forEach((el) => (el.onclick = async () => {
      const a = el.dataset.a; closeSheet();
      if (a === "dl") return dlAction(b.id, b.title);
      if (a === "play") { autoplayNext = true; location.hash = "#/book/" + b.id; return; }
      if (a === "charts") { openFiguresOnLoad = true; location.hash = "#/book/" + b.id; return; }
      if (!net.up && (a === "unheard" || a === "heard")) return toast("Needs the Lectern server: try again when it is reachable");
      if (a === "unheard") { await fetch("/api/progress/" + b.id, { method: "DELETE" }); LS.set("prog." + b.id, null); toast("Marked as not heard"); }
      if (a === "heard") {
        const bk = await api("/api/books/" + b.id); const last = bk.chapters.filter((c) => c.kind === "audio").pop();
        if (last) await fetch("/api/progress/" + b.id, { method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ch: last.i, t: last.dur || 0, sid: null, audio: "", speed: 1, updated: new Date().toISOString(), device: deviceId }) });
        LS.set("prog." + b.id, null);
        toast("Marked as heard");
      }
      booksMem = null; rerender();
    }));
  });
}
// search: title, description, section titles, folder and theme names here; the full text on the laptop (/api/search),
// whose hits show under the article and jump straight to that sentence
const themeOf = (b) => { for (const [k, v] of Object.entries(shelfMeta?.subs || {})) if (k === b.shelf.join("/")) { const g = (v.groups || []).find((x) => x.ids.includes(b.id)); return g ? g.title + " " + g.blurb : ""; } return ""; };
const matches = (b, words) => { const hay = (b.title + " " + (b.description || "") + " " + (b.secs || "") + " " + b.shelf.join(" ") + " " + themeOf(b)).toLowerCase(); return words.every((w) => hay.includes(w)); };
let textHits = { q: "", res: {} }, searchT;
const hitHtml = (b) => { const h = textHits.res[b.id]; if (!h) return "";
  const words = hubState.q.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  const mark = (x) => { let t = esc(x); for (const w of words) t = t.replace(new RegExp("(" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "ig"), "<mark>$1</mark>"); return t; };
  return `<div class="hits">${h.hits.map((x) => `<a class="hit" href="#/book/${b.id}/${x.ch}/${x.sid}">“${mark(x.x)}”</a>`).join("")}${h.n > h.hits.length ? `<div class="more">+ ${h.n - h.hits.length} more in this article</div>` : ""}</div>`; };

async function showHub() {
  stopUiLoop(); clearInterval(libTimer);
  const [all, meta] = await Promise.all([getBooks(() => { if (location.hash === "#/tr" && document.activeElement?.id !== "hq") showHub(); }), loadShelfMeta()]);
  const arts = all.filter((b) => b.type === "article" && b.shelf);
  const tree = shelfTree(arts), st = shelfStats(arts);
  const cont = arts.filter(inProgress).sort((a, b) => ((b.progress?.updated || "") > (a.progress?.updated || "") ? 1 : -1))[0];
  app.innerHTML = `<div class="lib shelfv hub">
    <div class="lib-head"><button class="ib back" id="sback" aria-label="Back to the library">‹</button><h1>${ART_LOGO}Articles</h1></div>
    ${offBar()}
    <div class="sn hubsum">${statLine(st)}${st.charts ? ` · ${st.charts} charts` : ""}</div>
    <div class="search"><span>⌕</span><input id="hq" type="search" placeholder="Search titles, sections, people, topics" value="${esc(hubState.q)}" autocomplete="off"><button class="ib" id="hqx" aria-label="Clear"${hubState.q ? "" : " hidden"}>✕</button></div>
    <div id="hfil"></div>
    ${cont ? `<div class="continue small" data-id="${cont.id}"><div class="meta"><div class="k">Continue · ${esc(cont.shelf.join(" › "))}</div>
      <div class="t">${esc(cont.title)}</div><div class="s">${Math.round(artPct(cont))}% · ${fmtHM(Math.max(0, cont.hours * 3600 - cont.listened))} left</div></div>
      <button class="play" aria-label="Play">▶</button></div>` : ""}
    <div id="hbody"></div></div>`;
  const body = () => {
    const words = hubState.q.toLowerCase().split(/\s+/).filter(Boolean);
    const fresh = textHits.q === hubState.q.trim();
    const pool = words.length ? arts.filter((b) => matches(b, words) || (fresh && textHits.res[b.id])) : arts;
    if (words.length && !fresh) {
      clearTimeout(searchT);
      const q0 = hubState.q.trim();
      searchT = setTimeout(async () => { const res = await api("/api/search?q=" + encodeURIComponent(q0)).catch(() => ({}));
        if (hubState.q.trim() === q0) { textHits = { q: q0, res }; body(); } }, 250);
    }
    $("#hfil").innerHTML = filterChips(pool);
    $(".hub").classList.toggle("searching", words.length > 0 || hubState.filter !== "all");
    if (!words.length && hubState.filter === "all") {
      // the map: every top folder with its summary, then its folders
      $("#hbody").innerHTML = tree.map((T) => { const tm = meta.tops[T.name] || {}; const ts = shelfStats(T.subs.flatMap((S) => S.items));
        return `<section class="tops"><div class="toph"><div class="st">${esc(T.name)}</div><div class="sn">${ts.n} · ${ts.done} heard</div></div>
        ${tm.summary ? `<div class="ss">${esc(tm.summary)}</div>` : ""}
        <div class="subs">${T.subs.map((S) => { const s2 = shelfStats(S.items), sm = meta.subs[T.name + "/" + S.name] || {};
          return `<button class="sub" data-top="${encodeURIComponent(T.name)}" data-sub="${encodeURIComponent(S.name)}">
            <div class="subh"><span class="folder">▸</span><span class="st">${esc(S.name)}</span><span class="cnt">${s2.done}/${s2.n}</span></div>
            ${sm.summary ? `<div class="sx">${esc(sm.summary)}</div>` : ""}
            <div class="sn">${s2.n} · ${s2.hours ? fmtHM(s2.hours * 3600) : "-"}${s2.going ? ` · ${s2.going} in progress` : ""}${s2.charts ? ` · ${s2.charts} charts` : ""}${sm.groups?.length ? ` · ${sm.groups.length} themes` : ""}</div>
            <div class="sbar"><i style="width:${s2.n ? (s2.done / s2.n) * 100 : 0}%"></i></div></button>`; }).join("")}</div></section>`; }).join("");
      $$(".sub").forEach((el) => (el.onclick = () => (location.hash = "#/shelf/" + el.dataset.top + "/" + el.dataset.sub)));
    } else {
      const list = pool.filter((b) => passes(b, hubState.filter));
      $("#hbody").innerHTML = list.length ? `<ol class="arts">${tree.flatMap((T) => T.subs.flatMap((S) => S.items)).filter((b) => list.includes(b)).map((b) => artRow(b, null, b.shelf.join(" › "), words.length ? hitHtml(b) : "")).join("")}</ol>`
        : `<p class="empty">${words.length ? (fresh ? "Nothing matches “" + esc(hubState.q) + "”." : "Searching…") : "Nothing here."}</p>`;
      $$(".hit").forEach((a) => (a.onclick = (e) => e.stopPropagation()));
    }
    bindArts(all, showHub);
  };
  body();
  const q = $("#hq");
  q.oninput = () => { hubState.q = q.value; $("#hqx").hidden = !q.value; body(); };
  $("#hqx").onclick = () => { hubState.q = ""; q.value = ""; $("#hqx").hidden = true; body(); q.focus(); };
  $("#sback").onclick = () => (location.hash = "");
  bindOffBar();
  const c = $(".continue"); if (c) c.onclick = () => { autoplayNext = true; location.hash = "#/book/" + c.dataset.id; };
  if (arts.some((b) => b.ready < b.total)) libTimer = setInterval(() => { if (location.hash === "#/tr" && document.activeElement !== q) showHub(); }, 20000);
}

async function showShelf(top, sub) {
  stopUiLoop(); clearInterval(libTimer);
  if (sub == null) { location.replace("#/tr"); return; }
  const here = location.hash;
  const [all, meta] = await Promise.all([getBooks(() => { if (location.hash === here) showShelf(top, sub); }), loadShelfMeta()]);
  const T = shelfTree(all.filter((b) => b.type === "article")).find((x) => x.name === top);
  const S = T && T.subs.find((x) => x.name === sub);
  if (!S) { location.hash = "#/tr"; return; }
  const sm = meta.subs[top + "/" + sub] || {};
  const items = S.items, st = shelfStats(items);
  const next = items.find((b) => inProgress(b) && b.ready === b.total) || items.find((b) => !b.finished && b.total && b.ready === b.total);
  app.innerHTML = `<div class="lib shelfv">
    <div class="lib-head"><button class="ib back" id="sback" aria-label="Back to Articles">‹</button>
      <div class="crumbs"><a href="#/tr">Articles</a> › ${esc(top)}</div></div>
    <h1 class="fold">${esc(sub)}</h1>
    ${sm.summary ? `<p class="ss fsum">${esc(sm.summary)}</p>` : ""}
    <div class="shead"><div class="sn">${statLine(st)}${st.charts ? ` · ${st.charts} charts` : ""}</div>
      ${next ? `<button class="pill primary" id="snext">▶ ${inProgress(next) ? "Continue" : "Play next"}: ${esc(next.title)}</button>` : ""}
      <button class="pill" id="sdl">${folderDlLabel(items)}</button></div>
    ${offBar()}
    <div id="hfil"></div><div id="hbody"></div></div>`;
  const body = () => {
    $("#hfil").innerHTML = filterChips(items);
    const show = items.filter((b) => passes(b, hubState.filter));
    const num = new Map(items.map((b, k) => [b.id, k + 1]));
    let html;
    if (sm.groups?.length) {
      // a blog series: its themes in order, each with its primer first; anything not in a theme (method, synthesis) on top
      const used = new Set();
      const sec = (title, blurb, list) => list.length ? `<section class="grp"><div class="gh">${esc(title)}</div>${blurb ? `<div class="gb">${esc(blurb)}</div>` : ""}
        <ol class="arts">${list.map((b) => artRow(b, num.get(b.id))).join("")}</ol></section>` : "";
      const parts = sm.groups.map((g) => { const list = g.ids.map((id) => show.find((b) => b.id === id)).filter((b) => b && !used.has(b.id)); list.forEach((b) => used.add(b.id)); return sec(g.title, g.blurb, list); });
      const rest = show.filter((b) => !used.has(b.id));
      html = sec("About the series", "", rest) + parts.join("");
    } else html = `<ol class="arts">${show.map((b) => artRow(b, num.get(b.id))).join("")}</ol>`;
    $("#hbody").innerHTML = show.length ? html : `<p class="empty">Nothing here with this filter.</p>`;
    bindArts(all, () => showShelf(top, sub));
  };
  body();
  $("#sback").onclick = () => (location.hash = "#/tr");
  bindOffBar();
  $("#sdl").onclick = () => folderDownload(items, () => { const e = $("#sdl"); if (e) e.textContent = folderDlLabel(items); });
  const nb = $("#snext"); if (nb) nb.onclick = () => { autoplayNext = true; location.hash = "#/book/" + next.id; };
  if (items.some((b) => b.ready < b.total)) libTimer = setInterval(() => { if (location.hash.startsWith("#/shelf/")) showShelf(top, sub); }, 20000);
}
// the next article to play after this one ends: the following unfinished one in the same sub-shelf
async function nextArticle() {
  if (!book?.shelf || settings.artNext === false) return null;
  const all = await getBooks().catch(() => []);
  const same = all.filter((b) => b.type === "article" && b.shelf && b.shelf[0] === book.shelf[0] && b.shelf[1] === book.shelf[1]).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const k = same.findIndex((b) => b.id === book.id);
  return same.slice(k + 1).find((b) => !b.finished && b.total && b.ready === b.total) || null;
}
// iPhone/iPad in Safari (not yet opened from the Home Screen): show how to add it, until dismissed
function a2hsHint() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
  return ios && !standalone && !LS.get("a2hsDone", 0);
}
// listened seconds into the book (from saved progress, using chapter durations known to the list)
const durCache = {};
const bookPos = (b) => (b.progress ? b.listened || 0 : 0);

// ====================================================================== player state
let book = null;         // book.json
let ch = null;           // current chapter json
let chIdx = -1;
let sentEls = [];        // index -> span
let curSid = -1;
let speed = 1;
let autoplayNext = false;
let openFiguresOnLoad = false;            // the hub's "See its charts": open the gallery once the book is loaded
let followUntil = 0;     // user scrolled: stop auto-follow until this time
let lastPausedAt = 0;
let sleep = null;        // { until } | { eoc: true }
let sleepT = null;
let marks = [];
let figs = { byCh: {}, br: {}, all: [], byId: {} };  // figs.json: which sentences discuss which chart (pipeline/figures.py)

async function showBook(id) {
  clearInterval(libTimer);
  book = await api("/api/books/" + id);
  durCache[id] = book.chapters.map((c) => c.dur || 0);
  marks = [...(await api("/api/marks/" + id).catch(() => [])), ...pendingMarks().filter((p) => p.book === id).map((p) => p.mk)];
  figs = await loadFigs(id);
  fdesc = await api(`/lib/${id}/figdesc.json`).catch(() => ({}));
  const local = LS.get("prog." + id, null);
  const remote = await api("/api/progress/" + id).catch(() => null);
  const prog = [local, remote].filter(Boolean).sort((a, b) => (b.updated || "").localeCompare(a.updated || ""))[0];
  speed = prog?.speed || LS.get("speed." + id, 1);
  renderPlayer();
  const firstAudio = book.chapters.find((c) => c.kind === "audio")?.i ?? 0;
  const startCh = prog ? prog.ch : firstAudio;
  await loadChapter(startCh, prog ? prog.t : 0, autoplayNext, prog);
  autoplayNext = false;
  startUiLoop();
  if (dl.index[id]?.done && net.up && Date.now() - (dl.synced[id] || 0) > 10 * 60e3) { dl.synced[id] = Date.now(); download(id, { quiet: true }).catch(() => {}); }
  if (openFiguresOnLoad) { openFiguresOnLoad = false; if (figs.all.length) { figuresSheet(); return; } }
  const away = prog?.updated ? (Date.now() - Date.parse(prog.updated)) / 3600e3 : 0;
  if (away >= (settings.recapHours ?? 12) && (settings.recapHours ?? 12) > 0) { tick(true); recapSheet(true); }
}

function renderPlayer() {
  app.innerHTML = `<div class="player">
    <div class="topbar"><button class="ib" id="home" aria-label="Library">‹</button>
      <button class="ttl" id="ttl"><div class="a">${esc(book.title)}</div><div class="b" id="chname"></div></button>
      <button class="ib" id="more" aria-label="Menu">⋯</button></div>
    <div class="figdock hidden" id="figdock"></div>
    <div class="reader" id="reader"><div class="text" id="text"></div></div>
    <button class="follow hidden" id="follow">↓ Back to narration</button>
    <div class="dock">
      <div class="scrub" id="scrub"><div class="track"></div><div class="fill" id="fill"></div><div class="knob" id="knob"></div></div>
      <div class="times"><span id="tcur">0:00</span><span class="mid" id="tleft"></span><span id="tend">0:00</span></div>
      <div class="ctrls">
        <button id="prev" aria-label="Previous chapter">${ICON.prev}</button>
        <button class="skip" id="back" aria-label="Back">${ICON.back}<span>${settings.back}</span></button>
        <button class="pp" id="pp" aria-label="Play">${ICON.play}</button>
        <button class="skip" id="fwd" aria-label="Forward">${ICON.fwd}<span>${settings.fwd}</span></button>
        <button id="next" aria-label="Next chapter">${ICON.next}</button></div>
      <div class="chips">
        <button class="chip" id="spd"><b id="spdv">1.00×</b></button>
        <button class="chip" id="chs">☰ Chapters</button>
        <button class="chip" id="bm">🔖 Mark</button>
        <button class="chip" id="slp">☾ <b id="slpv">Sleep</b></button></div>
    </div></div>`;
  $("#home").onclick = () => { saveProgress(true); location.hash = book.shelf ? "#/shelf/" + book.shelf.map(encodeURIComponent).join("/") : ""; };
  $("#ttl").onclick = $("#chs").onclick = chaptersSheet;
  $("#more").onclick = menuSheet;
  $("#pp").onclick = togglePlay;
  $("#back").onclick = () => skip(-settings.back);
  $("#fwd").onclick = () => skip(settings.fwd);
  $("#prev").onclick = () => { if (audio.currentTime > 4) audio.currentTime = 0; else gotoChapter(prevAudio(chIdx), 0, !audio.paused); };
  $("#next").onclick = () => { const n = nextAudio(chIdx); if (n != null) gotoChapter(n, 0, !audio.paused); };
  $("#spd").onclick = speedSheet;
  $("#slp").onclick = sleepSheet;
  $("#bm").onclick = () => addMark("bookmark");
  $("#follow").onclick = () => { followUntil = 0; scrollToCur(true); };
  const reader = $("#reader");
  const userScroll = () => { followUntil = Date.now() + 8000; $("#follow").classList.toggle("hidden", audio.paused); };
  reader.addEventListener("touchmove", userScroll, { passive: true });
  reader.addEventListener("wheel", userScroll, { passive: true });
  let scrollT = 0;
  reader.addEventListener("scroll", () => { if (!scrollT) scrollT = setTimeout(() => { scrollT = 0; updateFigure(); }, 150); }, { passive: true });
  $("#figdock").onclick = (e) => {
    const f = figs.byId[figShownId]; if (!f) return;
    if (e.target.closest("#fdsay")) playDesc(f);
    else if (e.target.closest("#fdx")) { figDismissed.add(f.id); figKey = ""; updateFigure(); }
    else if (e.target.closest("#fdpg")) { figPage++; figKey = ""; updateFigure(); }
    else openViewer(f);
  };
  setupScrub();
  updateSpeedUi();
}

const audioChapters = () => book.chapters.filter((c) => c.kind === "audio");
const nextAudio = (i) => { const c = book.chapters.find((c) => c.i > i && c.kind === "audio"); return c ? c.i : null; };
const prevAudio = (i) => { const c = [...book.chapters].reverse().find((c) => c.i < i && c.kind === "audio"); return c ? c.i : i; };

let loadT = 0;
async function loadChapter(i, t = 0, play = false, prog = null) {
  chIdx = i; loadT = t || 0;
  ch = await api(`/lib/${book.id}/ch/${String(i).padStart(3, "0")}.json`);
  const meta = book.chapters.find((c) => c.i === i);
  $("#chname").textContent = ch.title;
  renderText();
  curSid = -1;
  figKey = "*"; figShownId = null; figPage = 0; figPauseAt = null; figDescAt = null;
  if (ch.kind === "audio" && ch.audio) {
    const src = `/lib/${book.id}/${ch.audio}?v=${encodeURIComponent(ch.voice || "")}${meta?.dur || ""}`;
    if (audioKey !== src) { audioKey = src; setAudioSrc((await localAudio(`/lib/${book.id}/${ch.audio}`)) || src); }
    await new Promise((ok) => { if (audio.readyState >= 1) ok(); else audio.addEventListener("loadedmetadata", ok, { once: true }); setTimeout(ok, 4000); });
    // the chapter was re-narrated since this position was saved (new voice or pauses): resume at the same sentence
    if (prog && prog.audio && prog.audio !== ch.audio && Number.isInteger(prog.sid) && ch.sents[prog.sid]?.a != null) t = ch.sents[prog.sid].a;
    if (t) audio.currentTime = Math.min(t, (audio.duration || ch.dur || 1e9) - 0.5);
    audio.playbackRate = audio.defaultPlaybackRate = speed;
    if (play) audio.play().catch(() => {});
  } else {
    audioKey = ""; setAudioSrc(null);
    const why = ch.kind === "text" ? "This section is text-only (notes / references): it is not narrated."
      : book.type === "podcast" ? "This episode is still being downloaded and transcribed on the laptop." : "This chapter is still being narrated on the laptop. You can read it meanwhile.";
    $("#text").insertAdjacentHTML("afterbegin", `<div class="textonly">${why}</div>`);
  }
  setMediaSession();
  tick(true);
  saveProgress(false);
  if (ch.kind === "audio") prefetchAhead();
}

function gotoChapter(i, t = 0, play = false, prog = null) { if (i == null) return; saveProgress(true); loadChapter(i, t, play, prog).then(() => scrollToCur(true, true)); }

function renderText() {
  const out = [];
  const sent = (sid) => `<span class="s${marks.some((m) => m.kind === "highlight" && m.ch === chIdx && m.sid === sid) ? " hl" : ""}" data-sid="${sid}">${esc(ch.sents[sid].x)}</span>`;
  let firstHead = true;
  const here = chFigs();
  const capOf = new Set(here.flatMap((f) => f.capSpoken ? f.capBlocks : []));
  const figAt = (bi) => here.find((f) => f.block === bi);
  for (const [bi, b] of ch.blocks.entries()) {
    if (b.t === "h" && capOf.has(bi)) out.push(`<p class="figcap">${b.s.map(sent).join(" ")}</p>`);  // "FIGURE 4.1 …" parsed as a heading
    else if (b.t === "h") {
      const tag = (b.lvl || 2) <= 2 ? "h2" : "h3";
      out.push(`<${tag}${firstHead ? ' class="ch-title"' : ""}>${b.s.map(sent).join(" ")}</${tag}>`); firstHead = false;
    } else if (b.t === "p") out.push(`<p class="${[b.cls, capOf.has(bi) ? "figcap" : ""].filter(Boolean).join(" ")}">${b.s.map(sent).join(" ")}</p>`);
    else if (b.t === "img") {
      const f = figAt(bi);
      out.push(`<figure id="fig-${bi}" data-bi="${bi}"><img loading="lazy" src="/lib/${book.id}/${b.src}" alt="${esc(b.alt)}">${f?.label && ch.sents[f.from]?.a != null
        ? `<button class="figplay" data-sid="${f.from}">▶ Hear ${esc(f.label)} explained</button>` : ""}</figure>`);
    }
    else if (b.t === "cap") out.push(`<div class="cap">${esc(b.text)}</div>`);
    else if (b.t === "table") out.push(`<div class="tbl" id="fig-${bi}">${tableHtml(b)}</div>`);
  }
  if (ch.blocks[0]?.t !== "h") out.unshift(`<h2 class="ch-title">${esc(ch.title)}</h2>`);
  const note = book.notes?.[chIdx];
  if (note) out.splice(1, 0, `<details class="chnote"${loadT < 5 ? " open" : ""}><summary>In this chapter</summary>${noteHtml(note)}</details>`);
  $("#text").innerHTML = out.join("");
  sentEls = [];
  $$(".s", $("#text")).forEach((el) => (sentEls[+el.dataset.sid] = el));
  // tap = play from this sentence; long-press = actions
  let pressT = null, pressed = false;
  $("#text").onpointerdown = (e) => {
    const s = e.target.closest(".s"); if (!s) return; pressed = false;
    pressT = setTimeout(() => { pressed = true; sentenceSheet(+s.dataset.sid); }, 520);
  };
  const cancel = () => clearTimeout(pressT);
  $("#text").onpointerup = cancel; $("#text").onpointercancel = cancel; $("#text").onpointermove = (e) => { if (Math.abs(e.movementY) > 3) cancel(); };
  $("#text").onclick = (e) => {
    const fp = e.target.closest(".figplay");
    if (fp) { audio.currentTime = ch.sents[+fp.dataset.sid].a; followUntil = 0; if (audio.paused) play(); tick(true); scrollToCur(true); return; }
    const img = e.target.closest("figure img");
    if (img) { const bi = +img.parentElement.dataset.bi; openViewer(figAt(bi) || { src: ch.blocks[bi].src, kind: "img", ch: chIdx, block: bi }); return; }
    const s = e.target.closest(".s"); if (!s || pressed) return;
    stopTour();
    const st = ch.sents[+s.dataset.sid];
    if (st.a == null) return toast("Not narrated yet");
    audio.currentTime = st.a; followUntil = 0; if (audio.paused) play();
  };
  $("#text").oncontextmenu = (e) => { if (e.target.closest(".s")) e.preventDefault(); };
}

const tableHtml = (b) => `<table>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</table>`;

// ====================================================================== figures: dock, viewer, lock screen, gallery
// The narration often talks about a chart a minute before (or after) the chart itself appears in the text. figs.json gives
// each figure the sentence range that discusses it; while the narration is inside that range and the chart is not on
// screen, the "figure dock" pins it above the text.
async function loadFigs(id) {
  const out = { byCh: {}, br: {}, all: [], byId: {} };
  try {
    const j = await api(`/lib/${id}/figs.json`);
    for (const f of j.figs || []) { out.byId[f.id] = f; if (f.deco) continue; out.all.push(f); (out.byCh[f.ch] ||= []).push(f); }
    for (const r of j.backrefs || []) if (out.byId[r.fig] && !out.byId[r.fig].deco) (out.br[r.ch] ||= []).push(r);
  } catch {}
  return out;
}
// this chapter's figures, unless figs.json is stale for it (sentence count changed after a re-import)
const chFigs = () => (ch ? (figs.byCh[chIdx] || []).filter((f) => f.n === ch.sents.length) : []);
let figShownId = null, figKey = "", figPage = 0, figPauseAt = null, figDescAt = null;
const figDismissed = new Set(), figCued = new Set();
function activeFigs() {
  if (!ch || curSid < 0) return [];
  const list = chFigs().filter((f) => f.from <= curSid && curSid <= f.to);
  for (const r of figs.br[chIdx] || []) {
    const f = figs.byId[r.fig];
    if (f && curSid >= r.sid - 1 && curSid <= r.sid + 3 && !list.includes(f)) list.push(f);  // "as we saw in Figure 2.3"
  }
  return list.sort((a, b) => b.from - a.from);
}
function inlineVisible(f) {
  if (f.ch !== chIdx) return false;
  const el = document.getElementById("fig-" + f.block), rd = $("#reader");
  if (!el || !rd) return false;
  const r = el.getBoundingClientRect(), rr = rd.getBoundingClientRect();
  const vis = Math.max(0, Math.min(r.bottom, rr.bottom) - Math.max(r.top, rr.top));
  return r.height > 0 && vis / r.height >= 0.6;
}
const figSrc = (f) => `/lib/${book.id}/${f.src}`;
const figTitle = (f) => `${esc(f.label || "Figure")}${f.cap ? ` · <span class="fc">${esc(f.cap)}</span>` : ""}`;
function figMedia(f) {
  if (f.kind === "table") return f.ch === chIdx && ch.blocks[f.block] ? tableHtml(ch.blocks[f.block]) : `<div class="fd-na">${esc(f.label)} (chapter ${f.ch})</div>`;
  return `<img src="${figSrc(f)}" alt="" draggable="false">`;
}
function updateFigure(prev) {
  const dock = $("#figdock"); if (!dock || !ch) return;
  const list = activeFigs();
  // When a chart comes up (normal forward play into its first mention, screen on, once per chart):
  // "Read it when the chart comes up" -> at the end of that sentence the book pauses, the chart opens and its
  // description is spoken while the viewer zooms to each region, then the book carries on;
  // "Pause to look" -> the book just pauses.
  if (prev != null && curSid === prev + 1 && !audio.paused && document.visibilityState === "visible" && settings.figures !== "off") {
    const f = list.find((x) => x.ch === chIdx && x.from === curSid && !figCued.has(x.id));
    if (f && settings.figDesc === "auto" && descOf(f)) { figCued.add(f.id); figDescAt = { t: ch.sents[curSid].b, f }; }
    else if (f && settings.figPause === "pause" && !inlineVisible(f)) { figCued.add(f.id); figPauseAt = ch.sents[curSid].b; }
  }
  setFigMeta(list[0] || null);
  const cands = settings.figures === "off" ? [] : list.filter((f) => !figDismissed.has(f.id) && !inlineVisible(f));
  const f = cands.length ? cands[figPage % cands.length] : null;
  const key = f ? `${f.id}|${figPage % cands.length}|${cands.length}` : "";
  if (key !== figKey) {
    figKey = key; figShownId = f?.id || null;
    if (f) dock.innerHTML = `<div class="fd-media${f.kind === "table" ? " tbl" : ""}">${figMedia(f)}</div>
      <div class="fd-bar"><span class="fd-l">${figTitle(f)}</span>${cands.length > 1 ? `<button id="fdpg" class="fd-b">${figPage % cands.length + 1}/${cands.length} ›</button>` : ""}
      ${descOf(f) ? '<button id="fdsay" class="fd-b" aria-label="Describe the chart">🔊</button>' : ""}<button class="fd-b" aria-label="Full screen">⤢</button><button id="fdx" class="fd-b" aria-label="Hide">✕</button></div>`;
    dock.classList.toggle("hidden", !f);
  }
  wantWake();
}
// lock screen: while a figure is being discussed, its title (and the chart as artwork) replace the chapter's
let metaFig = null, metaT = 0, metaTimer = null;
function setFigMeta(f) {
  if (settings.figLock === false) f = null;
  const id = f?.id || null;
  if (id === metaFig) { clearTimeout(metaTimer); metaTimer = null; return; }
  if (metaTimer) return;
  metaTimer = setTimeout(() => { metaTimer = null; metaFig = id; metaT = Date.now(); applyMeta(f); }, Math.max(300, 5000 - (Date.now() - metaT)));
}
function applyMeta(f) {
  if (!("mediaSession" in navigator) || !book || !ch) return;
  const cover = book.cover ? [{ src: `/lib/${book.id}/${book.cover}`, sizes: "512x768", type: "image/jpeg" }] : [];
  navigator.mediaSession.metadata = f
    ? new MediaMetadata({ title: `${f.label || "Figure"} · ${ch.title}`, artist: book.author, album: book.title,
        artwork: f.sq ? [{ src: `/lib/${book.id}/${f.sq}`, sizes: "512x512", type: "image/jpeg" }] : cover })
    : new MediaMetadata({ title: ch.title, artist: book.author, album: book.title, artwork: cover });
}
// keep the screen on while a chart is shown and the narration plays (iOS 18.4+ in the Home Screen app)
let wakeLock = null, wakeBusy = false;
async function wantWake() {
  if (!("wakeLock" in navigator)) return;
  const on = settings.figWake !== false && !audio.paused && document.visibilityState === "visible" && (!!$(".viewer") || !!figShownId);
  if (on && !wakeLock && !wakeBusy) {
    wakeBusy = true;
    try { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => (wakeLock = null)); } catch {}
    wakeBusy = false;
  } else if (!on && wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") wantWake(); });

// ---- spoken chart descriptions (figdesc.json: Claude looked at the chart and the passage; narrated in the book's voice)
let fdesc = {};
const figKeyOf = (f) => (f.src || `table-${f.id}`).split("/").pop().replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]/g, "_");
const descOf = (f) => (f && settings.figDesc !== "off" ? fdesc[figKeyOf(f)] || null : null);
const descAudio = new Audio();
descAudio.preload = "auto";
let descState = null;  // { f, d, wasPlaying, auto, k }
function playDesc(f, auto = false) {
  const d = descOf(f); if (!d) return;
  const wasPlaying = !audio.paused || (descState?.wasPlaying ?? false);
  if (!audio.paused) audio.pause();
  if (!$(".viewer") || $(".viewer").dataset.fig !== f.id) openViewer(f);
  descState = { f, d, wasPlaying, auto, k: -2 };
  descAudio.src = `/lib/${book.id}/${d.audio}`;
  descAudio.playbackRate = speed;
  descAudio.play().catch(() => { descState = null; updateViewer(); toast("Tap 🔊 to hear the description"); });
  updateViewer();
}
function stopDesc(resume) {
  if (!descState) return;
  const st = descState; descState = null;
  descAudio.pause();
  const v = $(".viewer");
  if (v?.focusBox) v.focusBox(null);
  if (v) $$(".vw-desc .ds", v).forEach((el) => el.classList.remove("cur"));
  if (st.auto && v) v.closeViewer();
  if (resume && st.wasPlaying) { lastPausedAt = 0; play(); }
  updateViewer();
}
descAudio.addEventListener("ended", () => stopDesc(true));
descAudio.addEventListener("timeupdate", () => {
  if (!descState) return;
  const t = descAudio.currentTime, ss = descState.d.sents;
  let k = -1;
  for (let i = 0; i < ss.length; i++) if (ss[i].a != null && ss[i].a <= t + 0.05) k = i;
  if (k === descState.k) return;
  descState.k = k;
  const v = $(".viewer"); if (!v) return;
  $$(".vw-desc .ds", v).forEach((el, i) => el.classList.toggle("cur", i === k));
  const look = (descState.d.look || []).find((l) => l.s === k && Array.isArray(l.box));
  if (v.focusBox) v.focusBox(look || null);
});

// full-screen chart viewer: pinch / drag / double-tap zoom, keeps playing, current sentence as a subtitle;
// with a description: its text, region chips (tap to zoom there) and 🔊 (zooms to each region as it is spoken)
function openViewer(f) {
  const old = $(".viewer"); if (old) old.closeViewer();
  const v = document.createElement("div");
  v.className = "viewer";
  v.dataset.fig = f.id || "";
  const d = descOf(f);
  const elsewhere = f.label && f.from != null && f.ch != null;
  const chips = d ? (d.look || []).map((l, i) => (Array.isArray(l.box) ? `<button data-look="${i}">${esc(l.label || "Look here")}</button>` : "")).join("") : "";
  v.innerHTML = `<div class="vw-top"><span class="vw-l">${f.label ? figTitle(f) : ""}</span>
      ${d ? '<button class="pill" id="vw-say">🔊 Describe</button>' : ""}${elsewhere ? '<button class="pill" id="vw-disc">▶ Discussion</button>' : ""}<button class="ib" id="vw-x" aria-label="Close">✕</button></div>
    <div class="vw-stage" id="vw-stage">${f.kind === "table" ? `<div class="vw-tbl">${figMedia(f)}</div>`
      : `<div class="vw-pic"><img src="${figSrc(f)}" alt="" draggable="false"><div class="vw-box hidden"><span></span></div></div>`}</div>
    ${d ? `<div class="vw-desc">${chips ? `<div class="vw-chips">${chips}</div>` : ""}<p>${d.sents.map((x, i) => `<span class="ds" data-i="${i}">${esc(x.x)}</span>`).join(" ")}</p></div>` : ""}
    <div class="vw-sub" id="vw-sub"></div>
    <div class="vw-ctl"><button id="vw-b" aria-label="Back">${ICON.back}</button><button class="pp" id="vw-pp" aria-label="Play">${audio.paused ? ICON.play : ICON.pause}</button><button id="vw-f" aria-label="Forward">${ICON.fwd}</button></div>`;
  document.body.appendChild(v);
  const onKey = (e) => { if (e.key === "Escape") closeViewer(); };
  function closeViewer() {
    if (descState && descState.f === f) { const st = descState; descState = null; descAudio.pause(); if (st.wasPlaying) { lastPausedAt = 0; play(); } }
    window.removeEventListener("resize", fit);
    document.removeEventListener("keydown", onKey);
    v.parentNode && v.parentNode.removeChild(v);
    wantWake();
  }
  v.closeViewer = closeViewer;
  document.addEventListener("keydown", onKey);
  $("#vw-x", v).onclick = closeViewer;
  $("#vw-pp", v).onclick = () => { if (descState) stopDesc(true); else togglePlay(); };
  $("#vw-b", v).onclick = () => skip(-settings.back);
  $("#vw-f", v).onclick = () => skip(settings.fwd);
  const say = $("#vw-say", v); if (say) say.onclick = () => (descState ? stopDesc(true) : playDesc(f));
  const disc = $("#vw-disc", v);
  if (disc) disc.onclick = () => {
    closeViewer();
    if (f.ch === chIdx && ch.sents[f.from]?.a != null) { audio.currentTime = ch.sents[f.from].a; followUntil = 0; play(); tick(true); scrollToCur(true); }
    else gotoChapter(f.ch, 0, true, { sid: f.from, audio: "fig" });
  };
  // zoom: transform on the picture frame (image + highlight box move together); pinch / drag / double-tap / wheel,
  // and v.focusBox(look) for the spoken tour and the chips
  const pic = $(".vw-pic", v), img = $("img", v), stage = $("#vw-stage", v), box = $(".vw-box", v);
  let W = 0, H = 0;
  function fit() {
    if (!pic) return;
    const sw = stage.clientWidth, sh = stage.clientHeight, nw = img.naturalWidth || 1, nh = img.naturalHeight || 1;
    const k = Math.min(sw / nw, sh / nh, 2.5);
    W = Math.round(nw * k); H = Math.round(nh * k);
    pic.style.width = W + "px"; pic.style.height = H + "px";
  }
  if (pic) {
    if (img.complete) fit(); else img.onload = fit;
    window.addEventListener("resize", fit);
    let s = 1, x = 0, y = 0, lastTap = 0, start = null;
    const pts = new Map();
    const maxS = () => Math.max(2, Math.min(5, (2 * (img.naturalWidth || 1)) / (W || 1)));
    const apply = (anim) => {
      s = Math.min(maxS(), Math.max(1, s)); if (s === 1) { x = 0; y = 0; }
      pic.classList.toggle("anim", !!anim);
      pic.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
    };
    v.focusBox = (look) => {
      if (!look) { box.classList.add("hidden"); s = 1; apply(true); return; }
      const [x0, y0, x1, y1] = look.box.map((n) => Math.min(1, Math.max(0, +n || 0)));
      box.style.left = x0 * 100 + "%"; box.style.top = y0 * 100 + "%";
      box.style.width = Math.max(0.02, x1 - x0) * 100 + "%"; box.style.height = Math.max(0.02, y1 - y0) * 100 + "%";
      $("span", box).textContent = look.label || "";
      box.classList.remove("hidden");
      const bw = Math.max(0.05, x1 - x0) * W, bh = Math.max(0.05, y1 - y0) * H;
      s = Math.min(maxS(), Math.max(1, 0.8 * Math.min(stage.clientWidth / bw, stage.clientHeight / bh)));
      x = -s * ((x0 + x1) / 2 - 0.5) * W; y = -s * ((y0 + y1) / 2 - 0.5) * H;
      apply(true);
    };
    stage.onpointerdown = (e) => {
      stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) {
        const now = Date.now();
        if (now - lastTap < 300) { s = s > 1 ? 1 : 2.5; if (s === 1) box.classList.add("hidden"); apply(true); lastTap = 0; } else lastTap = now;
      }
      const p = [...pts.values()];
      start = { s, x, y, d: p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0, px: e.clientX, py: e.clientY };
    };
    stage.onpointermove = (e) => {
      if (!pts.has(e.pointerId) || !start) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const p = [...pts.values()];
      if (p.length > 1 && start.d) { s = start.s * Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) / start.d; apply(); }
      else if (s > 1) { x = start.x + e.clientX - start.px; y = start.y + e.clientY - start.py; apply(); }
    };
    stage.onpointerup = stage.onpointercancel = (e) => {
      if (s === 1 && start && pts.size === 1 && e.clientY - start.py > 110) return closeViewer();  // swipe down
      pts.delete(e.pointerId); start = null;
      if (pts.size === 1) { const [q] = [...pts.values()]; start = { s, x, y, d: 0, px: q.x, py: q.y }; }
    };
    stage.addEventListener("wheel", (e) => { e.preventDefault(); s *= e.deltaY < 0 ? 1.15 : 1 / 1.15; apply(); }, { passive: false });
    $$("[data-look]", v).forEach((bt) => (bt.onclick = () => {
      const on = bt.classList.contains("on");
      $$("[data-look]", v).forEach((o) => o.classList.remove("on"));
      if (on) v.focusBox(null); else { bt.classList.add("on"); v.focusBox(d.look[+bt.dataset.look]); }
    }));
  }
  updateViewer();
  wantWake();
}
function updateViewer() {
  const sub = $("#vw-sub"); if (!sub) return;
  sub.textContent = descState ? "" : ch?.sents[curSid]?.x || "";
  sub.classList.toggle("hidden", !!descState);
  const pp = $("#vw-pp"); if (pp) pp.innerHTML = audio.paused && !descState ? ICON.play : ICON.pause;
  const say = $("#vw-say"); if (say) say.textContent = descState ? "■ Stop" : "🔊 Describe";
}

function figuresSheet() {
  const byCh = {};
  for (const f of figs.all) (byCh[f.ch] ||= []).push(f);
  const title = (i) => book.chapters.find((c) => c.i === i)?.title || "";
  openSheet(`<h3>Figures</h3><p class="sub" style="color:var(--ink2);margin-top:-6px">Tap a chart to view it; ▶ Discussion plays the part of the book that explains it.</p>
    <button class="row" id="f-tour"><span class="grow">▶ Figure tour <span class="sub">plays only the passages about the charts, one after another${tour ? " (running: tap to restart)" : ""}</span></span></button>
    ${Object.keys(byCh).map((i) => `<div class="lbl">${esc(title(+i))}</div><div class="fgrid">${byCh[i].map((f) => `<button data-f="${f.id}">
      ${f.kind === "table" ? `<div class="ft">▦ ${esc(f.label)}</div>` : `<img loading="lazy" src="${figSrc(f)}" alt="">`}<span>${esc(f.label || "")}</span></button>`).join("")}</div>`).join("")}`, (sh) => {
    $$("[data-f]", sh).forEach((b) => (b.onclick = () => {
      const f = figs.byId[b.dataset.f]; closeSheet();
      if (f.kind === "table" && f.ch !== chIdx) return gotoChapter(f.ch, 0, false, { sid: f.from, audio: "fig" });
      openViewer(f);
    }));
    $("#f-tour").onclick = () => { closeSheet(); startTour(); };
  });
}

// Figure tour: play only the chart discussions (figs.json from..to ranges, overlapping ones merged), book order,
// starting from the current chapter. Tapping the text, scrubbing or the ✕ on the pill ends it.
let tour = null;  // { stops: [{ch, from, to}], k }
function tourStops() {
  const stops = [];
  for (const f of [...figs.all].sort((a, b) => a.ch - b.ch || a.from - b.from)) {
    const last = stops[stops.length - 1];
    if (last && last.ch === f.ch && f.from <= last.to + 2) last.to = Math.max(last.to, f.to);
    else stops.push({ ch: f.ch, from: f.from, to: f.to });
  }
  return stops;
}
function startTour() {
  const stops = tourStops(); if (!stops.length) return;
  let k = stops.findIndex((s) => s.ch > chIdx || (s.ch === chIdx && s.to >= curSid));
  if (k < 0) k = 0;
  tour = { stops, k };
  tourGo();
}
function tourGo() {
  const s = tour.stops[tour.k];
  tourPill();
  if (s.ch === chIdx && ch.sents[s.from]?.a != null) { audio.currentTime = ch.sents[s.from].a; followUntil = 0; play(); tick(true); scrollToCur(true); }
  else gotoChapter(s.ch, 0, true, { sid: s.from, audio: "tour" });
}
function tourPill() {
  let p = $("#tourpill");
  if (!tour) { p?.remove(); return; }
  if (!p) { p = document.createElement("button"); p.id = "tourpill"; p.className = "tourpill"; p.onclick = stopTour; $(".player")?.appendChild(p); }
  p.textContent = `Figure tour ${tour.k + 1}/${tour.stops.length} · ✕`;
}
function stopTour() { if (!tour) return; tour = null; tourPill(); toast("Figure tour ended"); }
function tourTick() {
  if (!tour || audio.paused || !ch) return;
  const s = tour.stops[tour.k];
  if (s.ch !== chIdx) return;  // still loading the stop's chapter
  const end = ch.sents[s.to]?.b;
  if (end != null && audio.currentTime >= end - 0.05) {
    if (++tour.k >= tour.stops.length) { audio.pause(); tour = null; tourPill(); toast("Figure tour finished"); return; }
    tourGo();
  }
}

const noteHtml = (n) => `<p>${esc(n.summary)}</p>${n.points?.length ? `<ul>${n.points.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}`;

// "Previously…": shown when a book is reopened after a long break (settings.recapHours), or from the menu
function recapSheet(auto) {
  const prior = audioChapters().filter((c) => c.i < chIdx && book.notes?.[c.i]).slice(-2);
  const here = book.notes?.[chIdx];
  const heard = [];
  for (let k = Math.max(0, curSid - 3); k <= curSid && k >= 0; k++) if (ch.sents[k]) heard.push(ch.sents[k].x);
  const backSid = Math.max(0, curSid - 3);
  const parts = [];
  for (const c of prior) parts.push(`<div class="recap"><div class="rt">${esc(c.title)}</div>${noteHtml(book.notes[c.i])}</div>`);
  if (here) parts.push(`<div class="recap"><div class="rt">Now: ${esc(ch.title)}</div>${noteHtml(here)}</div>`);
  if (heard.length) parts.push(`<div class="recap"><div class="rt">Where you stopped</div><p class="last">${heard.map(esc).join(" ")}</p></div>`);
  if (!parts.length) { if (!auto) toast("No recap for this book yet"); return; }
  openSheet(`<h3>${auto ? "Previously…" : "Recap"}</h3>${parts.join("")}
    <div class="row2">${heard.length && ch.sents[backSid]?.a != null ? '<button class="pill" id="rc-back">▶ Play from a few sentences back</button>' : ""}<button class="pill ghost" id="rc-close">Close</button></div>`, () => {
    $("#rc-close").onclick = closeSheet;
    const b = $("#rc-back"); if (b) b.onclick = () => { closeSheet(); audio.currentTime = ch.sents[backSid].a; followUntil = 0; play(); };
  });
}

// ====================================================================== playback
function play() {
  if (!audio.src) { const n = ch && ch.kind !== "audio" ? nextAudio(chIdx) : null; if (n != null) return gotoChapter(n, 0, true); return toast("Nothing to play here yet"); }
  if (settings.smartRewind && lastPausedAt) {
    const away = (Date.now() - lastPausedAt) / 1000;
    const rw = away > 3600 ? 10 : away > 300 ? 5 : away > 60 ? 2 : 0;
    if (rw) audio.currentTime = Math.max(0, audio.currentTime - rw);
  }
  audio.playbackRate = speed;
  audio.play().catch((e) => toast("Tap play again (" + e.message + ")"));
}
function togglePlay() { audio.paused ? play() : audio.pause(); }
function skip(sec) {
  if (!audio.src) return;
  let t = audio.currentTime + sec;
  if (t < 0) { const p = prevAudio(chIdx); if (p !== chIdx) { const pd = book.chapters.find((c) => c.i === p).dur; return gotoChapter(p, Math.max(0, pd + t), !audio.paused); } t = 0; }
  if (audio.duration && t > audio.duration - 0.3) { const n = nextAudio(chIdx); if (n != null) return gotoChapter(n, t - audio.duration, !audio.paused); t = audio.duration - 0.3; }
  audio.currentTime = t; followUntil = 0; tick(true);
}
function setSpeed(v) {
  speed = Math.round(Math.min(3.5, Math.max(0.5, v)) * 100) / 100;
  audio.playbackRate = audio.defaultPlaybackRate = speed;
  LS.set("speed." + book.id, speed); updateSpeedUi(); saveProgress(false);
}
function updateSpeedUi() { const e = $("#spdv"); if (e) e.textContent = speed.toFixed(2) + "×"; const big = $("#spbig"); if (big) big.textContent = speed.toFixed(2) + "×"; }

audio.addEventListener("play", () => { setPP(); saveProgress(true); });
audio.addEventListener("pause", () => { lastPausedAt = Date.now(); setPP(); saveProgress(true); });
audio.addEventListener("ratechange", () => { if (Math.abs(audio.playbackRate - speed) > 0.001) audio.playbackRate = speed; });
audio.addEventListener("ended", () => {
  if (sleep && sleep.eoc) { clearSleep(); toast("Sleep timer: end of chapter"); saveProgress(true); return; }
  const n = nextAudio(chIdx);
  if (n == null) {
    if (book.type === "article") {
      saveProgress(true);
      nextArticle().then((nx) => { if (!nx) return toast("End of the shelf"); toast("Next: " + nx.title, 3500); autoplayNext = true; location.hash = "#/book/" + nx.id; });
      return;
    }
    toast("The end."); return;
  }
  const nc = book.chapters.find((c) => c.i === n);
  if (!nc.ready) { gotoChapter(n, 0, false); toast("Next chapter is still being narrated"); return; }
  gotoChapter(n, 0, true);
});
function setPP() {
  const b = $("#pp"); if (b) { b.innerHTML = audio.paused ? ICON.play : ICON.pause; }
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = audio.paused ? "paused" : "playing";
  if (audio.paused) figPauseAt = null;
  updateViewer(); wantWake();
}

function setMediaSession() {
  if (!("mediaSession" in navigator) || !book || !ch) return;
  clearTimeout(metaTimer); metaTimer = null; metaFig = null;
  applyMeta(null);
  const ms = navigator.mediaSession;
  ms.setActionHandler("play", play);
  ms.setActionHandler("pause", () => audio.pause());
  ms.setActionHandler("seekbackward", (d) => skip(-(d.seekOffset || settings.back)));
  ms.setActionHandler("seekforward", (d) => skip(d.seekOffset || settings.fwd));
  try { ms.setActionHandler("seekto", (d) => { audio.currentTime = d.seekTime; tick(true); }); } catch {}
  // no previoustrack/nexttrack: with them iOS replaces the ±skip buttons on the lock screen
}

// ====================================================================== UI loop: highlight + times
let raf = null, lastPos = 0;
function startUiLoop() { stopUiLoop(); const loop = () => { tick(false); raf = requestAnimationFrame(loop); }; raf = requestAnimationFrame(loop); }
function stopUiLoop() { if (raf) cancelAnimationFrame(raf); raf = null; }
let lastSave = 0, lastPosState = 0;
function tick(force) {
  if (!ch || !$("#fill")) return;
  const t = audio.currentTime || 0;
  const dur = audio.duration || ch.dur || 0;
  if (!force && Math.abs(t - lastPos) < 0.05 && audio.paused) return;
  lastPos = t;
  if (!scrubbing) {
    const pct = dur ? (t / dur) * 100 : 0;
    $("#fill").style.width = pct + "%"; $("#knob").style.left = pct + "%";
  }
  $("#tcur").textContent = fmt(t);
  $("#tend").textContent = "-" + fmt((dur - t) / speed);
  // time left in book at this speed
  const after = book.chapters.filter((c) => c.i > chIdx && c.kind === "audio").reduce((s, c) => s + (c.dur || 0), 0);
  $("#tleft").textContent = fmtHM((dur - t + after) / speed) + " left";
  // current sentence
  if (ch.sents && ch.sents.length && ch.sents[0].a != null) {
    let lo = 0, hi = ch.sents.length - 1, k = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; const a = ch.sents[mid].a; if (a == null) { hi = mid - 1; continue; } if (a <= t + 0.05) { k = mid; lo = mid + 1; } else hi = mid - 1; }
    if (k !== curSid) {
      if (sentEls[curSid]) sentEls[curSid].classList.remove("cur");
      const prev = curSid;
      curSid = k;
      if (sentEls[k]) { sentEls[k].classList.add("cur"); scrollToCur(false); }
      updateFigure(prev); updateViewer();
    }
  }
  tourTick();
  if (figDescAt && t >= figDescAt.t - 0.05) {
    const f = figDescAt.f; figDescAt = null;
    if (!audio.paused && !descState) playDesc(f, true);
  }
  if (figPauseAt != null && t >= figPauseAt - 0.05) {
    figPauseAt = null;
    if (!audio.paused) { audio.pause(); toast(`${figs.byId[figShownId]?.label || "Figure"} · press ▶ to continue`, 3500); }
  }
  const now = Date.now();
  if (!audio.paused && now - lastSave > 10000) { lastSave = now; saveProgress(true); }
  else if (!audio.paused && now - lastSave > 2000) saveProgress(false);
  if ("mediaSession" in navigator && navigator.mediaSession.setPositionState && dur && now - lastPosState > 1000) {
    lastPosState = now;
    try { navigator.mediaSession.setPositionState({ duration: dur, playbackRate: speed, position: Math.min(t, dur) }); } catch {}
  }
  $("#follow").classList.toggle("hidden", !(followUntil > now && !audio.paused));
}
function scrollToCur(force, instant) {
  const el = sentEls[curSid]; const reader = $("#reader");
  if (!el || !reader) return;
  if (!force && followUntil > Date.now()) return;
  const r = el.getBoundingClientRect(), rr = reader.getBoundingClientRect();
  const target = r.top - rr.top + reader.scrollTop - rr.height * 0.3;
  if (force || r.top < rr.top + 40 || r.bottom > rr.top + rr.height * 0.62)
    reader.scrollTo({ top: target, behavior: instant ? "auto" : "smooth" });
}

let scrubbing = false;
function setupScrub() {
  const sc = $("#scrub");
  const pos = (e) => { const r = sc.getBoundingClientRect(); return Math.min(1, Math.max(0, ((e.touches ? e.touches[0].clientX : e.clientX) - r.left) / r.width)); };
  const show = (f) => { $("#fill").style.width = f * 100 + "%"; $("#knob").style.left = f * 100 + "%"; $("#tcur").textContent = fmt(f * (audio.duration || 0)); };
  let f = 0;
  sc.onpointerdown = (e) => { if (!audio.duration) return; scrubbing = true; sc.setPointerCapture(e.pointerId); f = pos(e); show(f); };
  sc.onpointermove = (e) => { if (scrubbing) { f = pos(e); show(f); } };
  sc.onpointerup = () => { if (!scrubbing) return; scrubbing = false; stopTour(); audio.currentTime = f * audio.duration; followUntil = 0; tick(true); };
}

// ====================================================================== progress
function saveProgress(remote) {
  if (!book || chIdx < 0) return;
  const p = { ch: chIdx, t: Math.round((audio.currentTime || 0) * 10) / 10, sid: curSid >= 0 ? curSid : null, audio: ch?.audio || "", speed, updated: new Date().toISOString(), device: deviceId };
  LS.set("prog." + book.id, p);
  if (remote) pushProgress(book.id, p);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveProgress(true); });
window.addEventListener("pagehide", () => saveProgress(true));

// ====================================================================== sheets: speed, sleep, chapters, marks, menu
function speedSheet() {
  const presets = [0.8, 0.9, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2, 2.5];
  openSheet(`<h3>Playback speed</h3><div class="speed-big" id="spbig">${speed.toFixed(2)}×</div>
    <div class="speed-row"><button class="step" id="sdn">−</button><input type="range" id="srange" min="0.5" max="3" step="0.05" value="${speed}"><button class="step" id="sup">+</button></div>
    <div class="presets">${presets.map((p) => `<button data-v="${p}" class="${Math.abs(p - speed) < 0.001 ? "on" : ""}">${p.toFixed(2)}×</button>`).join("")}</div>
    <p class="sub" style="text-align:center;color:var(--ink2);font-size:12px;margin-top:14px">± buttons change speed in 0.05× steps. Pitch stays natural.</p>`, (sh) => {
    const sync = () => { $("#srange").value = speed; $$(".presets button", sh).forEach((b) => b.classList.toggle("on", Math.abs(+b.dataset.v - speed) < 0.001)); };
    $("#sdn").onclick = () => { setSpeed(speed - 0.05); sync(); };
    $("#sup").onclick = () => { setSpeed(speed + 0.05); sync(); };
    $("#srange").oninput = (e) => { setSpeed(+e.target.value); sync(); };
    $$(".presets button", sh).forEach((b) => (b.onclick = () => { setSpeed(+b.dataset.v); sync(); }));
  });
}
function clearSleep() { sleep = null; clearInterval(sleepT); const v = $("#slpv"); if (v) v.textContent = "Sleep"; $("#slp")?.classList.remove("on"); }
function sleepSheet() {
  const opts = [[5, "5 min"], [10, "10 min"], [15, "15 min"], [20, "20 min"], [30, "30 min"], [45, "45 min"], [60, "1 hour"], ["eoc", "End of chapter"]];
  openSheet(`<h3>Sleep timer</h3>${opts.map(([v, l]) => `<button class="row" data-v="${v}"><span class="grow">${l}</span></button>`).join("")}
    ${sleep ? '<button class="btn ghost" id="soff">Turn off</button>' : ""}`, (sh) => {
    $$(".row", sh).forEach((b) => (b.onclick = () => {
      clearSleep();
      if (b.dataset.v === "eoc") { sleep = { eoc: true }; $("#slpv").textContent = "Chapter end"; }
      else {
        sleep = { until: Date.now() + +b.dataset.v * 60000 };
        sleepT = setInterval(() => {
          const left = sleep.until - Date.now();
          if (left <= 0) { audio.pause(); clearSleep(); toast("Sleep timer: paused"); return; }
          $("#slpv").textContent = fmt(left / 1000);
        }, 1000);
      }
      $("#slp").classList.add("on"); closeSheet(); if (audio.paused) play();
    }));
    const off = $("#soff"); if (off) off.onclick = () => { clearSleep(); closeSheet(); };
  });
}
function chaptersSheet() {
  openSheet(`<h3>Chapters</h3>${book.chapters.map((c) => `<button class="row ${c.i === chIdx ? "cur" : ""} ${c.kind !== "audio" || !c.ready ? "dim" : ""}" data-i="${c.i}">
      <span class="grow">${esc(c.title)}<div class="sub">${c.kind !== "audio" ? "text only" : c.ready ? fmtHM(c.dur / speed) : "narrating…"}</div></span></button>`).join("")}`,
  (sh) => {
    $$(".row", sh).forEach((b) => (b.onclick = () => { closeSheet(); gotoChapter(+b.dataset.i, 0, !audio.paused); }));
    const cur = $(".row.cur", sh); if (cur) cur.scrollIntoView({ block: "center" });
  });
}
async function addMark(kind, sid = curSid, note = "") {
  if (sid < 0 && ch.sents.length) sid = 0;
  const s = ch.sents[sid];
  const body = { ch: chIdx, sid, t: s?.a ?? audio.currentTime, text: s?.x || "", note, kind };
  let mk;
  try { mk = await api("/api/marks/" + book.id, { method: "POST", body: JSON.stringify(body) }); }
  catch { mk = queueMark(book.id, body); }
  marks.push(mk);
  if (kind === "highlight" && sentEls[sid]) sentEls[sid].classList.add("hl");
  toast(kind === "highlight" ? "Highlighted" : "Bookmarked: " + fmt(mk.t));
  return mk;
}
function sentenceSheet(sid) {
  const s = ch.sents[sid];
  const isHl = marks.find((m) => m.kind === "highlight" && m.ch === chIdx && m.sid === sid);
  openSheet(`<p style="font-family:var(--serif);font-size:17px;line-height:1.5">${esc(s.x)}</p>
    <button class="row" id="a-play"><span class="grow">▶ Play from here</span></button>
    <button class="row" id="a-hl"><span class="grow">${isHl ? "Remove highlight" : "▍Highlight"}</span></button>
    <button class="row" id="a-note"><span class="grow">✎ Highlight with a note</span></button>
    <button class="row" id="a-copy"><span class="grow">⧉ Copy text</span></button>`, () => {
    $("#a-play").onclick = () => { closeSheet(); if (s.a != null) { audio.currentTime = s.a; play(); } };
    $("#a-hl").onclick = async () => {
      closeSheet();
      if (isHl) { if (await deleteMark(book.id, isHl.id)) { marks = marks.filter((m) => m !== isHl); sentEls[sid]?.classList.remove("hl"); } }
      else addMark("highlight", sid);
    };
    $("#a-note").onclick = () => noteSheet(sid);
    $("#a-copy").onclick = () => { navigator.clipboard?.writeText(s.x); closeSheet(); toast("Copied"); };
  });
}
function noteSheet(sid) {
  openSheet(`<h3>Note</h3><p style="font-family:var(--serif);color:var(--ink2)">${esc(ch.sents[sid].x)}</p><textarea id="nt" placeholder="Your note"></textarea><button class="btn" id="nsave">Save</button>`, () => {
    $("#nt").focus();
    $("#nsave").onclick = async () => { await addMark("highlight", sid, $("#nt").value); closeSheet(); };
  });
}
function marksSheet() {
  const list = [...marks].sort((a, b) => a.ch - b.ch || a.t - b.t);
  const chTitle = (i) => book.chapters.find((c) => c.i === i)?.title || "";
  openSheet(`<h3>Bookmarks & highlights</h3>${list.length ? list.map((m) => `<div class="row"><button class="grow" style="text-align:left" data-id="${m.id}">
      <div>${m.kind === "highlight" ? "▍" : "🔖"} ${esc(m.text.slice(0, 140))}</div>${m.note ? `<div class="sub" style="color:var(--ink)">✎ ${esc(m.note)}</div>` : ""}
      <div class="sub">${esc(chTitle(m.ch))} · ${fmt(m.t)}</div></button><button data-del="${m.id}" aria-label="Delete">✕</button></div>`).join("")
    : '<p style="color:var(--ink2)">Nothing yet. Tap 🔖 Mark while listening, or long-press a sentence to highlight it.</p>'}`, (sh) => {
    $$("[data-id]", sh).forEach((b) => (b.onclick = () => { const m = marks.find((x) => x.id === b.dataset.id); closeSheet(); gotoChapter(m.ch, m.t, true, { sid: m.sid, audio: "mark" }); }));
    $$("[data-del]", sh).forEach((b) => (b.onclick = async () => {
      if (!(await deleteMark(book.id, b.dataset.del))) return; marks = marks.filter((m) => m.id !== b.dataset.del);
      if (book && ch) renderText(); marksSheet();
    }));
  });
}
function voiceSheet() {
  const sm = book.samples;
  const st = book.status || {};
  openSheet(`<h3>Narrator voice</h3>
    <p class="sub" style="color:var(--ink2)">Current: <b>${esc(book.voice)}</b>${st.state === "narrating" ? ` · narrating ${st.done}/${st.total}` : ""}</p>
    ${sm ? sm.voices.map((v) => `<div class="row"><button class="grow" style="text-align:left" data-play="${v}">▶ ${v}${v === book.voice ? " (current)" : ""}</button>
      ${v === book.voice ? "" : `<button class="pill" data-use="${v}">Use</button>`}</div>`).join("") : '<p style="color:var(--ink2)">Voice samples are not made for this book yet.</p>'}
    <p class="sub" style="color:var(--ink2);font-size:12px">Changing the voice re-narrates the whole book on the laptop (about an hour). Your place is kept.</p>`, (sh) => {
    const prev = new Audio();
    $$("[data-play]", sh).forEach((b) => (b.onclick = () => { audio.pause(); prev.src = `/lib/${book.id}/samples/${b.dataset.play}.m4a`; prev.play(); }));
    $$("[data-use]", sh).forEach((b) => (b.onclick = async () => {
      if (!confirm(`Re-narrate "${book.title}" with ${b.dataset.use}?`)) return;
      await api("/api/voice/" + book.id, { method: "POST", body: JSON.stringify({ voice: b.dataset.use }) });
      closeSheet(); toast("Re-narration started"); showBook(book.id);
    }));
  });
}
function settingsSheet() {
  const seg = (key, vals, labels) => `<div class="seg" data-k="${key}">${vals.map((v, i) => `<button data-v="${v}" class="${settings[key] == v ? "on" : ""}">${labels[i]}</button>`).join("")}</div>`;
  openSheet(`<h3>Display & controls</h3>
    <button class="row" id="s-dl"><span class="grow">⤓ Downloads & storage <span class="sub">(${Object.keys(dl.index).length} on this phone)</span></span></button>
    <div class="lbl">Theme</div>${seg("theme", ["light", "sepia", "dark"], ["Light", "Sepia", "Dark"])}
    <div class="lbl">Text size</div>${seg("fs", [16, 18, 19, 21, 24], ["S", "M", "Default", "L", "XL"])}
    <div class="lbl">Skip back</div>${seg("back", [5, 10, 15, 30], ["5 s", "10 s", "15 s", "30 s"])}
    <div class="lbl">Skip forward</div>${seg("fwd", [10, 15, 30, 60], ["10 s", "15 s", "30 s", "60 s"])}
    <div class="lbl">Smart rewind (back a few seconds after a long pause)</div>${seg("smartRewind", [true, false], ["On", "Off"])}
    <div class="lbl">Shelves: when an article ends, play the next one in the shelf</div>${seg("artNext", [true, false], ["On", "Off"])}
    <div class="lbl">Charts while listening (pinned above the text while the narration talks about them)</div>${seg("figures", ["dock", "off"], ["Show", "Off"])}
    <div class="lbl">Chart descriptions (spoken, zooming to each point; Off = just tap a chart to see it large)</div>${seg("figDesc", ["auto", "tap", "off"], ["Read when it comes up", "🔊 button only", "Off"])}
    <div class="lbl">When a chart without a description comes up</div>${seg("figPause", ["none", "pause"], ["Keep playing", "Pause to look"])}
    <div class="lbl">Chart on the lock screen while it is discussed</div>${seg("figLock", [true, false], ["On", "Off"])}
    <div class="lbl">Keep the screen on while a chart is shown</div>${seg("figWake", [true, false], ["On", "Off"])}`, (sh) => {
    $("#s-dl").onclick = dlSheet;
    $$(".seg", sh).forEach((g) => $$("button", g).forEach((b) => (b.onclick = () => {
      const k = g.dataset.k; let v = b.dataset.v; v = v === "true" ? true : v === "false" ? false : isNaN(+v) ? v : +v;
      settings[k] = v; saveSettings(); $$("button", g).forEach((x) => x.classList.toggle("on", x === b));
      if (book && (k === "back" || k === "fwd")) { $("#back span") && ($("#back span").textContent = settings.back); $("#fwd span") && ($("#fwd span").textContent = settings.fwd); }
    })));
  });
}
function menuSheet() {
  openSheet(`<h3>${esc(book.title)}</h3>
    <button class="row" id="m-recap"><span class="grow">↺ Recap: where was I?</span></button>
    <button class="row" id="m-marks"><span class="grow">🔖 Bookmarks & highlights <span class="sub">(${marks.length})</span></span></button>
    ${figs.all.length ? `<button class="row" id="m-figs"><span class="grow">▦ Figures & charts <span class="sub">(${figs.all.length})</span></span></button>` : ""}
    <button class="row" id="m-vault"><span class="grow">◆ Send marks to Obsidian now <span class="sub">(else 10 min after the last change)</span></span></button>
    ${dlRow(book.id)}
    <button class="row" id="m-m4b"><span class="grow">⤓ Download as M4B audiobook <span class="sub">(chapters + cover)</span></span></button>
    <button class="row" id="m-voice"><span class="grow">🎙 Narrator voice</span></button>
    <button class="row" id="m-set"><span class="grow">Aa Display & controls</span></button>
    <button class="row" id="m-share"><span class="grow">↗ Share link to this book</span></button>
    <div class="sub" style="color:var(--ink2);margin-top:12px">${esc(book.author)}${book.publisher ? " · " + esc(book.publisher) : ""}${book.date ? " · " + esc(String(book.date).slice(0, 4)) : ""}</div>`, () => {
    $("#m-recap").onclick = () => recapSheet(false); $("#m-marks").onclick = marksSheet;
    $("[data-a=dl]").onclick = () => { closeSheet(); dlAction(book.id, book.title); };
    const mf = $("#m-figs"); if (mf) mf.onclick = figuresSheet;
    $("#m-m4b").onclick = async () => {
      closeSheet(); toast("Building the M4B… (about 15 s)", 15000);
      const r = await fetch("/api/m4b/" + book.id, { method: "POST" }); const j = await r.json().catch(() => ({}));
      if (!r.ok) return toast(j.error || "Could not build the M4B", 4000);
      toast("Ready"); const a = document.createElement("a"); a.href = j.url; a.download = ""; document.body.appendChild(a); a.click(); a.remove();
    };
    $("#m-vault").onclick = async () => { closeSheet(); if (!marks.length) return toast("No marks in this book yet"); const r = await fetch("/api/export/" + book.id, { method: "POST" }); toast(r.ok ? "Sending to Obsidian" : "No Obsidian vault is set on the server (LECTERN_VAULT)", 3200); }; $("#m-voice").onclick = voiceSheet; $("#m-set").onclick = settingsSheet;
    $("#m-share").onclick = async () => {
      const url = `${location.origin}/b/${book.id}`;
      closeSheet();
      if (navigator.share) { try { await navigator.share({ title: book.title, url }); } catch {} }
      else { await navigator.clipboard?.writeText(url); toast("Link copied"); }
    };
  });
}

// keyboard (desktop)
document.addEventListener("keydown", (e) => {
  if (!book || e.target.tagName === "TEXTAREA" || e.target.tagName === "INPUT") return;
  if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  else if (e.key === "ArrowLeft") skip(-settings.back);
  else if (e.key === "ArrowRight") skip(settings.fwd);
  else if (e.key === "[" ) setSpeed(speed - 0.05);
  else if (e.key === "]") setSpeed(speed + 0.05);
});

// ====================================================================== offline (docs/OFFLINE.md)
// The app opens from the service worker's cache; the lists below come from the last copy at once and refresh when the
// server answers. Downloads live in the "lectern-dl" cache (one /__dl/<id> record per book plus its files), the playing
// book's current and next chapter in "lectern-ahead". Progress and marks made while the server is out of reach wait in
// localStorage and are sent when it is back (newest progress wins on the server, as before).
const DL_CACHE = "lectern-dl", AHEAD_CACHE = "lectern-ahead";
const hasCaches = "caches" in window;
const net = { up: navigator.onLine, at: 0 };
async function ping() {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
  let up = false;
  try { up = (await fetch("/api/ping", { cache: "no-store", signal: ctl.signal })).ok; } catch {}
  clearTimeout(t);
  const was = net.up; net.up = up; net.at = Date.now();
  document.documentElement.classList.toggle("is-offline", !up);
  if (up) { flushSync(); resumeDownloads(); if (!was && !book) route(); }
  return up;
}
window.addEventListener("online", ping);
window.addEventListener("offline", () => { net.up = false; document.documentElement.classList.add("is-offline"); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && Date.now() - net.at > 10e3) ping(); });

// the slim bar shown (by CSS) while the server is out of reach; tap to check again
const offBar = () => `<button class="offbar" id="offbar"><b>Can't reach the Lectern server.</b> Showing what is saved on this phone${Object.keys(dl.index).length ? ` · ${Object.values(dl.index).filter((r) => r.done).length} downloaded` : ""}. Tap to retry.</button>`;
const bindOffBar = () => { const b = $("#offbar"); if (b) b.onclick = async () => { b.textContent = "Checking…"; if (!(await ping())) b.outerHTML = offBar(), bindOffBar(); }; };

// ---- the book list: last copy first (instant, and offline), the fresh one re-renders the view if it changed
let booksMem = null;
async function getBooks(onChange) {
  const fresh = fetch("/api/books").then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.status))));
  let have = booksMem;
  if (!have && hasCaches) have = await caches.match("/api/books").then((r) => r && r.text()).catch(() => null);
  if (!have) { booksMem = await fresh; return parseBooks(booksMem); }
  fresh.then((t) => { if (t !== have && t !== booksMem) { booksMem = t; if (onChange) onChange(); } }).catch(() => {});
  return parseBooks(have);
}
// progress saved on this phone but not yet on the server (listened offline) shows in the lists too
function parseBooks(text) {
  const all = JSON.parse(text);
  for (const b of all) {
    if (!b.id) continue;
    const lp = LS.get("prog." + b.id, null);
    if (lp && (lp.updated || "") > (b.progress?.updated || "")) {
      b.progress = lp;
      const d = durCache[b.id]; if (d) b.listened = d.slice(0, lp.ch).reduce((s, x) => s + x, 0) + (lp.t || 0);
    }
  }
  const key = (b) => (b.id ? b.progress?.updated || b.added || "" : "~");
  return all.sort((a, b) => (key(b) > key(a) ? 1 : key(b) < key(a) ? -1 : 0));
}

// covers: small thumbnails, the first screen loaded at once (and so cached for the next offline start)
function coverImg(b, eager) {
  const src = b.thumb || b.cover;
  if (!src) return `<div class="nocover">${esc(b.title)}</div>`;
  return `<img src="${src}" alt="${esc(b.title)}"${eager ? "" : ' loading="lazy"'} decoding="async" onerror="this.outerHTML='<div class=nocover>'+this.alt.replace(/</g,'&lt;')+'</div>'">`;
}

// ---- progress and marks made while the server is out of reach
function pushProgress(id, p) {
  fetch("/api/progress/" + id, { method: "PUT", body: JSON.stringify(p), headers: { "Content-Type": "application/json" }, keepalive: true })
    .then((r) => { if (!r.ok) throw new Error(r.status); const d = LS.get("dirty", []); if (d.includes(id)) LS.set("dirty", d.filter((x) => x !== id)); })
    .catch(() => { const d = LS.get("dirty", []); if (!d.includes(id)) LS.set("dirty", [...d, id]); });
}
const pendingMarks = () => LS.get("pendingMarks", []);
function queueMark(id, body) {
  const mk = { ...body, id: "local-" + Date.now().toString(36), created: new Date().toISOString() };
  LS.set("pendingMarks", [...pendingMarks(), { book: id, mk }]);
  toast("Saved on this phone; it goes to the server when it is reachable", 3200);
  return mk;
}
async function deleteMark(id, mid) {
  if (String(mid).startsWith("local-")) { LS.set("pendingMarks", pendingMarks().filter((p) => p.mk.id !== mid)); return true; }
  try { const r = await fetch(`/api/marks/${id}?id=${encodeURIComponent(mid)}`, { method: "DELETE" }); if (!r.ok) throw 0; return true; }
  catch { toast("Can't remove it while the server is out of reach"); return false; }
}
let syncing = false;
async function flushSync() {
  if (syncing) return; syncing = true;
  try {
    for (const id of LS.get("dirty", [])) { const p = LS.get("prog." + id, null); if (p) pushProgress(id, p); else LS.set("dirty", LS.get("dirty", []).filter((x) => x !== id)); }
    for (const p of pendingMarks()) {
      const { id: _, created: __, ...body } = p.mk;
      const r = await fetch("/api/marks/" + p.book, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }).catch(() => null);
      if (!r || !r.ok) break;
      const real = await r.json();
      LS.set("pendingMarks", pendingMarks().filter((x) => x.mk.id !== p.mk.id));
      if (book?.id === p.book) { const k = marks.findIndex((m) => m.id === p.mk.id); if (k >= 0) marks[k] = real; }
    }
  } finally { syncing = false; }
}

// ---- downloads
const dl = { index: {}, busy: {}, synced: {} };  // index: id -> { id, title, bytes, files: [{u, n}], done, at }
const fmtMB = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + " GB" : Math.max(0.1, n / 1e6).toFixed(n < 1e7 ? 1 : 0) + " MB");
const onPhone = (id) => !!dl.index[id]?.done;
async function loadDlIndex() {
  if (!hasCaches) return;
  try {
    const c = await caches.open(DL_CACHE);
    for (const k of await c.keys()) {
      if (!new URL(k.url).pathname.startsWith("/__dl/")) continue;
      const rec = await (await c.match(k)).json().catch(() => null);
      if (rec?.id) dl.index[rec.id] = rec;
    }
  } catch {}
}
const saveRec = (c, rec) => c.put("/__dl/" + rec.id, new Response(JSON.stringify(rec), { headers: { "Content-Type": "application/json" } }));
function dlBadge(id) {
  const b = dl.busy[id]; if (b) return `⤓ ${b.total ? Math.floor((b.got / b.total) * 100) : 0}%`;
  const r = dl.index[id]; return r ? (r.done ? "⤓" : "⤓ paused") : "";
}
function dlUi(id) {
  $$(`[data-dl="${id}"]`).forEach((e) => (e.innerHTML = dlBadge(id)));
  const s = $("#dlsheet"); if (s && !s.dataset.t) { s.dataset.t = 1; setTimeout(() => { if ($("#dlsheet")) dlSheet(); }, 700); }
}
// fetch the book's manifest, keep what is already here, fetch the rest (2 at a time), drop files an update no longer
// lists. Resumable: a download cut off (app sent to the background, network gone) carries on from where it stopped.
async function download(id, { quiet = false } = {}) {
  if (!hasCaches) throw new Error("This browser can't store books");
  if (dl.busy[id]) return;
  dl.busy[id] = { got: 0, total: 0, stop: false };
  dlUi(id);
  try {
    const man = await api("/api/offline/" + id);
    const c = await caches.open(DL_CACHE);
    const old = dl.index[id];
    if (old) { const keep = new Set(man.files.map((f) => f.u)); for (const f of old.files || []) if (!keep.has(f.u)) await c.delete(f.u, { ignoreSearch: true }); }
    const todo = []; let have = 0;
    for (const f of man.files) { if (!f.u.startsWith("/api/") && (await c.match(f.u))) have += f.n; else todo.push(f); }
    const need = man.bytes - have;
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate().catch(() => null);
      if (est?.quota && est.quota - est.usage < need * 1.1 + 50e6) throw new Error(`Not enough space: needs ${fmtMB(need)}, ${fmtMB(Math.max(0, est.quota - est.usage))} free for Lectern`);
    }
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    const rec = { id, title: man.title, type: man.type, bytes: man.bytes, files: man.files, done: false, at: new Date().toISOString() };
    dl.index[id] = rec; await saveRec(c, rec);
    const st = dl.busy[id]; st.total = man.bytes; st.got = have;
    let k = 0;
    const worker = async () => {
      while (k < todo.length && !st.stop) {
        const f = todo[k++];
        const r = await fetch(f.u, { cache: "no-store" });
        if (!r.ok) { if (r.status === 404) continue; throw new Error(`${r.status} on ${f.u}`); }
        await c.put(f.u, r);
        st.got += f.n; dlUi(id);
      }
    };
    await Promise.all([worker(), worker()]);
    if (st.stop) return;
    rec.done = true; rec.at = new Date().toISOString(); await saveRec(c, rec);
    dl.synced[id] = Date.now();
    if (!quiet) toast(`On this phone: ${man.title} (${fmtMB(man.bytes)})`);
  } finally { delete dl.busy[id]; dlUi(id); }
}
async function removeDownload(id) {
  if (dl.busy[id]) dl.busy[id].stop = true;
  const c = await caches.open(DL_CACHE);
  for (const f of dl.index[id]?.files || []) await c.delete(f.u, { ignoreSearch: true });
  await c.delete("/__dl/" + id);
  delete dl.index[id]; dlUi(id);
}
// carry on downloads that were cut off; refresh finished ones about twice a day (new chapters, a new voice)
let resumed = 0;
function resumeDownloads() {
  if (Date.now() - resumed < 60e3) return; resumed = Date.now();
  const stale = 12 * 3600e3;
  (async () => {
    for (const r of Object.values(dl.index)) {
      if (!net.up) return;
      if (!r.done || Date.now() - Date.parse(r.at || 0) > stale) await download(r.id, { quiet: true }).catch(() => {});
    }
  })();
}
function dlRow(id) {
  const r = dl.index[id], b = dl.busy[id];
  const label = b ? `⤓ Downloading… ${dlBadge(id).slice(2)} <span class="sub">(tap to stop)</span>`
    : r?.done ? `✓ On this phone <span class="sub">(${fmtMB(r.bytes)}) · tap to remove</span>`
    : r ? `⤓ Finish the download <span class="sub">(${fmtMB(r.bytes)})</span>` : `⤓ Download to this phone <span class="sub">(plays with no connection)</span>`;
  return `<button class="row" data-a="dl"><span class="grow">${label}</span></button>`;
}
async function dlAction(id, title) {
  if (dl.busy[id]) { dl.busy[id].stop = true; toast("Download stopped; tap again to carry on later"); return; }
  if (dl.index[id]?.done) { if (confirm(`Remove "${title}" from this phone? It stays on the server.`)) { await removeDownload(id); toast("Removed from this phone"); } return; }
  if (!net.up && !(await ping())) return toast("Downloads need the Lectern server: connect and try again");
  try {
    const man = await api("/api/offline/" + id);
    if (!dl.index[id] && man.bytes > 150e6 && !confirm(`Download "${man.title}" (${fmtMB(man.bytes)}) to this phone?`)) return;
    toast(`Downloading ${fmtMB(man.bytes)}… keep Lectern open until it finishes`, 3500);
    await download(id);
  } catch (e) { toast("Download failed: " + e.message, 5000); }
}
// a whole folder of articles in one go (small files)
const folderDlLabel = (items) => { const ready = items.filter((b) => b.total && b.ready === b.total); const n = ready.filter((b) => onPhone(b.id)).length;
  return ready.some((b) => dl.busy[b.id]) ? "⤓ Downloading…" : n && n === ready.length ? `✓ ${n} on this phone` : `⤓ Save ${n ? "the rest" : "folder"} to this phone`; };
async function folderDownload(items, update) {
  const ready = items.filter((b) => b.total && b.ready === b.total && !onPhone(b.id));
  if (!ready.length) { toast("Everything in this folder is on this phone (remove in Aa › Downloads)"); return; }
  if (!net.up && !(await ping())) return toast("Downloads need the Lectern server: connect and try again");
  toast(`Saving ${ready.length} articles… keep Lectern open`, 3000);
  for (const b of ready) { await download(b.id, { quiet: true }).catch(() => {}); update(); }
  toast("Folder saved on this phone"); update();
}
async function dlSheet() {
  const recs = Object.values(dl.index).sort((a, b) => (b.at || "").localeCompare(a.at || ""));
  const est = navigator.storage?.estimate ? await navigator.storage.estimate().catch(() => null) : null;
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted().catch(() => false) : false;
  const total = recs.reduce((s, r) => s + (r.bytes || 0), 0);
  openSheet(`<div id="dlsheet"><h3>Downloads & storage</h3>
    <p class="sub" style="color:var(--ink2);margin-top:-4px">Downloaded books play with no connection; listening progress and marks are sent to the server when it is reachable again.</p>
    ${recs.length ? recs.map((r) => `<div class="row"><span class="grow">${esc(r.title)}<div class="sub">${fmtMB(r.bytes)} · ${dl.busy[r.id] ? dlBadge(r.id) : r.done ? "on this phone" : "not finished"}</div></span>
      ${r.done || dl.busy[r.id] ? "" : `<button class="pill" data-go="${r.id}">Finish</button>`}<button data-rm="${r.id}" aria-label="Remove">✕</button></div>`).join("")
      : '<p style="color:var(--ink2)">Nothing downloaded yet. In a book, ⋯ › Download to this phone; in an article folder, Save folder.</p>'}
    <div class="lbl">Storage</div>
    <p class="sub" style="color:var(--ink2);line-height:1.5">Downloads: ${fmtMB(total)}${est ? ` · Lectern uses ${fmtMB(est.usage || 0)} in all (with the app, library list, covers and the next chapter of what is playing), ${fmtMB(Math.max(0, (est.quota || 0) - (est.usage || 0)))} more allowed` : ""}.<br>
      ${persisted ? "Protected: the phone won't clear these on its own." : "Not marked as protected yet: if the phone runs very low on space it may clear them. Open Lectern from the Home Screen and download once to ask for protection."}</p>
    <div class="row2">${recs.length ? '<button class="pill" id="dl-all">Remove all downloads</button>' : ""}<button class="pill ghost" id="dl-small">Clear cached covers & lists</button></div></div>`, (sh) => {
    $$("[data-rm]", sh).forEach((b) => (b.onclick = async () => { const r = dl.index[b.dataset.rm]; if (!confirm(`Remove "${r.title}" from this phone?`)) return; await removeDownload(r.id); dlSheet(); }));
    $$("[data-go]", sh).forEach((b) => (b.onclick = () => { download(b.dataset.go).catch((e) => toast(e.message, 4000)); }));
    const all = $("#dl-all", sh); if (all) all.onclick = async () => { if (!confirm("Remove every download from this phone?")) return; for (const id of Object.keys(dl.index)) await removeDownload(id); dlSheet(); };
    $("#dl-small", sh).onclick = async () => { for (const n of ["lectern-data", "lectern-img", AHEAD_CACHE]) await caches.delete(n); booksMem = null; toast("Cleared; they fill again as you browse"); dlSheet(); };
  });
}

// ---- audio from this phone when it is here: a download, or the current/next chapter fetched ahead while online.
// Played from a blob URL rather than through the service worker (iOS asks for audio in byte ranges; a blob needs none).
let audioKey = "", audioBlobUrl = null;
async function localAudio(path) {
  if (!hasCaches) return null;
  try {
    const r = (await (await caches.open(DL_CACHE)).match(path, { ignoreSearch: true })) || (await (await caches.open(AHEAD_CACHE)).match(path, { ignoreSearch: true }));
    return r ? URL.createObjectURL(await r.blob()) : null;
  } catch { return null; }
}
function setAudioSrc(src) {
  if (audioBlobUrl && audioBlobUrl !== src) { URL.revokeObjectURL(audioBlobUrl); audioBlobUrl = null; }
  if (src && src.startsWith("blob:")) audioBlobUrl = src;
  if (src) audio.src = src; else audio.removeAttribute("src");
  audio.load();
}
audio.addEventListener("error", () => { if (audio.src && !net.up) toast("This chapter isn't on this phone. Download the book while connected to play it offline.", 4500); });
// keep the playing chapter and the next one on the phone (at most 4 audio files), so a dropped connection or a short
// trip offline does not stop the book. Skipped for downloaded books and when the phone asks to save data.
let aheadBusy = false;
async function prefetchAhead() {
  if (aheadBusy || !hasCaches || !net.up || !book || navigator.connection?.saveData || dl.index[book.id]?.done) return;
  aheadBusy = true;
  const id = book.id, at = chIdx;
  try {
    await new Promise((ok) => setTimeout(ok, 8000));  // let the chapter start streaming first
    if (!book || book.id !== id) return;
    const c = await caches.open(AHEAD_CACHE);
    for (const i of [at, nextAudio(at)]) {
      if (i == null || !book.chapters.find((x) => x.i === i)?.ready) continue;
      const j = i === chIdx && ch ? ch : await api(`/lib/${id}/ch/${String(i).padStart(3, "0")}.json`).catch(() => null);
      if (!j?.audio) continue;
      const u = `/lib/${id}/${j.audio}`;
      if (await c.match(u)) continue;
      const r = await fetch(u).catch(() => null);
      if (!r?.ok) continue;
      await c.put(u, r);
      const keys = await c.keys();
      for (const k of keys.slice(0, Math.max(0, keys.length - 4))) await c.delete(k);
    }
  } catch {} finally { aheadBusy = false; }
}

// ---- app updates: a new service worker takes over; reload when nothing is playing (hash routes survive a reload)
let swUpdated = false;
if ("serviceWorker" in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) { swUpdated = true; maybeReload(); } });
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
function maybeReload() { if (swUpdated && !book && audio.paused && !Object.keys(dl.busy).length && $("#sheet").hidden) location.reload(); }

// ====================================================================== router
async function route() {
  closeSheet();
  const m = /^#\/book\/([a-z0-9-]+)(?:\/(\d+)\/(\d+))?/.exec(location.hash);
  const sh = /^#\/shelf\/([^/]+)(?:\/([^/]+))?/.exec(location.hash);
  try {
    if (m) {
      if (!book || book.id !== m[1] || !$("#reader")) await showBook(m[1]);
      // deep link from the Obsidian export: #/book/<id>/<chapter>/<sentence>
      if (m[2] != null) { history.replaceState(null, "", "#/book/" + m[1]); gotoChapter(+m[2], 0, false, { sid: +m[3], audio: "link" }); }
    }
    else {
      if (book) { tour = null; stopDesc(false); saveProgress(true); audio.pause(); book = null; ch = null; chIdx = -1; }
      if (location.hash === "#/tr") await showHub();
      else if (sh) await showShelf(decodeURIComponent(sh[1]), sh[2] != null ? decodeURIComponent(sh[2]) : null); else await showLibrary();
    }
  } catch (e) {
    // a network error (TypeError) means the laptop is out of reach: Tailscale off, laptop asleep, or server down
    const offline = e instanceof TypeError || !navigator.onLine;
    app.innerHTML = `<div class="lib offline"><h1><img class="mark" src="/icon-180.png" alt="">Lectern</h1>${offline
      ? `<p><b>Can't reach the laptop.</b></p><p class="sub">Make sure Tailscale is switched on in this phone, and the laptop is awake and online. Lectern retries when you come back to it.</p>`
      : `<p>Could not load: ${esc(e.message)}</p>`}<div class="row2"><button class="pill primary" onclick="location.reload()">Retry</button>${location.hash ? '<a class="pill" href="#">Library</a>' : ""}</div></div>`;
  }
  maybeReload();
}
// came back to the app while it was showing the "can't reach" screen: try again by itself
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && $(".offline")) route(); });
window.addEventListener("hashchange", route);
// start: the download list is local and quick, so the first screen already shows what is on this phone; then check
// the server in the background (sync queued progress and marks, finish interrupted downloads)
loadDlIndex().finally(route);
ping();
