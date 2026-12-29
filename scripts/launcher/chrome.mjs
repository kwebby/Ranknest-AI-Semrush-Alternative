// A browser on this computer, used to turn the app's own report pages into PDFs.
//
// It's a separate, invisible copy: a throwaway profile, none of the user's tabs, cookies or passwords, and no way to
// reach anything but this computer. The launcher talks to it over a pipe, so it opens no port. It starts with the
// first PDF and closes again after a minute without one.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { systemEnv } from "./settings.mjs";

const IDLE_MS = 60_000;
const START_MS = 30_000;

const isFile = (file) => {
  try { return fs.statSync(file).isFile(); } catch { return false; }
};

/** The usual places, best first. */
function usualPlaces(env = process.env) {
  if (process.platform === "darwin") {
    const apps = ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser", "Google Chrome Canary"];
    return ["/Applications", path.join(os.homedir(), "Applications")].flatMap((dir) => apps.map((name) => path.join(dir, `${name}.app`, "Contents", "MacOS", name)));
  }
  if (process.platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean);
    const apps = [["Google", "Chrome", "Application", "chrome.exe"], ["Microsoft", "Edge", "Application", "msedge.exe"], ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"], ["Chromium", "Application", "chrome.exe"]];
    return apps.flatMap((app) => roots.map((root) => path.join(root, ...app)));
  }
  const names = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "microsoft-edge-stable", "microsoft-edge", "brave-browser"];
  const dirs = [...new Set([...(env.PATH || "").split(path.delimiter).filter((dir) => path.isAbsolute(dir)), "/usr/bin", "/usr/local/bin", "/snap/bin"])];
  return names.flatMap((name) => dirs.map((dir) => path.join(dir, name)));
}

/** The browser the optional crawler brought along (Playwright's own Chromium), if it's installed. */
function crawlersBrowser(dir) {
  const names = new Set(["Google Chrome for Testing", "Chromium", "chrome", "chrome.exe", "headless_shell", "headless_shell.exe", "chrome-headless-shell", "chrome-headless-shell.exe"]);
  const look = (at, depth) => {
    let entries;
    try { entries = fs.readdirSync(at, { withFileTypes: true }); } catch { return null; }
    const file = entries.find((e) => e.isFile() && names.has(e.name));
    if (file) return path.join(at, file.name);
    if (depth === 0) return null;
    for (const e of entries) {
      const found = e.isDirectory() && !/^(Resources|locales|Frameworks)$/.test(e.name) ? look(path.join(at, e.name), depth - 1) : null;
      if (found) return found;
    }
    return null;
  };
  return look(dir, 6);
}

/** The browser to print with, or "". `chosen` is RANKNEST_CHROME_PATH: when it's set, nothing else is used. */
export function findChrome({ chosen = "", crawlerBrowsers = "", env = process.env } = {}) {
  if (chosen) return isFile(chosen) ? chosen : "";
  return usualPlaces(env).find(isFile) ?? ((crawlerBrowsers && crawlersBrowser(crawlerBrowsers)) || "");
}

/** What it's started with. Nothing here lets it reach the internet: every name but this computer's leads nowhere. */
function flags(profile, noSandbox) {
  return [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`,
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--no-proxy-server",
    "--no-first-run", "--no-default-browser-check", "--no-pings", "--disable-background-networking", "--disable-component-update", "--disable-default-apps",
    "--disable-domain-reliability", "--disable-client-side-phishing-detection", "--disable-extensions", "--disable-sync", "--disable-breakpad", "--disable-gpu",
    "--disable-features=Translate,OptimizationHints,MediaRouter,AutofillServerCommunication,CertificateTransparencyComponentUpdater,InterestFeedContentSuggestions",
    "--metrics-recording-only", "--mute-audio", "--hide-scrollbars", "--force-color-profile=srgb",
    // Without these two it would ask the computer's own password store for a key, and macOS would show a window about it.
    "--password-store=basic", "--use-mock-keychain",
    ...(noSandbox ? ["--no-sandbox"] : []),
    "about:blank",
  ];
}

/** One running browser: commands go in and answers come out as JSON, each ending in a zero byte. */
class Connection {
  constructor(child) {
    this.child = child;
    this.next = 0;
    this.waiting = new Map();
    this.listeners = new Set();
    this.closed = null;
    let rest = Buffer.alloc(0);
    child.stdio[4].on("data", (chunk) => {
      rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      for (let end; (end = rest.indexOf(0)) !== -1; rest = rest.subarray(end + 1)) this.read(rest.subarray(0, end).toString("utf8"));
    });
    const over = (why) => this.end(new Error(why));
    child.once("error", (err) => over(`the browser couldn't start (${err.message})`));
    child.once("exit", (code, signal) => over(`the browser closed (${signal ?? code})`));
    for (const pipe of [child.stdio[3], child.stdio[4]]) pipe.on("error", () => over("the browser closed"));
  }

  read(text) {
    let message;
    try { message = JSON.parse(text); } catch { return; }
    if (message.id !== undefined) {
      const job = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (message.error) job?.reject(new Error(message.error.message));
      else job?.resolve(message.result);
      return;
    }
    for (const listen of [...this.listeners]) listen(message);
  }

  end(err) {
    if (this.closed) return;
    this.closed = err;
    for (const job of this.waiting.values()) job.reject(err);
    this.waiting.clear();
    for (const listen of [...this.listeners]) listen({ method: "closed", params: {} });
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(this.closed);
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }
}

/** Waits for a page's fonts and images. With the page's own scripts off no timer ever fires, so this waits only on promises the browser settles itself. */
const SETTLE = `(() => {
  for (const img of document.images) if (img.loading === "lazy") img.loading = "eager";
  const images = Array.from(document.images, (img) => img.decode().catch(() => null));
  return Promise.all([document.fonts ? document.fonts.ready : null, ...images]).then(() => true);
})()`;

