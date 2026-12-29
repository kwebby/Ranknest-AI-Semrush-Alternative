/**
 * Answers node:http and node:https requests to outside sites, the way index.ts does for fetch. The app's own
 * page reader (lib/http/publicUrl) and the news feed reader use these instead of fetch.
 *
 * An outside request is never handed to Node as one. It becomes a request to a small server inside this
 * process, over an in-memory pipe, so no port is opened and no socket is used. A request to this computer goes
 * to the real function, where the guard checks it as usual. The caller's own `lookup` still runs first and
 * can still refuse: that's how the app keeps itself away from private addresses.
 */
import http, { type ClientRequest, type IncomingMessage, type RequestOptions, type ServerResponse } from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net, { type LookupFunction } from "node:net";
import { duplexPair, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DAYS_AGO_HEADER, daysAgo } from "./asof";
import { isThisComputer, logBlocked } from "./guard";
import type { SampleRequest } from "./types";

type Scheme = "http" | "https";
type OnResponse = (res: IncomingMessage) => void;
/** Tells the server inside which address was asked for. It's removed before a service sees the request. */
const SCHEME = "x-sample-scheme";

const down = (host: string) => Object.assign(new Error(`connect ECONNREFUSED ${host}`), { code: "ECONNREFUSED" });

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

async function answer(req: IncomingMessage, res: ServerResponse) {
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  try {
    const url = new URL(`${req.headers[SCHEME] === "http" ? "http" : "https"}://${req.headers.host}${req.url}`);
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (name !== SCHEME && name !== DAYS_AGO_HEADER && value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    const body = await bodyOf(req);
    const asked: SampleRequest = {
      url, headers, method: req.method ?? "GET", signal: gone.signal,
      text: async () => body.toString("utf8"),
      bytes: async () => new Uint8Array(body),
      json: async <T,>() => JSON.parse(body.toString("utf8") || "{}") as T,
      form: async () => null,
    };
    // Loaded here because index.ts loads this file (through setup.ts).
    const { answerSample } = await import("./index");
    const found = await answerSample(asked);
    if (!found) {
      logBlocked(`no answer for: ${asked.method} ${url.hostname}${url.pathname}`);
      res.destroy();
      return;
    }
    const out: Record<string, string | string[]> = {};
    found.headers.forEach((value, name) => { if (name !== "set-cookie") out[name] = value; });
    const cookies = found.headers.getSetCookie();
    if (cookies.length) out["set-cookie"] = cookies;
    res.writeHead(found.status, out);
    if (asked.method === "HEAD" || !found.body) {
      await found.body?.cancel().catch(() => undefined);
      res.end();
      return;
    }
    await pipeline(Readable.fromWeb(found.body as Parameters<typeof Readable.fromWeb>[0]), res);
  } catch (err) {
    // The reader going away early (a size limit, Stop) is normal, and isn't worth a log line.
    if (!gone.signal.aborted) console.error("[demo mode] a made-up site failed:", (err as Error).message);
    res.destroy();
  }
}

/** The two ends of an in-memory connection, joined so that one end closing early is seen by the other. */
function connect(server: http.Server) {
  const [near, far] = duplexPair();
  near.once("close", () => far.destroy());
  far.once("close", () => { if (!far.writableFinished) near.destroy(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })); });
  far.on("error", () => undefined); // the reader hung up
  server.emit("connection", far);
  return near;
}

/** http.request takes (url, options?, done?) or (options, done?). */
function readArgs(args: unknown[]): { options: RequestOptions; done?: OnResponse } {
  const rest = [...args];
  let options: RequestOptions = {};
  if (typeof rest[0] === "string" || rest[0] instanceof URL) {
    const u = new URL(String(rest.shift()));
    options = { protocol: u.protocol, hostname: u.hostname, port: u.port, path: `${u.pathname}${u.search}` };
  }
  if (rest[0] && typeof rest[0] === "object") options = { ...options, ...(rest.shift() as RequestOptions) };
  return { options, done: typeof rest[0] === "function" ? (rest[0] as OnResponse) : undefined };
}

function plainHeaders(headers: unknown): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  if (Array.isArray(headers)) for (let i = 0; i + 1 < headers.length; i += 2) out[String(headers[i]).toLowerCase()] = String(headers[i + 1]);
  else for (const [name, value] of Object.entries((headers ?? {}) as Record<string, unknown>)) {
    if (value !== undefined) out[name.toLowerCase()] = Array.isArray(value) ? value.map(String) : String(value);
  }
  return out;
}

export function startSampleHttp() {
  const g = globalThis as { __rnSampleHttp?: boolean };
  if (g.__rnSampleHttp) return;
  g.__rnSampleHttp = true;

  const server = http.createServer((req, res) => void answer(req, res));
  const realHttp = http.request as (...a: unknown[]) => ClientRequest;

  for (const [scheme, lib] of [["http", http], ["https", https]] as const) {
    const real = lib.request as (...a: unknown[]) => ClientRequest;
    const request = function (this: unknown, ...args: unknown[]): ClientRequest {
      const { options, done } = readArgs(args); // a bad address throws here, as it does in Node
      const host = String(options.hostname || options.host || "localhost").replace(/^\[|\]$/g, "");
      // A request to this computer, or to a file socket, is Node's as usual (and the guard's).
      if (options.socketPath || isThisComputer(host)) return real.apply(this, args);

      const used: Scheme = options.protocol === "http:" ? "http" : options.protocol === "https:" ? "https" : scheme;
      const port = Number(options.port) || (used === "http" ? 80 : 443);
      const name = net.isIPv6(host) ? `[${host}]` : host;
      const authority = port === (used === "http" ? 80 : 443) ? name : `${name}:${port}`;
      const lookup = options.lookup as LookupFunction | undefined;
      // The server inside handles this as part of the request that made it, so it's told which day that's about.
      const days = daysAgo(), { [DAYS_AGO_HEADER]: _sent, ...headers } = plainHeaders(options.headers);
      return realHttp({
        host: "127.0.0.1", // never used to connect: createConnection below does that, inside this process
        method: options.method, path: options.path, signal: options.signal, timeout: options.timeout,
        maxHeaderSize: options.maxHeaderSize, setHost: false,
        headers: { ...headers, host: authority, [SCHEME]: used, ...(days ? { [DAYS_AGO_HEADER]: String(days) } : {}) },
        createConnection: (_options: unknown, ready: (err: Error | null, socket?: unknown) => void) => {
          if (!lookup || net.isIP(host)) { ready(null, connect(server)); return undefined; }
          lookup(host, { all: true }, (err, found) => {
            if (err) ready(err);
            else if (!found || (Array.isArray(found) && !found.length)) ready(down(host));
            else ready(null, connect(server));
          });
          return undefined;
        },
      }, done);
    };
    const get = function (this: unknown, ...args: unknown[]): ClientRequest {
      const req = request.apply(this, args);
      req.end();
      return req;
    };
    Object.assign(lib, { request, get });
  }
  // Code that did `import { request } from "node:https"` gets these versions too.
  syncBuiltinESMExports();
}
