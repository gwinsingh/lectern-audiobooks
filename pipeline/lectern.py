"""Lectern pipeline: import books and narrate them.

  python lectern.py import <file.epub> [--voice af_heart]
  python lectern.py narrate <book-id> [--force] [--chapters 3,4]
  python lectern.py samples <book-id>         short clips of each voice, to pick one
  python lectern.py work                      import everything in the inbox, then narrate every pending book
Data lives in LECTERN_HOME (default: Lectern in your home folder): inbox/, library/<id>/, state/.
"""
import argparse
import hashlib
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from epub import load_epub  # noqa: E402
from convert import CONVERTIBLE, to_epub  # noqa: E402
import podcast  # noqa: E402
import figures  # noqa: E402
import repair  # noqa: E402
from text import speakable, split_sentences  # noqa: E402

HOME = Path(os.environ.get("LECTERN_HOME") or Path.home() / "Lectern")
LIB = HOME / "library"
INBOX = HOME / "inbox"
STATE = HOME / "state"
SR = 24000
DEFAULT_VOICE = "af_heart"
VOICES = ["af_heart", "af_bella", "af_nicole", "bf_emma", "am_michael", "am_fenrir", "am_puck", "am_onyx", "am_echo", "am_eric",
          "am_liam", "bm_george", "bm_fable", "bm_lewis", "bm_daniel"]
# Pauses in seconds, by book "style" (book.json; default nonfiction). From listening: in technical books a
# full stop needs a real beat (0.22 s ran sentences together); stories can flow faster. "clause" = after ; or : splits.
PAUSES = {
    "nonfiction": {"sent": 0.5, "clause": 0.32, "para": 0.95, "head_after": 1.0, "head_before": 0.6, "start": 0.35, "end": 1.3},
    "fiction": {"sent": 0.28, "clause": 0.2, "para": 0.65, "head_after": 0.85, "head_before": 0.45, "start": 0.35, "end": 1.2},
}
FORMATS = {".epub", ".pdf", ".mobi", ".azw", ".azw3"}  # non-EPUB is converted to EPUB first (convert.py)


def jwrite(path, obj):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, path)


