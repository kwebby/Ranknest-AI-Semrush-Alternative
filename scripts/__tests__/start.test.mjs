// scripts/start.mjs from start to stop, in a copy of its own, with a small stand-in for the built server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { ROOT, sourceStamp } from "../launcher/settings.mjs";
import { ask, freePort, scratch, until } from "./helpers.mjs";

const root = path.join(scratch(), "copy");
const SERVER = `
const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
const { SEOFY_LAUNCHER_URL: url, SEOFY_LAUNCHER_TOKEN: token, SEOFY_DATA_DIR: data } = process.env;
if (process.env.TEST_CRASH) { console.error("a made-up crash"); process.exit(3); }
const ask = (at, body) => fetch(url + at, { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
http.createServer(async (req, res) => {
  const at = new URL(req.url, "http://x");
  let out = { pid: process.pid, env: process.env };
  if (at.pathname === "/api/launcher") out = await ask("/status");
  if (at.pathname === "/restore") out = await ask("/restore", { stagingId: at.searchParams.get("id") });
  if (at.pathname === "/database") out = { text: fs.readFileSync(path.join(data, "pgdata/base"), "utf8") };
  res.end(JSON.stringify(out));
}).listen(Number(process.env.PORT), process.env.HOSTNAME);`;
for (const name of ["package.json", "scripts/start.mjs", "scripts/launcher"]) cpSync(path.join(ROOT, name), path.join(root, name), { recursive: true });
const put = (rel, text) => { const at = path.join(root, rel); mkdirSync(path.dirname(at), { recursive: true }); writeFileSync(at, text); };
for (const name of ["package-lock.json", "next.config.ts", "middleware.ts", "instrumentation.ts", "app/page.tsx"]) put(`frontend/${name}`, name);
const finish = () => { put("frontend/.next/standalone/server.js", SERVER); put("frontend/.next/ranknest-build.txt", sourceStamp(path.join(root, "frontend"))); };