/**
 * @param {{ find: () => string, noSandbox?: boolean, log?: (line: string) => void, idleMs?: number }} opts
 */
export function createChrome({ find, noSandbox = false, log = () => {}, idleMs = IDLE_MS }) {
  let running = null; // { connection, profile }, or the promise of it
  let pages = 0;
  let idle = null;
  let stopped = false;

  async function start() {
    const file = find();
    if (!file) throw new Error("no browser was found on this computer");
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ranknest-print-"));
    const child = spawn(file, flags(profile, noSandbox), { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], env: systemEnv(), windowsHide: true });
    let said = "";
    child.stderr.setEncoding("utf8").on("data", (text) => { said = (said + text).slice(-2000); });
    const connection = new Connection(child);
    child.once("exit", () => {
      if (running?.connection === connection) running = null;
      fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }, () => {});
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), START_MS);
    try {
      const { product } = await connection.send("Browser.getVersion");
      log(`started ${product} (${file})`);
      return { connection, child };
    } catch (err) {
      child.kill("SIGKILL");
      throw new Error(`${err.message}${said ? `: ${said.trim().split("\n").at(-1)}` : ""}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async function browser() {
    clearTimeout(idle);
    if (stopped) throw new Error("the launcher is stopping");
    if (!running) {
      const starting = start();
      running = starting;
      starting.then((started) => { if (running === starting) running = started; }, () => { if (running === starting) running = null; });
    }
    return running;
  }

  async function close() {
    clearTimeout(idle);
    const now = await Promise.resolve(running).catch(() => null);
    running = null;
    if (!now || now.child.exitCode !== null || now.child.signalCode !== null) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => now.child.kill("SIGKILL"), 3000);
      now.child.once("exit", () => { clearTimeout(timer); resolve(); });
      now.connection.send("Browser.close").catch(() => now.child.kill("SIGKILL"));
    });
  }

  /**
   * An empty page in a private window of its own, for one report. It may load `target` once, and images, style sheets
   * and fonts from the same origin. Everything else is refused before it's sent, and the page's own scripts are off.
   */
  async function open({ target, width, height, blocked = () => {} }) {
    pages++;
    let connection, session, targetId, browserContextId, listen, done = false;
    const close = async () => {
      if (done) return;
      done = true;
      pages--;
      if (listen) connection.listeners.delete(listen);
      if (browserContextId) await connection.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
      if (!pages && !stopped) idle = setTimeout(() => void closeIdle(), idleMs).unref();
    };
    const closeIdle = async () => { if (!pages) await quit(); };
    try {
      ({ connection } = await browser());
      ({ browserContextId } = await connection.send("Target.createBrowserContext", { disposeOnDetach: true }));
      await connection.send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId });
      ({ targetId } = await connection.send("Target.createTarget", { url: "about:blank", browserContextId, width, height }));
      ({ sessionId: session } = await connection.send("Target.attachToTarget", { targetId, flatten: true }));
      const send = (method, params) => connection.send(method, params, session);

      const { origin } = new URL(target);
      let asked = false, status = 0, gone = null, loaded = () => {}, failed = () => {};
      const allowed = ({ resourceType, request }) => {
        if (resourceType === "Document") {
          if (asked || request.url !== target) return false;
          asked = true;
          return true;
        }
        if (!["Image", "Stylesheet", "Font"].includes(resourceType)) return false;
        try { return new URL(request.url).origin === origin; } catch { return false; }
      };
      listen = ({ method, params, sessionId }) => {
        if (method === "closed") { gone = "the browser closed"; failed(new Error(gone)); return; }
        if (sessionId !== session) return;
        if (method === "Fetch.requestPaused") {
          const ok = allowed(params);
          if (!ok) blocked(params.resourceType, params.request.url);
          void send(ok ? "Fetch.continueRequest" : "Fetch.failRequest", { requestId: params.requestId, ...(ok ? {} : { errorReason: "BlockedByClient" }) }).catch(() => {});
        } else if (method === "Network.responseReceived" && params.type === "Document") {
          status = params.response.status;
        } else if (method === "Page.loadEventFired") {
          loaded();
        } else if (method === "Inspector.targetCrashed") {
          gone = "the page crashed";
          failed(new Error(gone));
        }
      };
      connection.listeners.add(listen);

      await send("Page.enable");
      await send("Network.enable");
      await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
      await send("Emulation.setScriptExecutionDisabled", { value: true });
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      const { frameTree } = await send("Page.getFrameTree");

      return {
        /** Loads the report and gives the status its server answered with. */
        async load() {
          const ready = new Promise((resolve, reject) => { loaded = resolve; failed = reject; });
          ready.catch(() => {});
          const { errorText } = await send("Page.navigate", { url: target });
          if (errorText) throw new Error(errorText);
          await ready;
          return status;
        },
        async settle() {
          const { executionContextId } = await send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "ranknest" });
          const { exceptionDetails } = await send("Runtime.evaluate", { expression: SETTLE, contextId: executionContextId, awaitPromise: true });
          if (exceptionDetails) throw new Error(exceptionDetails.text);
        },
        /** The first screen as a PNG, `across` pixels wide. */
        async cover(across) {
          const { data } = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale: across / width } });
          return Buffer.from(data, "base64");
        },
        async print(options) {
          const { data } = await send("Page.printToPDF", options);
          return Buffer.from(data, "base64");
        },
        gone: () => gone,
        close,
      };
    } catch (err) {
      await close();
      throw err;
    }
  }

  const quit = close;
  return {
    available: () => find() !== "",
    open,
    async stop() {
      stopped = true;
      await quit();
    },
  };
}
