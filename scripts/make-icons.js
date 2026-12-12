// Renders app/logo.svg to the PNG icons (and the link-preview image og.png) with headless Chrome or Edge.
// Usage: node scripts/make-icons.js [outDir]   (default: app/)
const fs = require("fs"), path = require("path"), os = require("os"), { execFileSync } = require("child_process");
const app = path.join(__dirname, "..", "app");
const out = path.resolve(process.argv[2] || app);
const browser = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
].find((p) => p && fs.existsSync(p));
if (!browser) throw new Error("Chrome or Edge not found. Set CHROME_PATH.");
const svg = fs.readFileSync(path.join(app, "logo.svg"), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lectern-icons-"));

function shot(name, w, h, body) {
  const html = path.join(tmp, name + ".html");
  fs.writeFileSync(html, `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden}
    svg{display:block}
  </style></head><body>${body}</body></html>`);
  const png = path.join(out, name + ".png");
  const tmpPng = path.join(tmp, name + ".png"); // render to temp first: Chrome sometimes silently keeps an existing file
  for (let attempt = 0; attempt < 3 && !fs.existsSync(tmpPng); attempt++)
    execFileSync(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
      `--user-data-dir=${path.join(tmp, "profile")}`, `--window-size=${w},${h}`, `--screenshot=${tmpPng}`,
      "file:///" + html.replace(/\\/g, "/")], { stdio: "ignore" });
  if (!fs.existsSync(tmpPng)) throw new Error("render failed: " + name);
  fs.copyFileSync(tmpPng, png);
  console.log(png);
}
const sized = (s) => svg.replace(/width="512" height="512"/, `width="${s}" height="${s}"`);

for (const s of [180, 192, 512]) shot(`icon-${s}`, s, s, sized(s));

// Link preview (WhatsApp, iMessage): 1200 x 630
shot("og", 1200, 630, `<div style="width:1200px;height:630px;box-sizing:border-box;display:flex;align-items:center;gap:64px;padding:0 110px;
  background:radial-gradient(ellipse at 30% 30%,#fdf8ec 0%,#f3e7cb 55%,#e3cfa2 100%);font-family:Georgia,serif;color:#3b2a12">
  <div style="width:260px;height:260px;border-radius:58px;overflow:hidden;flex:none;box-shadow:0 18px 40px rgba(107,74,18,.30)">${sized(260)}</div>
  <div><div style="font-size:92px;letter-spacing:14px;color:#9a6f1c">LECTERN</div>
    <div style="height:1.5px;width:420px;background:linear-gradient(90deg,#b8862c,rgba(184,134,44,0));margin:22px 0 26px"></div>
    <div style="font-size:36px;font-style:italic;color:#4a3618">Private audiobooks with read-along text</div>
    <div style="font-size:26px;margin-top:18px;color:#7a6440">Your books, narrated on your own laptop</div></div></div>`);
fs.rmSync(tmp, { recursive: true, force: true });