def jread(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return default


def slugify(s):
    s = re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")
    return s[:60] or "book"


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# ------------------------------------------------------------------ import
def import_book(src, voice=None, allow_duplicate=False, repair_mode=None, title=None, author=None, priority=None, captions="before",
                bid=None, extra=None):
    """bid + extra (for importers of your own, see docs/ARTICLES.md): import under a fixed id and merge extra fields into book.json. A changed source then
    replaces the book in place (progress, marks and the audio of unchanged chapters are kept) instead of a new copy."""
    src = Path(src)
    original = src
    if src.suffix.lower() in CONVERTIBLE:  # PDF / MOBI / AZW3 -> EPUB, then the normal path
        src = to_epub(src, STATE / "convert")
        log("converted", original.name, "->", src.name)
    digest = hashlib.sha1(original.read_bytes()).hexdigest()[:12]
    z, meta, cover, chapters = load_epub(str(src))
    if repair_mode is True or (repair_mode is None and repair.looks_broken(chapters)):
        chapters = repair.repair(chapters, log=log, captions=captions)  # PDF/scan-made EPUB: chapters, running heads, split words
    if title:
        meta["title"] = title
    if author:
        meta["author"] = author
    # same book uploaded again (often a copy from another source, so the bytes differ): match on title + author
    key = lambda t, a: (re.sub(r"[^a-z0-9]", "", re.sub(r"[:(].*$", "", (t or "").lower())), re.sub(r"[^a-z0-9]", "", (a or "").lower()))  # noqa: E731
    if not allow_duplicate and not bid and LIB.exists():
        for other in LIB.iterdir():
            ob = jread(other / "book.json")
            if ob and key(ob["title"], ob.get("author")) == key(meta["title"], meta["author"]):
                log(f"duplicate of {ob['id']} ({src.name}); not imported again")
                return ob["id"]
    fixed = bool(bid)
    bid = bid or slugify(meta["title"])
    d = LIB / bid
    old = jread(d / "book.json")
    if old and old.get("sha") == digest:
        if fixed and extra and any(old.get(k) != v for k, v in extra.items()):
            old.update(extra)          # shelf / order changed, text did not
            jwrite(d / "book.json", old)
        log("already imported:", bid)
        return bid
    keep = {}                          # fixed id: chapter text -> its narrated audio, reused when unchanged
    if old and fixed:
        for c in old.get("chapters", []):
            oc = jread(d / "ch" / f"{c['i']:03d}.json")
            if oc and c.get("ready") and oc.get("audio"):
                keep[json.dumps([x["sp"] for x in oc["sents"]])] = (oc, c)
        for f in list((d / "ch").glob("*.json")) + list((d / "img").glob("*")):
            if f.is_file():            # img/sq (lock-screen copies) is a folder; figures.py rewrites what it needs
                f.unlink()
    elif old and old.get("sha") != digest:
        bid = f"{bid}-{digest[:4]}"
        d = LIB / bid
    (d / "ch").mkdir(parents=True, exist_ok=True)
    (d / "img").mkdir(exist_ok=True)
    shutil.copyfile(src, d / "source.epub")
    if original != src:
        shutil.copyfile(original, d / ("original" + original.suffix.lower()))

    names = set(z.namelist())
    img_map = {}

    def keep_img(zpath):
        if zpath in img_map:
            return img_map[zpath]
        if zpath not in names:
            return None
        name = re.sub(r"[^A-Za-z0-9._-]", "_", posixpath.basename(zpath))
        if name in img_map.values():
            name = f"{len(img_map)}_{name}"
        (d / "img" / name).write_bytes(z.read(zpath))
        img_map[zpath] = name
        return name

    cover_name = None
    if cover and cover in names:
        ext = posixpath.splitext(cover)[1].lower() or ".jpg"
        cover_name = "cover" + ext
        (d / cover_name).write_bytes(z.read(cover))

    toc = []
    for i, ch in enumerate(chapters):
        sents, blocks = [], []
        for b in ch["blocks"]:
            if b["t"] in ("h", "p"):
                ids = []
                for s in split_sentences(b["text"]):
                    ids.append(len(sents))
                    sents.append({"x": s, "sp": speakable(s, heading=b["t"] == "h")})
                if not ids:
                    continue
                nb = {"t": b["t"], "s": ids}
                if b["t"] == "h":
                    nb["lvl"] = b.get("lvl", 2)
                if b.get("cls"):
                    nb["cls"] = b["cls"]
                blocks.append(nb)
            elif b["t"] == "img":
                name = keep_img(b["src"])
                if name and (not cover or b["src"] != cover):
                    blocks.append({"t": "img", "src": "img/" + name, "alt": b.get("alt", "")})
            elif b["t"] == "cap":
                blocks.append({"t": "cap", "text": b["text"]})
            elif b["t"] == "table":
                blocks.append({"t": "table", "rows": b["rows"]})
        words = sum(len(s["x"].split()) for s in sents)
        kind = ch["kind"] if sents else "text"
        cj = {"i": i, "title": ch["title"], "kind": kind, "blocks": blocks, "sents": sents}
        entry = {"i": i, "title": ch["title"], "kind": kind, "words": words, "dur": 0, "ready": False}
        prev = keep.get(json.dumps([x["sp"] for x in sents])) if kind == "audio" else None
        if prev:                       # same spoken text as before: keep its audio and timings
            oc, oe = prev
            for x, y in zip(sents, oc["sents"]):
                x["a"], x["b"] = y.get("a"), y.get("b")
            cj.update(audio=oc["audio"], dur=oc.get("dur"), voice=oc.get("voice"))
            entry.update(dur=oe.get("dur", 0), ready=True)
        jwrite(d / "ch" / f"{i:03d}.json", cj)
        toc.append(entry)

    book = {"id": bid, "sha": digest, "title": meta["title"], "author": meta["author"], "publisher": meta["publisher"],
            "date": meta["date"], "language": meta["language"], "description": meta["description"],
            "cover": cover_name, "voice": voice or DEFAULT_VOICE, "added": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "source": original.name, "chapters": toc}
    if priority is not None:
        book["priority"] = priority
    if old and fixed:
        book["voice"] = old.get("voice") or book["voice"]
        book["added"] = old.get("added") or book["added"]
        book["updated"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    book.update(extra or {})
    jwrite(d / "book.json", book)
    audio_n = sum(1 for c in toc if c["kind"] == "audio")
    ready_n = sum(1 for c in toc if c["kind"] == "audio" and c["ready"])
    set_status(bid, state="done" if ready_n == audio_n else "queued", done=ready_n, total=audio_n)
    log(f"imported {bid}: {len(toc)} chapters, {sum(c['words'] for c in toc):,} words, {len(img_map)} images"
        + (f", {ready_n} chapters' audio kept" if ready_n else ""))
    if not cover_name and not fixed:
        fetch_cover(bid)
    try:
        figures.link_figures(d)  # figs.json: which sentences discuss which chart (player: figure dock, gallery)
    except Exception as e:  # never fail an import over it
        log(f"figures {bid}: {e}")
    return bid


# ------------------------------------------------------------------ covers
def fetch_cover(bid):
    """Book without a cover image: look it up on Open Library (free public catalog) by title + author.
    Only the title and author are sent. Returns the saved file name or None."""
    import urllib.parse
    import urllib.request
    d = LIB / bid
    import zipfile
    book = jread(d / "book.json")
    title = re.sub(r"[:(].*$", "", book["title"]).strip()
    author = (book.get("author") or "").split("&")[0].strip()
    isbns = []
    try:  # ISBNs from the EPUB's own metadata are the most reliable key
        z = zipfile.ZipFile(next(d.glob("source.*")))
        opf = next(n for n in z.namelist() if n.endswith(".opf"))
        isbns = list(dict.fromkeys(re.findall(r"97[89]\d{10}", re.sub(r"[-\s]", "", z.read(opf).decode("utf-8", "replace")))))
    except Exception:
        pass
    ua = {"User-Agent": "Lectern/1.0 (private audiobook player)"}
    get = lambda u, t=20: urllib.request.urlopen(urllib.request.Request(u, headers=ua), timeout=t).read()  # noqa: E731
    norm = lambda s: re.sub(r"[^a-z0-9]", "", (s or "").lower())  # noqa: E731
    candidates = []  # (source, url), tried in order
    for isbn in isbns[:3]:
        candidates.append((f"openlibrary-isbn:{isbn}", f"https://covers.openlibrary.org/b/isbn/{isbn}-L.jpg?default=false"))
    ol_docs = []
    try:
        q = {"title": title, "limit": "5", "fields": "cover_i,title,isbn"}
        if author:
            q["author"] = author
        ol_docs = json.loads(get("https://openlibrary.org/search.json?" + urllib.parse.urlencode(q), 15)).get("docs", [])
    except Exception as e:
        log("open library search failed", e)
    match = [x for x in ol_docs if norm(x.get("title")) == norm(title)]

    def isbn10(s):
        if len(s) == 10:
            return s
        if len(s) == 13 and s.startswith("978"):
            core = s[3:12]
            c = (11 - sum((10 - i) * int(ch) for i, ch in enumerate(core)) % 11) % 11
            return core + ("X" if c == 10 else str(c))
        return None
    # Amazon's image server by ISBN-10 has the publisher's cover for most print editions (the EPUB's ISBN first,
    # then the other editions Open Library knows). A missing image comes back as a 1x1 GIF and is skipped below.
    all_isbns = list(dict.fromkeys(isbns + [i for x in match for i in x.get("isbn", [])]))
    for i10 in list(dict.fromkeys(filter(None, map(isbn10, all_isbns))))[:8]:
        candidates.append((f"amazon-isbn:{i10}", f"https://images-na.ssl-images-amazon.com/images/P/{i10}.01.LZZZZZZZ.jpg"))
    try:  # Google Books (free, no key): by ISBN, else by title + author
        gq = f"isbn:{isbns[0]}" if isbns else f"intitle:{title}" + (f"+inauthor:{author}" if author else "")
        for it in json.loads(get("https://www.googleapis.com/books/v1/volumes?" + urllib.parse.urlencode({"q": gq, "maxResults": "5"}), 15)).get("items", []):
            v = it.get("volumeInfo", {})
            links = v.get("imageLinks") or {}
            if links.get("thumbnail") and (isbns or norm(title) in norm(v.get("title"))):
                u = links["thumbnail"].replace("http://", "https://").replace("&edge=curl", "") + "&fife=w800"
                candidates.append((f"googlebooks:{it.get('id')}", u))
                break
    except Exception as e:
        log("google books lookup failed", e)
    # last resort: Open Library's work cover (user-contributed, occasionally wrong)
    for x in match:
        if x.get("cover_i"):
            candidates.append((f"openlibrary:{x['cover_i']}", f"https://covers.openlibrary.org/b/id/{x['cover_i']}-L.jpg"))
            break
    for src, u in candidates:
        try:
            img = get(u)
        except Exception:
            continue
        if len(img) < 5000 or not img[:3] in (b"\xff\xd8\xff", b"\x89PN"):  # placeholders / missing images
            continue
        name = "cover.jpg" if img[:3] == b"\xff\xd8\xff" else "cover.png"
        (d / name).write_bytes(img)
        book = jread(d / "book.json")
        book["cover"] = name
        book["cover_source"] = src
        jwrite(d / "book.json", book)
        log("cover for", bid, "from", src)
        return name
    log("no cover found for", bid)
    return None


# ------------------------------------------------------------------ status
def set_status(bid, **kw):
    p = LIB / bid / "status.json"
    st = jread(p, {}) or {}
    st.update(kw)
    st["updated"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    jwrite(p, st)


# ------------------------------------------------------------------ narration
_PIPES = {}


def pipe_for(voice):
    lang = voice[0]  # 'a' American, 'b' British
    if lang not in _PIPES:
        import torch
        from kokoro import KPipeline
        dev = "cuda" if torch.cuda.is_available() else "cpu"
        log("loading Kokoro on", dev, "lang", lang)
        _PIPES[lang] = KPipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M", device=dev)
    return _PIPES[lang]


def synth(text, voice, speed=1.0):
    import numpy as np
    pipe = pipe_for(voice)
    pieces = []
    for r in pipe(text, voice=voice, speed=speed, split_pattern=None):
        a = r.audio
        if a is None:
            continue
        pieces.append(a.detach().cpu().numpy() if hasattr(a, "detach") else np.asarray(a))
    if not pieces:
        return np.zeros(0, dtype="float32")
    out = np.concatenate(pieces).astype("float32")
    # trim edge silence so our own pauses control the rhythm
    thr = 0.006
    idx = np.where(np.abs(out) > thr)[0]
    if len(idx):
        out = out[max(0, idx[0] - int(0.03 * SR)): min(len(out), idx[-1] + int(0.06 * SR))]
    return out


def encode(wav, dest):
    import soundfile as sf
    dest = Path(dest)
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td) / "c.wav"
        sf.write(tmp, wav, SR, subtype="PCM_16")
        out_tmp = dest.with_suffix(".part.m4a")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(tmp), "-c:a", "aac", "-b:a", "64k", "-ac", "1",
                        "-movflags", "+faststart", str(out_tmp)], check=True)
        os.replace(out_tmp, dest)


