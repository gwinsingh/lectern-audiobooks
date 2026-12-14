// End-to-end offline test (docs/OFFLINE.md) in Chrome via Playwright: the service worker takes control, download,
// start fully offline, offline playback of this and the next chapter, progress + a mark queued offline and synced,
// start while every request hangs (server asleep), remove. It downloads one book and adds then deletes one mark.
//   npm i playwright-core      (any version that runs on your Node)
//   node tests/offline-e2e.js http://127.0.0.1:8780 <book-id> [<article-id>] [<screenshot dir>]
// Run it against a TEST library (a server with LECTERN_HOME pointing at a copy of a few books), never your real one:
// it moves the book's saved position. The download goes into a throwaway browser profile.
const { chromium } = require("playwright-core");
const B = process.argv[2] || "http://127.0.0.1:8780";
const BOOK = process.argv[3];
const ARTICLE = process.argv[4] || null;
const SHOTS = process.argv[5] || ".";
if (!BOOK) { console.error("usage: node tests/offline-e2e.js <base url> <book-id> [<article-id>] [<screenshot dir>]"); process.exit(2); }
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) process.exitCode = 1; };

(async () => {
  const browser = await chromium.launch({ channel: process.env.CH || "chrome", headless: false, args: ["--headless=new", "--autoplay-policy=no-user-gesture-required"] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: "allow" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  page.on("dialog", (d) => d.accept());

  await page.goto(B + "/");
  await page.waitForSelector(".bk");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); await page.waitForSelector(".bk");
  ok(await page.evaluate(() => !!navigator.serviceWorker.controller), "service worker controls the page");
  ok(await page.evaluate(() => caches.match("/api/books").then((r) => !!r)), "library list cached");
  ok(await page.evaluate(() => caches.keys()).then((k) => k.some((x) => x.startsWith("lectern-shell-"))), "shell cache present");

  const marksBefore = new Set((await (await ctx.request.get(`${B}/api/marks/${BOOK}`)).json()).map((m) => m.id));
  // download the book
  const t0 = Date.now();
  await page.evaluate((id) => download(id), BOOK);
  const rec = await page.evaluate((id) => dl.index[id], BOOK);
  ok(rec?.done, `download finished (${(rec?.bytes / 1e6).toFixed(1)} MB, ${rec?.files.length} files, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  await page.evaluate(() => (location.hash = "")); await page.waitForTimeout(300);
  ok((await page.textContent(`[data-dl="${BOOK}"]`))?.includes("⤓"), "library card shows the download badge");

  // fully offline: start the app again
  await ctx.setOffline(true);
  const t1 = Date.now();
  await page.reload(); await page.waitForSelector(".bk");
  const openMs = Date.now() - t1;
  ok(openMs < 1500, `offline start shows the library in ${openMs} ms`);
  await page.evaluate(() => ping());
  ok(await page.evaluate(() => getComputedStyle(document.querySelector(".offbar")).display !== "none"), "offline bar visible");
  ok(await page.evaluate(() => document.querySelectorAll(".bk.na").length === 0), "downloaded book not dimmed");
  await page.screenshot({ path: SHOTS + "/offline-library.png" });
  if (ARTICLE) {
    const shelf = await page.evaluate((a) => getBooks().then((l) => l.find((b) => b.id === a).shelf), ARTICLE);
    await page.evaluate((s) => (location.hash = "#/shelf/" + s.map(encodeURIComponent).join("/")), shelf);
    await page.waitForSelector(".art", { timeout: 8000 });
    ok(await page.evaluate(() => getComputedStyle(document.querySelector(".art.na")).opacity < 0.5), "articles not on the phone are dimmed offline");
    await page.screenshot({ path: SHOTS + "/offline-shelf.png" });
  }

  // offline playback from the download
  await page.evaluate((id) => (location.hash = "#/book/" + id), BOOK);
  await page.waitForSelector("#text .s", { timeout: 15000 });
  const src = await page.evaluate(() => audio.src);
  ok(src.startsWith("blob:"), "chapter audio plays from the phone (blob)");
  await page.evaluate(() => play());
  await page.waitForTimeout(2500);
  const ct = await page.evaluate(() => audio.currentTime);
  ok(ct > 0.5 && !(await page.evaluate(() => audio.paused)), `audio playing offline (t=${ct.toFixed(1)} s)`);
  await page.evaluate(() => { audio.currentTime += 30; audio.pause(); saveProgress(true); });
  await page.evaluate(() => addMark("bookmark"));
  await page.waitForTimeout(500);
  ok((await page.evaluate(() => LS.get("dirty", []))).length === 1, "progress queued while offline");
  ok((await page.evaluate(() => pendingMarks())).length === 1, "mark queued while offline");
  await page.screenshot({ path: SHOTS + "/offline-player.png" });
  const localT = await page.evaluate((id) => LS.get("prog." + id).t, BOOK);

  // next chapter offline too
  await page.evaluate(() => gotoChapter(nextAudio(chIdx), 0, false));
  await page.waitForTimeout(1200);
  ok((await page.evaluate(() => audio.src)).startsWith("blob:"), "next chapter also from the phone");
  await page.evaluate((t) => gotoChapter(prevAudio(chIdx), t, false), localT);
  await page.waitForTimeout(800);
  await page.evaluate(() => saveProgress(true));

  // back online: sync
  await ctx.setOffline(false);
  await page.evaluate(() => ping());
  await page.waitForTimeout(1500);
  const server = await (await ctx.request.get(`${B}/api/progress/${BOOK}`)).json();
  ok(Math.abs(server.t - localT) < 2, `server has the offline position (${server.t} vs ${localT})`);
  const marks = await (await ctx.request.get(`${B}/api/marks/${BOOK}`)).json();
  ok(marks.some((m) => !marksBefore.has(m.id)) && (await page.evaluate(() => pendingMarks().length)) === 0, "offline mark sent to the server");
  ok((await page.evaluate(() => LS.get("dirty", []))).length === 0, "progress queue empty");

  // server "asleep": every request hangs (Tailscale up, laptop not answering)
  await page.evaluate(() => (location.hash = ""));
  await ctx.route("**/*", () => {});  // never answers
  const t2 = Date.now();
  await page.reload({ waitUntil: "commit" }).catch(() => {});
  await page.waitForSelector(".bk", { timeout: 8000 }).catch(() => {});
  const hangMs = Date.now() - t2;
  ok(hangMs < 2000, `server-asleep start shows the library in ${hangMs} ms`);
  await page.screenshot({ path: SHOTS + "/asleep-library.png" });
  await ctx.unroute("**/*");

  // remove
  await page.evaluate((id) => removeDownload(id), BOOK);
  ok(await page.evaluate((id) => caches.open("lectern-dl").then((c) => c.keys()).then((k) => k.length === 0), BOOK), "remove clears the download cache");

  // clean up the test mark
  for (const m of marks) if (!marksBefore.has(m.id)) await ctx.request.delete(`${B}/api/marks/${BOOK}?id=${m.id}`);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
