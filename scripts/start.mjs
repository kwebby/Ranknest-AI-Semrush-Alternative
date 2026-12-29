#!/usr/bin/env node
// Starts RanknestAI and keeps it running until Ctrl+C.
//
//   npm start          the app, on http://localhost:7171
//   npm run demo       the app on made-up data, with no keys and no internet, on http://localhost:7172
//   npm run dev        the app from its source, for working on it
//   … -- --verbose     prints the log here too
//
// The server does nearly everything itself. The launcher does what it can't: it makes the secrets for this start,
// prints PDFs with a browser on this computer, runs the optional crawler, and swaps in a restored backup while the
// server is stopped. Settings: .env.example. No packages are used, so this file runs before anything is installed.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createChrome, findChrome } from "./launcher/chrome.mjs";
import { startControl, stillRunning } from "./launcher/control.mjs";
import { createCrawler, stopChild } from "./launcher/crawler.mjs";
import { openLog } from "./launcher/log.mjs";
import { createPrinter } from "./launcher/print.mjs";
import { DEMO_MARKER, FRONTEND, loadSettings, newToken, privateFolder, readEnvFile, secretsKey, SettingError, sourceStamp, STAMP_FILE, STANDALONE, systemEnv, VERSION } from "./launcher/settings.mjs";

const { applyPendingRestore, writePendingRestore } = createRequire(import.meta.url)("./launcher/restore-swap.cjs");
const here = path.dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));
const dev = args.has("--dev"), demo = args.has("--demo");

/** Ends with a plain message. */
function giveUp(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

if (Number(process.versions.node.split(".")[0]) < 22) giveUp(`RanknestAI needs Node.js 22 or newer. This is ${process.version}. Get it from https://nodejs.org`);

let settings;
try {
  settings = loadSettings({ demo });
} catch (err) {
  if (err instanceof SettingError) giveUp(err.message);
  throw err;
}
const { home, dataDir, port, listen, url, container } = settings;
if (demo && container) giveUp("Demo mode isn't part of the container image. Run it without Docker: npm run demo");

if (!dev) {
  if (!fs.existsSync(path.join(STANDALONE, "server.js"))) giveUp("RanknestAI hasn't been built yet. Run this first:\n\n  npm run setup");
  let built = "";
  try { built = fs.readFileSync(STAMP_FILE, "utf8").trim(); } catch { /* built another way */ }
  // The image has only the finished build, so there is nothing to compare it with.
  if (!container && built !== sourceStamp()) giveUp("The code has changed since RanknestAI was last built. Run this, then start it again:\n\n  npm run setup");
}

try {
  privateFolder(home);
  privateFolder(dataDir);
  fs.accessSync(dataDir, fs.constants.W_OK);
} catch (err) {
  giveUp(`RanknestAI can't use its data folder ${dataDir}: ${err.message}`);
}
if (!demo && fs.existsSync(path.join(dataDir, DEMO_MARKER))) giveUp(`${dataDir} belongs to demo mode, so everything in it is made up. Set RANKNEST_DATA_DIR to another folder.`);

// One at a time: two servers on one database would damage it.
const noteFile = path.join(home, "running.json");
let note = null;
try { note = JSON.parse(fs.readFileSync(noteFile, "utf8")); } catch { /* nothing was running */ }
if (await stillRunning(note)) {
  console.log(`\nRanknestAI is already running: ${note.url}\n`);
  process.exit(0);
}

/** Whether another program has the port. A browser may try ::1 for "localhost" first, so that has to be free too. */
const taken = (host) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", (err) => resolve(err.code === "EADDRINUSE" || err.code === "EACCES" ? err.code : ""));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve("")));
  });
for (const host of new Set([listen, "127.0.0.1", "::1"])) {
  const why = await taken(host);
  if (why) giveUp(why === "EACCES" ? `Port ${port} needs special rights on this computer. Set ${demo ? "RANKNEST_DEMO_PORT" : "RANKNEST_PORT"} to a number above 1024.` : `Another program is using port ${port}. Stop it, or set ${demo ? "RANKNEST_DEMO_PORT" : "RANKNEST_PORT"} to another number${demo ? "." : ".\nIf you sign in with Google, the redirect address in your Google project has to use the same number."}`);
}

/* ───────────────────────── the pieces ───────────────────────── */

const log = openLog(home, { echo: args.has("--verbose") });
log.write("launcher", `RanknestAI ${VERSION}${demo ? " (demo)" : dev ? " (development)" : ""} · node ${process.version} · ${process.platform} · data ${dataDir}`);

/** A free port on this computer. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { const { port: free } = server.address(); server.close(() => resolve(free)); });
  });

/** Someone who runs a crawler of their own names it in either .env.local. Then this one is never started. */
const ownCrawler = demo ? "" : settings.app.CRAWL_SERVICE_URL || readEnvFile(path.join(dataDir, ".env.local")).CRAWL_SERVICE_URL || "";
const crawlerAt = { port: await freePort(), token: newToken() };
const crawler = demo || container || ownCrawler ? null : createCrawler({ dataDir, ...crawlerAt, log: log.from("crawler") });

