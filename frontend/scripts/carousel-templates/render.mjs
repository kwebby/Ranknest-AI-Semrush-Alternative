// Draws the pictures of the carousel templates: public/carousel-refs/<id>/cover.webp, 01.webp, 02.webp…
// From frontend/:
//
//   node scripts/carousel-templates/render.mjs                     every design in designs/
//   node scripts/carousel-templates/render.mjs pastel-cards        only these
//   node scripts/carousel-templates/render.mjs --out some/folder   somewhere else, to look at first
//   node scripts/carousel-templates/render.mjs --sheet sheet.png   also one picture with all of them, side by side
//
// It uses the Chrome, Edge, Brave or Chromium on this computer (or the one CHROME_PATH names), with its own temporary
// profile. Every request a page makes is refused, so a design can only use what's in it. It also says when text is cut
// off, too close to the edge or on top of other text, and stops with an error, because that's easy to miss by eye.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HEIGHT, WIDTH, page } from "./kit.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_BYTES = 40 * 1024;
/** Text nearer the edge than this gets cropped by some apps. */
const EDGE = 24;

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at < 0 ? null : args.splice(at, 2)[1];
};
const out = path.resolve(option("--out") ?? path.join(here, "../../public/carousel-refs"));
const sheet = option("--sheet");
const all = readdirSync(path.join(here, "designs")).filter((f) => f.endsWith(".mjs")).map((f) => f.slice(0, -4)).sort();
const unknown = args.filter((id) => !all.includes(id));
if (unknown.length) {
  console.error(`No design called ${unknown.join(", ")}. There are: ${all.join(", ")}`);
  process.exit(1);
}

