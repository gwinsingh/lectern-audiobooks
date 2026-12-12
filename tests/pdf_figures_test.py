r"""Regression test for PDF chart extraction + figure linking (no book content needed).

Builds a 3-chapter "chart book" PDF with headless Chrome (vector candlestick charts with axis labels, a caption under
each chart, a sentence that runs across the chart, a framed rule box that must NOT become a figure), imports it into a
throwaway LECTERN_HOME and checks the result. Run with the Lectern venv's Python (needs PyMuPDF and Chrome or Edge;
set CHROME_PATH if the browser is not in a usual place):
    python tests/pdf_figures_test.py
"""
import json, os, random, shutil, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CHROME = next((p for p in [os.environ.get("CHROME_PATH", ""), r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                           r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                           r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                           "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                           "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"] if p and os.path.exists(p)), None)


def candles(n=40, w=520, h=240):
    random.seed(n); p = 100; out = []; xs = w / n
    vals=[]
    for i in range(n):
        o=p; c=p+random.uniform(-2,2.4); hi=max(o,c)+random.uniform(0,1.5); lo=min(o,c)-random.uniform(0,1.5); p=c; vals.append((o,hi,lo,c))
    mn=min(v[2] for v in vals); mx=max(v[1] for v in vals); Y=lambda v: h-20-(v-mn)/(mx-mn)*(h-40)
    for i,(o,hi,lo,c) in enumerate(vals):
        x=20+i*xs*0.95
        out.append(f'<line x1="{x+4}" x2="{x+4}" y1="{Y(hi):.1f}" y2="{Y(lo):.1f}" stroke="#000"/>')
        out.append(f'<rect x="{x}" width="8" y="{min(Y(o),Y(c)):.1f}" height="{abs(Y(o)-Y(c))+0.5:.1f}" fill="{"#fff" if c>o else "#000"}" stroke="#000"/>')
    out.append(f'<text x="{w-90}" y="30" font-size="11">Breakout</text><text x="10" y="{h-4}" font-size="9">Jan</text><text x="{w/2}" y="{h-4}" font-size="9">Feb</text>')
    out.append(f'<line x1="20" x2="{w}" y1="{Y(mx-1):.1f}" y2="{Y(mx-1):.1f}" stroke="#888" stroke-dasharray="4 3"/>')
    return f'<svg width="{w}" height="{h}" viewBox="0 0 {w} {h}">{"".join(out)}</svg>'


def build_html():
    para = lambda k: "<p>" + " ".join(f"The trader watched the tape for signs of strength number {k}{j}, waiting for buyers to step in at the level they had marked before the open." for j in range(4)) + "</p>"
    body = []
    for ch in range(1, 4):
        body.append(f'<h1 style="page-break-before:always">Chapter {ch}: Reading the Flag</h1>')
        body += [para(ch * 10 + i) for i in range(3)]
        body.append(f'<p>As Figure {ch}.1 shows, the stock coiled in a tight flag before it broke out on rising volume, and the first pullback held the</p>')
        body.append(f'<figure style="margin:14px 0">{candles()}<figcaption style="font-size:10pt"><b>Figure {ch}.1</b> A bull flag on the daily chart</figcaption></figure>')
        body.append('<p>breakout level, which is exactly where the risk was defined.</p>')
        body += [para(ch * 10 + 5 + i) for i in range(4)]
        body.append('<div style="border:1px solid #000;padding:10px;margin:10px 0"><b>Rule</b> Never add to a loser. ' + 'Size down when the market is choppy and you are not in sync with it. ' * 6 + '</div>')
        body += [para(ch * 10 + 9)]
    return f'<!doctype html><html><head><meta charset="utf-8"><title>Flag Book</title><style>body{{font:11pt Georgia;margin:40px}} h1{{font-size:20pt}}</style></head><body>{"".join(body)}</body></html>'


def main():
    if not CHROME:
        sys.exit("needs Chrome or Edge")
    tmp = Path(tempfile.mkdtemp(prefix="lectern-figtest-"))
    try:
        (tmp / "flag.html").write_text(build_html(), encoding="utf-8")
        subprocess.run([CHROME, "--headless=new", "--disable-gpu", f"--user-data-dir={tmp / 'prof'}", "--no-pdf-header-footer",
                        f"--print-to-pdf={tmp / 'flag.pdf'}", (tmp / "flag.html").as_uri()], capture_output=True, timeout=120)
        env = dict(os.environ, LECTERN_HOME=str(tmp / "home"))
        py = [sys.executable, str(ROOT / "pipeline" / "lectern.py")]
        subprocess.run(py + ["import", str(tmp / "flag.pdf")], env=env, check=True, capture_output=True)
        lib = tmp / "home" / "library"
        bid = next(lib.iterdir()).name
        figs = json.loads((lib / bid / "figs.json").read_text(encoding="utf-8"))["figs"]
        assert len(figs) == 3, f"expected 3 charts, got {len(figs)}"
        for k, f in enumerate(figs, 1):
            assert f["label"] == f"Figure {k}.1", f["label"]
            assert f["mentions"] and f["from"] <= f["mentions"][0], f
            assert f.get("sq"), "no lock-screen artwork"
            ch = json.loads((lib / bid / "ch" / f"{f['ch']:03d}.json").read_text(encoding="utf-8"))
            text = " ".join(s["x"] for s in ch["sents"])
            assert "Jan Feb" not in text and "Breakout" not in text, "chart labels leaked into the narration"
            assert "held the breakout level, which" in text, "the sentence across the chart was not rejoined"
            assert "Never add to a loser" in text, "the framed rule box was taken for a figure"
            assert sum(1 for b in ch["blocks"] if b["t"] == "img") == 1
        print("ok: 3 charts extracted, labelled, linked; labels not narrated; rule box kept as text")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