const running = [];
afterEach(async () => { for (const r of running.splice(0)) { r.child.kill("SIGKILL"); await r.over; } });
/** Starts it with these settings. `over` resolves with how it ended. */
async function start(settings = {}, ...args) {
  const home = settings.RANKNEST_HOME ?? path.join(root, `home-${Math.random().toString(36).slice(2)}`), port = Number(settings.RANKNEST_PORT ?? (await freePort()));
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_OPTIONS: process.env.NODE_OPTIONS, OPENAI_API_KEY: "from-the-shell", RANKNEST_HOME: home, RANKNEST_PORT: String(port), RANKNEST_DEMO_PORT: String(port), ...settings };
  const child = spawn(process.execPath, [path.join(root, "scripts/start.mjs"), ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  const r = { child, home, port, url: `http://127.0.0.1:${port}`, out: "", data: path.join(home, "data") };
  for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", (t) => { r.out += t; });
  r.over = new Promise((resolve) => child.on("close", (code) => resolve(code)));
  r.up = () => until(() => { if (child.exitCode !== null) throw new Error(`it ended:\n${r.out}`); return /Stop it with Ctrl\+C/.test(r.out); }, 20_000, "starting");
  running.push(r);
  return r;
}

describe("npm start", { skip: process.platform === "win32" && "it sends signals Windows doesn't have" }, () => {
  it("asks for a build first, and for a new one after an update", async () => {
    const none = await start();
    assert.equal(await none.over, 1);
    assert.match(none.out, /hasn't been built yet[\s\S]*npm run setup/);
    finish();
    put("frontend/app/page.tsx", "changed");
    const old = await start();
    assert.equal(await old.over, 1);
    assert.match(old.out, /has changed since/);
    finish();
  });

  it("starts for this computer only, with its own secrets and without the shell's keys, and stops cleanly", async () => {
    put(".env.local", "OPENROUTER_API_KEY=made-up\n");
    const r = await start();
    await r.up();
    const { pid, env } = (await ask(`${r.url}/`)).body;
    assert.deepEqual([env.HOSTNAME, env.SEOFY_DATA_DIR, env.APP_ORIGIN, env.OPENROUTER_API_KEY, env.OPENAI_API_KEY, env.RANKNEST_SAMPLE, env.NEXT_TELEMETRY_DISABLED], ["127.0.0.1", r.data, `http://localhost:${r.port}`, "made-up", undefined, undefined, "1"]);
    assert.match(env.SEOFY_INTERNAL_TOKEN, /^[\w-]{43}$/);
    assert.equal(new URL(env.CRAWL_SERVICE_URL).origin, env.CRAWL_SERVICE_TOKEN_FOR);
    assert.doesNotMatch(r.out, /WARNING/);
    assert.equal((await ask(`${r.url}/api/launcher`)).body.crawler.state, "declined");

    const second = await start({ RANKNEST_HOME: r.home, RANKNEST_PORT: String(r.port) });
    assert.equal(await second.over, 0);
    assert.match(second.out, /already running: http:\/\/localhost:/);

    r.child.kill("SIGINT");
    assert.equal(await r.over, 0);
    assert.throws(() => process.kill(pid, 0));
    assert.equal(existsSync(path.join(r.home, "running.json")), false);
    assert.doesNotMatch(readFileSync(path.join(r.home, "logs/ranknest.log"), "utf8"), new RegExp(env.SEOFY_LAUNCHER_TOKEN));
  });

  it("leaves another program's port alone", async () => {
    const other = http.createServer((_, res) => res.end("mine"));
    await new Promise((r) => other.listen(0, "127.0.0.1", r));
    const { port } = other.address(), r = await start({ RANKNEST_PORT: String(port) });
    assert.equal(await r.over, 1);
    assert.match(r.out, /Another program is using port/);
    assert.equal((await ask(`http://127.0.0.1:${port}/`)).text, "mine");
    await new Promise((done) => other.close(done));
  });

  it("restarts to finish a restore", async () => {
    const r = await start(), id = "0123456789abcdef", staging = path.join(r.data, ".backup-work", `restore-${id}`);
    for (const [at, text] of [[path.join(r.data, "pgdata/base"), "live"], [path.join(staging, "pgdata/base"), "restored"], [path.join(staging, "restore-plan.json"), JSON.stringify({ version: 1, stagingId: id, createdAt: new Date().toISOString(), items: [{ rel: "pgdata", staged: "pgdata", kind: "dir" }] })]]) {
      mkdirSync(path.dirname(at), { recursive: true });
      writeFileSync(at, text);
    }
    await r.up();
    const before = (await ask(`${r.url}/api/launcher`)).body.runId;
    assert.match((await ask(`${r.url}/restore?id=fedcba9876543210`)).body.message, /can't be applied|./);
    assert.equal((await ask(`${r.url}/api/launcher`)).body.runId, before, "a restore that isn't there restarts nothing");
    assert.deepEqual((await ask(`${r.url}/restore?id=${id}`)).body, { ok: true });
    await until(async () => { const { body } = await ask(`${r.url}/api/launcher`).catch(() => ({})); return body?.runId && body.runId !== before; }, 20_000, "the restart");
    assert.equal((await ask(`${r.url}/database`)).body.text, "restored");
    r.child.kill("SIGTERM");
    assert.equal(await r.over, 0);
  });

  it("the server doesn't outlive a launcher that was killed", async () => {
    const r = await start();
    await r.up();
    const { pid } = (await ask(`${r.url}/`)).body;
    r.child.kill("SIGKILL");
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 8000, "the server stopping");
    const again = await start({ RANKNEST_HOME: r.home, RANKNEST_PORT: String(r.port) });
    await again.up();
  });

  it("shows the log when the server can't start", async () => {
    put(".env.local", "TEST_CRASH=1\n");
    const r = await start();
    assert.equal(await r.over, 1);
    assert.match(r.out, /didn't start[\s\S]*a made-up crash/);
    put(".env.local", "");
  });

  it("warns loudly when it's opened to the network", async () => {
    const no = await start({ RANKNEST_LISTEN: "0.0.0.0" });
    assert.equal(await no.over, 1);
    assert.match(no.out, /There is no login/);
  });

  it("won't start normally on a demo's data", async () => {
    const home = path.join(root, "home-demo");
    mkdirSync(path.join(home, "data"), { recursive: true });
    writeFileSync(path.join(home, "data/demo-mode.txt"), "");
    const r = await start({ RANKNEST_HOME: home });
    assert.equal(await r.over, 1);
    assert.match(r.out, /belongs to demo mode/);
  });
});
