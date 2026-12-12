# Lectern

A private, self-hosted audiobook maker and player for books you already have as files.
Drop in an EPUB, PDF, MOBI or AZW3, and Lectern:

1. **imports** it: chapters, headings, images, captions and tables, with the front matter (cover, copyright,
   contents, index) left out. PDF and MOBI/AZW3 are first converted to a clean EPUB;
2. **prepares the text for speech**: money, units, times, dashes, abbreviations and SHOUTED headings are rewritten so
   the voice reads them naturally (the text you see is untouched);
3. **narrates** it on your own GPU with [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (open weights, runs
   locally; nothing leaves the machine), one sentence at a time, so **every sentence has an exact start and end time**;
4. **plays** it in a web app made for the phone, with **read-along** text: the sentence being spoken is highlighted
   and followed, and a tap on any sentence jumps there.

| Library | Read-along player |
|---|---|
| ![Library](docs/screenshots/library.png) | ![Player with read-along text and a chart](docs/screenshots/player.png) |

The book in the screenshots is a made-up sample built by the test suite.

**Use it only with books you own and that have no DRM.** Lectern does not remove DRM. Books, audio and everything
you add stay in a data folder on your computer; the repository holds code only.

## Requirements

- An **NVIDIA GPU** with CUDA for narration (about 4 GB of memory is enough). Importing and playing need no GPU.
- **Python 3.10+**, **Node.js 18+**, **ffmpeg** on the PATH.
- Optional: [Calibre](https://calibre-ebook.com) for MOBI / AZW3, Chrome or Edge for the icon script and the test.
- Developed and used on **Windows 10/11, on one machine**. The code avoids Windows-only paths, but macOS and Linux
  are untested.

Setup takes about 15 minutes: **[docs/SETUP.md](docs/SETUP.md)**.

## Player features

- Read-along highlighting with auto-follow (pauses for 8 s when you scroll; a "Back to narration" pill returns).
- Tap a sentence to play from it; long-press for highlight, highlight with a note, copy, play from here.
- Skip back / forward (default 10 s; 5/10/15/30 and 10/15/30/60 in settings).
- Speed 0.5×–3.0× in 0.05× steps, remembered per book, pitch preserved.
- Resume where you left off, on any device. Progress is saved in the browser every 2 s and on the server every 10 s
  and on pause; the newer copy wins.
- Smart rewind: after a pause of over 1 min / 5 min / 1 h, playback restarts 2 / 5 / 10 s earlier.
- Chapter list with durations at the current speed; time left in the chapter and in the book.
- Sleep timer (5–60 min or end of chapter).
- Bookmarks and highlights with notes, listed per book, and optionally **exported to an Obsidian vault** (one page per
  book; each highlight links back to its sentence in the player).
- **Chapter notes**: if `library/<id>/notes/NNN.json` exists (`{summary, points[]}`), the player shows an "In this
  chapter" summary and a "Previously…" recap when a book is reopened after 12 h. Lectern does not write the notes;
  `lectern.py texts` dumps the chapter text so that you, or a model you choose, can.
- **Podcasts**: paste an RSS URL. New episodes are downloaded and transcribed with faster-whisper on your machine, so
  episodes get the same read-along player.
- **Download as M4B**: one file with chapter marks and cover, for other audiobook apps.
- **Charts in sync with the narration**, for chart-heavy books. `pipeline/figures.py` links every figure to the
  sentences that discuss it. While the narration is inside that range and the chart is not on screen, a dock pins it
  above the text. A viewer zooms (pinch, drag, double-tap) and keeps playing. A "figure tour" plays only the chart
  discussions, back to back. The lock screen shows the chart as artwork while it is discussed.
- **Spoken chart descriptions** (optional): `lectern.py figpack` writes one context packet per chart;
  someone (or a model that can look at images) writes a short description following
  [docs/chart-descriptions.md](docs/chart-descriptions.md); `lectern.py figdesc` narrates them in the book's voice.
- **Repair for PDF- or scan-made EPUBs** (`pipeline/repair.py`): chapters from the book's own contents page, running
  heads and page numbers dropped, page-split paragraphs and split words joined, common OCR errors fixed.
- **PDF charts**: images and vector-drawn charts on PDF pages become pictures; their axis labels are not narrated.
- Lock-screen and headphone controls, narrator voice picker with samples, light / sepia / dark themes, five text
  sizes, and a home-screen app (PWA) that still opens, and says so, when the server is out of reach.
- **Article shelves**: books of type `article` are grouped in folders on an "Articles" page with search and a heard /
  not heard filter. This release ships no article importer; [docs/ARTICLES.md](docs/ARTICLES.md) describes the fields
  if you want to write one.

## Layout

```
pipeline/            Python
  lectern.py         CLI: import / narrate / samples / work (queue worker) / texts / figpack / figdesc / m4b / clean
  epub.py            EPUB -> chapters of blocks (standard library only)
  convert.py         PDF (PyMuPDF) and MOBI/AZW3 (Calibre's ebook-convert) -> EPUB
  repair.py          PDF/scan-made EPUBs: chapters, running heads, split words, OCR fixes
  figures.py         links figures to the sentences that discuss them
  podcast.py         RSS feed -> "book" of episodes; download + faster-whisper transcript
  text.py            sentence splitting + speech normalisation
server/server.js     Node, no dependencies: app, library files (HTTP Range for audio), progress, marks, upload
app/                 the player (plain JavaScript PWA)
scripts/             make-icons.js, vault-export.js (marks -> Obsidian), start.vbs (hidden start on Windows)
tests/               pdf_figures_test.py: builds a chart-book PDF, imports it, checks extraction and linking
docs/                SETUP.md, ARTICLES.md, chart-descriptions.md
```

The data folder (`LECTERN_HOME`, default `Lectern` in your home folder):

```
venv/                       the Python environment (if you put it here)
inbox/                      drop books here; imported ones move to inbox/done, failures to inbox/failed
library/<book-id>/
  book.json                 metadata + chapter list + voice
  ch/NNN.json               {title, blocks[], sents[{x: display, sp: spoken, a: start s, b: end s}], audio, dur}
  audio/NNN.m4a             AAC 64 kb/s mono 24 kHz
  img/, cover.jpg, samples/, marks.json, figs.json, notes/, export/
state/progress.json         where you are in each book
state/worker.log, server.log
```

## Security

- The server listens on `127.0.0.1` only and has **no login**. Anyone who can reach it can read your books and add
  files. Do not expose it to the internet.
- To use it from your phone, put it on a private network. With [Tailscale](https://tailscale.com):
  `tailscale serve --bg --https=8443 http://127.0.0.1:8780`, then open
  `https://<computer>.<tailnet>.ts.net:8443` and add it to the Home Screen. Do not use Funnel.
- The server does not check the `Host` or `Origin` header. Treat every device on that private network as trusted.

## API

| Method | Path | |
|---|---|---|
| GET | `/api/books` | library list with status + progress |
| GET | `/api/books/:id` | book.json + status + samples + chapter notes |
| GET/PUT/DELETE | `/api/progress/:id` | `{ch, t, speed, updated, device}`; PUT keeps the newer `updated` |
| GET/POST/PATCH/DELETE | `/api/marks/:id` | bookmarks and highlights |
| POST | `/api/voice/:id` | `{voice}`: sets the voice and re-narrates |
| POST | `/api/upload?name=x.epub` | raw body (.epub / .pdf / .mobi / .azw3) -> inbox, imported at once |
| POST | `/api/podcast` | `{url}` RSS: subscribe |
| POST | `/api/export/:id` | marks -> Obsidian now (409 when no vault is set) |
| POST | `/api/m4b/:id` | build or reuse the M4B, returns `{url}` |
| POST | `/api/work` | start the worker |
| GET | `/api/search?q=`, `/api/shelves` | article search and folder summaries |
| GET | `/lib/:id/...` | chapter JSON, audio (Range), images, cover, samples |

Deep link to a sentence: `#/book/<id>/<chapter>/<sentence>`.

## Licence

Lectern is free software under the **GNU Affero General Public License, version 3** ([LICENSE](LICENSE)).

The reason is one dependency: PDF import uses [PyMuPDF](https://pymupdf.readthedocs.io), which is AGPL-3.0 (or a
commercial licence from Artifex). If you run a modified Lectern as a service for other people, the AGPL asks you to
offer them your source.

Other parts it uses, none bundled here: Kokoro (Apache-2.0), faster-whisper (MIT), PyTorch (BSD-style), ffmpeg and
Calibre (run as separate programs). Voices and models are downloaded by those libraries on first use, under their own
licences.
