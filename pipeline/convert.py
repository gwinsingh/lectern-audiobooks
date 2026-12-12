"""Turn non-EPUB books into a clean EPUB, so every format goes through the same importer (epub.py).

- PDF  -> PyMuPDF (in the Lectern venv): chapters from the PDF outline (or from large headings), running headers /
          footers and page numbers removed, hyphenated line breaks joined, paragraphs rebuilt across pages,
          page 1 rendered as the cover. Scanned PDFs (no text layer) are refused: they need OCR first.
- MOBI / AZW / AZW3 -> Calibre's `ebook-convert` (DRM-free files only).
"""
import html
import os
import re
import shutil
import subprocess
import uuid
import zipfile
from collections import Counter
from pathlib import Path

CONVERTIBLE = {".pdf", ".mobi", ".azw", ".azw3"}

END_PUNCT = re.compile(r"[.!?:;\"”’)\]]\s*$")


# ---------------------------------------------------------------------------------------------- EPUB writer
def write_epub(out, title, author, chapters, cover_png=None):
    """chapters: [(title, [("h"|"p"|"cap", text) | ("img", (bytes, ext, caption)), ...])]. Writes a minimal EPUB 3."""
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    e = lambda s: html.escape(s, quote=True)  # noqa: E731
    with zipfile.ZipFile(out, "w") as z:
        z.writestr(zipfile.ZipInfo("mimetype"), "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                   '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        items, spine, nav = [], [], []
        if cover_png:
            z.writestr("OEBPS/cover.png", cover_png)
            items.append('<item id="cover-img" href="cover.png" media-type="image/png" properties="cover-image"/>')
        nimg = 0
        for k, (ct, blocks) in enumerate(chapters):
            body = [f"<h1>{e(ct)}</h1>"]
            for t, x in blocks:
                if t == "img":  # x = (bytes, ext, caption or "")
                    data, ext, cap = x
                    nimg += 1
                    name = f"img/f{nimg:04d}.{ext}"
                    z.writestr("OEBPS/" + name, data)
                    items.append(f'<item id="f{nimg:04d}" href="{name}" media-type="image/{"jpeg" if ext == "jpg" else ext}"/>')
                    body.append(f'<figure><img src="{name}" alt="{e(cap or "Figure")}"/>' + (f"<figcaption>{e(cap)}</figcaption>" if cap else "") + "</figure>")
                elif t == "cap":
                    body.append(f'<p class="caption">{e(x)}</p>')
                else:
                    body.append(f"<h2>{e(x)}</h2>" if t == "h" else f"<p>{e(x)}</p>")
            z.writestr(f"OEBPS/c{k:03d}.xhtml", '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml">'
                       f"<head><title>{e(ct)}</title></head><body>{''.join(body)}</body></html>")
            items.append(f'<item id="c{k:03d}" href="c{k:03d}.xhtml" media-type="application/xhtml+xml"/>')
            spine.append(f'<itemref idref="c{k:03d}"/>')
            nav.append(f'<li><a href="c{k:03d}.xhtml">{e(ct)}</a></li>')
        z.writestr("OEBPS/nav.xhtml", '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">'
                   f'<head><title>Contents</title></head><body><nav epub:type="toc"><ol>{"".join(nav)}</ol></nav></body></html>')
        items.append('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>')
        z.writestr("OEBPS/content.opf", '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">'
                   f'<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:{uuid.uuid4()}</dc:identifier>'
                   f"<dc:title>{e(title)}</dc:title><dc:creator>{e(author)}</dc:creator><dc:language>en</dc:language>"
                   + ('<meta name="cover" content="cover-img"/>' if cover_png else "")
                   + f'</metadata><manifest>{"".join(items)}</manifest><spine>{"".join(spine)}</spine></package>')
    return out


# ---------------------------------------------------------------------------------------------- PDF
def _norm(s):
    return re.sub(r"\d+", "#", re.sub(r"\s+", " ", s.strip().lower()))


SOURCE_RE = re.compile(r"^\s*(sources?|data|courtesy of)\s*:", re.I)
CAP_RE = re.compile(r"^\s*(fig(ure)?\.?|exhibit|chart|table|plate|illustration|source)\s*[\dA-Z:.]", re.I)


def _union(rects, gap=6):
    """Merge rectangles that overlap or sit within `gap` points of each other."""
    import pymupdf
    rs = [pymupdf.Rect(r) for r in rects]
    changed = True
    while changed:
        changed = False
        out = []
        while rs:
            r = rs.pop()
            grown = pymupdf.Rect(r.x0 - gap, r.y0 - gap, r.x1 + gap, r.y1 + gap)
            k = 0
            while k < len(rs):
                if grown.intersects(rs[k]):
                    r |= rs.pop(k); grown = pymupdf.Rect(r.x0 - gap, r.y0 - gap, r.x1 + gap, r.y1 + gap); changed = True
                else:
                    k += 1
            out.append(r)
        rs = out
    return rs


def _figures(doc, pi, text_blocks, repeated):
    """Figure regions on page pi: placed raster images and clusters of vector drawings (charts drawn as paths).
    text_blocks: [(rect, words)] for the page. Returns [Rect] in page coordinates."""
    import pymupdf
    pg = doc[pi]
    W, H = pg.rect.width, pg.rect.height
    area = W * H
    cand = []
    for im in pg.get_image_info(xrefs=True):
        r = pymupdf.Rect(im["bbox"]) & pg.rect
        if r.is_empty or im.get("xref") in repeated:
            continue
        if r.width < 60 or r.height < 40 or r.get_area() < area * 0.015:
            continue  # ornaments, bullets, logos
        if r.get_area() > area * 0.9 and sum(w for _, w in text_blocks) > 80:
            continue  # page background behind real text
        cand.append(r)
    try:
        clusters = pg.cluster_drawings(x_tolerance=4, y_tolerance=4)
    except Exception:
        clusters = []
    if clusters:
        paths = pg.get_drawings()
        for r in clusters:
            r = pymupdf.Rect(r) & pg.rect
            if r.width < W * 0.25 or r.height < H * 0.08 or r.get_area() < area * 0.04:
                continue
            n = sum(1 for d in paths if pymupdf.Rect(d["rect"]) in r + (-1, -1, 1, 1))
            if n < 12:
                continue  # a box or a rule around text, not a chart
            # a framed sidebar holds long text; a chart holds short labels
            inside = [w for tr, w in text_blocks if (tr & r).get_area() > tr.get_area() * 0.6]
            if any(w > 25 for w in inside):
                continue
            cand.append(r)
    return [r for r in _union(cand) if r.width >= 60 and r.height >= 40]


def _render(pg, r):
    """PNG of the region at up to 160 dpi and at most 1600 px wide (JPEG when the PNG would be large)."""
    dpi = min(160, int(1600 / max(r.width / 72, 0.1)))
    pix = pg.get_pixmap(clip=(r + (-6, -6, 6, 6)) & pg.rect, dpi=max(dpi, 72))
    png = pix.tobytes("png")
    if len(png) > 450_000:
        return pix.tobytes("jpg", jpg_quality=86), "jpg"
    return png, "png"


def pdf_to_epub(src, out):
    import pymupdf

    doc = pymupdf.open(src)
    n = doc.page_count
    pages = []  # per page: list of (lines [(text, size, bold, y0 / h, y1 / h, line rect)], block rect)
    chars = 0
    for pg in doc:
        h = pg.rect.height
        d = pg.get_text("dict", flags=pymupdf.TEXT_DEHYPHENATE | pymupdf.TEXT_PRESERVE_WHITESPACE)
        bl = []
        for b in d["blocks"]:
            if b.get("type") != 0:
                continue
            lines = []
            for ln in b["lines"]:
                spans = [s for s in ln["spans"] if s["text"].strip()]
                if not spans:
                    continue
                txt = "".join(s["text"] for s in ln["spans"]).strip()
                size = max(spans, key=lambda s: len(s["text"]))["size"]
                bold = all(("bold" in s["font"].lower()) or (s["flags"] & 16) for s in spans)
                lines.append((txt, round(size, 1), bold, ln["bbox"][1] / h, ln["bbox"][3] / h, pymupdf.Rect(ln["bbox"])))
                chars += len(txt)
            if lines:
                bl.append((lines, pymupdf.Rect(b["bbox"])))
        pages.append(bl)
    if n and chars / n < 80:
        raise ValueError("This PDF has no text layer (scanned pages). It needs OCR before it can be narrated.")

    # running headers / footers: lines in the top or bottom 8% that repeat (digits ignored) on many pages
    edge = Counter()
    for bl in pages:
        seen = set()
        for lines, _ in bl:
            for t, _, _, y0, y1, _ in lines:
                if y1 < 0.08 or y0 > 0.92:
                    seen.add(_norm(t))
        edge.update(seen)
    rep = {k for k, c in edge.items() if c >= max(3, n * 0.2)}

    def keep(t, y0, y1):
        if (y1 < 0.08 or y0 > 0.92) and (_norm(t) in rep or re.fullmatch(r"[\divxlcm\s\-–—|.]+", t.strip(), re.I)):
            return False
        return True

    # body size = the size most characters are set in
    sizes = Counter()
    for bl in pages:
        for lines, _ in bl:
            for t, s, *_ in lines:
                sizes[s] += len(t)
    body = sizes.most_common(1)[0][0] if sizes else 10

    # figures: placed images and vector charts, rendered as pictures; their labels and captions are not narrated
    xref_pages = Counter()
    for pg in doc:
        xref_pages.update({im[0] for im in pg.get_images(full=True)})
    repeated = {x for x, c in xref_pages.items() if c >= 3}  # logos, page ornaments
    nfig = 0

    # blocks -> paragraphs per page
    paras = []  # (page, kind, text | (bytes, ext, caption), size, y0)
    for pi, bl in enumerate(pages):
        tb = [(r, sum(len(t.split()) for t, *_ in lines)) for lines, r in bl]
        figs = _figures(doc, pi, tb, repeated) if pi > 0 or sum(w for _, w in tb) > 100 else []  # page 1 is usually the cover
        # axis labels just outside the plotted lines (dates, prices) belong to the figure: grow it over short lines nearby
        for _ in range(3):
            for fi, f in enumerate(figs):
                near = f + (-14, -14, 14, 14)
                for lines, _r in bl:
                    small_block = sum(len(x[0].split()) for x in lines) <= 8
                    for ln in lines:
                        # a label is a short line on its own, or in smaller type than the body; a short line of body text is not
                        if not (small_block or ln[1] < body - 0.5):
                            continue
                        if len(ln[0].split()) <= 4 and not CAP_RE.match(ln[0]) and ln[5].intersects(near) and not ln[5] in f:
                            figs[fi] = f = f | ln[5]
                            near = f + (-14, -14, 14, 14)
        # line by line: labels drawn on a chart are dropped, a "Figure 3.1 ..." line next to a chart becomes its
        # caption (with following smaller-type lines), and a paragraph interrupted by a figure is split around it
        caps = {}
        page_paras = []
        for lines, r in bl:
            segs, cur, capfi = [], [], None
            for ln in lines:
                lr = ln[5]
                infig = any((lr & f).get_area() > lr.get_area() * 0.5 for f in figs)
                if infig:
                    capfi = None
                    if cur:
                        segs.append(cur); cur = []
                    continue
                if capfi is not None and (ln[1] < body - 0.3 or SOURCE_RE.match(ln[0])) and len(caps[capfi].split()) < 60:
                    caps[capfi] += " " + ln[0]
                    continue
                capfi = None
                hit = None
                # a "Figure 3 ..." line that continues a sentence ("as shown in / Figure 3.") is body text, not a caption
                if CAP_RE.match(ln[0]) and (not cur or END_PUNCT.search(cur[-1][0])):
                    for fi, f in enumerate(figs):
                        near = (-4 <= lr.y0 - f.y1 <= (70 if SOURCE_RE.match(ln[0]) else 42)) or (-4 <= f.y0 - lr.y1 <= 30)
                        if near and fi not in caps and min(lr.x1, f.x1) - max(lr.x0, f.x0) > 0:
                            hit = fi
                            break
                if hit is None and SOURCE_RE.match(ln[0]):  # "Source: ..." under a figure that already has its caption
                    hit = next((fi for fi, f in enumerate(figs) if -4 <= lr.y0 - f.y1 <= 90 and fi in caps and "source" not in caps[fi].lower()), None)
                    if hit is not None:
                        caps[hit] += " · " + ln[0]; capfi = hit
                        if cur:
                            segs.append(cur); cur = []
                        continue
                if hit is not None:
                    caps[hit] = ln[0]; capfi = hit
                    if cur:
                        segs.append(cur); cur = []
                    continue
                if keep(ln[0], ln[3], ln[4]):
                    cur.append(ln)
            if cur:
                segs.append(cur)
            for lines in segs:
                text = ""
                for t, *_ in lines:
                    if text.endswith("-") and t[:1].islower():
                        text = text[:-1] + t
                    else:
                        text = (text + " " + t) if text else t
                text = re.sub(r"\s+", " ", text).strip()
                if not text:
                    continue
                size = max(ln[1] for ln in lines)
                words = len(text.split())
                heading = words <= 14 and not END_PUNCT.search(text) and (size >= body * 1.18 or (all(ln[2] for ln in lines) and size >= body))
                page_paras.append((pi, "h" if heading else "p", text, size, lines[0][5].y0))
        caps = {k: re.sub(r"\s+", " ", v).strip() for k, v in caps.items()}
        for fi, f in sorted(enumerate(figs), key=lambda x: x[1].y0):
            data, ext = _render(doc[pi], f)
            nfig += 1
            at = next((k for k, q in enumerate(page_paras) if q[1] != "img" and q[4] >= f.y0 - 2), len(page_paras))
            page_paras.insert(at, (pi, "img", (data, ext, caps.get(fi, "")), 0, f.y0))
        paras += page_paras

    # join a paragraph broken across a page (or column) break
    merged = []
    for p in paras:
        q = merged[-1] if merged else None
        # a heading that wraps onto a second line often comes out as two blocks
        if q and q[1] == "h" and p[1] != "img" and (p[1] == "h" or len(p[2].split()) <= 5) and q[0] == p[0] and not END_PUNCT.search(q[2]) and abs(q[3] - p[3]) < 0.6 and len((q[2] + " " + p[2]).split()) <= 16:
            merged[-1] = (q[0], "h", q[2] + " " + p[2], q[3], q[4])
            continue
        # (also across a figure placed mid-sentence: the paragraph is joined and the figure follows it)
        j = len(merged) - 1
        while j >= 0 and merged[j][1] == "img":
            j -= 1
        if j >= 0 and p[1] == "p" and merged[j][1] == "p" and not END_PUNCT.search(merged[j][2]) and p[2][:1].islower():
            q = merged[j]
            merged[j] = (q[0], "p", (q[2][:-1] + p[2]) if q[2].endswith("-") else q[2] + " " + p[2], q[3], q[4])
        else:
            merged.append(p)

    # chapters: the PDF outline if it has one, else large headings, else ~20-page parts
    toc = [(lvl, t.strip(), pg - 1) for lvl, t, pg in doc.get_toc(simple=True) if t.strip() and pg >= 1]
    starts = []
    if toc:
        top = min(l for l, *_ in toc)
        lv = [x for x in toc if x[0] == top]
        if len(lv) < 3 and any(x[0] == top + 1 for x in toc):
            lv = [x for x in toc if x[0] <= top + 1]
        starts = sorted({(pg, t) for _, t, pg in lv})
    if len(starts) < 2:
        big = [(p[0], p[2]) for p in merged if p[1] == "h" and p[3] >= body * 1.45]
        starts = big if len(big) >= 2 else [(i, f"Part {k + 1}") for k, i in enumerate(range(0, n, 20))]
    if starts[0][0] > 0:
        starts.insert(0, (0, "Opening pages"))
    chapters = []
    for k, (pg, title) in enumerate(starts):
        end = starts[k + 1][0] if k + 1 < len(starts) else n
        blocks = [(kind, text) for (pi, kind, text, *_) in merged if pg <= pi < end]
        if blocks and blocks[0][0] == "h" and _norm(blocks[0][1]) == _norm(title):
            blocks = blocks[1:]  # the title is written by write_epub
        if blocks or k + 1 < len(starts):
            chapters.append((title, blocks))
    chapters = [c for c in chapters if c[1]]
    # a title page before the first outline entry is not worth narrating
    if chapters and chapters[0][0] == "Opening pages" and sum(len(x.split()) for t, x in chapters[0][1] if t != "img") < 60:
        chapters = chapters[1:]

    meta = doc.metadata or {}
    title = (meta.get("title") or "").strip() or Path(src).stem.replace("_", " ")
    author = (meta.get("author") or "").strip() or "Unknown"
    cover = doc[0].get_pixmap(dpi=110).tobytes("png") if n else None
    return write_epub(out, title, author, chapters, cover)


# ---------------------------------------------------------------------------------------------- MOBI / AZW3
def ebook_convert():
    exe = shutil.which("ebook-convert")
    if exe:
        return exe
    for base in (os.environ.get("ProgramFiles", r"C:\Program Files"), os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")):
        p = Path(base) / "Calibre2" / "ebook-convert.exe"
        if p.exists():
            return str(p)
    return None


def mobi_to_epub(src, out):
    exe = ebook_convert()
    if not exe:
        raise RuntimeError("Calibre is not installed (needed for MOBI/AZW3): winget install calibre.calibre")
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    # --flow-size 0: do not split long chapters into many files (each split would become its own "chapter")
    r = subprocess.run([exe, str(src), str(out), "--flow-size", "0"], capture_output=True, text=True, errors="replace")
    if r.returncode != 0 or not Path(out).exists():
        tail = (r.stderr or r.stdout or "")[-400:]
        if "DRM" in tail:
            raise ValueError("This file is DRM-protected; only DRM-free MOBI/AZW3 files can be converted.")
        raise RuntimeError("ebook-convert failed: " + tail)
    return Path(out)


def to_epub(src, workdir):
    src = Path(src)
    out = Path(workdir) / (re.sub(r"[^\w.-]+", "_", src.stem)[:80] + ".epub")
    if src.suffix.lower() == ".pdf":
        return pdf_to_epub(src, out)
    return mobi_to_epub(src, out)
