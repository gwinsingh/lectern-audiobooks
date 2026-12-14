# Offline: opening without the server, downloads, sync

Lectern runs on one computer and is opened from a phone, usually as a Home Screen app. This page covers what works
when the phone cannot reach that computer (no signal, VPN off, computer asleep), and what the app keeps on the phone.

## What was there before

- A service worker cached the app shell, but **network-first with no timeout**. With the network up and the server not
  answering (computer asleep, VPN connected), the phone waited out the TCP timeout on a blank screen, then showed
  "Can't reach the laptop" with nothing to play. Nothing else was cached: no library list, no covers, no audio.
- No downloads. Progress written while offline was kept on the phone but sent only by the next save that worked.
  Marks could not be made offline.

## Design

The rule: **open instantly from the phone, refresh from the server in the background, and keep big files only when the
user asks for them.**

| What | Where on the phone | Policy | Size |
| --- | --- | --- | --- |
| App shell (page, script, styles, icons) | `lectern-shell-<build>` | cache-first, refreshed when the app changes | ~0.5 MB |
| Library list, shelves, book and chapter JSON | `lectern-data` | network-first, 3 s timeout, then the last copy | ≤ 600 entries |
| Covers (thumbnails), figure images | `lectern-img` | cache-first | ≤ 300 entries, ~5 MB |
| The playing book's current + next chapter | `lectern-ahead` | fetched while online | ≤ 4 audio files |
| Downloaded books | `lectern-dl` | only what the user downloads | shown in the app |
| Progress / marks not yet on the server | localStorage | sent when the server answers | tiny |

### Instant start
- The service worker answers the page and the app files from its cache at once, and refreshes them in the background.
  The server stamps `sw.js` with a hash of the app files, so any change installs a new worker. The app reloads itself
  when the new worker takes over, but only while nothing is playing.
- The library, the articles hub and the shelf pages render the **last copy** of `/api/books` straight away, then
  re-render when the fresh list arrives and differs. This also makes every start faster online, not only offline.
- After a request fails or times out, the worker answers from its cache for 15 s instead of waiting on each request.
- `/api/ping` (4 s timeout) decides whether to show the offline bar. Tapping the bar checks again; so does coming
  back to the app.

### Covers and first screen
- `/thumb/<id>` serves the cover as is up to 150 KB; bigger covers are scaled once to 360 px wide with ffmpeg
  (`cover.thumb.jpg`, ~20-75 KB instead of up to 1.2 MB). The library uses thumbnails; the lock screen keeps the full cover.
- The first six covers load at once (`loading` not lazy), so the first screen is always in the image cache for the
  next offline start; the rest load lazily as they scroll in.
- Text responses over 1 KB are gzipped (`/api/books` ~130 KB to ~30 KB).
- The app no longer fetches every in-progress book's details at start to work out library percentages: the list already
  carries the seconds listened.

### Downloads
- Book menu (⋯) › **Download to this phone**; an article folder has **Save folder to this phone**. The size is asked
  before anything over 150 MB. Downloaded items carry a ⤓ badge; offline, items not on the phone are dimmed.
- `/api/offline/<id>` lists every URL the player needs (book and chapter JSON, the audio of ready chapters taken from
  the chapter files so stale audio from an older voice is skipped, figures, chart descriptions and their audio, cover)
  with sizes. The app fetches the missing files two at a time into `lectern-dl`, with a `/__dl/<id>` record per book.
- **Resumable**: iOS stops scripts when the app goes to the background, so an interrupted download is carried on the
  next time the app is open and the server answers. Downloaded books are re-checked about twice a day (and when opened,
  at most every 10 min): new chapters are fetched, files an update no longer lists are deleted.
- Before downloading, `navigator.storage.estimate()` must show room for the book plus 50 MB, and
  `navigator.storage.persist()` is requested.
- Aa › **Downloads & storage**: every download with its size, remove one or all, total use and the room left, whether
  the storage is protected, and "Clear cached covers & lists".

### Playback offline
- A chapter on the phone (downloaded, or in the current/next cache) plays from a **blob URL** made from the cached file.
  iOS asks for audio in byte ranges (`bytes=0-1` first) and wants `206` answers. A blob needs none, so playback does
  not depend on the service worker getting ranges right. The worker can also answer ranges from its cache (chart
  descriptions use that path).
- While a book that isn't downloaded plays online, the current and next chapters are fetched into `lectern-ahead`
  (at most 4 files, skipped when the phone asks to save data). From the second chapter on, the book plays from the
  phone, so a dropped connection doesn't stop it, and a short trip offline can carry on into the next chapter.

### Sync
- Progress is saved on the phone every 2 s as before; a server save that fails marks the book "dirty", and dirty books
  are sent when `/api/ping` answers. The server keeps the newest by the phone's timestamp, as before.
- A mark made offline is kept on the phone (`local-…` id) and posted later. Removing a server mark needs the server.

## iOS limits (Home Screen web app)
- **Quota**: since iOS 17 an origin may use up to about 60% of the disk; a Home Screen app counts like Safari.
- **Eviction**: storage of a site not used for a while, or under storage pressure, can be cleared unless it is
  persistent. WebKit grants `persist()` by heuristics (being a Home Screen app is one of them), and it has been
  reported to return `false` on some versions. The Downloads sheet shows the state. If the downloads are cleared, the
  app notices (no `/__dl` records) and the book is just "not on this phone" again.
- **No background downloads**: there is no Background Fetch on iOS; downloads run while the app is open (see Resumable).
- **Separate storage**: the Home Screen app and Safari have separate storage: download in the one you listen in.
- The service worker and Cache API need HTTPS (or localhost).

## Testing
`tests/offline-e2e.js` (Chrome via Playwright, against a test library) checks: the worker takes control; download; start fully offline
(library in ~70 ms); start with every request hanging, as when the server is asleep (~80 ms); chapter and next
chapter play from blobs offline; progress and a mark queued offline and sent when back online; remove clears the
cache. On a phone: open the app once online (the new worker installs and the app reloads), download a book, switch on
Airplane Mode, then open the app from the Home Screen.

Sources: [WebKit, Updates to Storage Policy](https://webkit.org/?p=14403);
[MDN, Storage quotas and eviction criteria](https://developer.mozilla.org/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria);
[WebKit bug 271401, persist() returns false](https://bugs.webkit.org/show_bug.cgi?id=271401);
[web.dev, Handle range requests in a service worker](https://web.dev/articles/sw-range-requests).
