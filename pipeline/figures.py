"""Link each figure (image or labelled table) in a book to the sentences that discuss it.

Writes library/<id>/figs.json (book level, separate from ch/NNN.json so the narration worker never races with it):
  {"v": 1, "made", "figs": [{id, ch, block, n, src, w, h, sq, kind, label, num, cap, capBlocks, capSpoken,
                             mentions, from, to, how, deco}],
   "backrefs": [{ch, sid, fig}]}
Sentence ids, not seconds: re-narration and voice changes never invalidate it. `n` = the chapter's sentence count
when this ran; the player ignores a chapter whose count differs (re-imported without a rebuild).

Rules (measured on a shelf of chart-heavy books):
- label: a caption next to the image (cap block, or an h/p block such as "FIGURE 4.1 Goldman Sachs 9/18/08"),
  looked for at b-1, b-2, then b+1, b+2; a "Source:" caption joins it.
- mentions: sentences that name the label's number ("Figure 4.1", "Figures 4.1 and 4.2", "Exhibit 3").
- from: the earliest mention within 60 sentences before the image; else the paragraph just before it when that
  paragraph introduces it (ends with ":" or says below / following / this chart ...); else one sentence before.
- to: the later of the last mention within 60 after, and 10 sentences after the image (fewer if a heading or
  another image comes first).
- deco (never docked): smaller than 120x60 px, the same file used 3+ times in the book, or a text-only chapter.
Stdlib only (plus ffmpeg on PATH for the square lock-screen artwork).
"""
import json
import re
import struct
import subprocess
from collections import Counter
from datetime import datetime
from pathlib import Path

WIN = 60
LABEL_RE = re.compile(r"^\s*(fig(?:ure)?\.?|exhibit|chart|table|illustration|plate)\s*(\d+(?:[.\-–]\d+)*[a-z]?)\b[:.]?\s*(.*)$", re.I | re.S)
NUM = r"\d+(?:[.\-–]\d+)*[a-z]?"
MENTION_RE = re.compile(r"\b(fig(?:ure)?s?\.?|exhibits?|charts?|tables?|illustrations?)\s+(" + NUM + r"(?:\s*(?:,|and|&|or|to|through|–|-)\s*" + NUM + r")*)", re.I)
INTRO_RE = re.compile(r":\s*$|\b(below|following|this chart|the chart|this graph|the graph|exhibit|screen ?shot|as shown|illustrat)", re.I)
SOURCE_RE = re.compile(r"^\s*(sources?|data|courtesy of)\s*:", re.I)
BACK_RE = re.compile(r"about the authors?|also by|follow|connect|social|copyright|newsletter|acknowledg|dedication|epigraph", re.I)


def _norm_num(s):
    return re.sub(r"[\-–]", ".", s.strip().lower())


def _nums(listtext):
    """'4.1 and 4.2' -> {'4.1', '4.2'}; '4.1–4.3' / '4.1 to 4.3' -> 4.1..4.3; '3' -> {'3'}."""
    toks = re.findall(NUM + r"|\bto\b|\bthrough\b|–", listtext)
    out, prev, rng = set(), None, False
    for t in toks:
        if t in ("to", "through") or (t == "–" and prev):
            rng = True
            continue
        n = _norm_num(t)
        if rng and prev:
            a, b = prev.split("."), n.split(".")
            try:
                if len(a) == len(b) and a[:-1] == b[:-1] and int(b[-1]) - int(a[-1]) < 30:
                    for k in range(int(a[-1]), int(b[-1]) + 1):
                        out.add(".".join(a[:-1] + [str(k)]))
            except ValueError:
                pass
        out.add(n)
        prev, rng = n, False
    return out


def img_size(path):
    """(w, h) from the PNG / GIF / JPEG header, or (0, 0)."""
    try:
        with open(path, "rb") as f:
            head = f.read(32)
            if head[:8] == b"\x89PNG\r\n\x1a\n":
                return struct.unpack(">II", head[16:24])
            if head[:6] in (b"GIF87a", b"GIF89a"):
                return struct.unpack("<HH", head[6:10])
            if head[:2] == b"\xff\xd8":
                f.seek(2)
                while True:
                    m = f.read(2)
                    if len(m) < 2 or m[0] != 0xFF:
                        return (0, 0)
                    while m[1] == 0xFF:
                        m = m[:1] + f.read(1)
                    ln = struct.unpack(">H", f.read(2))[0]
                    if 0xC0 <= m[1] <= 0xCF and m[1] not in (0xC4, 0xC8, 0xCC):
                        h, w = struct.unpack(">xHH", f.read(5))
                        return (w, h)
                    f.seek(ln - 2, 1)
    except (OSError, struct.error):
        pass
    return (0, 0)


