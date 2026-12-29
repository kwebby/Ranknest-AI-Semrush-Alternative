// Keeps the tests off the network. scripts/test.mjs loads this first into every Node program a test starts, and
// into every thread. It must be loaded with --require: with --import, a thread's own code can run before it.
// It refuses connections to other computers, and to this app's own ports on this one, so a test can't reach a
// running copy of the app or its crawler. It writes down each try, and scripts/test.mjs fails the run for it.
"use strict";
const childProcess = require("node:child_process"), dgram = require("node:dgram"), dns = require("node:dns"), fs = require("node:fs"), net = require("node:net"), threads = require("node:worker_threads");
const { syncBuiltinESMExports } = require("node:module");

/** The app's port, the demo's and the crawler's. TEST_NEVER_PORTS adds more, separated by commas. */
const NEVER = new Set([7171, 7172, 8800, ...(process.env.TEST_NEVER_PORTS || "").split(",").filter(Boolean).map(Number)]);
const LOG = process.env.TEST_BLOCKED_LOG;

/** Where in the app's code a blocked try came from. Often cut short, because the code had waited for something. */
const from = () => (new Error().stack || "").split("\n").slice(2).filter((l) => /\/frontend\//.test(l) && !/node_modules/.test(l)).slice(0, 2).map((l) => l.replace(/^.*\/frontend\//, "").replace(/\)$/, "")).join(" < ");
const blocked = (what) => {
  const where = from();
  try { fs.appendFileSync(LOG, `${what}${where ? `  (${where})` : ""}\n`); } catch { /* still blocked */ }
  return Object.assign(new Error(`Blocked: a test tried a ${what}. Tests must not contact anything real.`), { code: "ECONNREFUSED" });
};
const bare = (host) => String(host).toLowerCase().replace(/^\[|\]$/g, "").replace(/^::ffff:(?=127\.)/, "");
const thisMachine = (host) => {
  const h = bare(host);
  return h === "localhost" || h === "::1" || h === "::" || h === "0.0.0.0" || (net.isIPv4(h) && h.startsWith("127."));
};

/** net.Socket.connect takes (options), (port, host), (path), or one array Node has already sorted out. `options` is that object, if there is one. */
function target(args) {
  let [first, second] = args;
  if (Array.isArray(first)) [first, second] = first;
  if (first && typeof first === "object") return { pipe: typeof first.path === "string" && first.port === undefined, host: first.host || "localhost", port: Number(first.port), options: first };
  if (typeof first === "string" && !/^\d+$/.test(first)) return { pipe: true };
  return { pipe: false, host: typeof second === "string" ? second : "localhost", port: Number(first) };
}

// Every TCP and TLS connection, whichever library makes it, goes through this one function.
const CHECKED = Symbol("checked lookup");
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const t = target(args);
  const refuse = (what) => { const err = blocked(what); process.nextTick(() => this.destroy(err)); return this; };
  if (t.pipe) return connect.apply(this, args);
  if (NEVER.has(t.port)) return refuse(`connection to ${t.host}:${t.port}`);
  if (thisMachine(t.host)) return connect.apply(this, args);
  // A name a test points at this machine is fine, but only if that's where it really leads, so the answer is
  // checked before it's used. That needs the options: without them, or with an address, it's refused now.
  if (net.isIP(bare(t.host)) || !t.options) return refuse(`connection to ${t.host}:${t.port}`);
  const find = t.options.lookup || dns.lookup;
  if (!find[CHECKED]) {
    t.options.lookup = Object.assign((host, options, done) => find(host, options, (err, found, family) => {
      if (err) return done(err);
      const outside = [found].flat().map((a) => (a && typeof a === "object" ? a.address : a)).find((a) => !thisMachine(a));
      return outside === undefined ? done(null, found, family) : done(blocked(`connection to ${host} (${outside}):${t.port}`));
    }), { [CHECKED]: true });
  }
  return connect.apply(this, args);
};

// Looking up a name sends it to other computers. Tests that need an answer replace these functions with their own.
const missing = (host) => { blocked(`name lookup of ${host}`); return Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND", syscall: "getaddrinfo", hostname: host }); };
const lookup = dns.lookup, lookupLater = dns.promises.lookup;
const here = (host) => !host || net.isIP(String(host)) || thisMachine(host);
dns.lookup = function (host, options, done) {
  if (here(host)) return lookup.call(this, host, options, done);
  const err = missing(host), cb = typeof options === "function" ? options : done;
  process.nextTick(() => cb(err));
};
dns.promises.lookup = async function (host, options) {
  if (here(host)) return lookupLater.call(this, host, options);
  throw missing(host);
};

// UDP can carry data out too, including name lookups that skip the functions above.
for (const name of ["send", "connect"]) {
  const real = dgram.Socket.prototype[name];
  dgram.Socket.prototype[name] = function (...args) {
    const host = args.find((a) => typeof a === "string" && (net.isIP(a) || a === "localhost"));
    if (host && thisMachine(host)) return real.apply(this, args);
    throw blocked(`UDP message to ${host || "another address"}`);
  };
}

// Every program and thread a test starts gets this file too, even when the test gives it settings of its own.
const ME = `--require=${__filename}`;
const guarded = (env) => {
  const out = { ...(env || process.env) };
  if (!String(out.NODE_OPTIONS || "").includes(ME)) out.NODE_OPTIONS = `${ME} ${out.NODE_OPTIONS || ""}`.trim();
  for (const name of ["TEST_BLOCKED_LOG", "TEST_NEVER_PORTS"]) if (process.env[name]) out[name] = process.env[name];
  return out;
};
// spawn, fork, exec and execFile all end here, with the settings already written out as "NAME=value".
const start = childProcess.ChildProcess.prototype.spawn;
childProcess.ChildProcess.prototype.spawn = function (options) {
  const env = Object.fromEntries((options.envPairs || []).map((pair) => [pair.slice(0, pair.indexOf("=", 1)), pair.slice(pair.indexOf("=", 1) + 1)]));
  return start.call(this, { ...options, envPairs: Object.entries(guarded(options.envPairs ? env : null)).map(([k, v]) => `${k}=${v}`) });
};
for (const name of ["spawnSync", "execFileSync", "execSync"]) {
  const real = childProcess[name];
  childProcess[name] = function (what, ...rest) {
    // (command, [arguments], [options]), or (command, [options]) for execSync. Either of the last two can be left out.
    const i = rest.findIndex((a) => a && typeof a === "object" && !Array.isArray(a)), at = i === -1 ? rest.length : i;
    const list = rest.slice(0, at), options = i === -1 ? {} : rest[i];
    return real.call(this, what, ...list, { ...options, env: guarded(options.env) });
  };
}
threads.Worker = class Worker extends threads.Worker {
  constructor(file, options = {}) {
    const env = options.env && options.env !== threads.SHARE_ENV ? { env: guarded(options.env) } : {};
    super(file, { ...options, ...env, execArgv: [...new Set([...(options.execArgv || process.execArgv), ME])] });
  }
};
syncBuiltinESMExports();
