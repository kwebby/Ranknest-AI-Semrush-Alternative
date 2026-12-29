/**
 * Keeps demo mode offline, the same way on macOS, Linux and Windows. Nothing in this process can connect to another
 * computer, whichever API it uses (fetch, http, https, tls, a raw socket), or to another program on this one. No other
 * device can connect to it, and it can't start a program. Whatever it blocks is written down, so gaps are easy to find.
 *
 * Safety code: made-up services go in sample/hosts, and none of them may loosen it. __tests__/guard.test.ts checks it.
 */
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import path from "node:path";

/**
 * The ports on this computer that may be reached: the ones this process listens on itself. Everything else there belongs
 * to another program, such as a real copy of the app, its crawler or a database.
 */
const ours = new Set<number>();
/** Next is already listening when demo mode starts, and has written its port down. */
const isOurs = (port: number) => ours.has(port) || (port > 0 && port === Number(process.env.PORT));
/** One more port that's allowed: the PDF printer of the program that started the server (lib/pdf/print.ts). It only prints this server's own pages. */
export function allowPort(port: number) { if (Number.isInteger(port) && port > 0) ours.add(port); }

/**
 * What a name lookup returns. It's in the range reserved for network tests (RFC 2544), which the internet
 * doesn't carry. The app refuses the documentation ranges as "not a public website" but accepts this one
 * (lib/http/publicUrl), so sample sites pass its checks. Connecting to it is blocked below, like any address.
 */
const NOWHERE = "198.18.0.10";

let log = "";
const seen = new Set<string>();
/** Writes down each blocked thing once, so the gaps in demo mode are easy to find. */
export function logBlocked(what: string) {
  if (!log || seen.has(what)) return;
  seen.add(what);
  try { fs.appendFileSync(log, `${new Date().toISOString()} ${what}\n`); } catch { /* the log is only a help */ }
}

export function isThisComputer(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1") return true;
  // Only the whole address 127.x.x.x counts, so a name like 127.0.0.1.example.com doesn't.
  return net.isIPv4(h) && h.startsWith("127.");
}

/** Why a connection isn't allowed, or null if it is. */
export function refuse(host: string, port: number): string | null {
  if (!isThisComputer(host)) return `connection to ${host}:${port}`;
  return isOurs(port) ? null : `connection to port ${port} on this computer`;
}

const offline = (what: string) => Object.assign(new Error(`Demo mode is offline, so this was blocked: ${what}`), { code: "ENETUNREACH" });