def render(blocks, sents, voice, P):
    """Speak the h/p blocks in order with the pause profile P; sets each sentence's a/b times. Returns the wave."""
    import numpy as np
    pause = lambda sec: np.zeros(int(sec * SR), dtype="float32")  # noqa: E731
    parts = [pause(P["start"])]
    t = P["start"]
    for b in blocks:
        if b["t"] not in ("h", "p"):
            continue
        if b["t"] == "h" and t > P["start"] + 0.01:
            parts.append(pause(P["head_before"]))
            t += P["head_before"]
        for k, sid in enumerate(b["s"]):
            s = sents[sid]
            a = synth(s["sp"], voice) if s["sp"] else np.zeros(0, dtype="float32")
            s["a"] = round(t, 3)
            parts.append(a)
            t += len(a) / SR
            s["b"] = round(t, 3)
            if k == len(b["s"]) - 1:
                gap = P["head_after"] if b["t"] == "h" else P["para"]
            else:
                gap = P["clause"] if re.search(r"[;:]$", s["x"].strip()) else P["sent"]
            parts.append(pause(gap))
            t += gap
    parts.append(pause(P["end"]))
    return np.concatenate(parts)


def pauses_for(book):
    P = dict(PAUSES.get(book.get("style") or "nonfiction", PAUSES["nonfiction"]))
    P.update(book.get("pauses") or {})   # per-book overrides, e.g. {"sent": 0.6}
    return P


