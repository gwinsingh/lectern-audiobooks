"""EPUB -> Lectern book model (stdlib only).

A book is a list of chapters; a chapter is a list of blocks:
  {"t": "h", "text", "lvl"}        heading (spoken)
  {"t": "p", "text", "cls"}        paragraph (spoken); cls: "" | "quote" | "box" | "li"
  {"t": "cap", "text"}             caption / source line (shown, not spoken)
  {"t": "img", "src", "alt"}       image (shown)
  {"t": "table", "rows": [[...]]}  table (shown, not spoken)
"""
import posixpath
import re
import zipfile
import xml.etree.ElementTree as ET
from html import unescape
from html.parser import HTMLParser

NS = {
    "opf": "http://www.idpf.org/2007/opf",
    "dc": "http://purl.org/dc/elements/1.1/",
    "ncx": "http://www.daisy.org/z3986/2005/ncx/",
    "x": "http://www.w3.org/1999/xhtml",
    "c": "urn:oasis:names:tc:opendocument:xmlns:container",
}

BLOCK = {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "figcaption",
         "pre", "dt", "dd", "section", "article", "aside", "header", "footer", "figure", "ul", "ol", "hr", "body"}
SKIP_TAGS = {"script", "style", "head", "title", "svg", "math", "nav"}
HEAD_CLS = re.compile(r"(^|[-_ ])(ch-?title|chap(ter)?[-_ ]?(title|head|num)|title|heading|head|subtitle|subhead|h[1-6])($|[-_ \d])", re.I)
CAP_CLS = re.compile(r"caption|fig-?source|^source|credit|fig-?num", re.I)
QUOTE_CLS = re.compile(r"quote|extract|epigraph|epi\b|blockquote", re.I)
BOX_CLS = re.compile(r"(^|[-_ ])box|sidebar|note-?box|callout", re.I)
NOTEREF = re.compile(r"^\W*(\d{1,3}|[*†‡§¶])\W*$")


def norm_ws(s):
    return re.sub(r"\s+", " ", s).strip()


class _Html(HTMLParser):
    def __init__(self, base):
        super().__init__(convert_charrefs=True)
        self.base = base          # directory of this file inside the zip
        self.blocks = []
        self.buf = []
        self.ctx = []             # stack of (tag, cls)
        self.skip = 0
        self.sup = 0
        self.a_stack = []         # [ [is_noteref, pieces] ]
        self.table = None         # rows being collected
        self.row = None
        self.cell = None
        self.anchors = []         # ids seen (for TOC fragment splits)

    # ---- helpers
    def _kind(self):
        for tag, cls in reversed(self.ctx):
            if tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
                return "h", int(tag[1]), ""
            if cls and "tab" not in cls.lower():
                if CAP_CLS.search(cls):
                    return "cap", 0, ""
                if HEAD_CLS.search(cls):
                    return "h", 2, ""
        cls_all = " ".join(c for _, c in self.ctx if c)
        tags = [t for t, _ in self.ctx]
        if "figcaption" in tags:
            return "cap", 0, ""
        if "blockquote" in tags or QUOTE_CLS.search(cls_all):
            return "p", 0, "quote"
        if BOX_CLS.search(cls_all):
            return "p", 0, "box"
        if "li" in tags:
            return "p", 0, "li"
        return "p", 0, ""

    def flush(self):
        text = norm_ws("".join(self.buf))
        self.buf = []
        if not text or not re.search(r"\w", text):
            return
        t, lvl, cls = self._kind()
        raw = next((c for tg, c in reversed(self.ctx) if c and tg in BLOCK), "")
        if t == "h":
            self.blocks.append({"t": "h", "text": text, "lvl": lvl})
        elif t == "cap":
            self.blocks.append({"t": "cap", "text": text})
        else:
            self.blocks.append({"t": "p", "text": text, "cls": cls, "raw": raw})

    def _emit(self, s):
        if self.a_stack:
            self.a_stack[-1][1].append(s)
        elif self.cell is not None:
            self.cell.append(s)
        else:
            self.buf.append(s)

    # ---- parser callbacks
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if a.get("id"):
            self.anchors.append(a["id"])
        if tag in SKIP_TAGS:
            self.skip += 1
            return
        if self.skip:
            return
        if tag == "table":
            self.flush()
            self.table = []
            return
        if self.table is not None:
            if tag == "tr":
                self.row = []
            elif tag in ("td", "th"):
                self.cell = []
            elif tag == "br" and self.cell is not None:
                self.cell.append(" ")
            return
        if tag == "sup":
            self.sup += 1
            return
        if tag == "a":
            et = (a.get("epub:type") or "") + " " + (a.get("role") or "")
            self.a_stack.append(["noteref" in et, []])
            return
        if tag == "img" or tag == "image":
            src = a.get("src") or a.get("xlink:href") or a.get("href")
            if src:
                self.flush()
                self.blocks.append({"t": "img", "src": posixpath.normpath(posixpath.join(self.base, src)),
                                    "alt": a.get("alt", "")})
            return
        if tag == "br":
            self.buf.append(" ")
            return
        if tag in BLOCK:
            self.flush()
            self.ctx.append((tag, a.get("class", "")))
        else:
            self.ctx.append((tag, a.get("class", "")))

    def handle_startendtag(self, tag, attrs):
        if tag in SKIP_TAGS:          # e.g. an empty <title/>: nothing to skip, and no end tag will come
            return
        self.handle_starttag(tag, attrs)
        if tag not in ("img", "image", "br", "hr") and tag not in SKIP_TAGS and not self.skip:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if tag in SKIP_TAGS:
            self.skip = max(0, self.skip - 1)
            return
        if self.skip:
            return
        if tag == "table" and self.table is not None:
            rows = [r for r in self.table if any(c for c in r)]
            if rows:
                self.blocks.append({"t": "table", "rows": rows})
            self.table = self.row = self.cell = None
            return
        if self.table is not None:
            if tag in ("td", "th") and self.cell is not None and self.row is not None:
                self.row.append(norm_ws("".join(self.cell)))
                self.cell = None
            elif tag == "tr" and self.row is not None:
                self.table.append(self.row)
                self.row = None
            return
        if tag == "sup":
            self.sup = max(0, self.sup - 1)
            return
        if tag == "a":
            if self.a_stack:
                is_ref, pieces = self.a_stack.pop()
                s = "".join(pieces)
                if not (is_ref or NOTEREF.match(s)):
                    self._emit(s)
            return
        if tag in BLOCK:
            self.flush()
        # pop to the matching tag
        for i in range(len(self.ctx) - 1, -1, -1):
            if self.ctx[i][0] == tag:
                del self.ctx[i:]
                break

    def handle_data(self, data):
        if self.skip or self.sup:
            return
        self._emit(data)

    def close(self):
        super().close()
        self.flush()


