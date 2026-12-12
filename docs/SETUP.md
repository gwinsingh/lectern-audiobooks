# Setting up Lectern

About 15 minutes, most of it downloads. The commands are for Windows PowerShell; on macOS or Linux use
`venv/bin/python` instead of `venv\Scripts\python` (untested there).

## 1. What you need

| | Why | Check |
|---|---|---|
| NVIDIA GPU with a current driver | narration (Kokoro) and podcast transcripts | `nvidia-smi` |
| Python 3.10 or newer | the pipeline | `python --version` |
| Node.js 18 or newer | the server | `node --version` |
| ffmpeg on the PATH | audio encoding, M4B export, lock-screen artwork | `ffmpeg -version` |
| Calibre (optional) | MOBI / AZW3 import | `ebook-convert --version` |

## 2. Get the code

```powershell
git clone https://github.com/gwinsingh/lectern-audiobooks.git lectern
cd lectern
```

## 3. The data folder and the Python environment

Lectern keeps books, audio and progress in a data folder **outside the repository**: `Lectern` in your home folder,
or wherever `LECTERN_HOME` points. A long book takes about 30 MB of audio per hour, so pick a drive with room.

```powershell
$env:LECTERN_HOME = "$HOME\Lectern"          # optional: this is the default
python -m venv "$env:LECTERN_HOME\venv"

# PyTorch with CUDA: pick the index for your CUDA version at https://pytorch.org/get-started/locally/
& "$env:LECTERN_HOME\venv\Scripts\pip" install torch --index-url https://download.pytorch.org/whl/cu124
& "$env:LECTERN_HOME\venv\Scripts\pip" install -r requirements.txt
```

This downloads about 3 GB. The server looks for the environment's Python in `<data folder>/venv`; if yours is
somewhere else, set `PYTHON` to its full path.

## 4. Start it

```powershell
node server\server.js
```

Open <http://127.0.0.1:8780>. The library is empty.

## 5. Add a book

Use **+ Book** in the app, or copy a file into `<data folder>\inbox`. The book appears within a few seconds, and
narration starts in the background. On the laptop GPU it was built on, narration runs at about 15 times real time once
the model is loaded, so a 10-hour book takes roughly 40 minutes. The first run also downloads the Kokoro model
(about 330 MB).

You can listen as soon as the first chapter is ready.

If a file cannot be imported (a scanned PDF with no text, or a file with DRM), its card says why for three days and
the file moves to `inbox\failed`.

## 6. Use it from your phone

The server only listens on this computer. To reach it from a phone, use a private network; the examples use
[Tailscale](https://tailscale.com), installed and signed in on both devices:

```powershell
tailscale serve --bg --https=8443 http://127.0.0.1:8780
```

On the phone, with Tailscale on, open `https://<computer>.<tailnet>.ts.net:8443`, then Share → **Add to Home
Screen**. It opens full screen with lock-screen controls.

There is no login. Read "Security" in the README before you share the address with anyone.

## 7. Start it at logon (Windows, optional)

Create a Task Scheduler task that runs at logon:

- Program: `wscript.exe`
- Arguments: the full path of `scripts\start.vbs`

The server then runs with no window and logs to `<data folder>\state\server.log`.

## Settings

All are environment variables; none is required.

| Variable | Default | What |
|---|---|---|
| `LECTERN_HOME` | `Lectern` in your home folder | the data folder |
| `PORT` | `8780` | the server's port on 127.0.0.1 |
| `PYTHON` | `<data folder>/venv/Scripts/python.exe` (Windows), `venv/bin/python` (others) | the Python that has torch and kokoro |
| `LECTERN_VAULT` | not set | an Obsidian vault's folder. When set, bookmarks and highlights are written there 10 minutes after the last change |
| `LECTERN_VAULT_DIR` | `Reading Notes/Books` | folder inside the vault |
| `LECTERN_URL` | `http://127.0.0.1:8780` | the address used in the vault pages' links back into the player |
| `CHROME_PATH` | found by itself | browser for `scripts/make-icons.js` and the test |

## The pipeline by hand

Run these with the environment's Python (`<data folder>\venv\Scripts\python`):

```
python pipeline/lectern.py import book.epub [--voice am_michael] [--title "…"] [--author "…"] [--priority 30]
python pipeline/lectern.py import book.epub --repair [--captions after]     # PDF- or scan-made EPUBs
python pipeline/lectern.py narrate <book-id> [--force] [--chapters 3,4]
python pipeline/lectern.py samples <book-id>                  # a short clip of each voice
python pipeline/lectern.py work                               # import the inbox, narrate everything pending
python pipeline/lectern.py texts <book-id> <dir>              # chapter text, for writing notes/NNN.json
python pipeline/lectern.py figures <book-id>|--all [--report] # (re)link charts to sentences
python pipeline/lectern.py figpack <book-id> <dir>            # context packets for chart descriptions
python pipeline/lectern.py figdesc <book-id>                  # narrate the written chart descriptions
python pipeline/lectern.py podcast-add <rss-url> [--keep 3]
python pipeline/lectern.py podcasts                           # check all feeds for new episodes
python pipeline/lectern.py m4b <book-id>
python pipeline/lectern.py clean [<book-id>] [--hours 24]     # delete audio no chapter uses any more
```

## Check your install

```
python tests/pdf_figures_test.py
```

It builds a small PDF with charts, imports it into a temporary folder and checks the result. It needs PyMuPDF,
ffmpeg and Chrome or Edge, but no GPU. Expected output: `ok: 3 charts extracted, labelled, linked; …`.

## When something is wrong

| What you see | Try |
|---|---|
| A book stays at "In the queue" | Look at `<data folder>\state\worker.log`. Most often the Python path is wrong (`PYTHON`) or torch has no CUDA: `python -c "import torch; print(torch.cuda.is_available())"` |
| "Could not import" on a PDF | The PDF is a scan with no text layer. Run OCR on it first, then import the result with `--repair` |
| MOBI / AZW3 fails | Install Calibre, so that `ebook-convert` exists |
| The phone shows the app but says the server is out of reach | The computer is asleep, or the private network is off on one side |
| Words are read oddly | Speech rules are in `pipeline/text.py`; after a change, `narrate <id> --force` |