def narrate_chapter(bid, i, voice):
    d = LIB / bid
    ch = jread(d / "ch" / f"{i:03d}.json")
    wav = render(ch["blocks"], ch["sents"], voice, pauses_for(jread(d / "book.json")))
    (d / "audio").mkdir(exist_ok=True)
    # a new file name per render: a phone may be streaming the previous version of this chapter right now
    name = f"{i:03d}.m4a" if not ch.get("audio") else f"{i:03d}-{int(time.time()) % 10**7}.m4a"
    encode(wav, d / "audio" / name)
    ch["audio"] = f"audio/{name}"
    ch["dur"] = round(len(wav) / SR, 2)
    ch["voice"] = voice
    jwrite(d / "ch" / f"{i:03d}.json", ch)
    return ch["dur"]


def narrate_book(bid, force=False, only=None):
    d = LIB / bid
    book = jread(d / "book.json")
    voice = book.get("voice") or DEFAULT_VOICE
    todo = [c for c in book["chapters"] if c["kind"] == "audio" and (force or not c["ready"]) and (not only or c["i"] in only)]
    total = sum(1 for c in book["chapters"] if c["kind"] == "audio")
    done = sum(1 for c in book["chapters"] if c["kind"] == "audio" and c["ready"]) if not force else 0
    words_left = sum(c["words"] for c in todo)
    t0, words_done = time.time(), 0
    for c in todo:
        set_status(bid, state="narrating", done=done, total=total, chapter=c["title"],
                   eta_s=round((time.time() - t0) / words_done * words_left) if words_done else None)
        ts = time.time()
        dur = narrate_chapter(bid, c["i"], voice)
        el = time.time() - ts
        book = jread(d / "book.json")  # re-read: the server may have changed the voice meanwhile
        for bc in book["chapters"]:
            if bc["i"] == c["i"]:
                bc["dur"], bc["ready"] = dur, True
        jwrite(d / "book.json", book)
        done += 1
        words_done += c["words"]
        words_left -= c["words"]
        log(f"{bid} ch{c['i']:03d} {c['title'][:40]!r}: {dur/60:.1f} min audio in {el:.0f}s ({dur/max(el,0.01):.1f}x)")
    set_status(bid, state="done", done=done, total=total, chapter=None, eta_s=0,
               hours=round(sum(c["dur"] for c in jread(d / "book.json")["chapters"]) / 3600, 2))


