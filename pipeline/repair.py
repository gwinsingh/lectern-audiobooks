"""Repair EPUBs that were made from a PDF or a scan (Calibre conversions, OCR): one "chapter" for the whole book, page
headers and page numbers inside the text, letter-spaced headings ("C H A P T E R 7"), words split by the layout
("Sto ck", "func- tion"), paragraphs cut at every page break, figure captions spliced into sentences, and chart debris
from OCR. Narrating such a file as it is reads "130 Trade like a stock market wizard" every page.

repair(chapters) takes epub.load_epub chapters and returns new ones:
1. Chapters from the book's own contents page: "CHAPTER n Title" (one line or letter-spaced over several lines),
   each matched to the first place in the body where that chapter marker is followed by its title. Named sections
   (Foreword, Preface, Introduction, Acknowledgments, Appendix ...) the same way; the index and the front matter
   (title pages, copyright, contents) are dropped.
2. Dropped blocks: page numbers, letter-spaced running heads, short lines that repeat with a page number
   ("86 Chapter 3", "The Ideal Time to Buy 85"), "This page intentionally left blank", "Courtesy of ..." credits,
   chart labels with no picture next to them, OCR debris (mostly non-words / symbols).
3. Captions: a "Figure 7.5 Crocs" spliced into the end of a paragraph, plus the caption lines up to the picture,
   become one caption above the picture; the sentence around the picture is joined again.
4. Paragraphs cut by a page break are joined (the next part starts in lower case).
5. Words: layout splits are joined when the joined word occurs elsewhere in the book and a part does not
   ("w ith", "Strateg y"); line-end hyphens likewise ("func- tion" -> "function", but "well- known" stays).
   OCR price fractions: "29'/2" -> "29 1/2", "223/8" -> "22 3/8" (text.py then says "22 and three eighths").
6. Short title-like lines between paragraphs become headings.
Stdlib only. Used by `lectern.py import --repair` (and automatically when a book looks like this).
"""
import re
from collections import Counter
from difflib import SequenceMatcher

NAMED = ["foreword", "preface", "introduction", "prologue", "acknowledgments", "acknowledgements", "epilogue",
         "afterword", "conclusion", "appendix", "glossary", "notes", "index", "about the author", "bibliography"]
END_PUNCT = re.compile(r"[.!?:;\"”’)\]]\s*$")


def is_spaced(t):
    toks = t.split()
    single = sum(1 for x in toks if len(x) == 1)
    return len(toks) >= 4 and single / len(toks) >= 0.6


def collapse(t):
    """'C H A P T E R 1 2 Risk' -> 'CHAPTER12 Risk' (runs of single characters joined)."""
    out, run = [], []
    for x in t.split():
        if len(x) == 1:
            run.append(x)
        else:
            if run:
                out.append("".join(run)); run = []
            out.append(x)
    if run:
        out.append("".join(run))
    return " ".join(out)


def letters(t):
    return re.sub(r"[^a-z]", "", t.lower())


MARK = re.compile(r"^chapter\s*(\d{1,2})\b\s*(.*)$", re.I)


def chapter_mark(t):
    m = MARK.match(collapse(t.strip()))
    if not m:
        return None
    rest = re.sub(r"\s+[\dixvlc]+\s*$", "", m.group(2)).strip()  # page number at the end (contents line)
    return int(m.group(1)), rest


def _text(b):
    return b.get("text", "") if b["t"] in ("h", "p", "cap") else ""