function crawlerStatus() {
  if (crawler) return crawler.status();
  if (demo) return { state: "running", detail: "Demo mode uses a made-up crawler." };
  if (ownCrawler) return { state: "running", detail: `Using the crawler at ${ownCrawler} (CRAWL_SERVICE_URL).` };
  return { state: "declined", detail: "There's no crawler beside this container, so the built-in one is in use. compose.yaml starts both." };
}
function needCrawler() {
  if (crawler) return crawler;
  throw new Error(demo ? "Demo mode uses a made-up crawler, so there's nothing to install or remove." : ownCrawler ? "You use a crawler of your own (CRAWL_SERVICE_URL), so this one isn't needed." : "The crawler can't be installed inside this container. compose.yaml starts one beside it.");
}

const chromeFile = () => findChrome({ chosen: settings.chrome.path, crawlerBrowsers: crawler?.browsers });
const chrome = createChrome({ find: chromeFile, noSandbox: settings.chrome.noSandbox, log: log.from("print") });
const printer = createPrinter({ browser: chrome, getServerPort: () => (server ? port : 0), log: log.from("print") });
const canPrint = chromeFile() !== "";

const id = randomUUID();
let runId = randomUUID();
const control = await startControl({
  id,
  printer,
  actions: {
    "GET /status": () => ({ runId, dataDir, custom: settings.custom, crawler: crawlerStatus() }),
    "GET /log": () => ({ log: log.tail() }),
    "POST /restore": ({ stagingId } = {}) => {
      if (restarting) throw new Error("RanknestAI is already restarting.");
      writePendingRestore({ userDataDir: home, dataDir, stagingId });
      restarting = true;
      setTimeout(() => void restart(), 300); // time for this answer to reach the page
      return { ok: true };
    },
    "POST /crawler/install": () => {
      if (!needCrawler().install()) throw new Error("The crawler is being set up right now.");
      return { started: true };
    },
    "POST /crawler/remove": () => needCrawler().remove(),
  },
});

/* ───────────────────────── the server ───────────────────────── */

let server = null;
let restarting = false;
let stopping = false;

const secrets = {
  SEOFY_SECRETS_KEY: secretsKey(home),
  SEOFY_LAUNCHER_URL: control.url,
  SEOFY_LAUNCHER_TOKEN: control.token,
  // Without a browser to print with, the server says so and offers the page itself, to save as a PDF by hand.
  ...(canPrint ? { SEOFY_PRINT_URL: control.url, SEOFY_PRINT_TOKEN: control.token } : {}),
};

function serverEnv() {
  const pinned = ownCrawler && settings.app.CRAWL_SERVICE_TOKEN;
  const crawlerUrl = crawler ? `http://127.0.0.1:${crawlerAt.port}` : ownCrawler;
  let crawlerOrigin = "";
  try { crawlerOrigin = new URL(crawlerUrl).origin; } catch { /* none, or not an address: the app says so where it matters */ }
  return {
    ...systemEnv(),
    ...settings.app,
    NODE_ENV: dev ? "development" : "production",
    NEXT_TELEMETRY_DISABLED: "1",
    PORT: String(port),
    HOSTNAME: listen,
    RANKNEST_LISTEN: listen,
    SEOFY_DATA_DIR: dataDir,
    SEOFY_APP_VERSION: VERSION,
    ...secrets,
    // A program that asks for something that costs money, and isn't a page of the app, must know this
    // (lib/http/sameOrigin.ts). New each time, so an address in a crawled page can't make the server's own readers do it.
    SEOFY_INTERNAL_TOKEN: newToken(),
    APP_ORIGIN: url,
    // The address the person gave for the app is one it answers to (lib/http/sameOrigin.ts).
    RANKNEST_ALLOWED_HOSTS: [settings.app.RANKNEST_ALLOWED_HOSTS, settings.app.RANKNEST_URL && new URL(url).host].filter(Boolean).join(", "),
    GSC_REDIRECT_URI: `${url}/api/gsc/auth/callback`,
    SEOFY_DIAG_PORT: String(port),
    ...(crawlerUrl ? { CRAWL_SERVICE_URL: crawlerUrl } : {}),
    // Sent only to that one address (lib/http/sidecar.ts).
    CRAWL_SERVICE_TOKEN: crawler ? crawlerAt.token : pinned || "",
    CRAWL_SERVICE_TOKEN_FOR: crawler || pinned ? crawlerOrigin : "",
    ...(demo ? { RANKNEST_SAMPLE: "1" } : {}),
  };
}