def samples(bid):
    d = LIB / bid
    book = jread(d / "book.json")
    first = next(c for c in book["chapters"] if c["kind"] == "audio" and c["words"] > 200)
    ch = jread(d / "ch" / f"{first['i']:03d}.json")
    paras = [b for b in ch["blocks"] if b["t"] == "p" and sum(len(ch["sents"][i]["x"].split()) for i in b["s"]) >= 25] \
        or [b for b in ch["blocks"] if b["t"] == "p"]
    sids = [sid for b in paras[:3] for sid in b["s"]][:4]
    text_s = [ch["sents"][sid]["sp"] for sid in sids]
    (d / "samples").mkdir(exist_ok=True)
    import numpy as np
    for v in VOICES:
        wav = np.concatenate([np.concatenate([synth(s, v), np.zeros(int(0.25 * SR), dtype="float32")]) for s in text_s])
        encode(wav, d / "samples" / f"{v}.m4a")
        log("sample", v)
    jwrite(d / "samples" / "index.json", {"voices": VOICES, "text": " ".join(ch["sents"][sid]["x"] for sid in sids)})


# ------------------------------------------------------------------ worker
def _move(f, sub):
    try:
        (INBOX / sub).mkdir(exist_ok=True)
        shutil.move(str(f), INBOX / sub / f.name)
    except FileNotFoundError:
        pass  # another process imported it meanwhile


def import_inbox():
    """Import every book file in the inbox (fast, CPU only). Safe to run beside a narrating worker."""
    INBOX.mkdir(parents=True, exist_ok=True)
    did = False
    for f in sorted(INBOX.iterdir()):
        if f.is_file() and f.suffix.lower() in FORMATS:
            try:
                import_book(f)
                _move(f, "done")
            except FileNotFoundError:
                continue
            except Exception as e:
                log("import failed", f.name, e)
                traceback.print_exc()
                _move(f, "failed")
                # the library shows this for a few days, so a refused upload does not just vanish
                (INBOX / "failed" / (f.name + ".err.txt")).write_text(str(e)[:300], encoding="utf-8")
            did = True
    return did