def parse_contents(bl):
    """-> (entries [(kind, n, title)], toc_start, toc_end) from the book's own contents page."""
    start = next((k for k, b in enumerate(bl[:400]) if re.fullmatch(r"(table of )?contents", letters(collapse(_text(b))) or "-")), None)
    if start is None:
        return [], None, None
    entries, k, last = [], start + 1, start
    limit = min(len(bl), start + 160)
    while k < limit:
        t = _text(bl[k]).strip()
        cm = chapter_mark(t) if t else None
        if cm and any(e[0] == "chapter" and e[1] >= cm[0] for e in entries):
            break  # numbering starts again: this is the body, not the contents
        if cm:
            n, rest = cm
            parts, j = ([rest] if rest else []), k + 1
            if not rest or len(rest.split()) <= 2:  # title on the following short lines
                while j < limit and len(parts) < 5:
                    u = _text(bl[j]).strip()
                    if not u or chapter_mark(u) or re.fullmatch(r"[\divxlc]+", u, re.I) or letters(collapse(u)) in ("contents",) \
                            or len(u.split()) > 9 or letters(u) in NAMED:
                        break
                    parts.append(u); j += 1
            title = re.sub(r"\s+", " ", " ".join(parts)).strip()
            entries.append(("chapter", n, title or f"Chapter {n}"))
            last, k = j - 1, j
            continue
        name = re.sub(r"\s+[\dixvlc]+\s*$", "", t, flags=re.I).strip()
        if letters(name) in [letters(x) for x in NAMED] or re.match(r"(?i)appendix\b", name):
            entries.append(("named", None, name))
            last = k
            if letters(name) == "index":
                break  # the index is the last entry
        elif entries and t and len(t.split()) > 25:
            pass  # a chapter's section list
        k += 1
        if entries and k - last > 12:
            break
    return entries, start, last + 1


def _similar(a, b):
    a, b = letters(a), letters(b)
    if not a or not b:
        return 0
    n = min(len(a), len(b), 18)
    return SequenceMatcher(None, a[:n], b[:n]).ratio()


def find_starts(bl, entries, after):
    """Body position of each contents entry: (index, title, n_title_blocks, kind)."""
    starts, pos = [], after
    for kind, n, title in entries:
        found = None
        for k in range(pos, len(bl)):
            t = _text(bl[k]).strip()
            if not t:
                continue
            if kind == "chapter":
                cm = chapter_mark(t)
                if not cm or cm[0] != n:
                    continue
                # the title follows the marker (maybe on the same line, maybe over a few lines)
                acc, used = cm[1], 0
                for j in range(k + 1, min(k + 5, len(bl))):
                    if len(letters(acc)) >= min(len(letters(title)), 18):
                        break
                    acc += " " + _text(bl[j]); used += 1
                if _similar(collapse(acc), title) >= 0.72 or not letters(title):
                    found = (k, title, 1 + used, "chapter")
                    break
            else:
                if letters(collapse(t)) == letters(title) or (letters(title).startswith("appendix") and letters(collapse(t)).startswith(letters(title)[:9])):
                    found = (k, title, 1, "named")
                    break
        if found:
            starts.append(found)
            pos = found[0] + found[2]
    return starts


def vocab_of(bl):
    c = Counter()
    for b in bl:
        c.update(w.lower() for w in re.findall(r"[A-Za-z]+", _text(b)))
    return c


_LEX = None


def lexicon():
    """English words from Kokoro's pronunciation dictionary (misaki us_gold, ~90k words), when installed."""
    global _LEX
    if _LEX is None:
        _LEX = set()
        try:
            import json, os, misaki  # noqa: E401
            p = os.path.join(os.path.dirname(misaki.__file__), "data", "us_gold.json")
            _LEX = {w.lower() for w in json.load(open(p, encoding="utf-8")) if w.isalpha()}
        except Exception:
            pass
    return _LEX


_SWAPS = [("i", "l"), ("l", "i"), ("rn", "m"), ("m", "rn"), ("cl", "d"), ("1", "l"), ("I", "l"), ("l", "t"), ("ii", "u"), ("h", "b"), ("e", "c")]


def _ocr_spell(t, voc):
    """OCR letter confusions, fixed only toward a word this book uses often: 'wili' -> 'will', 'ciose' -> 'close'."""
    def fix(m):
        w = m.group(0)
        if voc[w.lower()] >= 3 or len(w) < 3:
            return w
        best = None
        for a, b in _SWAPS:
            k = w.find(a)
            while k >= 0:
                cand = w[:k] + b + w[k + len(a):]
                if voc[cand.lower()] >= 5 and (best is None or voc[cand.lower()] > voc[best.lower()]):
                    best = cand
                k = w.find(a, k + 1)
        return best or w
    return re.sub(r"\b[A-Za-z1][A-Za-z1]{2,}\b", fix, t)


