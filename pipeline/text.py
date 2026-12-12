"""Sentence splitting (display text) and speech normalisation (what the voice reads)."""
import re

ABBR = {"mr", "mrs", "ms", "dr", "st", "jr", "sr", "vs", "etc", "e.g", "i.e", "inc", "ltd", "co", "corp", "no",
        "fig", "figs", "approx", "cf", "vol", "pp", "p", "ch", "ed", "eds", "est", "dept", "u.s", "u.k", "a.m", "p.m",
        "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "mt", "prof", "gen",
        "col", "lt", "sgt", "capt", "rev", "hon", "messrs", "op", "cit", "al"}

_SPLIT = re.compile(r"(?<=[.!?…])([\"'”’)\]]*)\s+(?=[\"'“‘(\[]?[A-Z0-9])")


def split_sentences(text):
    """Split a paragraph into sentences, keeping the original characters (for the read-along display)."""
    parts, start = [], 0
    for m in _SPLIT.finditer(text):
        end = m.end(1)
        left = text[start:end]
        word = re.search(r"([A-Za-z][A-Za-z.]*)\.[\"'”’)\]]*$", left)
        if word:
            w = word.group(1).lower()
            if w in ABBR or (len(w) == 1 and w.isalpha()):   # "Mr." / initials "J. D. Schwager"
                continue
        parts.append(left.strip())
        start = m.end()
    tail = text[start:].strip()
    if tail:
        parts.append(tail)
    # very long sentences are fine for the voice (it chunks), but give the reader smaller highlights
    out = []
    for s in parts:
        if len(s) > 420:
            chunks = re.split(r"(?<=[;:])\s+", s)
            out.extend(c for c in chunks if c)
        else:
            out.append(s)
    return [s for s in out if re.search(r"\w", s)]


_REPL = [
    (r"\be\.g\.,?", "for example,"),
    (r"\bi\.e\.,?", "that is,"),
    (r"\betc\.", "et cetera."),
    (r"\bvs\.?(?=\s)", "versus"),
    (r"\bcf\.", "compare"),
    (r"\bapprox\.", "approximately"),
    (r"\bFig\.\s*", "Figure "),
    (r"\bNo\.\s*(?=\d)", "number "),
    (r"\bpp?\.\s*(?=\d)", "page "),
    (r"\bCh\.\s*(?=\d)", "chapter "),
    (r"\bU\.S\.(?=\s+[a-z])", "U.S"),
    (r"\bS&P\b", "S and P"),
    (r"\bP&L\b", "P and L"),
    (r"\bR&D\b", "R and D"),
    (r"\bM&A\b", "M and A"),
    (r"\bQ&A\b", "Q and A"),
    (r"\bAT&T\b", "A T and T"),
    (r"(?<=\w)\s*&\s*(?=\w)", " and "),
]


_CUR = {"$": ("dollar", "dollars", "cent", "cents"), "£": ("pound", "pounds", "penny", "pence"), "€": ("euro", "euros", "cent", "cents")}
_SCALE = {"k": "thousand", "m": "million", "mm": "million", "mn": "million", "b": "billion", "bn": "billion", "t": "trillion",
          "thousand": "thousand", "million": "million", "billion": "billion", "trillion": "trillion"}


def _money(m):
    sign, sym, num, scale = m.group(1), m.group(2), m.group(3), (m.group(4) or "").lower()
    one, many, sub1, subn = _CUR[sym]
    pre = "minus " if sign else ""
    if scale:
        return f"{pre}{num} {_SCALE[scale]} {many}"
    whole, _, frac = num.partition(".")
    unit = one if whole.replace(",", "") == "1" else many
    if frac and frac.strip("0"):
        if len(frac) == 2:
            c = int(frac)
            if whole in ("0", ""):
                return f"{pre}{c} {sub1 if c == 1 else subn}"
            return f"{pre}{whole} {unit} and {c} {sub1 if c == 1 else subn}"
        return f"{pre}{num} {many}"
    return f"{pre}{whole} {unit}"


_UNITS = [(r"kg", "kilograms"), (r"km", "kilometres"), (r"lbs?", "pounds"), (r"bps", "basis points"), (r"bp", "basis points"),
          (r"mph", "miles per hour"), (r"ft", "feet"), (r"cm", "centimetres"), (r"mm", "millimetres")]


def _clock(m):
    h, mm, rest = m.group(1), m.group(2), m.group(3) or ""
    if mm == "00":
        return f"{h}{rest}" if rest else f"{h} o'clock"
    return f"{h} {'oh ' + mm[1] if mm[0] == '0' else mm}{rest}"


SMALL = {"a", "an", "the", "and", "but", "or", "nor", "for", "so", "yet", "as", "at", "by", "in", "of", "on", "to", "up", "is", "it", "vs"}


ACRO = {"CEO", "CFO", "USA", "DAX", "FTSE", "NYSE", "SEC", "FED", "FOMC", "ETF", "IPO", "GDP", "CPI", "ATR", "VWAP", "EMA", "SMA",
        "RSI", "MACD", "LTCM", "IBM", "NBA", "MBA", "PHD", "UK", "US", "EU", "NY", "TV", "AI", "OK", "II", "III", "IV", "VI", "VII",
        "VIII", "IX", "XI", "XII", "XIII", "XIV", "S", "P", "CNBC", "NASDAQ", "MIT", "NYU", "LSE", "CFA", "CTA", "PNL", "I"}