def work():
    STATE.mkdir(parents=True, exist_ok=True)
    INBOX.mkdir(parents=True, exist_ok=True)
    lock = STATE / "worker.lock"
    try:
        fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.write(fd, str(os.getpid()).encode())
        os.close(fd)
    except FileExistsError:
        pid = lock.read_text().strip()
        alive = subprocess.run(["tasklist", "/FI", f"PID eq {pid}"], capture_output=True, text=True).stdout
        if pid and pid in alive:
            log("worker already running, pid", pid)
            return
        lock.write_text(str(os.getpid()))
    try:
        while True:
            did = import_inbox()
            # higher "priority" first (set at import to jump the queue), then oldest first
            order = lambda p: (-((jread(p / "book.json", {}) or {}).get("priority") or 0), (jread(p / "book.json", {}) or {}).get("added", ""))  # noqa: E731
            for d in sorted((x for x in LIB.iterdir() if x.is_dir()), key=order):
                book = jread(d / "book.json")
                if not book:
                    continue
                if any(c["kind"] == "audio" and not c["ready"] for c in book["chapters"]):
                    try:
                        if book.get("type") == "podcast":
                            transcribe_podcast(book["id"])
                        else:
                            narrate_book(book["id"])
                    except Exception as e:
                        log("narration failed", book["id"], e)
                        traceback.print_exc()
                        set_status(book["id"], state="error", error=str(e)[:300])
                        continue
                    did = True
                    break  # re-scan inbox between books
            if not did:
                # queue empty: narrate chart descriptions written since the last run
                for d in sorted((x for x in LIB.iterdir() if x.is_dir()), key=order):
                    try:
                        if (d / "figdesc").is_dir() and narrate_figdesc(d.name):
                            did = True
                    except Exception as e:
                        log("figure descriptions failed", d.name, e)
                if did:
                    continue
                clean_audio()  # drop audio superseded by re-narration (older than a day)
                break
    finally:
        try:
            lock.unlink()
        except FileNotFoundError:
            pass


def narrate_figdesc(bid, force=False):
    """Speak the chart descriptions in library/<id>/figdesc/<key>.json (written by Claude from the chart + its passage)
    with the book's voice -> audio/fig/<key>-<hash>.m4a, and collect them in figdesc.json for the player:
    {key: {fig, kind, topic, sents: [{x, sp, a, b}], look: [{s, label, box}], audio, dur, h, voice}}.
    Only new or changed descriptions are narrated. Returns how many were narrated."""
    d = LIB / bid
    book = jread(d / "book.json")
    src = d / "figdesc"
    if not book or not src.is_dir():
        return 0
    voice, P = book.get("voice") or DEFAULT_VOICE, pauses_for(book)
    out = jread(d / "figdesc.json", {}) or {}
    figs = {figures.fig_key(f): f for f in (jread(d / "figs.json", {}) or {}).get("figs", [])}
    n = 0
    for p in sorted(src.glob("*.json")):
        j = jread(p)
        if not j:
            continue
        lines = [s.strip() for s in (j.get("desc") or []) if isinstance(s, str) and s.strip()]
        if not lines:
            continue
        h = hashlib.sha1(("|".join(lines) + voice).encode("utf-8")).hexdigest()[:10]
        prev = out.get(p.stem)
        if prev and prev.get("h") == h and (d / prev["audio"]).exists() and not force:
            continue
        sents = [{"x": s, "sp": speakable(s)} for s in lines]
        wav = render([{"t": "p", "s": list(range(len(sents)))}], sents, voice, P)
        (d / "audio" / "fig").mkdir(parents=True, exist_ok=True)
        name = f"audio/fig/{p.stem}-{h}.m4a"
        encode(wav, d / name)
        out[p.stem] = {"fig": (figs.get(p.stem) or {}).get("id"), "kind": j.get("kind"), "topic": j.get("topic"),
                       "sents": sents, "look": j.get("look") or [], "audio": name, "dur": round(len(wav) / SR, 2), "h": h, "voice": voice}
        n += 1
        if n % 10 == 0:
            jwrite(d / "figdesc.json", out)
    if n:
        jwrite(d / "figdesc.json", out)
        log(f"figure descriptions {bid}: {n} narrated, {len(out)} in all")
    return n


def transcribe_podcast(bid):
    book = jread(LIB / bid / "book.json")
    todo = [c for c in book["chapters"] if c["kind"] == "audio" and not c["ready"]]
    for k, c in enumerate(todo):
        set_status(bid, state="transcribing", done=len(book["chapters"]) - len(todo) + k, total=len(book["chapters"]), chapter=c["title"], eta_s=None)
        podcast.transcribe_episode(LIB, bid, c["i"], log)
    set_status(bid, state="ready", done=len(book["chapters"]), total=len(book["chapters"]), chapter=None, eta_s=None)


def refresh_podcasts():
    """Check every subscribed feed for new episodes (the server calls this every 6 h)."""
    for d in sorted(LIB.iterdir()):
        b = jread(d / "book.json", {}) or {}
        if b.get("type") == "podcast":
            try:
                _, n = podcast.refresh(LIB, bid=b["id"])
                if n:
                    log("podcast", b["id"], f"{n} new episode(s)")
            except Exception as e:
                log("podcast refresh failed", b["id"], e)


