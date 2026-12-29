// The optional crawler (crawler/): installs it, starts it, stops it and removes it.
//
// It reads pages with a real browser, so pages built by scripts can be checked too. Installing it downloads several
// hundred MB, so that only happens when someone asks for it (Settings → System status, or `npm run crawler`), never at
// start. Everything it needs lives in <data folder>/crawler, browser included, and goes when that folder goes.
//
// What it's doing is written to <data folder>/crawler-status.json, which lib/diagnostics/crawler.ts reads.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { findPython, output } from "./python.mjs";
import { CRAWLER_SOURCE, systemEnv } from "./settings.mjs";

const NOT_INSTALLED = "Not installed. The built-in crawler is in use. Install it here, or with `npm run crawler`.";
/** Written into .venv: the first while it's being installed, the second (with what it was made from) when it's complete. */
const INSTALLING = ".ranknest-installing";
const INSTALLED = ".ranknest-installed";
const IMPORTS = "import uvicorn, fastapi, pydantic, httpx, bs4, lxml, crawl4ai";
/** Left out when the crawler's own files are copied to the data folder. */
const NOT_SOURCE = new Set([".venv", "__pycache__", "browsers", "home", ".DS_Store", "Dockerfile", ".dockerignore"]);

/** Starts the browser just as crawl4ai does. Only "Executable doesn't exist" means it's missing. */
const BROWSER_CHECK = `
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    try:
        b = p.chromium.launch(headless=True)
    except Exception as e:
        m = str(e).strip()
        print('BROWSER_MISSING' if "Executable doesn't exist" in m else 'BROWSER_FAILED ' + (m.splitlines() or [''])[0][:200])
    else:
        b.close()
        print('BROWSER_OK')
`;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Asks a program to stop, and makes it after `ms`. Resolves when it has gone. */
export function stopChild(child, ms = 10_000) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
    let timer = setTimeout(() => {
      child.kill("SIGKILL");
      timer = setTimeout(resolve, 3000); // never wait for ever for one that can't even be killed
    }, ms);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
    child.kill("SIGTERM");
  });
}

/**
 * @param {object} opts
 * @param {string} opts.dataDir
 * @param {number} opts.port      its own port, chosen for this start
 * @param {string} opts.token     sent with every call; without it the crawler answers only /health
 * @param {string} [opts.source]  where its files come from
 * @param {() => Promise<{ command: string, args: string[], version: string } | null>} [opts.python]
 */
