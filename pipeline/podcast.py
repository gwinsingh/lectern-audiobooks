"""Podcasts: an RSS feed becomes a "book" whose chapters are episodes, with a faster-whisper transcript as read-along.

  library/<pod-id>/book.json   {type:"podcast", feed, title, author, cover, keep, chapters:[{i,title,kind:"audio",
                                 dur, ready, guid, date, url, desc}]}
  library/<pod-id>/ch/NNN.json same shape as a narrated chapter: blocks of paragraphs, sents [{x, sp, a, b}], audio
  library/<pod-id>/audio/NNN.<ext>  the episode as published (not re-encoded)

Transcription runs on the CPU (int8), so it never fights Kokoro for the 4 GB GPU. small.en: about 4-6x real time.
"""
import email.utils
import os
import sys
import hashlib
import json
import re
import subprocess
import time
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

UA = {"User-Agent": "Lectern/1.0 (private podcast player)"}
NS = {"itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd", "content": "http://purl.org/rss/1.0/modules/content/"}
WHISPER = "small.en"


def _get(url, timeout=60):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout)


def _txt(el, path):
    x = el.find(path, NS)
    return (x.text or "").strip() if x is not None and x.text else ""


def _clean_html(s):
    s = re.sub(r"<br\s*/?>|</p>", "\n", s or "", flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    return re.sub(r"\n{3,}", "\n\n", re.sub(r"[ \t]+", " ", s)).strip()[:4000]


def parse_feed(url):
    root = ET.fromstring(_get(url).read())
    ch = root.find("channel")
    img = ch.find("itunes:image", NS)
    image = img.get("href") if img is not None else _txt(ch, "image/url")
    eps = []
    for it in ch.findall("item"):
        enc = it.find("enclosure")
        if enc is None or not enc.get("url"):
            continue
        date = _txt(it, "pubDate")
        try:
            ts = email.utils.parsedate_to_datetime(date).timestamp()
        except Exception:
            ts = 0
        eps.append({"title": _txt(it, "title") or "Episode", "guid": _txt(it, "guid") or enc.get("url"), "url": enc.get("url"),
                    "ts": ts, "date": time.strftime("%Y-%m-%d", time.localtime(ts)) if ts else "",
                    "desc": _clean_html(_txt(it, "content:encoded") or _txt(it, "description"))})
    eps.sort(key=lambda e: e["ts"])
    return {"title": _txt(ch, "title") or url, "author": _txt(ch, "itunes:author") or _txt(ch, "managingEditor"),
            "image": image, "episodes": eps}


def pod_id(url, title):
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40] or "podcast"
    return f"pod-{slug}-{hashlib.sha1(url.encode()).hexdigest()[:5]}"