def export_m4b(bid, out=None):
    """One .m4b audiobook with chapter marks and cover (for BookPlayer, Apple Books, Audiobookshelf...).
    Chapters are copied, not re-encoded (all are AAC 24 kHz mono). Written to library/<id>/export/."""
    d = LIB / bid
    book = jread(d / "book.json")
    chs = [c for c in book["chapters"] if c.get("kind") == "audio"]
    missing = [c["title"] for c in chs if not c.get("ready")]
    if missing:
        raise SystemExit(f"{len(missing)} chapters are not narrated yet (first: {missing[0]})")
    exp = d / "export"; exp.mkdir(exist_ok=True)
    safe = re.sub(r"[^\w .,'&()-]+", "", book["title"]).strip()[:80] or bid
    out = Path(out) if out else exp / f"{safe}.m4b"
    lst, meta = exp / "concat.txt", exp / "chapters.txt"
    files, t = [], 0.0
    md = [";FFMETADATA1", f"title={book['title']}", f"artist={book.get('author', '')}", f"album={book['title']}", "genre=Audiobook"]
    for c in chs:
        ch = jread(d / "ch" / f"{c['i']:03d}.json")
        f = d / ch["audio"]
        dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)],
                                   capture_output=True, text=True).stdout.strip() or ch.get("dur") or 0)
        files.append(f)
        title = ch["title"].replace("=", "-").replace(";", ",").replace("#", "").replace("\\", "").replace("\n", " ")
        md += ["[CHAPTER]", "TIMEBASE=1/1000", f"START={int(t * 1000)}", f"END={int((t + dur) * 1000)}", f"title={title}"]
        t += dur
    lst.write_text("".join(f"file '{f.as_posix()}'\n" for f in files), encoding="utf-8")
    meta.write_text("\n".join(md) + "\n", encoding="utf-8")
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst), "-i", str(meta)]
    cover = d / book["cover"] if book.get("cover") else None
    if cover and cover.exists():
        cmd += ["-i", str(cover), "-map", "0:a", "-map", "2:v", "-c:v", "mjpeg" if cover.suffix.lower() == ".png" else "copy",
                "-disposition:v", "attached_pic"]
    else:
        cmd += ["-map", "0:a"]
    cmd += ["-map_metadata", "1", "-map_chapters", "1", "-c:a", "copy", "-movflags", "+faststart", "-f", "mp4", str(out)]
    subprocess.run(cmd, check=True)
    lst.unlink(); meta.unlink()
    log("m4b", bid, f"{t / 3600:.1f} h", out)
    return out


def clean_audio(bid=None, min_age_h=24):
    """Delete chapter audio no chapter points at any more (left by re-narration). Files younger than min_age_h are
    kept: a phone may still be streaming the old version of the chapter it is in."""
    freed = 0
    for d in ([LIB / bid] if bid else sorted(p for p in LIB.iterdir() if p.is_dir())):
        used = set()
        for f in (d / "ch").glob("*.json"):
            a = jread(f).get("audio")
            if a:
                used.add(Path(a).name)
        for f in (d / "audio").glob("*.m4a"):
            if f.name not in used and time.time() - f.stat().st_mtime > min_age_h * 3600:
                freed += f.stat().st_size
                f.unlink()
    print(f"freed {freed / 1e6:.0f} MB")
    return freed