def parse_html(html, base):
    p = _Html(base)
    p.feed(html)
    p.close()
    return p.blocks


# ---------------------------------------------------------------- package
EXCLUDE = re.compile(r"^(cover|front ?cover|half ?title|title( page)?|copyright|contents|table of contents|toc|index|"
                     r"also by.*|other books.*|by the same author.*|praise for.*|advance praise.*|about the publisher|newsletter|"
                     r"imprint|series page|frontispiece|connect with .*|sign up.*|discover more.*)\b", re.I)
EXCLUDE_HREF = re.compile(r"(^|/)(cover|halftitle|half-title|titlepage|title|copyright|contents|toc|index|adcard|alsoby|praise)[^/]*$", re.I)
TEXT_ONLY = re.compile(r"^((notes|endnotes|end notes|footnotes|bibliography|references|sources|further reading|permissions|"
                       r"credits|photo credits|recommended reading|selected bibliography)\s*$|.*\bnotes and reading)", re.I)


def _read(z, name):
    return z.read(name).decode("utf-8", errors="replace")


def _toc(z, opf_dir, manifest, opf_root):
    """file href -> title, for the first (shallowest) TOC entry pointing at each file."""
    out = {}
    order = []
    nav = next((it for it in manifest.values() if "nav" in (it.get("properties") or "").split()), None)
    if nav:
        path = posixpath.join(opf_dir, nav["href"])
        html = _read(z, path)
        m = re.search(r"<nav[^>]*epub:type=\"toc\"[^>]*>(.*?)</nav>", html, re.S)
        body = m.group(1) if m else html
        for href, label in re.findall(r"<a[^>]+href=\"([^\"]+)\"[^>]*>(.*?)</a>", body, re.S):
            f = posixpath.normpath(posixpath.join(posixpath.dirname(path), unescape(href).split("#")[0]))
            title = norm_ws(unescape(re.sub(r"<[^>]+>", " ", label)))
            if f not in out and title:
                out[f] = title
                order.append(f)
        if out:
            return out
    spine = opf_root.find("opf:spine", NS)
    ncx_id = spine.get("toc") if spine is not None else None
    ncx = manifest.get(ncx_id) if ncx_id else next((it for it in manifest.values() if it["media"] == "application/x-dtbncx+xml"), None)
    if ncx:
        path = posixpath.join(opf_dir, ncx["href"])
        root = ET.fromstring(z.read(path))
        for np_ in root.iter("{%s}navPoint" % NS["ncx"]):
            lab = np_.find("ncx:navLabel/ncx:text", NS)
            con = np_.find("ncx:content", NS)
            if lab is None or con is None:
                continue
            f = posixpath.normpath(posixpath.join(posixpath.dirname(path), unescape(con.get("src", "")).split("#")[0]))
            title = norm_ws(lab.text or "")
            if f not in out and title:
                out[f] = title
    return out