def refresh(lib, url=None, bid=None, keep=3):
    """Add a feed (url) or refresh one (bid). New episodes: the newest `keep` on first add, every new one after."""
    lib = Path(lib)
    if bid:
        book = json.loads((lib / bid / "book.json").read_text(encoding="utf-8"))
        url = book["feed"]
    feed = parse_feed(url)
    bid = bid or pod_id(url, feed["title"])
    d = lib / bid
    (d / "ch").mkdir(parents=True, exist_ok=True)
    (d / "audio").mkdir(exist_ok=True)
    bf = d / "book.json"
    if bf.exists():
        book = json.loads(bf.read_text(encoding="utf-8"))
        new = [e for e in feed["episodes"] if e["guid"] not in {c["guid"] for c in book["chapters"]}]
        new = [e for e in new if e["ts"] >= max((c.get("ts") or 0) for c in book["chapters"] or [{"ts": 0}])]
    else:
        book = {"id": bid, "type": "podcast", "feed": url, "title": feed["title"], "author": feed["author"] or "Podcast",
                "voice": "", "added": time.strftime("%Y-%m-%dT%H:%M:%S"), "keep": keep, "chapters": [], "cover": None}
        new = feed["episodes"][-keep:]
        if feed["image"]:
            try:
                data = _get(feed["image"]).read()
                ext = ".png" if data[:4] == b"\x89PNG" else ".jpg"
                (d / ("cover" + ext)).write_bytes(data)
                book["cover"] = "cover" + ext
            except Exception:
                pass
    nxt = max((c["i"] for c in book["chapters"]), default=-1) + 1
    for k, e in enumerate(new):
        book["chapters"].append({"i": nxt + k, "title": e["title"], "kind": "audio", "words": 0, "dur": 0, "ready": False,
                                 "guid": e["guid"], "url": e["url"], "ts": e["ts"], "date": e["date"], "desc": e["desc"]})
    book["checked"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    bf.write_text(json.dumps(book, ensure_ascii=False, indent=1), encoding="utf-8")
    return bid, len(new)


def _paragraphs(segs):
    """Whisper segments -> paragraphs: break on a pause over 1.2 s, or after ~6 segments at a sentence end."""
    paras, cur = [], []
    for k, s in enumerate(segs):
        if cur and (s["start"] - segs[k - 1]["end"] > 1.2 or (len(cur) >= 6 and re.search(r"[.?!]$", segs[k - 1]["text"]))):
            paras.append(cur)
            cur = []
        cur.append(k)
    if cur:
        paras.append(cur)
    return paras


_model = None


def transcribe_episode(lib, bid, i, log=print):
    global _model
    d = Path(lib) / bid
    book = json.loads((d / "book.json").read_text(encoding="utf-8"))
    c = next(x for x in book["chapters"] if x["i"] == i)
    have = [p for p in (d / "audio").glob(f"{i:03d}.*") if p.suffix != ".part"]
    if have:
        audio = have[0]
    else:
        t0 = time.time()
        part = d / "audio" / f"{i:03d}.part"
        with _get(c["url"], timeout=300) as r, open(part, "wb") as f:
            while True:
                b = r.read(1 << 20)
                if not b:
                    break
                f.write(b)
        # enclosure URLs are often tracking redirects without an extension: name the file by its bytes
        head = part.read_bytes()[:12]
        ext = "m4a" if head[4:8] == b"ftyp" else "ogg" if head[:4] == b"OggS" else "wav" if head[:4] == b"RIFF" else "mp3"
        audio = part.with_suffix("." + ext)
        part.replace(audio)
        log("downloaded", bid, i, f"{audio.stat().st_size / 1e6:.0f} MB in {time.time() - t0:.0f}s")
    # decode to 16 kHz mono ourselves (PyAV in faster-whisper is unreliable on this machine)
    import numpy as np
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", str(audio), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
                         capture_output=True, check=True).stdout
    x = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768.0
    dur = len(x) / 16000
    from faster_whisper import WhisperModel
    # GPU when it works (the worker is serial, so Kokoro is idle while this runs); CUDA DLLs come from torch's folder
    tl = Path(sys.prefix) / "Lib" / "site-packages" / "torch" / "lib"
    if tl.exists() and hasattr(os, "add_dll_directory"):
        os.add_dll_directory(str(tl))
        os.environ["PATH"] = str(tl) + os.pathsep + os.environ.get("PATH", "")
    t0 = time.time()
    kw = dict(beam_size=5, vad_filter=True, condition_on_previous_text=False, word_timestamps=True,
              initial_prompt=f"{book['title']}. {c['title']}.")
    raw = None
    if _model is None:
        try:
            _model = WhisperModel(WHISPER, device="cuda", compute_type="int8_float16")
            raw = list(_model.transcribe(x, **kw)[0])
        except Exception as e:
            log("whisper on GPU failed, using CPU:", str(e)[:120])
            _model = WhisperModel(WHISPER, device="cpu", compute_type="int8", cpu_threads=4)
    if raw is None:
        raw = list(_model.transcribe(x, **kw)[0])
    # whisper segments can run 30 s; re-cut them into sentences from the word timings, for a tight read-along
    segs, cur = [], []
    for sg in raw:
        for w in (sg.words or []):
            cur.append(w)
            if re.search(r"[.?!][\"')\]]?$", w.word.strip()) and len(cur) >= 3 or len(cur) >= 60:
                segs.append({"start": round(cur[0].start, 2), "end": round(cur[-1].end, 2), "text": "".join(x.word for x in cur).strip()})
                cur = []
    if cur:
        segs.append({"start": round(cur[0].start, 2), "end": round(cur[-1].end, 2), "text": "".join(x.word for x in cur).strip()})
    segs = [s for s in segs if s["text"]]
    sents = [{"x": s["text"], "sp": s["text"], "a": s["start"], "b": s["end"]} for s in segs]
    blocks = []
    if c.get("desc"):  # show notes, shown above the transcript (not spoken)
        blocks.append({"t": "cap", "text": c["desc"][:1500]})
    blocks += [{"t": "p", "s": p} for p in _paragraphs(segs)]
    ch = {"i": i, "title": c["title"], "kind": "audio", "blocks": blocks, "sents": sents,
          "audio": f"audio/{audio.name}", "dur": round(dur, 2), "voice": "", "transcript": WHISPER}
    (d / "ch" / f"{i:03d}.json").write_text(json.dumps(ch, ensure_ascii=False), encoding="utf-8")
    book = json.loads((d / "book.json").read_text(encoding="utf-8"))
    for bc in book["chapters"]:
        if bc["i"] == i:
            bc["dur"], bc["ready"], bc["words"] = round(dur, 2), True, sum(len(s["text"].split()) for s in segs)
    (d / "book.json").write_text(json.dumps(book, ensure_ascii=False, indent=1), encoding="utf-8")
    log(f"{bid} ep{i:03d} '{c['title'][:40]}': {dur / 60:.1f} min transcribed in {time.time() - t0:.0f}s ({dur / max(1, time.time() - t0):.1f}x)")
    return dur
