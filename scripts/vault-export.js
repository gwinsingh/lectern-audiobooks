// Export Lectern highlights, bookmarks and notes to an Obsidian vault, one page per book that has marks:
//   <vault>/<folder>/<Title>.md
//
//   node scripts/vault-export.js            every book with marks
//   node scripts/vault-export.js <id>       one book
//
// Settings (environment variables):
//   LECTERN_VAULT       the vault's folder. Required: without it nothing is exported.
//   LECTERN_VAULT_DIR   folder inside the vault (default "Reading Notes/Books")
//   LECTERN_URL         the address you open Lectern at, for the links back into the player
//                       (default http://127.0.0.1:8780; set it to your private HTTPS address to open links on the phone)
// The page is generated: anything you write BELOW the "My notes" heading is kept on every export.
// Each highlight links back into the player at that sentence.
const fs = require("fs"), path = require("path"), os = require("os");

const HOME = process.env.LECTERN_HOME || path.join(os.homedir(), "Lectern");
const LIB = path.join(HOME, "library");
const VAULT = process.env.LECTERN_VAULT || "";
const OUT_REL = process.env.LECTERN_VAULT_DIR || "Reading Notes/Books";
const BASE = (process.env.LECTERN_URL || "http://127.0.0.1:8780").replace(/\/+$/, "");
const KEEP = "## My notes";

const readJSON = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const fileName = (t) => t.replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 90);
const fmtT = (s) => { s = Math.floor(s || 0); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0"); };
const quote = (s) => s.split("\n").map((l) => "> " + l).join("\n");

function page(id) {
  const b = readJSON(path.join(LIB, id, "book.json"));
  const marks = readJSON(path.join(LIB, id, "marks.json"), []);
  if (!b || !marks.length) return null;
  const notesDir = path.join(LIB, id, "notes");
  const byCh = new Map();
  for (const m of [...marks].sort((x, y) => x.ch - y.ch || (x.t || 0) - (y.t || 0))) { if (!byCh.has(m.ch)) byCh.set(m.ch, []); byCh.get(m.ch).push(m); }
  const out = [
    "---", "tags: [reading-notes, book, lectern]", `title: "${b.title.replace(/"/g, "'")}"`, `author: "${(b.author || "").replace(/"/g, "'")}"`,
    `lectern: ${BASE}/b/${id}`, `updated: ${new Date().toISOString().slice(0, 10)}`, `highlights: ${marks.filter((m) => m.kind === "highlight").length}`, "---", "",
    `# ${b.title}`, "", `*${b.author || ""}* · listened in [Lectern](${BASE}/b/${id}) · ${marks.length} marks`, "",
    "> [!info] Generated from Lectern",
    "> This page is rewritten whenever you add or change a mark in the player. Write your own thoughts under **My notes** at the bottom: that part is kept.", "",
  ];
  for (const [ci, ms] of byCh) {
    const ch = readJSON(path.join(LIB, id, "ch", String(ci).padStart(3, "0") + ".json"));
    if (!ch) continue;
    out.push(`## ${ch.title}`, "");
    const note = readJSON(path.join(notesDir, String(ci).padStart(3, "0") + ".json"));
    if (note?.summary) {
      out.push("> [!summary]- Chapter summary", quote(note.summary));
      for (const p of note.points || []) out.push("> - " + p);
      out.push("");
    }
    for (const m of ms) {
      const s = ch.sents?.[m.sid];
      const link = `[${fmtT(m.t)}](${BASE}/#/book/${id}/${ci}/${m.sid ?? 0})`;
      if (m.kind === "highlight" && s) out.push(quote(s.x), "");
      else if (m.kind === "bookmark") out.push(`- 🔖 Bookmark${s ? `: “${s.x.length > 140 ? s.x.slice(0, 140) + "…" : s.x}”` : ""}`);
      else if (s) out.push(quote(s.x), "");
      if (m.note) out.push(`**Note:** ${m.note}`, "");
      out.push(`<small>${link}</small>`, "");
    }
  }
  return { title: b.title, body: out.join("\n").replace(/\n{3,}/g, "\n\n") };
}

function exportBooks(ids) {
  const dir = path.join(VAULT, OUT_REL);
  const changed = [];
  for (const id of ids) {
    const p = page(id);
    if (!p) continue;
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, fileName(p.title) + ".md");
    const old = fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
    const k = old.indexOf("\n" + KEEP);
    const mine = k >= 0 ? old.slice(k + 1) : KEEP + "\n\n";
    const next = p.body.trimEnd() + "\n\n" + mine;
    const strip = (s) => s.replace(/^updated: .*$/m, "");
    if (strip(next) !== strip(old)) { fs.writeFileSync(f, next, "utf8"); changed.push(path.relative(VAULT, f)); }
  }
  return changed;
}

if (require.main === module) {
  if (!VAULT) { console.error("Set LECTERN_VAULT to your Obsidian vault's folder first."); process.exit(1); }
  if (!fs.existsSync(VAULT)) { console.error("LECTERN_VAULT does not exist: " + VAULT); process.exit(1); }
  const ids = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const all = ids.length ? ids : fs.readdirSync(LIB).filter((d) => fs.existsSync(path.join(LIB, d, "marks.json")));
  const changed = exportBooks(all);
  console.log(changed.length ? "wrote:\n  " + changed.join("\n  ") : "no changes");
}
module.exports = { exportBooks };