def _btext(ch, b):
    if b["t"] in ("h", "p"):
        return " ".join(ch["sents"][k]["x"] for k in b["s"])
    return b.get("text", "")


def square_art(bdir, src):
    """512x512 letterboxed JPEG for the lock screen (img/sq/<name>.jpg); returns the relative path or None."""
    out = Path(bdir) / "img" / "sq" / (Path(src).stem + ".jpg")
    if out.exists():
        return out.relative_to(bdir).as_posix()
    out.parent.mkdir(parents=True, exist_ok=True)
    r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(Path(bdir) / src), "-frames:v", "1", "-vf",
                        "scale=496:496:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:white",
                        "-q:v", "4", str(out)], capture_output=True)
    return out.relative_to(bdir).as_posix() if r.returncode == 0 and out.exists() else None


def link_figures(bdir, art=True):
    bdir = Path(bdir)
    book = json.loads((bdir / "book.json").read_text(encoding="utf-8"))
    chapters = []
    for c in book["chapters"]:
        p = bdir / "ch" / f"{c['i']:03d}.json"
        if p.exists():
            chapters.append((c, json.loads(p.read_text(encoding="utf-8"))))
    uses = Counter(b["src"] for _, ch in chapters for b in ch["blocks"] if b["t"] == "img")
    figs, backrefs = [], []
    for c, ch in chapters:
        blocks, sents = ch["blocks"], ch["sents"]
        nS = len(sents)
        last_sid, pos_of = -1, {}
        for bi, b in enumerate(blocks):  # pos = last sentence before the block, + 0.5
            pos_of[bi] = last_sid + 0.5
            if b.get("s"):
                last_sid = b["s"][-1]
        used_caps = set()
        chfigs = []
        for bi, b in enumerate(blocks):
            if b["t"] not in ("img", "table"):
                continue
            # caption / label
            label = num = cap = None
            capb, spoken = [], False
            order = [bi - 1, bi - 2, bi + 1, bi + 2]
            for j in order:
                if j < 0 or j >= len(blocks) or j in used_caps:
                    continue
                if abs(j - bi) == 2 and blocks[(j + bi) // 2]["t"] in ("img", "table"):
                    continue  # another figure in between
                bj = blocks[j]
                if bj["t"] not in ("cap", "h", "p"):
                    continue
                t = _btext(ch, bj)
                m = LABEL_RE.match(t)
                if m and len(t.split()) <= 60:
                    label = (m.group(1).rstrip(".").capitalize() + " " + m.group(2)).replace("Fig ", "Figure ")
                    num, cap = _norm_num(m.group(2)), m.group(3).strip()
                    capb, spoken = [j], bj["t"] in ("h", "p")
                    break
            if capb:
                used_caps.update(capb)
                for j in (capb[0] + 1, bi + 1, bi - 1):  # a "Source:" line joins the caption
                    if 0 <= j < len(blocks) and j not in capb and blocks[j]["t"] in ("cap", "p") and SOURCE_RE.match(_btext(ch, blocks[j])):
                        capb.append(j); used_caps.add(j)
                        break
            elif b["t"] == "img" and b.get("alt") and LABEL_RE.match(b["alt"]):  # PDF import puts the caption in alt too
                m = LABEL_RE.match(b["alt"])
                label = (m.group(1).rstrip(".").capitalize() + " " + m.group(2)).replace("Fig ", "Figure ")
                num, cap = _norm_num(m.group(2)), m.group(3).strip(" ·")
            if b["t"] == "table" and not label:
                continue  # unlabelled tables stay inline only
            w = h = 0
            if b["t"] == "img":
                w, h = img_size(bdir / b["src"])
            deco = b["t"] == "img" and ((0 < w < 120) or (0 < h < 60) or uses[b["src"]] >= 3) or c.get("kind") != "audio"
            # back matter (author photo, publisher's social icons) and short pages: nothing to discuss
            if not label and (nS < 20 or BACK_RE.search(c.get("title", ""))):
                deco = True
            pos = pos_of[bi]
            after = 0  # narrated sentences after the figure before the next heading / figure
            for j2 in range(bi + 1, len(blocks)):
                b2 = blocks[j2]
                if j2 in capb:
                    continue
                if b2["t"] in ("img", "h", "table"):
                    break
                if b2.get("s"):
                    after += len(b2["s"])
            cap_sids = {k for j in capb for k in blocks[j].get("s", [])}
            mentions, far = [], []
            if num:
                for sid, s in enumerate(sents):
                    if sid in cap_sids:
                        continue
                    for m in MENTION_RE.finditer(s["x"]):
                        if num in _nums(m.group(2)):
                            (mentions if abs(sid - pos) <= WIN else far).append(sid)
                            break
            before = [s for s in mentions if s < pos]
            if before:
                frm, how = min(before), "label"
            else:
                how = "label" if mentions else "near"
                prevp = next((blocks[j] for j in range(bi - 1, -1, -1) if blocks[j]["t"] == "p" and j not in capb), None)
                frm = int(pos - 0.5)
                if prevp and INTRO_RE.search(_btext(ch, prevp)) and pos - prevp["s"][0] < 12:
                    frm = prevp["s"][0]
                else:
                    frm = max(0, int(pos - 0.5) - 1)
            if cap_sids:
                frm = min(frm, min(cap_sids))
            to = int(pos - 0.5) if after == 0 else int(pos + 0.5) + min(after, 10) - 1
            later = [s for s in mentions if s > pos]
            if later:
                to = max(to, max(later))
            frm, to = max(0, min(frm, nS - 1)), max(0, min(max(to, frm), nS - 1))
            f = {"id": f"{c['i']}.{bi}", "ch": c["i"], "block": bi, "n": nS, "kind": b["t"],
                 "label": label, "num": num, "cap": cap or "", "capBlocks": capb, "capSpoken": spoken,
                 "mentions": mentions, "from": frm, "to": to, "how": how, "deco": bool(deco)}
            if b["t"] == "img":
                f.update(src=b["src"], w=w, h=h)
                if art and not deco and nS:
                    f["sq"] = square_art(bdir, b["src"])
            chfigs.append(f)
            for sid in far:
                backrefs.append({"ch": c["i"], "sid": sid, "fig": f["id"]})
        figs += chfigs
        # mentions of a label that has its figure in another chapter ("as in Figure 2.3")
    bylabel = {}
    for f in figs:
        if f["num"] and not f["deco"]:
            bylabel.setdefault(f["num"], []).append(f)
    for c, ch in chapters:
        for sid, s in enumerate(ch["sents"]):
            for m in MENTION_RE.finditer(s["x"]):
                for n in _nums(m.group(2)):
                    for f in bylabel.get(n, []):
                        if f["ch"] != c["i"] and len(bylabel[n]) == 1:  # unique label in the book ("Figure 1" may repeat per chapter)
                            backrefs.append({"ch": c["i"], "sid": sid, "fig": f["id"]})
    seen = set()
    backrefs = [r for r in backrefs if not ((r["ch"], r["sid"], r["fig"]) in seen or seen.add((r["ch"], r["sid"], r["fig"])))]
    out = {"v": 1, "made": datetime.now().isoformat(timespec="seconds"), "figs": figs, "backrefs": backrefs}
    (bdir / "figs.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


def report(out):
    figs = out["figs"]
    real = [f for f in figs if not f["deco"]]
    print(f"{len(figs)} figures ({len(figs) - len(real)} decorative), {sum(1 for f in real if f['label'])} labelled, "
          f"{sum(1 for f in real if f['mentions'])} mentioned in the text, {len(out['backrefs'])} back-references")
    by = Counter(f["ch"] for f in real)
    for chn in sorted(by):
        row = [f for f in real if f["ch"] == chn]
        print(f"  ch {chn:3d}: " + "; ".join(f"{f['label'] or '(no label)'} {f['from']}-{f['to']} m{len(f['mentions'])}" for f in row))


# ---------------------------------------------------------------------------------------------- spoken descriptions
# A chart is described for the ear, by Claude, from the picture AND the passage it illustrates, so the description
# follows the topic: for a trend lesson it says where the higher highs and higher lows are; for a range, the price
# band; for a base, its depth, length and pivot. Each sentence can point at an area of the chart ("look") so the
# viewer zooms there while that sentence is spoken.
#   1. packets(): one text file per figure with everything the writer needs (image path, caption, chapter, headings,
#      the discussion with the figure's position marked) -> <out>/<key>.txt and <out>/index.json
#   2. the writer (a Claude agent) looks at the image and writes library/<id>/figdesc/<key>.json:
#      {"kind", "topic", "desc": [sentences], "look": [{"s", "label", "box": [x0, y0, x1, y1] fractions]}, "by", "made"}
#   3. lectern.py figdesc <id>: narrates each description (book voice) -> audio/fig/<key>.m4a + figdesc.json
def fig_key(f):
    return re.sub(r"[^A-Za-z0-9_-]", "_", Path(f.get("src") or f"table-{f['id']}").stem)


def packets(bdir, out, only_missing=True, extra=None):
    """extra: {figure key: text} added to that packet (for example a web chart's caption and data table)."""
    bdir, out = Path(bdir), Path(out)
    out.mkdir(parents=True, exist_ok=True)
    book = json.loads((bdir / "book.json").read_text(encoding="utf-8"))
    figs = json.loads((bdir / "figs.json").read_text(encoding="utf-8"))["figs"]
    notes = bdir / "notes"
    index = []
    chs = {}
    for f in figs:
        if f["deco"] or f["kind"] != "img":
            continue
        key = fig_key(f)
        if only_missing and (bdir / "figdesc" / f"{key}.json").exists():
            continue
        if f["ch"] not in chs:
            chs[f["ch"]] = json.loads((bdir / "ch" / f"{f['ch']:03d}.json").read_text(encoding="utf-8"))
        ch = chs[f["ch"]]
        blocks, sents = ch["blocks"], ch["sents"]
        # headings above the figure, nearest last
        heads = [" ".join(sents[k]["x"] for k in b["s"]) for b in blocks[:f["block"]] if b["t"] == "h"][-3:]
        caps = [b.get("text", "") for j, b in enumerate(blocks) if b["t"] == "cap" and abs(j - f["block"]) <= 2]
        lo, hi = max(0, f["from"] - 25), min(len(sents), f["to"] + 10)
        lines, last_sid = [], -1
        for j, b in enumerate(blocks):
            if j == f["block"]:
                lines.append("\n>>>>>> THE FIGURE APPEARS HERE IN THE BOOK <<<<<<\n")
            if b.get("s"):
                ids = [k for k in b["s"] if lo <= k < hi]
                if ids:
                    txt = " ".join(("[[" if k == f["from"] else "") + sents[k]["x"] + ("]]" if k == f["to"] else "") for k in ids)
                    lines.append(("## " if b["t"] == "h" else "") + txt)
                last_sid = b["s"][-1]
            elif b["t"] == "cap" and lo <= last_sid + 1 < hi:
                lines.append("(caption) " + b.get("text", ""))
        note = notes / f"{f['ch']:03d}.json"
        summary = json.loads(note.read_text(encoding="utf-8")).get("summary", "") if note.exists() else ""
        img = (bdir / f["src"]).resolve()
        txt = (f"BOOK: {book['title']} — {book.get('author', '')}\nCHAPTER: {ch['title']}\n"
               + (f"CHAPTER SUMMARY: {summary}\n" if summary else "")
               + f"SECTION HEADINGS ABOVE THE FIGURE: {' / '.join(heads) or '-'}\n"
               + f"FIGURE LABEL: {f.get('label') or '-'}\nCAPTION: {' | '.join(c for c in caps if c) or f.get('cap') or '-'}\n"
               + f"IMAGE FILE: {img}\nIMAGE SIZE: {f.get('w')} x {f.get('h')} px\n"
               + f"OUTPUT FILE: {(bdir / 'figdesc' / (key + '.json')).resolve()}\n\n"
               + (f"{extra[key]}\n\n" if extra and extra.get(key) else "")
               + "PASSAGE (the part that discusses the figure is between [[ and ]]):\n" + "\n\n".join(lines))
        (out / f"{key}.txt").write_text(txt, encoding="utf-8")
        index.append({"key": key, "fig": f["id"], "ch": f["ch"], "label": f.get("label"), "image": str(img), "packet": str((out / f"{key}.txt").resolve())})
    (out / "index.json").write_text(json.dumps(index, indent=1, ensure_ascii=False), encoding="utf-8")
    return index