def _title(m):
    w = m.group(0)
    if w in ACRO:
        return w
    if w.lower() in SMALL and m.start() > 0:
        return w.lower()
    return w[0] + w[1:].lower()


_NUMW = {1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven", 8: "eight", 9: "nine", 10: "ten",
         11: "eleven", 12: "twelve", 13: "thirteen", 14: "fourteen", 15: "fifteen"}
_DEN = {2: ("half", "halves"), 4: ("quarter", "quarters"), 8: ("eighth", "eighths"), 16: ("sixteenth", "sixteenths"), 32: ("thirty-second", "thirty-seconds")}
_VULGAR = {"½": "1/2", "¼": "1/4", "¾": "3/4", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8"}


def _frac_words(n, d):
    if d == 2 and n == 1:
        return "a half"
    one, many = _DEN[d]
    return f"{'one' if n == 1 else _NUMW[n]} {one if n == 1 else many}"


def _fractions(s):
    """Price fractions as said aloud: '22 3/8' -> '22 and three eighths', '29½' -> '29 and a half', '3/4' -> 'three quarters'.
    Only halves .. thirty-seconds with a proper numerator, and never inside dates or longer slash runs (9/18/08)."""
    s = re.sub(r"(\d)?\s?([½¼¾⅛⅜⅝⅞])", lambda m: (m.group(1) + " " if m.group(1) else "") + _VULGAR[m.group(2)], s)

    def mixed(m):
        n, d = int(m.group(2)), int(m.group(3))
        return f"{m.group(1)} and {_frac_words(n, d)}" if d in _DEN and 0 < n < d else m.group(0)

    def alone(m):
        n, d = int(m.group(1)), int(m.group(2))
        return _frac_words(n, d) if d in _DEN and 0 < n < d else m.group(0)
    s = re.sub(r"(?<![\d/.])(\d+) (\d{1,2})/(\d{1,2})(?![\d/])", mixed, s)
    s = re.sub(r"(?<![\d/.])(\d{1,2})/(\d{1,2})(?![\d/])", alone, s)
    return s


def speakable(text, heading=False):
    s = text
    s = s.replace("­", "").replace("​", "")
    s = re.sub(r"https?://\S+|www\.\S+", lambda m: re.sub(r"^(https?://)?(www\.)?", "", m.group(0)).rstrip("/.)").replace(".", " dot "), s)
    s = re.sub(r"\[\d{1,3}\]", "", s)                       # [12] citation marks
    s = s.replace("−", "-")                             # unicode minus
    s = _fractions(s)                                    # 22 3/8 -> 22 and three eighths (old stock prices), ½
    s = re.sub(r"\b((?:chart|figure|exhibit|table|fig\.)s?\s+\d+)\s?[-–]\s?(\d+)", r"\1 \2", s, flags=re.I)  # Chart 3-21: not "3 to 21"
    s = re.sub(r"\b(charts?|figures?)\s+(\d+ \d+)\s+and\s+(\d+)[-–](\d+)", r"\1 \2 and \3 \4", s, flags=re.I)  # "Charts 6-16 and 6-17"
    s = re.sub(r"(?<=\w)\s*→\s*(?=\w)", " to ", s)       # 1 → 9 October, June → September (trading notes)
    s = re.sub(r"\s*[→←⇒]\s*", ", ", s)
    s = re.sub(r"\s+·\s+", ", ", s)                      # "A · B" separators
    s = re.sub(r"(?<![\w.])([-+])?(\d+(?:\.\d+)?)R(?![A-Za-z])", lambda m: ("minus " if m.group(1) == "-" else "plus " if m.group(1) == "+" else "") + m.group(2) + " R", s)  # -5.1R
    s = re.sub(r"(?<=\d)\s*[–—-]\s*(?=\d)", " to ", s)   # 2010–2012, 5-10
    s = re.sub(r"\s*[—–]\s*", ", ", s)            # dashes -> pause
    s = re.sub(r"\s*…\s*|\.\.\.", "... ", s)
    s = s.replace("“", '"').replace("”", '"').replace("‘", "'").replace("’", "'")
    for pat, rep in _REPL:
        s = re.sub(pat, rep, s)
    s = re.sub(r"(?:(?<![\w.])(-)\s?)?([$£€])\s?(\d[\d,]*(?:\.\d+)?)(?:\s?(thousand|million|billion|trillion|bn|mn|mm|[kmbt])\b)?", _money, s, flags=re.I)
    for u, w in _UNITS:
        s = re.sub(r"(?<=\d)\s?" + u + r"\b", " " + w, s)
    s = re.sub(r"\b(\d{1,2}):(\d{2})\b(\s?[ap]\.?m\.?)?", _clock, s, flags=re.I)
    s = re.sub(r"\b(\d{1,2}):(\d{1,2})\b", r"\1 to \2", s)     # ratios 2:1
    # SHOUTED words (headings, emphasis) -> normal case, so they are read as words not spelled out.
    caps = re.findall(r"\b[A-Z]{2,}\b", s)
    words = re.findall(r"\b[A-Za-z]+\b", s)
    if heading or (words and len(caps) / len(words) > 0.6):
        s = re.sub(r"\b[A-Z][A-Z']*\b", _title, s)
    if heading and not re.search(r"[.!?:]$", s):
        s += "."
    s = re.sub(r"\s+", " ", s).strip()
    return s