export function createCrawler({ dataDir, port, token, log = () => {}, source = CRAWLER_SOURCE, python = findPython }) {
  const dir = path.join(dataDir, "crawler");
  const venv = path.join(dir, ".venv");
  const venvPython = process.platform === "win32" ? path.join(venv, "Scripts", "python.exe") : path.join(venv, "bin", "python");
  const statusFile = path.join(dataDir, "crawler-status.json");
  const env = {
    ...systemEnv(),
    PLAYWRIGHT_BROWSERS_PATH: path.join(dir, "browsers"),
    CRAWL4_AI_BASE_DIRECTORY: path.join(dir, "home"),
    // No usage reports, no advert in the log, and no download of price lists the crawler never uses.
    CRAWL4AI_TELEMETRY: "0", CRAWL4AI_NO_CLOUD_NOTICE: "1", LITELLM_LOCAL_MODEL_COST_MAP: "True", PIP_DISABLE_PIP_VERSION_CHECK: "1",
    PYTHONNOUSERSITE: "1", PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8",
  };
  let status = { state: "declined", detail: NOT_INSTALLED, at: new Date().toISOString() };
  let working = null; // the installation or start going on now: only ever one
  let step = null; // the program an installation is running
  let server = null;
  let stopping = false;

  function tell(state, detail) {
    status = { state, detail, at: new Date().toISOString() };
    try { fs.writeFileSync(statusFile, JSON.stringify(status)); } catch { /* the page then shows the last one */ }
    log(`${state}: ${detail}`);
  }

  const madeFrom = () => createHash("sha256").update(fs.readFileSync(path.join(source, "requirements.txt"))).digest("hex");

  /** "missing", "unfinished", "old" (made from other requirements) or "installed". */
  function installation() {
    if (!fs.existsSync(venv)) return "missing";
    if (!fs.existsSync(venvPython) || fs.existsSync(path.join(venv, INSTALLING))) return "unfinished";
    try {
      return JSON.parse(fs.readFileSync(path.join(venv, INSTALLED), "utf8")).requirements === madeFrom() ? "installed" : "old";
    } catch {
      return "unfinished";
    }
  }

  /** Its own files, brought up to this version. */
  function copySource() {
    const copy = (rel) => {
      fs.mkdirSync(path.join(dir, rel), { recursive: true });
      for (const entry of fs.readdirSync(path.join(source, rel), { withFileTypes: true })) {
        if (NOT_SOURCE.has(entry.name)) continue;
        const at = path.join(rel, entry.name);
        if (entry.isDirectory()) copy(at);
        else if (entry.isFile()) fs.copyFileSync(path.join(source, at), path.join(dir, at));
      }
    };
    copy("");
  }

  /** One step of the installation. Its output goes to the log. */
  function run(file, args) {
    return new Promise((resolve, reject) => {
      if (stopping) return reject(new Error("RanknestAI is stopping"));
      let last = "";
      const child = spawn(file, args, { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      step = child;
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding("utf8").on("data", (text) => {
          for (const line of text.split(/\r?\n|\r/)) if (line.trim()) { log(`  ${line.trimEnd()}`); last = line.trim(); }
        });
      }
      child.on("error", reject);
      child.on("close", (code) => {
        step = null;
        if (code === 0) resolve();
        else reject(new Error(stopping ? "RanknestAI is stopping" : last.slice(0, 200) || `${path.basename(file)} exited ${code}`));
      });
    });
  }

  const checkBrowser = async () => (await output(venvPython, ["-c", BROWSER_CHECK], { timeoutMs: 60_000, env, cwd: dir })) ?? "";

  /** Installs it. An "old" one keeps its environment and only gets what's new. */
  async function setUp(state) {
    tell("installing", "Looking for Python…");
    copySource();
    if (state === "missing" || state === "unfinished") {
      const found = await python();
      if (!found) {
        tell("needs-python", "The crawler needs Python 3.10 or newer, and none was found. Install it from python.org, then try again. The built-in crawler is in use.");
        return false;
      }
      log(`using ${found.command} (Python ${found.version})`);
      // A half-finished one isn't trusted: it starts again from nothing.
      if (state === "unfinished") await fs.promises.rm(venv, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      tell("installing", "Making a Python environment of its own…");
      try {
        await run(found.command, [...found.args, "-m", "venv", ".venv"]);
      } catch (err) {
        throw new Error(process.platform === "linux" && !stopping ? `Python couldn't make an environment (on Debian and Ubuntu it needs the package python3-venv): ${err.message}` : err.message);
      }
    }
    fs.writeFileSync(path.join(venv, INSTALLING), new Date().toISOString());
    tell("installing", "Downloading the crawler's packages. This takes a few minutes…");
    await run(venvPython, ["-m", "pip", "install", "--upgrade", "pip"]);
    await run(venvPython, ["-m", "pip", "install", "-r", "requirements.txt"]);
    tell("installing", "Downloading the crawler's browser…");
    await run(venvPython, ["-m", "playwright", "install", "chromium"]);
    fs.writeFileSync(path.join(venv, INSTALLED), JSON.stringify({ requirements: madeFrom(), at: new Date().toISOString() }));
    fs.rmSync(path.join(venv, INSTALLING), { force: true });
    return true;
  }

  function healthy() {
    return new Promise((resolve) => {
      const req = http.get({ host: "127.0.0.1", port, path: "/health", timeout: 1500, headers: { "X-Sidecar-Token": token } }, (res) => {
        let body = "";
        res.setEncoding("utf8").on("data", (text) => { if (body.length < 4096) body += text; });
        res.on("end", () => { try { resolve(res.statusCode === 200 && JSON.parse(body).auth === true); } catch { resolve(false); } });
      });
      req.on("error", () => resolve(false));
      req.on("timeout", () => { req.destroy(); resolve(false); });
    });
  }

  async function startServer() {
    if (server) return;
    const browser = await checkBrowser();
    if (browser.includes("BROWSER_MISSING")) return tell("unavailable", "The crawler's browser is gone. Install the crawler again. The built-in crawler is in use.");
    if (browser.includes("BROWSER_FAILED")) log(`its browser didn't start: ${browser.trim()}`);
    if (stopping) return;
    const child = spawn(venvPython, ["-m", "uvicorn", "app:app", "--host", "127.0.0.1", "--port", String(port)], {
      cwd: dir, env: { ...env, SIDECAR_TOKEN: token, SIDECAR_STOP_WITH_PARENT: "1" }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    server = child;
    child.stdin.on("error", () => {});
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => { for (const line of text.split(/\r?\n/)) if (line.trim()) log(`  ${line.trimEnd()}`); });
    let over = null;
    child.on("error", (err) => { over = err.message; });
    child.on("exit", (code, signal) => {
      over ??= `it stopped with ${signal ?? `code ${code}`}`;
      if (server !== child) return;
      server = null;
      if (!stopping && status.state === "running") tell("unavailable", `The crawler stopped (${over}). The built-in crawler is in use. Restart RanknestAI to start it again.`);
    });
    for (let i = 0; i < 60 && !over && !stopping; i++) {
      if (await healthy()) return tell("running", "Installed and running. Pages are read with a real browser.");
      await wait(1000);
    }
    if (stopping) return;
    if (!over) await stopChild(child);
    server = null;
    tell("unavailable", `The crawler didn't start${over ? ` (${over})` : " in time"}. The built-in crawler is in use. Installing it again may help. The log says more.`);
  }

  /** One thing at a time. */
  function alone(job) {
    if (working) return null;
    working = job().catch((err) => {
      if (stopping) return;
      tell("failed", `Couldn't set up the crawler: ${err.message}. The built-in crawler is in use.`);
    }).finally(() => { working = null; });
    return working;
  }

  return {
    status: () => status,
    browsers: path.join(dir, "browsers"),
    installed: () => installation() === "installed",

    /** At launch: starts it if it's installed, and never downloads anything. */
    launch() {
      return alone(async () => {
        const state = installation();
        if (state === "missing") return tell("declined", NOT_INSTALLED);
        if (state === "unfinished") return tell("declined", "The last installation didn't finish. Install it again. The built-in crawler is in use.");
        if (state === "old") return tell("unavailable", "This version of RanknestAI needs newer crawler packages. Install the crawler again. The built-in crawler is in use.");
        tell("checking", "Starting the crawler…");
        copySource();
        await startServer();
      });
    },

    /** Installs or repairs it, and starts it unless `start` is false. False when it's already busy. */
    install({ start = true } = {}) {
      return !!alone(async () => {
        if (server) {
          const old = server;
          server = null;
          await stopChild(old);
        }
        // Asked for on a complete installation, it's checked, and only what's wrong is done again.
        let state = installation();
        if (state === "installed") {
          tell("checking", "Checking the installation…");
          if ((await output(venvPython, ["-c", IMPORTS], { timeoutMs: 120_000, env, cwd: dir })) === null) state = "unfinished";
          else if ((await checkBrowser()).includes("BROWSER_MISSING")) state = "old";
        }
        if (state === "installed") copySource();
        else if (!(await setUp(state))) return;
        if (start) await startServer();
        else tell("ready", "Installed. It starts together with RanknestAI.");
      });
    },
    done: () => working ?? Promise.resolve(),

    async remove() {
      if (working) throw new Error("The crawler is being set up right now. Try again when that's finished.");
      let freedBytes = 0;
      working = (async () => {
        const old = server;
        server = null;
        await stopChild(old);
        freedBytes = await size(dir);
        await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        tell("declined", NOT_INSTALLED);
      })();
      try { await working; } finally { working = null; }
      return { freedBytes };
    },

    async stop() {
      stopping = true;
      const old = server;
      await Promise.all([stopChild(step, 3000), stopChild(old)]);
      await working;
      server = null;
    },
    /** After a restore the same launcher starts it again. */
    reset() { stopping = false; },
  };
}

/** Everything under a folder, in bytes. Links count as themselves. */
async function size(dir) {
  let total = 0;
  for (const entry of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const at = path.join(dir, entry.name);
    total += entry.isDirectory() ? await size(at) : await fs.promises.lstat(at).then((s) => s.size, () => 0);
  }
  return total;
}