def fix_words(t, voc):
    t = re.sub(r"\b[lI](\d{3})\b", r"1\1", t)                 # OCR: l982 -> 1982
    t = re.sub(r"(\d)'/(2|4|8)\b", r"\1 1/\2", t)              # OCR of ½ ¼ ⅛ ("29'/2")
    t = re.sub(r"(?<![\d/.])(\d{1,3})([1357])/[aBsS]\b", r"\1 \2/8", t)  # "297/a" -> 29 7/8
    t = _ocr_spell(t, voc)
    t = re.sub(r"\b(Charts?|Figures?|Exhibits?|Tables?)\s+(\d+)\s*[-–]\s+(\d+)", r"\1 \2-\3", t)  # "Chart 8- 12"
    t = re.sub(r"(?<![\d/.])(\d{2,3})([1357])/8\b", r"\1 \2/8", t)  # 223/8 -> 22 3/8
    t = re.sub(r"(?<![\d/.])(\d{2,3})([13])/4\b", r"\1 \2/4", t)
    t = re.sub(r"(?<![\d/.])(\d{2,3})1/2\b", r"\1 1/2", t)

    def hy(m):
        a, b = m.group(1), m.group(2)
        joined = (a + b).lower()
        if voc[joined] >= 1 or voc[f"{a}-{b}".lower()] == 0 and not voc[b.lower()] >= 3:
            return a + b
        return a + "-" + b
    t = re.sub(r"\b([A-Za-z]+)- ([a-z]+)\b", hy, t)
    # a running head spliced into a sentence: "They make 290 T R A D E excuses"
    t = re.sub(r"\s*\b\d{0,3}\s*(?:[A-Z]\s){3,}[A-Z]\b(?:\s+(?:[A-Z]\s)+[A-Z]\b)*\s*", " ", t).strip()

    def soft(m):  # "recommenda-tions" (line-end hyphen kept by the conversion); "well-known" stays
        a, b = m.group(1), m.group(2)
        lex = lexicon()
        j = (a + b).lower()
        if (j in lex or voc[j] >= 2) and not ((a.lower() in lex or voc[a.lower()] >= 3) and (b.lower() in lex or voc[b.lower()] >= 3)):
            return a + b
        return m.group(0)
    t = re.sub(r"\b([A-Za-z]{2,})-([a-z]{2,})\b", soft, t)

    toks = t.split(" ")
    out, k = [], 0
    while k < len(toks):
        a = toks[k]
        if k + 1 < len(toks):
            b = toks[k + 1]
            ma, mb = re.fullmatch(r"([^A-Za-z]*)([A-Za-z]+)", a), re.fullmatch(r"([A-Za-z]+)([^A-Za-z]*)", b)
            if ma and mb:
                wa, wb = ma.group(2), mb.group(1)
                j = (wa + wb).lower()
                lex = lexicon()
                isw = lambda x: (x in lex and (len(x) > 1 or x in "ai")) if lex else voc[x] >= 2  # noqa: E731
                joined_ok = voc[j] >= 2 or j in lex
                if len(j) >= 4 and joined_ok and not (isw(wa.lower()) and isw(wb.lower())) and not (wa.isupper() and len(wa) > 1) \
                        and (lex or voc[wa.lower()] < 2 or voc[wb.lower()] < 2):
                    out.append(a + b); k += 2
                    continue
        out.append(a); k += 1
    return " ".join(out)