def chapter_texts(bid, out):
    """Write each narrated chapter as plain text (one paragraph per line) for writing notes/NNN.json."""
    out = Path(out); out.mkdir(parents=True, exist_ok=True)
    book = jread(LIB / bid / "book.json")
    for c in book["chapters"]:
        if c.get("kind") != "audio":
            continue
        ch = jread(LIB / bid / "ch" / f"{c['i']:03d}.json")
        lines = []
        for b in ch["blocks"]:
            if b["t"] in ("h", "p"):
                t = " ".join(ch["sents"][k]["x"] for k in b["s"])
                lines.append(("## " + t) if b["t"] == "h" else t)
        (out / f"{c['i']:03d}.txt").write_text(f"# {ch['title']}\n\n" + "\n\n".join(lines), encoding="utf-8")
    print(out)


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("import"); a.add_argument("file"); a.add_argument("--voice"); a.add_argument("--allow-duplicate", action="store_true")
    a.add_argument("--repair", dest="repair_mode", action="store_const", const=True, help="force the PDF/scan repair (auto when the EPUB looks broken)")
    a.add_argument("--no-repair", dest="repair_mode", action="store_const", const=False)
    a.add_argument("--title"); a.add_argument("--author"); a.add_argument("--priority", type=int)
    a.add_argument("--captions", choices=["before", "after"], default="before", help="repair: is a caption above (before) or below (after) its picture in the source")
    n = sub.add_parser("narrate"); n.add_argument("id"); n.add_argument("--force", action="store_true"); n.add_argument("--chapters")
    s = sub.add_parser("samples"); s.add_argument("id")
    sub.add_parser("work")
    sub.add_parser("import-inbox")
    cv = sub.add_parser("cover"); cv.add_argument("id")
    cl = sub.add_parser("clip", help="render a few paragraphs to try voices/pauses")
    cl.add_argument("id"); cl.add_argument("ch", type=int); cl.add_argument("block", type=int); cl.add_argument("n", type=int)
    cl.add_argument("out"); cl.add_argument("--voice"); cl.add_argument("--sent", type=float); cl.add_argument("--para", type=float)
    pa = sub.add_parser("podcast-add", help="subscribe to an RSS feed"); pa.add_argument("url"); pa.add_argument("--keep", type=int, default=3)
    sub.add_parser("podcasts", help="check all feeds for new episodes")
    cn = sub.add_parser("clean", help="delete superseded chapter audio"); cn.add_argument("id", nargs="?"); cn.add_argument("--hours", type=float, default=24)
    mb = sub.add_parser("m4b", help="export one .m4b with chapters"); mb.add_argument("id"); mb.add_argument("out", nargs="?")
    tx = sub.add_parser("texts", help="dump chapter text for writing notes/NNN.json"); tx.add_argument("id"); tx.add_argument("out")
    fp = sub.add_parser("figpack", help="write one context packet per figure, for writing spoken descriptions"); fp.add_argument("id"); fp.add_argument("out"); fp.add_argument("--all", action="store_true", help="also figures that already have a description")
    fd = sub.add_parser("figdesc", help="narrate the chart descriptions in library/<id>/figdesc"); fd.add_argument("id"); fd.add_argument("--force", action="store_true")
    fg = sub.add_parser("figures", help="link figures to the sentences that discuss them (figs.json)")
    fg.add_argument("id", nargs="?"); fg.add_argument("--all", action="store_true"); fg.add_argument("--report", action="store_true")
    args = ap.parse_args()
    if args.cmd == "podcast-add":
        print(*podcast.refresh(LIB, url=args.url, keep=args.keep))
        return
    if args.cmd == "podcasts":
        refresh_podcasts()
        return
    if args.cmd == "clean":
        clean_audio(args.id, args.hours)
        return
    if args.cmd == "m4b":
        print(export_m4b(args.id, args.out))
        return
    if args.cmd == "figpack":
        idx = figures.packets(LIB / args.id, args.out, only_missing=not args.all)
        print(f"{len(idx)} packets -> {args.out}")
        return
    if args.cmd == "figdesc":
        print(narrate_figdesc(args.id, args.force), "narrated")
        return
    if args.cmd == "figures":
        ids = [p.name for p in sorted(LIB.iterdir()) if (p / "book.json").exists()] if args.all else [args.id]
        for bid in ids:
            if jread(LIB / bid / "book.json").get("type") == "podcast":
                continue
            out = figures.link_figures(LIB / bid)
            print(bid); figures.report(out) if args.report else None
        return
    if args.cmd == "texts":
        chapter_texts(args.id, args.out)
        return
    if args.cmd == "clip":
        book = jread(LIB / args.id / "book.json")
        ch = jread(LIB / args.id / "ch" / f"{args.ch:03d}.json")
        P = pauses_for(book)
        if args.sent is not None:
            P["sent"] = args.sent
        if args.para is not None:
            P["para"] = args.para
        blocks = [b for b in ch["blocks"][args.block:] if b["t"] in ("h", "p")][:args.n]
        encode(render(blocks, ch["sents"], args.voice or ch.get("voice") or book["voice"], P), args.out)
        print(args.out)
        return
    if args.cmd == "cover":
        print(fetch_cover(args.id))
        return
    if args.cmd == "import-inbox":
        import_inbox()
        return
    if args.cmd == "import":
        print(import_book(args.file, args.voice, args.allow_duplicate, args.repair_mode, args.title, args.author, args.priority, args.captions))
    elif args.cmd == "narrate":
        only = {int(x) for x in args.chapters.split(",")} if args.chapters else None
        narrate_book(args.id, args.force, only)
    elif args.cmd == "samples":
        samples(args.id)
    elif args.cmd == "work":
        work()


if __name__ == "__main__":
    main()