def load_epub(path):
    z = zipfile.ZipFile(path)
    cont = ET.fromstring(z.read("META-INF/container.xml"))
    opf_path = cont.find(".//c:rootfile", NS).get("full-path")
    opf_dir = posixpath.dirname(opf_path)
    root = ET.fromstring(z.read(opf_path))
    md = root.find("opf:metadata", NS)

    def dc(tag):
        el = md.find("dc:" + tag, NS)
        return norm_ws(el.text) if el is not None and el.text else ""

    manifest = {}
    for it in root.find("opf:manifest", NS):
        manifest[it.get("id")] = {"href": unescape(it.get("href", "")), "media": it.get("media-type", ""),
                                  "properties": it.get("properties", "")}
    # cover image
    cover = None
    for m in md.findall("opf:meta", NS):
        if m.get("name") == "cover" and m.get("content") in manifest:
            cover = manifest[m.get("content")]["href"]
    if not cover:
        for it in manifest.values():
            if "cover-image" in it["properties"].split():
                cover = it["href"]
    if not cover:
        for it in manifest.values():
            if it["media"].startswith("image/") and "cover" in it["href"].lower():
                cover = it["href"]
                break
    cover = posixpath.normpath(posixpath.join(opf_dir, cover)) if cover else None

    toc = _toc(z, opf_dir, manifest, root)
    chapters = []
    seen = set()
    for ref in root.find("opf:spine", NS):
        it = manifest.get(ref.get("idref"))
        if not it or "html" not in it["media"]:
            continue
        f = posixpath.normpath(posixpath.join(opf_dir, it["href"]))
        if f in seen:
            continue
        seen.add(f)
        blocks = parse_html(_read(z, f), posixpath.dirname(f))
        title = toc.get(f)
        heads = [b["text"] for b in blocks if b["t"] == "h"]
        textlen = sum(len(b.get("text", "")) for b in blocks if b["t"] == "p")
        excluded = EXCLUDE_HREF.search(f) and not textlen > 4000
        if title and EXCLUDE.match(title):
            excluded = True
        if excluded:
            continue
        if not title and chapters and not chapters[-1].get("excluded"):
            # continuation file of the previous chapter (split files)
            if blocks:
                chapters[-1]["blocks"].extend(blocks)
            continue
        if not blocks or (textlen < 40 and not any(b["t"] == "img" for b in blocks) and not heads):
            continue
        title = title or (heads[0] if heads else f"Section {len(chapters) + 1}")
        kind = "text" if TEXT_ONLY.match(title) else "audio"
        first = next((b.get("text", "") for b in blocks if b.get("text")), "")
        if re.match(r"^(table of )?contents\b", first, re.I):   # an untitled contents page: readable, not narrated
            kind = "text"
        chapters.append({"title": title, "kind": kind, "src": f, "blocks": blocks})

    _promote_headings(chapters)
    # a chapter with no prose at all (part dividers that only hold a heading): keep, but they are short
    authors = []
    for el in md.findall("dc:creator", NS):
        a = norm_ws(el.text or "")
        m = re.match(r"^([^,]+),\s*(.+)$", a)          # "Coyle, George F." -> "George F. Coyle"
        if m:
            a = f"{m.group(2)} {m.group(1)}"
        if a and a not in authors:
            authors.append(a)
    meta = {"title": dc("title") or posixpath.basename(path), "author": " & ".join(authors), "publisher": dc("publisher"),
            "date": dc("date"), "language": dc("language") or "en", "description": norm_ws(re.sub(r"<[^>]+>", " ", unescape(dc("description"))))}
    return z, meta, cover, chapters


END_PUNCT = re.compile(r"[.,;:!?\"”’)\]]$")


def _promote_headings(chapters):
    """Publishers often style headings as <p class="ct">. Classes whose paragraphs are long are body text;
    a short paragraph in a rare, short-paragraph class that does not end like a sentence is a heading."""
    stats = {}
    for c in chapters:
        for b in c["blocks"]:
            if b["t"] == "p" and b.get("raw"):
                n = len(b["text"].split())
                st = stats.setdefault(b["raw"], [0, 0])
                st[0] += 1
                st[1] += n
    body = {k for k, (cnt, words) in stats.items() if words / cnt > 22 or cnt > 400}
    for c in chapters:
        for b in c["blocks"]:
            if b["t"] != "p" or b.get("cls"):
                continue
            if not b.get("raw") or b["raw"] in body:
                # body-class paragraphs: only an ALL-CAPS short line counts as a heading
                if len(b["text"].split()) <= 12 and b["text"].upper() == b["text"] and re.search(r"[A-Z]{3}", b["text"]):
                    b["t"], b["lvl"] = "h", 3
                continue
            words = len(b["text"].split())
            shouted = words <= 14 and b["text"].upper() == b["text"] and re.search(r"[A-Z]{3}", b["text"])
            if shouted or (words <= 14 and not END_PUNCT.search(b["text"])):
                b["t"] = "h"
                b["lvl"] = 2
