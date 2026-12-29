// Where everything is, and which settings the app starts with.
//
// Settings come from .env.local beside package.json (.env.example lists them), and RANKNEST_… names may also be set in
// the shell. Keys in the shell are never used: an OPENAI_API_KEY exported for something else would be spent without
// anyone having chosen that. In a container the environment is the only place for settings, so there it counts in full.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const FRONTEND = path.join(ROOT, "frontend");
export const CRAWLER_SOURCE = path.join(ROOT, "crawler");
export const STANDALONE = path.join(FRONTEND, ".next", "standalone");
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

export const DEFAULT_PORT = 7171;
export const DEMO_PORT = 7172;
/** sample/folder.ts writes this into every demo folder. */
export const DEMO_MARKER = "demo-mode.txt";

/** A setting that can't be used. Its message is shown as it is, and the app doesn't start. */
export class SettingError extends Error {}

/** NAME=value lines, as lib/env-file.ts reads them. */
export function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf("=");
    if (at === -1 || line.trimStart().startsWith("#")) continue;
    const name = line.slice(0, at).trim().replace(/^export\s+/, "");
    const value = line.slice(at + 1).trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) out[name] = /^(["']).*\1$/.test(value) && value.length > 1 ? value.slice(1, -1) : value;
  }
  return out;
}

export function readEnvFile(file) {
  try {
    return parseEnv(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw new SettingError(`Couldn't read ${file}: ${err.message}`);
  }
}

/** What programs need to run at all: folders, language, time zone, proxy and certificates. Nothing that holds a key. */
const SYSTEM = /^(path|pathext|comspec|systemroot|systemdrive|windir|os|home|homedrive|homepath|userprofile|user|username|logname|shell|appdata|localappdata|programdata|programfiles.*|tmpdir|temp|tmp|lang|lc_\w+|tz|term|no_color|force_color|https?_proxy|no_proxy|all_proxy|node_extra_ca_certs|ssl_cert_file|ssl_cert_dir|xdg_\w+)$/i;
export const systemEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([name]) => SYSTEM.test(name)));

/** Names only the launcher sets, so a value from a file or the shell never stands in for one. */
const LAUNCHERS_OWN = /^(SEOFY_|PORT$|HOSTNAME$|NODE_ENV$|NODE_OPTIONS$|RANKNEST_SAMPLE$)/;
/** Two of the app's own switches that a person may set. */
const ALLOWED_SEOFY = new Set(["SEOFY_CLAUDE_PATH", "SEOFY_SUPABASE_API_URL"]);

const yes = (value) => /^(1|true|yes)$/i.test(value ?? "");
const expandHome = (p) => (p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? path.join(os.homedir(), p.slice(1)) : p);

function readPort(value, fallback, name) {
  if (!value) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SettingError(`${name}=${value} isn't a port. Use a number from 1 to 65535.`);
  return port;
}

/**
 * Everything the launcher needs to know, from the shell's settings and .env.local.
 *
 * `home` holds what must stay out of the data folder: the key that locks saved sign-ins, the log, and the note that a
 * restore is waiting. Demo mode has a home of its own, and gets none of your keys.
 */