/** net.Socket.connect takes (options), (port, host), (path) or one array Node has already sorted out. */
function target(args: unknown[]): { pipe: boolean; host: string; port: number } {
  let first: unknown = args[0], second: unknown = args[1];
  if (Array.isArray(first)) [first, second] = first as unknown[];
  if (first && typeof first === "object") {
    const o = first as { path?: unknown; host?: string; port?: number | string };
    return { pipe: typeof o.path === "string" && o.port === undefined, host: o.host || "localhost", port: Number(o.port) };
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return { pipe: true, host: "", port: 0 };
  return { pipe: false, host: typeof second === "string" ? second : "localhost", port: Number(first) };
}

/** `folder` is where the log goes. */
export function startGuard(folder: string) {
  const g = globalThis as { __rnSampleGuard?: boolean };
  if (g.__rnSampleGuard) return;
  g.__rnSampleGuard = true;
  log = path.join(folder, "sample-blocked.log");

  // 1. Every TCP and TLS connection, whichever library asks for it, goes through this one function.
  const connect = net.Socket.prototype.connect as (...a: unknown[]) => net.Socket;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const t = target(args), why = t.pipe ? "connection to a socket file" : refuse(t.host, t.port);
    if (!why) return connect.apply(this, args);
    logBlocked(why);
    process.nextTick(() => this.destroy(offline(why)));
    return this;
  } as typeof net.Socket.prototype.connect;

  // 2. UDP, which could carry data out too.
  for (const name of ["send", "connect"] as const) {
    (dgram.Socket.prototype as unknown as Record<string, unknown>)[name] = function () {
      logBlocked("UDP message");
      throw offline("UDP message");
    };
  }

  // 3. Name lookups: answered here, so not even the name of a site leaves this computer.
  type Done = (err: Error | null, ...rest: unknown[]) => void;
  const answer = (host: string, all: boolean): unknown[] => {
    const ip = net.isIP(host) ? host : isThisComputer(host) ? "127.0.0.1" : NOWHERE, family = net.isIPv6(ip) ? 6 : 4;
    return all ? [[{ address: ip, family }]] : [ip, family];
  };
  const wantsAll = (o: unknown) => typeof o === "object" && o !== null && !!(o as { all?: boolean }).all;
  const d = dns as unknown as Record<string, unknown>, dp = dns.promises as unknown as Record<string, unknown>;
  d.lookup = (host: string, options: unknown, done?: Done) => {
    const cb = (typeof options === "function" ? options : done) as Done;
    process.nextTick(() => cb(null, ...answer(host, wantsAll(options))));
  };
  dp.lookup = async (host: string, options?: unknown) => {
    const a = answer(host, wantsAll(options));
    return wantsAll(options) ? a[0] : { address: a[0], family: a[1] };
  };
  d.resolve4 = (host: string, options: unknown, done?: Done) => process.nextTick(() => ((typeof options === "function" ? options : done) as Done)(null, [answer(host, false)[0]]));
  dp.resolve4 = async (host: string) => [answer(host, false)[0]];
  for (const name of ["resolve", "resolve6", "resolveAny", "resolveCaa", "resolveCname", "resolveMx", "resolveNaptr", "resolveNs", "resolvePtr", "resolveSoa", "resolveSrv", "resolveTxt", "reverse"]) {
    const none = (host: string) => Object.assign(new Error(`Demo mode has no ${name} answer for ${host}`), { code: "ENODATA" });
    d[name] = (host: string, ...rest: unknown[]) => { const cb = rest[rest.length - 1] as Done; process.nextTick(() => cb(none(host))); };
    dp[name] = async (host: string) => { throw none(host); };
  }
  // A Resolver talks to name servers itself, without using the functions above.
  for (const holder of [d, dp]) holder.Resolver = class { constructor() { throw offline("a separate name resolver"); } };

  // 4. Programs: none. The app doesn't need any in demo mode, and this includes AI tools and shells.
  const c = childProcess as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "fork"]) {
    c[name] = function (...args: unknown[]) {
      const what = `program ${path.basename(String(args[0]))}`;
      logBlocked(what);
      throw Object.assign(offline(what), { code: "ENOENT" });
    };
  }
  for (const name of ["exec", "execSync"]) {
    c[name] = function (command: unknown) {
      const what = `shell command ${String(command).split(/\s+/)[0]}`;
      logBlocked(what);
      throw Object.assign(offline(what), { code: "ENOENT" });
    };
  }

  // 5. Listening: for this computer only. Node's default, every address, would let other devices on the network connect.
  // The port becomes one of ours once it's open.
  const listen = net.Server.prototype.listen as (...a: unknown[]) => net.Server;
  net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) {
    let port = 0;
    this.once("listening", () => { const at = this.address(); if (at && typeof at === "object") { port = at.port; ours.add(port); } });
    this.once("close", () => ours.delete(port));
    const [first] = args;
    if (first && typeof first === "object") {
      const o = first as { port?: unknown; host?: string };
      // Options with a port. Anything else is a socket file or a socket that's already open, which other devices can't reach.
      if (o.port !== undefined && !isThisComputer(o.host ?? "")) args[0] = { ...o, host: "127.0.0.1" };
    } else if (typeof first !== "string" || /^\d+$/.test(first)) {
      // listen([port], [host], [backlog], [callback]): a call with no port uses any free one.
      const rest = typeof first === "function" ? [0, ...args] : args.length ? args : [0];
      if (typeof rest[1] !== "string") rest.splice(1, 0, "127.0.0.1");
      else if (!isThisComputer(rest[1])) rest[1] = "127.0.0.1";
      return listen.apply(this, rest);
    }
    return listen.apply(this, args);
  } as typeof net.Server.prototype.listen;

  // Code that did `import { spawn } from "node:child_process"` gets these versions too.
  syncBuiltinESMExports();
}
