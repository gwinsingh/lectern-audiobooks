# Lectern

**Turn any book you own into an audiobook you can read along with.**
Narrated on your own GPU. Played on your phone. Nothing leaves your machine.

![Library, read-along player, "Previously…" recap, and a chart pinned while it is discussed](docs/screenshots/hero.png)

Drop in an EPUB, PDF, MOBI or AZW3. A few minutes later you are listening, and the sentence being spoken is
highlighted on the page as it is read.

- **No subscription and no cloud.** The voice is [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M), an open
  model that runs on your own graphics card.
- **Fast.** About 15 times real time on a laptop GPU: a 10-hour book is ready in roughly 40 minutes, and you can start
  listening after the first chapter.
- **Every sentence is timed.** Tap any sentence to jump there. Highlight it, add a note, link straight to it.
- **It remembers where you were, and what was going on.** Come back after a few days and it tells you.
- **It is an app on your phone.** Add it to the Home Screen on iPhone or Android and it opens full screen, with
  lock-screen and headphone controls.

> Use it with books you own that have no DRM. Lectern does not remove DRM, and your books, audio and notes never
> leave the data folder on your computer. This repository holds code only.

## What it is like to use

### Read along, or just listen

<img src="docs/screenshots/phone-player.png" width="300" align="right" alt="The player: the sentence being read is highlighted">

The text follows the voice. Scroll away to reread something and the narration carries on; a "Back to narration" pill
brings you back.

- Tap a sentence to play from it. Long-press to highlight it, add a note, or copy it.
- Speed from 0.5× to 3.0× in 0.05× steps, remembered per book, with the pitch kept natural.
- Skip back and forward, a sleep timer, chapter list with the time left at your speed.
- Fifteen narrator voices with samples. Change your mind and the book is re-narrated in the background.
- Light, sepia and dark themes; five text sizes.

<br clear="right">

### Pick up the thread after a break

<img src="docs/screenshots/phone-recap.png" width="300" align="right" alt="The Previously… recap shown when a book is reopened">

Most audiobooks drop you back mid-sentence with no idea what was happening. Lectern does three things instead.

- **"Previously…"** When you reopen a book after 12 hours or more (you choose the gap), a recap pops up: the summaries
  of the last two chapters, the summary of the one you are in, and the last sentences you heard.
- **Play from a few sentences back.** One button on that recap starts three sentences earlier, so you hear your way
  back into the context.
- **Smart rewind.** After a shorter pause, playback restarts a little earlier by itself: 2 seconds after a minute,
  5 after five minutes, 10 after an hour.

Your place is saved on the phone every 2 seconds and on the server every 10, so any device resumes where another
stopped.

<br clear="right">

### Chapter summaries, written once

Each chapter can carry an "In this chapter" note at the top: a short summary and its key points. The same notes feed
the recap above.

The notes are made **once per book** and kept as small files next to it. `lectern.py texts <book>` writes out the
chapter text; you, or an AI model you choose, write a summary per chapter; Lectern shows them from then on. Lectern
itself calls no AI service, so a book with no notes simply has no summaries.

### Pictures and charts stay with the words

<img src="docs/screenshots/phone-figure.png" width="300" align="right" alt="A figure next to the passage that discusses it">

In an ordinary audiobook, "as Figure 4.1 shows" is where you lose the thread. Lectern links every figure to the
sentences that discuss it.

- While the narration is talking about a figure that has scrolled away, the figure is pinned above the text.
- Tap it to zoom, with the audio still playing and the current sentence as a subtitle.
- A gallery lists every figure in the book, and a "figure tour" plays only the passages about them.
- With the phone locked, the lock screen shows the figure being discussed.
- Charts drawn inside a PDF are pulled out as pictures, and their axis labels are not read aloud.

This was built for chart-heavy trading books, and it works for any book with labelled figures.

<br clear="right">

### An app on your Home Screen

<img src="docs/screenshots/phone-home.png" width="300" align="right" alt="Illustration: Lectern's icon on a phone home screen">

Lectern is a progressive web app, so there is nothing to install from a store.

- **iPhone:** open it in Safari, tap Share, then **Add to Home Screen**.
- **Android:** open it in Chrome, open the menu, then **Add to Home screen**.

It then opens full screen like any other app, with play, pause, skip and scrubbing on the lock screen and from
headphones.

**It works offline.** The app opens at once from the phone, even when your computer is asleep or out of reach, with
your library, covers and a note that the server can't be reached. Download a book (⋯ › Download to this phone) or a
whole folder of articles and it plays with no connection; the book you are playing also keeps its current and next
chapter on the phone, so a dropped connection does not stop it. Your place and your marks are sent back when the
server answers again. Downloads, their sizes and the space used are under Aa › Downloads & storage. Details and
iOS limits: [docs/OFFLINE.md](docs/OFFLINE.md).

