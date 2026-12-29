// Installing and running the crawler, with a stand-in for Python: a small script that writes down what it's asked.
// Nothing is downloaded.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { createCrawler } from "../launcher/crawler.mjs";
import { newToken } from "../launcher/settings.mjs";
import { freePort, scratch, until } from "./helpers.mjs";

const root = scratch();
const open = [];
afterEach(async () => { for (const c of open.splice(0)) await c.stop(); });
let n = 0;

/** Writes its arguments to calls.txt. `-m venv` makes a second one, as the real one does. */
const python = (dir) => `#!/usr/bin/env node
const fs = require("node:fs"), browsers = process.env.PLAYWRIGHT_BROWSERS_PATH, args = process.argv.slice(2).join(" ");
fs.appendFileSync(${JSON.stringify(path.join(dir, "calls.txt"))}, args.split("\\n")[0] + "\\n");
if (args === "-m venv .venv") { fs.mkdirSync(".venv/bin", { recursive: true }); fs.copyFileSync(process.argv[1], ".venv/bin/python"); }
if (args.endsWith("-r requirements.txt") && fs.existsSync(${JSON.stringify(path.join(dir, "offline"))})) { console.error("ERROR: No matching distribution"); process.exit(1); }
if (args === "-m playwright install chromium") { fs.mkdirSync(browsers, { recursive: true }); fs.writeFileSync(browsers + "/chromium", ""); }
if (args.includes("sync_playwright")) console.log(fs.existsSync(browsers + "/chromium") ? "BROWSER_OK" : "BROWSER_MISSING");
if (args.startsWith("-m uvicorn")) {
  require("node:http").createServer((req, res) => res.end(JSON.stringify({ ok: true, auth: req.headers["x-sidecar-token"] === process.env.SIDECAR_TOKEN }))).listen(Number(process.argv.at(-1)), "127.0.0.1");
  process.stdin.on("end", () => process.exit(0)).resume();
}
`;
async function setUp(found = true) {
  const dir = path.join(root, String(++n)), dataDir = path.join(dir, "data"), source = path.join(dir, "source");
  for (const at of [dataDir, path.join(source, "__pycache__")]) mkdirSync(at, { recursive: true });
  for (const [name, text] of [["app.py", "1"], ["requirements.txt", "crawl4ai==1"], ["__pycache__/x", "x"]]) writeFileSync(path.join(source, name), text);
  writeFileSync(path.join(dir, "python"), python(dir));
  chmodSync(path.join(dir, "python"), 0o755);
  const make = async () => {
    const c = createCrawler({ dataDir, source, port: await freePort(), token: newToken(), python: async () => (found ? { command: path.join(dir, "python"), args: [], version: "3.13" } : null) });
    open.push(c);
    return c;
  };
  return { dir, dataDir, source, make, crawler: await make(), calls: () => (existsSync(path.join(dir, "calls.txt")) ? readFileSync(path.join(dir, "calls.txt"), "utf8").trim().split("\n") : []), saved: () => JSON.parse(readFileSync(path.join(dataDir, "crawler-status.json"), "utf8")) };
}

describe("the crawler", { skip: process.platform === "win32" && "its stand-in for Python is a script with a #! line" }, () => {
  it("is never downloaded without being asked for", async () => {
    const s = await setUp();
    await s.crawler.launch();
    assert.equal(s.saved().state, "declined");
    assert.deepEqual(s.calls(), []);
    assert.equal(existsSync(path.join(s.dataDir, "crawler")), false);
  });

  it("installs in its own folder, starts, and starts again next time without installing", async () => {
    const s = await setUp();
    assert.equal(s.crawler.install(), true);
    assert.equal(s.crawler.install(), false, "one at a time");
    await s.crawler.done();
    assert.equal(s.crawler.status().state, "running", s.crawler.status().detail);
    assert.deepEqual(s.calls().slice(0, 4), ["-m venv .venv", "-m pip install --upgrade pip", "-m pip install -r requirements.txt", "-m playwright install chromium"]);
    assert.equal(existsSync(path.join(s.dataDir, "crawler/__pycache__")), false);
    await s.crawler.stop();

    writeFileSync(path.join(s.source, "app.py"), "2");
    const before = s.calls().length, next = await s.make();
    await next.launch();
    assert.equal(next.status().state, "running", next.status().detail);
    assert.ok(!s.calls().slice(before).some((c) => /pip|install/.test(c)), "nothing is downloaded at start");
    assert.equal(readFileSync(path.join(s.dataDir, "crawler/app.py"), "utf8"), "2", "but its own files are this version's");
  });

  it("says when it needs installing again, and does that only when asked", async () => {
    const s = await setUp();
    s.crawler.install({ start: false });
    await s.crawler.done();
    assert.equal(s.crawler.installed(), true);
    writeFileSync(path.join(s.source, "requirements.txt"), "crawl4ai==2");
    const before = s.calls().length;
    await s.crawler.launch();
    assert.deepEqual([s.crawler.status().state, s.calls().length], ["unavailable", before]);
    s.crawler.install();
    await s.crawler.done();
    assert.equal(s.crawler.status().state, "running");
    assert.ok(!s.calls().slice(before).includes("-m venv .venv"), "its environment is kept");
  });

  it("explains a failed installation and a missing Python", async () => {
    const s = await setUp();
    writeFileSync(path.join(s.dir, "offline"), "");
    s.crawler.install();
    await s.crawler.done();
    assert.equal(s.saved().state, "failed");
    assert.match(s.saved().detail, /No matching distribution/);
    await s.crawler.launch();
    assert.match(s.saved().detail, /didn't finish/);
    const none = await setUp(false);
    none.crawler.install();
    await none.crawler.done();
    assert.equal(none.saved().state, "needs-python");
  });

  it("goes away completely", async () => {
    const s = await setUp();
    s.crawler.install();
    await s.crawler.done();
    assert.ok((await s.crawler.remove()).freedBytes > 0);
    assert.equal(existsSync(path.join(s.dataDir, "crawler")), false);
    assert.equal(s.saved().state, "declined");
  });

  it("stopping interrupts an installation", async () => {
    const s = await setUp();
    writeFileSync(path.join(s.dir, "python"), "#!/usr/bin/env node\nsetTimeout(() => {}, 60_000);\n");
    s.crawler.install();
    await until(() => /Python environment/.test(s.crawler.status().detail));
    const started = Date.now();
    await s.crawler.stop();
    assert.ok(Date.now() - started < 4000);
  });
});