export function loadSettings({ demo = false, env = process.env, file = path.join(ROOT, ".env.local") } = {}) {
  const fromFile = readEnvFile(file);
  const container = yes(env.RANKNEST_CONTAINER);
  const fromShell = Object.fromEntries(Object.entries(env).filter(([name, value]) => value && (container || name.startsWith("RANKNEST_")) && !SYSTEM.test(name)));
  const all = { ...fromFile, ...fromShell };

  const base = path.resolve(expandHome(all.RANKNEST_HOME || path.join(os.homedir(), ".ranknestai")));
  const home = demo ? path.join(base, "demo") : base;
  const custom = !demo && !!all.RANKNEST_DATA_DIR;
  const dataDir = custom ? path.resolve(expandHome(all.RANKNEST_DATA_DIR)) : path.join(home, "data");
  if (custom && (dataDir === path.parse(dataDir).root || dataDir === os.homedir())) throw new SettingError(`RANKNEST_DATA_DIR=${all.RANKNEST_DATA_DIR} can't be used. Give the app a folder of its own.`);

  const port = demo ? readPort(all.RANKNEST_DEMO_PORT, DEMO_PORT, "RANKNEST_DEMO_PORT") : readPort(all.RANKNEST_PORT, DEFAULT_PORT, "RANKNEST_PORT");
  const listen = demo && !container ? "127.0.0.1" : all.RANKNEST_LISTEN || "127.0.0.1";
  if (listen !== "127.0.0.1" && listen !== "0.0.0.0") throw new SettingError(`RANKNEST_LISTEN=${listen} can't be used. It can be 127.0.0.1 (this computer only) or 0.0.0.0 (every network this computer is on).`);
  const open = listen !== "127.0.0.1" && !container;
  if (open && !yes(all.RANKNEST_I_KNOW_THERE_IS_NO_LOGIN)) {
    throw new SettingError("RANKNEST_LISTEN=0.0.0.0 lets every computer on your network use this app, your keys and your data. There is no login.\nIf that's really what you want, also set RANKNEST_I_KNOW_THERE_IS_NO_LOGIN=1.");
  }

  let url = `http://localhost:${port}`;
  if (!demo && all.RANKNEST_URL) {
    try {
      const given = new URL(all.RANKNEST_URL);
      if (!/^https?:$/.test(given.protocol) || given.pathname !== "/" || given.search || given.username) throw new Error();
      url = given.origin;
    } catch {
      throw new SettingError(`RANKNEST_URL=${all.RANKNEST_URL} isn't an address the app can use. Write it like https://ranknest.example, with nothing after the name.`);
    }
  }

  /** What the server gets from the person's settings. Demo mode gets nothing. */
  const app = demo ? {} : Object.fromEntries(Object.entries(all).filter(([name]) => !LAUNCHERS_OWN.test(name) || ALLOWED_SEOFY.has(name)));
  return { demo, container, home, dataDir, custom, port, listen, open, url, app, envFile: file, chrome: { path: all.RANKNEST_CHROME_PATH || "", noSandbox: yes(all.RANKNEST_CHROME_NO_SANDBOX) } };
}

/** 32 random bytes, in the form lib/launcher.ts and lib/pdf/print.ts accept. */
export const newToken = () => randomBytes(32).toString("base64url");

/** Makes a folder only this user can open. */
export function privateFolder(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // An existing folder keeps its own mode: someone who shares one on purpose isn't overruled.
}

/**
 * The key that locks saved sign-ins (lib/ai/plans). It's kept beside the data folder, never in it, so a copy or a
 * backup of the data can't open them.
 */
export function secretsKey(home) {
  const file = path.join(home, "secrets.key");
  try {
    const saved = fs.readFileSync(file, "utf8").trim();
    if (Buffer.from(saved, "base64").length === 32) return saved;
    throw new SettingError(`${file} is damaged. Delete it, start again, and sign in to your AI plan again.`);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const made = randomBytes(32).toString("base64");
  fs.writeFileSync(file, `${made}\n`, { mode: 0o600, flag: "wx" });
  return made;
}

/** The newest change among the files the build is made from, so an old build isn't started after an update. */
export function sourceStamp(frontend = FRONTEND) {
  const hash = createHash("sha256");
  const look = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "__tests__" && entry.name !== "node_modules") look(at);
      } else if (entry.isFile() && entry.name !== ".DS_Store") {
        hash.update(path.relative(frontend, at).split(path.sep).join("/")).update(fs.readFileSync(at));
      }
    }
  };
  for (const dir of ["app", "components", "lib", "public", "sample"]) if (fs.existsSync(path.join(frontend, dir))) look(path.join(frontend, dir));
  for (const name of ["package-lock.json", "next.config.ts", "middleware.ts", "instrumentation.ts"]) hash.update(name).update(fs.readFileSync(path.join(frontend, name)));
  return hash.digest("hex");
}
export const STAMP_FILE = path.join(FRONTEND, ".next", "ranknest-build.txt");