*The home screen on the right is an illustration, not a real phone.*

<br clear="right">

### And also

- **Podcasts.** Paste an RSS address. New episodes are downloaded and transcribed on your machine, so they get the
  same read-along player.
- **Bookmarks and highlights** with notes, per book. Optionally written to an Obsidian vault, one page per book, with
  each highlight linked back to its sentence.
- **M4B export.** One file with chapter marks and cover, for any other audiobook app.
- **Text made for the ear.** Money, units, times, dashes, abbreviations and SHOUTED HEADINGS are rewritten for the
  voice, while the text you see is untouched.
- **Repair for scanned books.** Running heads, page numbers, split words and common OCR errors are cleaned up, and
  chapters are rebuilt from the book's own contents page.
- **Spoken chart descriptions** (optional), narrated in the book's voice. See
  [docs/chart-descriptions.md](docs/chart-descriptions.md).
- **Article shelves** for short pieces. See [docs/ARTICLES.md](docs/ARTICLES.md).

## Get started

You need an NVIDIA GPU (about 4 GB of memory is enough), Python 3.10+, Node.js 18+ and ffmpeg.

```
git clone https://github.com/gwinsingh/lectern-audiobooks.git lectern
cd lectern
node server/server.js
```

The full walk-through, including the Python environment, takes about 15 minutes: **[docs/SETUP.md](docs/SETUP.md)**.

Need a first book? [Project Gutenberg](https://www.gutenberg.org) and [Standard Ebooks](https://standardebooks.org)
have thousands of free public-domain EPUBs.

Developed and used on Windows 10/11, on one machine. The code avoids Windows-only paths, but macOS and Linux are
untested. Importing and playing need no GPU; only narration does.

## About the screenshots

- *Reminiscences of a Stock Operator* (1923) and *The Adventures of Sherlock Holmes* (1892) are public-domain texts
  from Project Gutenberg. Their covers were drawn for these screenshots.
- *Small Hinges* by "Mara Ellison" is not a real book. Its three short chapters, its figure and its chapter notes were
  written for this README, to show the summaries and the figure features without using anyone's copyrighted text.

## How it is put together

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
app/                 the player (plain JavaScript PWA, no build step)
scripts/             make-icons.js, vault-export.js (marks -> Obsidian), start.vbs (hidden start on Windows)
tests/               pdf_figures_test.py: builds a chart-book PDF, imports it, checks extraction and linking
docs/                SETUP.md, ARTICLES.md, chart-descriptions.md
```

The data folder (`LECTERN_HOME`, default `Lectern` in your home folder):

```
inbox/                      drop books here; imported ones move to inbox/done, failures to inbox/failed
library/<book-id>/
  book.json                 metadata + chapter list + voice
  ch/NNN.json               {title, blocks[], sents[{x: display, sp: spoken, a: start s, b: end s}], audio, dur}
  audio/NNN.m4a             AAC 64 kb/s mono 24 kHz (about 30 MB per hour)
  notes/NNN.json            {summary, points[]}: the chapter notes
  img/, cover, samples/, marks.json, figs.json, export/
state/progress.json         where you are in each book
```

## Security

- The server listens on `127.0.0.1` only and has **no login**. Anyone who can reach it can read your books and add
  files. Do not expose it to the internet.
- To use it from your phone, put it on a private network. With [Tailscale](https://tailscale.com):
  `tailscale serve --bg --https=8443 http://127.0.0.1:8780`, then open `https://<computer>.<tailnet>.ts.net:8443`.
  Do not use Funnel.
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
| GET | `/api/offline/:id` | everything a book needs offline: `{id, title, bytes, files: [{u, n}]}` |
| GET | `/thumb/:id` | small cover for the library grid |
| GET | `/api/ping` | reachability check for the app |

Deep link to a sentence: `#/book/<id>/<chapter>/<sentence>`.

## Licence

Lectern is free software under the **GNU Affero General Public License, version 3** ([LICENSE](LICENSE)).

The reason is one dependency: PDF import uses [PyMuPDF](https://pymupdf.readthedocs.io), which is AGPL-3.0 (or a
commercial licence from Artifex). If you run a modified Lectern as a service for other people, the AGPL asks you to
offer them your source.

Other parts it uses, none bundled here: Kokoro (Apache-2.0), faster-whisper (MIT), PyTorch (BSD-style), ffmpeg and
Calibre (run as separate programs). Voices and models are downloaded by those libraries on first use, under their own
licences.