def junk(b, voc, heads):
    t = _text(b).strip()
    if b["t"] not in ("h", "p"):
        return False
    if not t:
        return True
    c = collapse(t)
    if re.fullmatch(r"[\divxlc]+", t, re.I) or re.fullmatch(r"[\W_]{0,3}\w?[\W_]{0,3}", t):
        return True  # page number, stray character
    if is_spaced(t):
        return True  # letter-spaced running head ("130 T R A D E ...", "x F O R E W O R D")
    if re.match(r"(?i)this page (is )?intentionally left blank", t) or re.match(r"(?i)^\W*((chart|photo|data|image)s?\s+)?c\w{2,6}[eé]s[yv]\s+of\b", t) \
            or letters(t) in ("stockcharts", "courtesyofmansfield"):
        return True
    if re.fullmatch(r"(?i)(chart|figure|exhibit)s?\s*[\dIl]+\s*[-.–]\s*[\dIl]+", t):
        return True  # label of a chart that is not in the file
    key = letters(re.sub(r"^\s*\d+\s+|\s+\d+\s*$", "", c))
    if len(t.split()) <= 12 and re.search(r"^\s*\d{1,3}\s+\D|\D\s+\d{1,3}\s*$", t) and heads[key] >= 3:
        return True  # running head with its page number ("86 Chapter 3", "The Ideal Time to Buy 85")
    if re.match(r"(CHART|FIGURE|EXHIBIT)\s*[\dIl]+\s*[-–.]\s*[\dIl]+", t):
        return True  # an upper-case chart title with the chart's text read by OCR behind it
    words = re.findall(r"[A-Za-z]+", t)
    sym = len(re.findall(r"[|}{\[\]=_~^<>\\]", t))
    toks = t.split()
    if len(toks) >= 3:
        def known_tok(x):
            w = re.sub(r"^[^A-Za-z]+|[^A-Za-z]+$", "", x)
            return x in ("a", "A", "I") or (len(w) >= 2 and w.isalpha() and voc[w.lower()] >= 3) or bool(re.fullmatch(r"[$]?\d[\d,.]*%?[.,;:]?", x))
        if sum(1 for x in toks if known_tok(x)) / len(toks) < 0.55:
            return True  # OCR soup: mostly non-words
    if not words or (len(toks) >= 4 and sum(1 for x in toks if re.fullmatch(r"[-+$%.,:()\d/]+", x)) / len(toks) > 0.45):
        return True  # numbers only: a table or a chart scale read by OCR
    if words:
        known = sum(1 for w in words if voc[w.lower()] >= 3 or len(w) == 1 and w in "aAI")
        if len(words) >= 3 and known / len(words) < (0.5 if len(words) <= 40 else 0.65):
            return True
        if len(words) <= 2 and known == 0 and (sym or not re.search(r"[aeiouy]", t.lower()) or t.islower()):
            return True
    if sym >= 3 and sym / max(1, len(t)) > 0.06:
        return True
    return False


CAPLAB = re.compile(r"\b(Figure|Fig\.|Exhibit|Chart|Table)\s+(\d+[.\-–]\d+[a-z]?)\b")