/** True once our own server answers, false when it stopped first or took too long. */
async function answers(child) {
  for (const until = Date.now() + (dev ? 180_000 : 90_000); Date.now() < until; await new Promise((r) => setTimeout(r, 250))) {
    if (child.exitCode !== null || child.signalCode !== null) return false;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/launcher`, { signal: AbortSignal.timeout(dev ? 60_000 : 5000) });
      if (res.ok && (await res.json()).runId === runId) return true;
    } catch { /* not yet */ }
  }
  return false;
}

async function startServer() {
  const result = applyPendingRestore({ userDataDir: home, dataDir, log: log.from("restore") });
  if (result) log.write("restore", result.ok ? `restored. The data it replaced is in ${result.safetyDir}` : `not restored: ${result.error}`);
  runId = randomUUID();
  const next = path.join(FRONTEND, "node_modules", "next", "dist", "bin", "next");
  const command = dev ? [next, "dev", "-H", listen, "-p", String(port)] : [path.join(STANDALONE, "server.js")];
  const child = spawn(process.execPath, ["--require", path.join(here, "launcher", "with-parent.cjs"), ...command], {
    cwd: dev ? FRONTEND : STANDALONE, env: serverEnv(), stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true,
  });
  server = child;
  for (const [stream, name] of [[child.stdout, "app"], [child.stderr, "app!"]]) stream.setEncoding("utf8").on("data", log.from(name));
  child.on("exit", (code, signal) => {
    log.write("launcher", `the server stopped (${signal ?? `code ${code}`})`);
    if (server === child) server = null;
    if (!stopping && !restarting && ready) void stop(1, "The server stopped unexpectedly.");
  });
  return answers(child);
}

/** Asks nicely first. Windows has no signal for that, so the server is told over its own channel (with-parent.cjs). */
async function stopServer() {
  const child = server;
  if (process.platform === "win32" && child?.connected) {
    child.send("stop");
    await Promise.race([new Promise((r) => child.once("exit", r)), new Promise((r) => setTimeout(r, 8000))]);
  }
  await stopChild(child);
}

async function restart() {
  console.log("Restarting to finish a restore…");
  try {
    await Promise.all([stopServer(), crawler?.stop()]);
    crawler?.reset();
    if (!(await startServer())) return stop(1, "RanknestAI didn't start again after the restore.");
    console.log(`Running again: ${url}`);
    void crawler?.launch();
  } catch (err) {
    return stop(1, `RanknestAI couldn't restart: ${err.message}`);
  } finally {
    restarting = false;
  }
}

async function stop(code = 0, message = "") {
  if (stopping) return;
  stopping = true;
  if (message) console.error(`\n${message} The log says more: ${log.file}\n\n${log.tail().split("\n").slice(-12).join("\n")}\n`);
  filler?.kill();
  printer.stop();
  await Promise.all([stopServer(), crawler?.stop(), chrome.stop()]).catch((err) => log.write("launcher", `while stopping: ${err.message}`));
  await control.close();
  fs.rmSync(noteFile, { force: true });
  log.write("launcher", "stopped");
  process.exit(code);
}

let filler = null;
let ready = false;
let asked = 0;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (++asked > 2) process.exit(1); // the server then stops by itself (with-parent.cjs)
    if (asked === 1) console.log("\nStopping…");
    void stop(0);
  });
}

fs.writeFileSync(noteFile, JSON.stringify({ id, url, control: control.url, pid: process.pid }), { mode: 0o600 });
console.log(`\nStarting RanknestAI ${VERSION}${demo ? " in demo mode" : ""}…`);
ready = await startServer();
if (!stopping) {
  if (!ready) await stop(1, "RanknestAI didn't start.");
  const row = (name, value) => console.log(`  ${name.padEnd(8)} ${value}`);
  console.log("");
  row("Open", url);
  row("Data", dataDir);
  row("Log", log.file);
  if (!canPrint) row("PDFs", "no Chrome, Edge, Brave or Chromium found, so reports open as a page you can save as a PDF");
  if (crawler && !crawler.installed()) row("Crawler", "the built-in one. For pages built by scripts: npm run crawler");
  if (settings.open) console.log(`\n  WARNING  Every computer on your network can open this app, use your keys and change your data.\n           There is no login. Never do this on a network you don't trust, and never on the internet.`);
  console.log("\n  Stop it with Ctrl+C.\n");
  void crawler?.launch();
  if (demo) fill();
}

/** Fills an empty demo through the app's own pages. On a filled one it finishes at once. */
function fill() {
  filler = spawn(process.execPath, [path.join(FRONTEND, "sample", "seed", "fill.mjs"), "--url", url, "--log", path.join(home, "logs", "demo.log")], { stdio: ["ignore", "inherit", "inherit"], env: systemEnv() });
  filler.on("exit", (code) => {
    filler = null;
    if (code && !stopping) console.log(`The demo wasn't filled completely. ${path.join(home, "logs", "demo.log")} says more. Start it again to finish.`);
  });
}