function browser() {
  const programs = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const places = {
    darwin: ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"].map((n) => `/Applications/${n}.app/Contents/MacOS/${n}`),
    win32: programs.flatMap((p) => ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe", "BraveSoftware/Brave-Browser/Application/brave.exe"].map((f) => path.join(p, f))),
  }[process.platform] ?? ["google-chrome", "google-chrome-stable", "microsoft-edge", "brave-browser", "chromium", "chromium-browser"].map((n) => `/usr/bin/${n}`);
  const found = [process.env.CHROME_PATH, ...places].find((p) => p && existsSync(p));
  if (!found) throw new Error("This needs Chrome, Edge, Brave or Chromium on this computer. Set CHROME_PATH if yours is somewhere unusual.");
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What's wrong with the slide on screen, in the page itself. Text marked data-bleed is meant to run off the edge or sit under other text. */
const LOOK = `(() => {
  const found = [], texts = [], walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode, el = node.parentElement, words = node.data.trim();
    if (!words || el.closest("[data-bleed],style")) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of el.closest("svg") ? [el.getBoundingClientRect()] : range.getClientRects()) {
      if (!r.width) continue;
      // The line box is taller than the letters, so this looks at a slimmer one.
      const trim = r.height * 0.2, slim = r.height * 0.27;
      if (r.left < ${EDGE} || r.top + trim < ${EDGE} || r.right > ${WIDTH - EDGE} || r.bottom - trim > ${HEIGHT - EDGE}) found.push("near or past the edge: " + words.slice(0, 40));
      texts.push({ node, words, l: r.left, r: r.right, t: r.top + slim, b: r.bottom - slim });
    }
  }
  texts.forEach((a, i) => texts.slice(i + 1).forEach((b) => {
    if (Math.min(a.r, b.r) - Math.max(a.l, b.l) > 2 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 2) found.push("on top of each other: " + a.words.slice(0, 30) + " / " + b.words.slice(0, 30));
  }));
  for (const el of document.querySelectorAll("*")) {
    const over = getComputedStyle(el).overflow;
    if (over === "hidden" && !el.matches("html,body,.s,[data-bleed]") && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) found.push("cut off: " + el.textContent.trim().slice(0, 40));
  }
  return [...new Set(found)];
})()`;

const profile = mkdtempSync(path.join(tmpdir(), "carousel-templates-"));
const chrome = spawn(browser(), [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars",
  "--host-resolver-rules=MAP * ~NOTFOUND", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-extensions", "--no-pings", "--force-color-profile=srgb",
  "about:blank",
], { stdio: "ignore" });
let problems = 0;
try {
  const portFile = path.join(profile, "DevToolsActivePort");
  const port = () => (existsSync(portFile) ? readFileSync(portFile, "utf8").split("\n") : []);
  for (let i = 0; i < 600 && port().length < 2; i += 1) {
    if (chrome.exitCode !== null) throw new Error(`The browser closed as it started (exit ${chrome.exitCode}).`);
    await sleep(100);
  }
  if (port().length < 2) throw new Error("The browser didn't start within a minute.");
  const tab = (await (await fetch(`http://127.0.0.1:${port()[0]}/json`)).json()).find((t) => t.type === "page");
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("The browser didn't answer.")); });
  let last = 0;
  const waiting = new Map();
  const asked = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => { waiting.set((last += 1), { resolve, reject }); socket.send(JSON.stringify({ id: last, method, params })); });
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Fetch.requestPaused") {
      asked.push(message.params.request.url.slice(0, 120));
      void send("Fetch.failRequest", { requestId: message.params.requestId, errorReason: "BlockedByClient" });
    }
    const wait = waiting.get(message.id);
    if (!wait) return;
    waiting.delete(message.id);
    if (message.error) wait.reject(new Error(message.error.message));
    else wait.resolve(message.result);
  };
  await send("Page.enable");
  const { frameTree } = await send("Page.getFrameTree");
  await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  const size = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  const run = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
  const show = async (html) => {
    await send("Page.setDocumentContent", { frameId: frameTree.frame.id, html });
    await run("document.fonts.ready.then(() => Promise.all([...document.images].map((i) => i.decode().catch(() => null)))).then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))");
  };
  const shot = async (format, quality) => Buffer.from((await send("Page.captureScreenshot", { format, ...(quality ? { quality } : {}) })).data, "base64");

  const drawn = [];
  await size(WIDTH, HEIGHT);
  for (const id of args.length ? all.filter((d) => args.includes(d)) : all) {
    const { default: design } = await import(pathToFileURL(path.join(here, "designs", `${id}.mjs`)));
    const folder = path.join(out, id);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    const row = [];
    for (const [i, slide] of design.slides.entries()) {
      const name = i ? `${String(i).padStart(2, "0")}.webp` : "cover.webp";
      await show(page(design.css, `<div class="s">${slide}</div>`));
      let quality = 90;
      let picture = await shot("webp", quality);
      while (picture.length > MAX_BYTES && quality > 50) picture = await shot("webp", (quality -= 8));
      writeFileSync(path.join(folder, name), picture);
      row.push(picture);
      const wrong = [...(await run(LOOK)), ...asked.splice(0).map((url) => `it asked for ${url}`), ...(picture.length > MAX_BYTES ? [`${Math.round(picture.length / 1024)} KB is more than ${MAX_BYTES / 1024} KB`] : [])];
      problems += wrong.length;
      for (const w of wrong) console.log(`  ${id}/${name}: ${w}`);
    }
    drawn.push({ id, row });
    console.log(`${id}: ${row.length} pictures, ${Math.round(row.reduce((t, p) => t + p.length, 0) / 1024)} KB`);
  }

  if (sheet) {
    const w = 288, h = 360, gap = 12, columns = Math.max(...drawn.map((d) => d.row.length));
    const width = columns * (w + gap) + gap, height = drawn.length * (h + gap + 22) + gap;
    await size(width, height);
    await show(`<!doctype html><style>*{margin:0}body{background:#8d8d92;font:13px sans-serif;color:#fff}p{height:22px;padding:4px ${gap}px 0}div{display:flex;gap:${gap}px;padding:0 ${gap}px;margin-bottom:${gap}px}img{width:${w}px;height:${h}px}</style>${drawn
      .map(({ id, row }) => `<p>${id}</p><div>${row.map((p) => `<img src="data:image/webp;base64,${p.toString("base64")}">`).join("")}</div>`)
      .join("")}`);
    writeFileSync(sheet, await shot("png"));
  }
  await Promise.race([send("Browser.close").catch(() => null), sleep(2000)]);
} finally {
  chrome.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
if (problems) {
  console.error(`${problems} thing${problems === 1 ? "" : "s"} to fix.`);
  process.exitCode = 1;
}
