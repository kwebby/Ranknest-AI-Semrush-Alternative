import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { openLog } from "../launcher/log.mjs";
import { loadSettings, parseEnv, SettingError, secretsKey, sourceStamp, systemEnv } from "../launcher/settings.mjs";
import { scratch } from "./helpers.mjs";

const dir = scratch();
const none = path.join(dir, "none");
const load = (env = {}, text = "", demo = false) => {
  const file = path.join(dir, "settings.env");
  writeFileSync(file, text);
  return loadSettings({ env, file: text ? file : none, demo });
};
const refuses = (env, about) => assert.throws(() => load(env), (err) => err instanceof SettingError && about.test(err.message));

describe("settings", () => {
  it("are safe when nothing is set", () => {
    const s = load();
    assert.equal(s.listen, "127.0.0.1");
    assert.equal(s.open, false);
    assert.equal(s.port, 7171);
    assert.equal(s.url, "http://localhost:7171");
    assert.equal(s.home, path.join(os.homedir(), ".ranknestai"));
    assert.equal(s.dataDir, path.join(os.homedir(), ".ranknestai", "data"));
    assert.deepEqual(s.app, {});
  });

  it("read .env.local, and RANKNEST_ names in the shell win", () => {
    const s = load({ RANKNEST_PORT: "7301" }, 'OPENAI_API_KEY="made-up"\n# a note\nexport RANKNEST_PORT=7300\r\nDATAFORSEO_LOGIN=someone@example.com\n');
    assert.equal(s.port, 7301);
    assert.equal(s.app.OPENAI_API_KEY, "made-up");
    assert.equal(s.app.DATAFORSEO_LOGIN, "someone@example.com");
    assert.deepEqual(parseEnv("A=1=2\nB='x'\nnot a line\n=x\nC="), { A: "1=2", B: "x", C: "" });
  });

  it("never spend a key exported in the shell for something else, except in a container", () => {
    assert.equal(load({ OPENAI_API_KEY: "made-up" }).app.OPENAI_API_KEY, undefined);
    assert.equal(load({ OPENAI_API_KEY: "made-up", RANKNEST_CONTAINER: "1" }).app.OPENAI_API_KEY, "made-up");
  });

  it("keep the launcher's own names out of reach", () => {
    const { app } = load({}, "SEOFY_DATA_DIR=/x\nSEOFY_INTERNAL_TOKEN=x\nNODE_OPTIONS=--inspect\nPORT=1\nNODE_ENV=x\nRANKNEST_SAMPLE=1\nSEOFY_CLAUDE_PATH=/usr/bin/true\n");
    assert.deepEqual(app, { SEOFY_CLAUDE_PATH: "/usr/bin/true" });
  });

  it("give demo mode a home of its own and none of the keys", () => {
    const s = load({ RANKNEST_DATA_DIR: "/somewhere", RANKNEST_LISTEN: "0.0.0.0" }, "OPENAI_API_KEY=made-up\n", true);
    assert.deepEqual([s.app, s.port, s.listen, s.custom], [{}, 7172, "127.0.0.1", false]);
    assert.equal(s.dataDir, path.join(os.homedir(), ".ranknestai", "demo", "data"));
  });

  it("open the app to the network only when that's said twice, with a warning", () => {
    refuses({ RANKNEST_LISTEN: "0.0.0.0" }, /There is no login/);
    const s = load({ RANKNEST_LISTEN: "0.0.0.0", RANKNEST_I_KNOW_THERE_IS_NO_LOGIN: "1" });
    assert.deepEqual([s.listen, s.open], ["0.0.0.0", true]);
    refuses({ RANKNEST_LISTEN: "192.168.1.5" }, /can't be used/);
  });

  it("refuse what can't work", () => {
    refuses({ RANKNEST_PORT: "http" }, /isn't a port/);
    refuses({ RANKNEST_PORT: "70000" }, /isn't a port/);
    refuses({ RANKNEST_DATA_DIR: os.homedir() }, /folder of its own/);
    refuses({ RANKNEST_DATA_DIR: "/" }, /folder of its own/);
    refuses({ RANKNEST_URL: "ranknest.example" }, /isn't an address/);
    refuses({ RANKNEST_URL: "https://ranknest.example/app" }, /isn't an address/);
    assert.equal(load({ RANKNEST_URL: "https://ranknest.example/" }).url, "https://ranknest.example");
  });

  it("pass programs their folders and language, and nothing that looks like a key", () => {
    assert.deepEqual(systemEnv({ PATH: "/bin", HOME: "/h", LANG: "en", AWS_SECRET_ACCESS_KEY: "x", GITHUB_TOKEN: "x", OPENAI_API_KEY: "x" }), { PATH: "/bin", HOME: "/h", LANG: "en" });
  });
});

describe("the key that locks saved sign-ins", () => {
  it("is made once, readable only by its owner, and a damaged one isn't replaced silently", () => {
    const home = path.join(dir, "home");
    mkdirSync(home);
    const key = secretsKey(home), file = path.join(home, "secrets.key");
    assert.equal(Buffer.from(key, "base64").length, 32);
    assert.equal(secretsKey(home), key);
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
    writeFileSync(file, "short\n");
    assert.throws(() => secretsKey(home), /damaged/);
    assert.equal(readFileSync(file, "utf8"), "short\n");
  });
});

describe("the build's stamp", () => {
  it("changes with the source, not with tests", () => {
    const at = path.join(dir, "frontend");
    for (const name of ["app", "lib/__tests__"]) mkdirSync(path.join(at, name), { recursive: true });
    for (const name of ["package-lock.json", "next.config.ts", "middleware.ts", "instrumentation.ts", "app/page.tsx"]) writeFileSync(path.join(at, name), "1");
    const first = sourceStamp(at);
    writeFileSync(path.join(at, "lib/__tests__/a.test.ts"), "x");
    assert.equal(sourceStamp(at), first);
    writeFileSync(path.join(at, "app/page.tsx"), "2");
    assert.notEqual(sourceStamp(at), first);
  });
});

describe("the log", () => {
  it("leaves out keys and one-time tokens", () => {
    const log = openLog(path.join(dir, "log"));
    log.write("app", `GET /api/reports/render/abc?t=SECRET-TOKEN&x=1\nAuthorization: Bearer abcdefghijkl\nkey ${["sk", "proj_abcdefghijklmnop"].join("-")} end`);
    const text = log.tail();
    assert.equal(readFileSync(log.file, "utf8").trim(), text);
    assert.doesNotMatch(text, /SECRET-TOKEN|abcdefghijkl/);
    assert.match(text, /\?t=…&x=1[\s\S]*Bearer …[\s\S]*key … end/);
  });
});
