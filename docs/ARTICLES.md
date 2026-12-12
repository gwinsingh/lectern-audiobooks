# Article shelves

The player can treat short pieces (blog posts, saved web pages, your own notes) as small books, grouped in folders on
an **Articles** page with a search box and a heard / not heard filter. When an article ends, the next unheard one in
the same folder plays.

This release has the player and server side of that feature, but **no importer**: the one it was built with read
private sources. This page says what an importer has to produce, so you can write your own.

## What makes a book an article

A book is an article when its `library/<id>/book.json` has these extra fields:

| Field | Type | Meaning |
|---|---|---|
| `type` | `"article"` | keeps it out of the main library grid and puts it on the Articles page |
| `shelf` | `[top, sub]` | the two folder levels, for example `["Blog", "Market studies"]` |
| `shelfOrder` | number | position of the folder: `100 × (position of the top folder) + (position of the sub-folder)` |
| `order` | number | position of the article inside its sub-folder |
| `description` | string | one or two sentences shown under the title (first 300 characters) |
| `published` | string | a date, shown nowhere yet, kept for sorting of your own |

## The simplest importer

1. Turn each article into a small EPUB: one `h1` for the title, one `h2` per section (each `h2` becomes a chapter).
2. Import it under a fixed id, passing the extra fields. `import_book` in `pipeline/lectern.py` takes them:

   ```python
   import_book(epub_path, allow_duplicate=True, repair_mode=False, title=title, author=author,
               bid="blog-my-post", extra={"type": "article", "shelf": ["Blog", "Notes"], "shelfOrder": 101, "order": 3,
                                          "description": "What the post is about."})
   ```

   With a fixed `bid`, importing a changed source replaces the article in place: progress, marks and the audio of
   chapters whose text did not change are kept.
3. The narration worker picks it up like any book. Give articles a `priority` if they should narrate before books.

## Folder summaries (optional)

If `state/shelves.json` exists, the Articles page shows a summary per folder and groups a long folder by theme:

```json
{
  "tops": { "Blog": { "summary": "Everything from the blog.", "order": 1 } },
  "subs": {
    "Blog/Market studies": {
      "summary": "Studies of past market drops.",
      "groups": [ { "title": "Start here", "blurb": "The primer.", "ids": ["blog-my-post"] } ]
    }
  }
}
```

## What the server adds

- `GET /api/books` returns, for articles, `nfig` (charts), `ndesc` (charts with a spoken description) and `secs`
  (section titles).
- `GET /api/search?q=` searches every sentence of every article and returns up to three hits per article, each with
  its chapter and sentence, so a hit can open the player at that sentence.