def split_captions(blocks, after=False):
    """'... a great deal Figure 7.5 Crocs' + caption lines + picture -> paragraph part, caption, picture."""
    out, k = [], 0
    while k < len(blocks):
        b = blocks[k]
        if b["t"] == "p":
            t = b["text"]
            m = None
            for mm in CAPLAB.finditer(t):
                tail = t[mm.end():]
                pre = t[:mm.start()].rstrip()
                if len(tail.split()) <= 10 and not re.search(r"[.!?]\s", tail) and not re.search(r"(\(|see|in|of|and|to|from)\s*$", pre, re.I):
                    m = mm
            if m:
                # the picture must follow within a few short blocks
                j, capparts, ok = k + 1, [t[m.start():].strip()], False
                while j < len(blocks) and j <= k + 5:
                    if blocks[j]["t"] == "img":
                        ok = True; break
                    if blocks[j]["t"] in ("p", "h", "cap") and sum(len(x.split()) for x in capparts) + len(blocks[j]["text"].split()) <= 80:
                        capparts.append(blocks[j]["text"].strip()); j += 1
                        continue
                    break
                if ok:
                    pre = t[:m.start()].strip()
                    if pre:
                        out.append({**b, "text": pre})
                    cap = {"t": "cap", "text": re.sub(r"\s+", " ", " ".join(capparts))}
                    if after and _put_before_prev_img(out, cap):
                        k = j  # the picture that follows belongs to the next caption
                        continue
                    out.append(cap)
                    out.append(blocks[j])
                    k = j + 1
                    continue
        # caption below the picture: "Figure 11.3 Yahoo" (+ "(YHOO)", dates) + one short description paragraph
        if b["t"] in ("p", "h") and CAPLAB.match(b["text"].strip()) and len(b["text"].split()) <= 14 \
                and any(x["t"] == "img" for x in out[-2:]):
            parts, j = [b["text"].strip()], k + 1
            while j < len(blocks) and blocks[j]["t"] in ("p", "h") and len(blocks[j]["text"].split()) <= 4 and not END_PUNCT.search(blocks[j]["text"]):
                parts.append(blocks[j]["text"].strip()); j += 1
            if j < len(blocks) and blocks[j]["t"] == "p" and len(blocks[j]["text"].split()) <= 50 and END_PUNCT.search(blocks[j]["text"]) \
                    and not CAPLAB.search(blocks[j]["text"]):
                parts.append(blocks[j]["text"].strip()); j += 1
            cap = {"t": "cap", "text": re.sub(r"\s+", " ", " ".join(parts))}
            if not (after and _put_before_prev_img(out, cap)):
                out.append(cap)
            k = j
            continue
        out.append(b)
        k += 1
    return out


def _put_before_prev_img(out, cap, reach=10):
    """Caption-below-picture books: the caption goes just above the nearest earlier picture that has none yet."""
    for i in range(len(out) - 1, max(-1, len(out) - 1 - reach), -1):
        if out[i]["t"] == "img":
            if i > 0 and out[i - 1]["t"] == "cap":
                return False
            out.insert(i, cap)
            return True
    return False


def join_paragraphs(blocks):
    out = []
    for b in blocks:
        if b["t"] == "p" and b["text"][:1].islower():
            j = len(out) - 1
            while j >= 0 and out[j]["t"] in ("img", "cap", "table"):
                j -= 1
            if j >= 0 and out[j]["t"] == "p" and not END_PUNCT.search(out[j]["text"]):
                prev = out[j]["text"]
                out[j] = {**out[j], "text": (prev[:-1] + b["text"]) if prev.endswith("-") and not prev.endswith(" -") else prev + " " + b["text"]}
                continue
        out.append(b)
    return out


def promote_headings(blocks):
    out = []
    for k, b in enumerate(blocks):
        if b["t"] == "p":
            t = b["text"].strip()
            nxt = next((x for x in blocks[k + 1:] if x["t"] in ("p", "h")), None)
            prv = next((x for x in reversed(out) if x["t"] in ("p", "h")), None)
            if 1 <= len(t.split()) <= 9 and not END_PUNCT.search(t) and t[:1].isupper() and not t.startswith(("“", '"', "—", "–")) \
                    and nxt and nxt["t"] == "p" and nxt["text"][:1].isupper() and (prv is None or prv["t"] == "h" or END_PUNCT.search(prv["text"])) \
                    and sum(1 for w in t.split() if w[:1].isupper() or w.lower() in ("a", "an", "the", "of", "and", "or", "to", "in", "for", "on", "with", "at", "by", "is")) == len(t.split()):
                out.append({"t": "h", "text": t, "lvl": 3})
                continue
        out.append(b)
    return out


def looks_broken(chapters):
    """A PDF/scan-made EPUB: a single huge chapter, or many letter-spaced lines / page-number lines."""
    bl = [b for c in chapters for b in c["blocks"]]
    tx = [_text(b).strip() for b in bl if b["t"] in ("p", "h")]
    if not tx:
        return False
    spaced = sum(1 for t in tx if is_spaced(t))
    pagehead = sum(1 for t in tx if re.fullmatch(r"\d{1,3}\s+chapter\s+\d{1,2}", t, re.I) or re.fullmatch(r"[\divxlc]{1,4}", t, re.I))
    words = sum(len(t.split()) for t in tx)
    return (len(chapters) <= 2 and words > 20000) or (spaced + pagehead) / len(tx) > 0.03


def repair(chapters, log=print, captions="before"):
    bl = [b for c in chapters for b in c["blocks"]]
    voc = vocab_of(bl)
    entries, toc_s, toc_e = parse_contents(bl)
    starts = find_starts(bl, entries, toc_e) if entries else []
    log(f"repair: contents entries {len(entries)}, found in the body {len(starts)}: " + "; ".join(t for _, t, _, _ in starts))
    if len(starts) < 2:
        starts = [(0, chapters[0]["title"] if chapters else "Book", 0, "chapter")]
    # running heads: short lines with a page number, counted by their letters
    heads = Counter()
    for b in bl:
        t = _text(b).strip()
        if t and len(t.split()) <= 12 and re.search(r"^\s*\d{1,3}\s+\D|\D\s+\d{1,3}\s*$", t):
            heads[letters(re.sub(r"^\s*\d+\s+|\s+\d+\s*$", "", collapse(t)))] += 1
    out = []
    for si, (k, title, used, kind) in enumerate(starts):
        end = starts[si + 1][0] if si + 1 < len(starts) else len(bl)
        if kind == "named" and letters(title) == "index":
            continue
        if kind == "chapter" and si + 1 == len(starts):  # after the last chapter: stop at a named end section (index ...)
            for j in range(k + used, end):
                if letters(collapse(_text(bl[j]))) in ("index", "acknowledgments", "acknowledgements") and bl[j]["t"] in ("h", "p"):
                    end = j
                    break
        blocks, chart_zone = [], 0
        for b in bl[k + used:end]:
            t = _text(b).strip()
            if b["t"] in ("h", "p") and re.fullmatch(r"(?i)(chart|figure|exhibit)s?[\dIl]+[-.–][\dIl]+", re.sub(r"\s+", "", t)):
                chart_zone = 8  # the label of a chart that is not in the file: its scale and legend lines follow
                continue
            if chart_zone and b["t"] in ("h", "p"):
                chart_zone -= 1
                if len(t.split()) <= 5 and not END_PUNCT.search(t):
                    continue
                if len(t.split()) > 8:
                    chart_zone = 0
            # running head whose title the OCR misread ("Selling Short: The Les: Traveled Road to Prolils 255")
            if b["t"] in ("h", "p") and len(t.split()) <= 14 and re.search(r"^\s*\d{1,3}\s+\D|\D\s+\d{1,3}\s*$", t):
                core = letters(re.sub(r"^\s*\d+\s+|\s+\d+\s*$", "", t))
                if core == "chapter" or SequenceMatcher(None, core, letters(title)).ratio() >= 0.75:
                    continue
            if b["t"] == "p":  # a paragraph that runs into a chart's credit line and the chart's OCR text: cut it there
                m = re.search(r"\s(C\w{3,6}[EÉ]S[VY]\s+OF\b|CHART\s+\d+\s*[-–]\s*\d+)", t)
                if m and m.start() > 20:
                    b = {**b, "text": t[:m.start()].strip()}
            if not junk(b, voc, heads):
                blocks.append(dict(b))
        for b in blocks:
            if b["t"] in ("h", "p", "cap"):
                b["text"] = fix_words(re.sub(r"\s+", " ", b["text"]).strip(), voc)
        blocks = split_captions(blocks, after=captions == "after")
        blocks = join_paragraphs(blocks)
        blocks = promote_headings(blocks)
        nice = re.sub(r"\s+", " ", fix_words(collapse(title) if is_spaced(title) else title, voc)).strip()
        if kind == "chapter":
            nice = f"Chapter {next(n for kd, n, t in entries if t == title and kd == 'chapter')}: {nice}" if entries else nice
        out.append({"title": nice, "kind": "text" if re.match(r"(?i)(notes|bibliography|glossary)$", title.strip()) else "audio", "blocks": blocks})
    return [c for c in out if any(b["t"] in ("p", "h") for b in c["blocks"])]
