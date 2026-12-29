/**
 * Fetching an address the server did not pick itself — a URL AI chat's model chose, a page a
 * crawl or a search result named, a logo a crawled site points at — without letting it aim the
 * server at the machine it runs on or the user's own network. One guard for all of them:
 * fetch_url and the knowledge base's page fetch (lib/kb/fetch), web search's page reads
 * (lib/ai/web-search), the chat tools' crawl targets (lib/ai/tools/kit) and the Brand Voice logo
 * (lib/reports/brand/remote, where this began).
 *
 * Checking the URL's text is not enough: "127.0.0.1.nip.io" is a public-looking name for the
 * loopback, and a public URL can redirect to a private one. So every hop is checked twice:
 *
 *   the URL     http(s) only, a qualified host name, never localhost / .local / .internal, and an
 *               IP literal only when it is a public address (publicHttpUrl)
 *   the socket  the host name is resolved here and the connection is refused unless EVERY
 *               address it resolves to is public — loopback, private, carrier NAT, link-local
 *               (cloud metadata), multicast and reserved ranges, IPv4 and IPv6 alike. The check
 *               runs as the socket's own lookup, so the address connected to is the one checked:
 *               a name that answers differently a moment later (DNS rebinding) changes nothing
 *
 * Redirects are followed by hand, at most MAX_REDIRECTS, each one checked the same way before a
 * byte is sent to it. The whole fetch has one deadline and a byte cap that is enforced while the
 * body streams, whatever Content-Length said.
 *
 * checkPublicUrl is the same verdict for an address handed to something that connects by itself
 * (the crawler sidecar): it can only look before that connection is made, so fetchPublic is the
 * one to use wherever this process opens the socket. The crawls that read a site the user chose
 * (Site Audit, llms.txt, sitemaps, the knowledge base, internal links, indexation) go through it
 * too: a sitemap, a robots.txt or a page names their next addresses.
 *
 * Server-only.
 */

import dns from "node:dns";
import http, { type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";
import { OUR_AGENT } from "@/lib/http/agent";

const MAX_REDIRECTS = 4;
/** A name that takes longer than this to resolve is treated as not resolving. */
const LOOKUP_TIMEOUT_MS = 5000;

/**
 * Addresses a fetch on a user's behalf never connects to. 198.18.0.0/15 (benchmarking) is left
 * out on purpose: Clash, Surge and other fake-IP DNS proxies answer every name with an address in
 * it, so refusing it would break every fetch for the users who run one.
 */
const PRIVATE = (() => {
  const list = new net.BlockList();
  for (const [ip, bits] of [
    ["0.0.0.0", 8], // "this network"
    ["10.0.0.0", 8], // private
    ["100.64.0.0", 10], // carrier-grade NAT
    ["127.0.0.0", 8], // loopback
    ["169.254.0.0", 16], // link-local, cloud metadata
    ["172.16.0.0", 12], // private
    ["192.0.0.0", 24], // IETF protocol assignments
    ["192.0.2.0", 24], // documentation
    ["192.88.99.0", 24], // 6to4 relay
    ["192.168.0.0", 16], // private
    ["198.51.100.0", 24], // documentation
    ["203.0.113.0", 24], // documentation
    ["224.0.0.0", 4], // multicast
    ["240.0.0.0", 4], // reserved, broadcast
  ] as const) {
    list.addSubnet(ip, bits, "ipv4");
  }
  for (const [ip, bits] of [
    ["::", 96], // unspecified, loopback, IPv4-compatible
    ["64:ff9b::", 96], // NAT64: an IPv4 address in disguise
    ["64:ff9b:1::", 48], // local-use NAT64
    ["100::", 64], // discard
    ["2001::", 32], // Teredo
    ["2001:db8::", 32], // documentation
    ["2002::", 16], // 6to4: an IPv4 address in disguise
    ["fc00::", 7], // unique local
    ["fe80::", 10], // link-local
    ["fec0::", 10], // site-local (deprecated)
    ["ff00::", 8], // multicast
  ] as const) {
    list.addSubnet(ip, bits, "ipv6");
  }
  return list;
})();

/** True for an address on the public internet. IPv4-mapped IPv6 (::ffff:10.0.0.1) is judged as its IPv4. */
export function isPublicAddress(ip: string): boolean {
  const bare = ip.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const kind = net.isIP(bare);
  if (kind === 4) return !PRIVATE.check(bare, "ipv4");
  if (kind === 6) return !PRIVATE.check(bare, "ipv6");
  return false;
}

export type AddressCheck = (ip: string) => boolean;
export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;

const systemResolver: Resolver = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/* ───────────────────────────── tests ───────────────────────────── */

type TestHooks = { resolve?: Resolver; allow?: AddressCheck };
const HOOKS_KEY = Symbol.for("ranknest.http.publicUrl.testHooks");

/**
 * Tests only: answer lookups (and judge addresses) without the network for every fetchPublic and
 * checkPublicUrl that does not pass its own — so a test can stand a local server in for "a public
 * site" and drive the callers (fetch_url, the knowledge base fetch, web search) end to end. It does
 * not change publicHttpUrl's own default, which the chat tools' text check (kit offLimitsHost)
 * relies on. `null` restores DNS. Throws in production, where it is never read either.
 */
export function setPublicUrlTestHooks(hooks: TestHooks | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("setPublicUrlTestHooks is not available in production");
  (globalThis as { [HOOKS_KEY]?: TestHooks | null })[HOOKS_KEY] = hooks;
}

const testHooks = (): TestHooks =>
  process.env.NODE_ENV === "production" ? {} : ((globalThis as { [HOOKS_KEY]?: TestHooks | null })[HOOKS_KEY] ?? {});

/* ───────────────────────────── the verdict ───────────────────────────── */

const bareHost = (u: URL): string => u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");

/**
 * Host-name endings that only mean something on this machine or a private network. The one list for
 * every outbound check (AI chat's own guard, lib/ai/agent/urlGuard, imports it): under a fake-IP DNS
 * proxy the socket check sees 198.18.x for every name, so the name is all there is to go on.
 */
export const PRIVATE_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"] as const;

/** A single-label name, localhost, or a name under one of PRIVATE_HOST_SUFFIXES. Takes a bare lower-case host. */
export function isPrivateHostName(host: string): boolean {
  return !host.includes(".") || host === "localhost" || PRIVATE_HOST_SUFFIXES.some((s) => host.endsWith(s));
}

/**
 * The URL when it may be fetched at all: http(s), a qualified host that is not a local name, an IP
 * literal only when `allow` passes it (the URL parser has already turned "0x7f.1" and "2130706433"
 * into 127.0.0.1). Host names are checked again, by address, when the socket connects.
 */
export function publicHttpUrl(raw: string | URL, allow: AddressCheck = isPublicAddress): URL | null {
  try {
    const u = new URL(String(raw));
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    const h = bareHost(u);
    if (net.isIP(h)) return allow(h) ? u : null;
    if (isPrivateHostName(h)) return null;
    return u;
  } catch {
    return null;
  }
}

/** http(s) with no credentials in it, any host: for the one host the user owns (their dev box). */
function plainHttpUrl(raw: string | URL): URL | null {
  try {
    const u = new URL(String(raw));
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.username || u.password ? null : u;
  } catch {
    return null;
  }
}

async function lookupWithin(resolve: Resolver, host: string, ms: number): Promise<{ address: string; family: number }[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      resolve(host),
      new Promise<{ address: string; family: number }[]>((done) => {
        timer = setTimeout(() => done([]), ms);
        timer.unref?.();
      }),
    ]);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The URL when publicHttpUrl passes it and its host name resolves to public addresses only (every
 * one of them), else null. For an address handed on to something that opens its own connection —
 * the crawler sidecar — where the socket check below cannot reach.
 */
export async function checkPublicUrl(raw: string | URL, opts: { resolve?: Resolver; allow?: AddressCheck } = {}): Promise<URL | null> {
  const hooks = testHooks();
  const allow = opts.allow ?? hooks.allow ?? isPublicAddress;
  const url = publicHttpUrl(raw, allow);
  if (!url) return null;
  const host = bareHost(url);
  if (net.isIP(host)) return url;
  const found = await lookupWithin(opts.resolve ?? hooks.resolve ?? systemResolver, host, LOOKUP_TIMEOUT_MS);
  return found.length && found.every((a) => allow(a.address)) ? url : null;
}

/**
 * The URL when fetchPublic may connect to it at all: publicHttpUrl's verdict, or http(s) on exactly
 * `trustHost` (fetchPublic's trustHost, the user's dev box). Where the name resolves is judged
 * again as the socket connects. For the addresses a sitemap or a robots.txt lists, so one naming
 * this machine is dropped before it is queued, not only refused when it is fetched.
 */
export function fetchableUrl(raw: string | URL, trustHost?: string, allow: AddressCheck = testHooks().allow ?? isPublicAddress): URL | null {
  const trust = trustHost?.toLowerCase();
  const plain = trust ? plainHttpUrl(raw) : null;
  return plain && plain.host.toLowerCase() === trust ? plain : publicHttpUrl(raw, allow);
}

/**
 * The host (host:port, as URL.host spells it) a crawl of the user's own site may trust — only
 * when `target` (a domain or URL the user chose: typed on the tool's page, or the chat's own
 * property) is on their own machine or network: a local name, a private address, or a name that
 * resolves to one. Undefined for a site on the public web, and for a name that does not resolve:
 * those need no trust, and get none, so a public name that later answers with a private address
 * is refused like any other.
 */
export async function privateHostOf(target: string, opts: { resolve?: Resolver; allow?: AddressCheck } = {}): Promise<string | undefined> {
  const hooks = testHooks();
  const allow = opts.allow ?? hooks.allow ?? isPublicAddress;
  const raw = String(target ?? "").trim();
  const url = plainHttpUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (!url?.hostname) return undefined;
  const host = url.host.toLowerCase();
  if (!publicHttpUrl(url, allow)) return host;
  if (net.isIP(bareHost(url))) return undefined;
  const found = await lookupWithin(opts.resolve ?? hooks.resolve ?? systemResolver, bareHost(url), LOOKUP_TIMEOUT_MS);
  return found.some((a) => !allow(a.address)) ? host : undefined;
}

/**
 * A socket lookup that answers only with addresses `allow` passes: every address the name has
 * must pass, or the connection fails before it is made. `trusted` is the one name whose addresses
 * are not judged (fetchPublic's trustHost).
 */
function guardedLookup(resolve: Resolver, allow: AddressCheck, trusted?: string): net.LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then(
      (found) => {
        const wanted = options.family === 4 || options.family === 6 ? found.filter((a) => a.family === options.family) : found;
        if (!found.length || !wanted.length) {
          callback(Object.assign(new Error(`${hostname} has no address`), { code: "ENOTFOUND" }), "");
          return;
        }
        if (hostname.toLowerCase() !== trusted && found.some((a) => !allow(a.address))) {
          callback(Object.assign(new Error(`${hostname} resolves to an address that is not public`), { code: "ERR_ADDRESS_NOT_PUBLIC" }), "");
          return;
        }
        if (options.all) callback(null, wanted);
        else callback(null, wanted[0].address, wanted[0].family);
      },
      (err: NodeJS.ErrnoException) => callback(err, ""),
    );
  };
}

/* ───────────────────────────── the fetch ───────────────────────────── */

type Body = { kind: "body"; status: number; headers: IncomingHttpHeaders; buf: Buffer; truncated: boolean };
type Hop = { kind: "redirect"; location: string; status: number; headers: IncomingHttpHeaders } | Body | { kind: "refused" };

interface HopOptions {
  signal: AbortSignal;
  maxBytes: number;
  truncate: boolean;
  accept: string;
  userAgent: string;
  lookup: net.LookupFunction;
}

/**
 * A body sent compressed although no Accept-Encoding asked for it, unpacked within the same cap
 * (a cut body as far as it goes). Null for an encoding we cannot read, a broken stream, or one that
 * unpacks past the cap: the cap is on what the caller gets, not on what crossed the wire.
 */
function decoded(hop: Body, maxBytes: number): Body | null {
  const encoding = String(hop.headers["content-encoding"] ?? "").trim().toLowerCase();
  if (!encoding || encoding === "identity" || !hop.buf.length) return hop;
  try {
    const opts = { maxOutputLength: maxBytes, finishFlush: zlib.constants.Z_SYNC_FLUSH };
    let buf: Buffer;
    if (encoding === "gzip" || encoding === "x-gzip") buf = zlib.gunzipSync(hop.buf, opts);
    else if (encoding === "deflate") buf = zlib.inflateSync(hop.buf, opts);
    else if (encoding === "br") buf = zlib.brotliDecompressSync(hop.buf, { maxOutputLength: maxBytes, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH });
    else return null;
    return { ...hop, buf };
  } catch {
    return null;
  }
}

function oneHop(url: URL, o: HopOptions): Promise<Hop> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (hop: Hop) => {
      if (settled) return;
      settled = true;
      resolve(hop);
    };
    const lib = url.protocol === "https:" ? https : http;
    let req: http.ClientRequest;
    try {
      req = lib.request(url, {
        method: "GET",
        agent: false,
        lookup: o.lookup,
        signal: o.signal,
        // No Accept-Encoding: the body arrives as it is stored, so the byte cap is the real size.
        headers: { "user-agent": o.userAgent, accept: o.accept },
      });
    } catch {
      done({ kind: "refused" });
      return;
    }
    req.on("error", () => done({ kind: "refused" }));
    req.on("response", (res: IncomingMessage) => {
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && typeof location === "string" && location) {
        // Whatever body comes with it isn't wanted, and might never end.
        req.destroy();
        done({ kind: "redirect", location, status, headers: res.headers });
        return;
      }
      const declared = Number(res.headers["content-length"]);
      if (!o.truncate && Number.isFinite(declared) && declared > o.maxBytes) {
        req.destroy();
        done({ kind: "refused" });
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      const body = (truncated: boolean): Body => ({ kind: "body", status, headers: res.headers, buf: Buffer.concat(chunks), truncated });
      res.on("data", (chunk: Buffer) => {
        if (settled) return;
        if (bytes + chunk.length > o.maxBytes) {
          if (o.truncate) {
            chunks.push(chunk.subarray(0, o.maxBytes - bytes));
            done(body(true));
          } else {
            done({ kind: "refused" });
          }
          req.destroy();
          return;
        }
        bytes += chunk.length;
        chunks.push(chunk);
      });
      res.on("end", () => done(body(false)));
      // Cut off before its end (the deadline, a cancel, the server hanging up): nothing usable.
      res.on("error", () => done({ kind: "refused" }));
      res.on("close", () => done({ kind: "refused" }));
    });
    req.end();
  });
}

export interface PublicFetchOptions {
  /** Bytes of body at most. Past it the fetch is refused, or cut there with `truncate`. */
  maxBytes: number;
  /** One deadline for the whole fetch, redirects and body included. */
  timeoutMs: number;
  /** Ends it early too (Stop). */
  signal?: AbortSignal;
  accept?: string;
  userAgent?: string;
  maxRedirects?: number;
  /** Keep the first maxBytes of a longer body instead of refusing it: a page's text, not a file. */
  truncate?: boolean;
  /**
   * One host (host:port, as URL.host spells it) that may be local or private: the user's own
   * property on their own machine. Only that host — a redirect from it to anywhere else is checked
   * like any other address.
   */
  trustHost?: string;
  /**
   * Hand a redirect back (its status, its headers with the Location, an empty body) instead of
   * following it: for a caller that records the chain itself (the audit crawler). It fetches each
   * next hop with fetchPublic again, so every hop is checked the same way.
   */
  manualRedirects?: boolean;
  /** Asked before every address, redirects included: false ends the fetch there, as a refused address does (lib/http/robots fetchSite). */
  mayOpen?: (url: string) => Promise<boolean>;
  /** For tests: the defaults are the system resolver and isPublicAddress (or setPublicUrlTestHooks). */
  resolve?: Resolver;
  allow?: AddressCheck;
}

export interface PublicResponse {
  /** The final status, after redirects: a 404 page is an answer too. */
  status: number;
  /** Where the body came from, after redirects. */
  url: string;
  headers: IncomingHttpHeaders;
  contentType: string | null;
  buf: Buffer;
  /** The body went past maxBytes and was cut there (only with `truncate`). */
  truncated: boolean;
}

/**
 * GET an address someone else named. Null when it is not public, redirects too often or somewhere
 * that is not, is larger than `maxBytes` (unless `truncate`), or does not finish within
 * `timeoutMs` (or before `signal` aborts). Any final status is returned, so a caller can tell a
 * missing page from a refused one. Never throws.
 */
export async function fetchPublic(url: string, opts: PublicFetchOptions): Promise<PublicResponse | null> {
  const hooks = testHooks();
  const allow: AddressCheck = opts.allow ?? hooks.allow ?? isPublicAddress;
  const trust = opts.trustHost?.toLowerCase() || undefined;
  const trustName = trust ? plainHttpUrl(`http://${trust}`)?.hostname.toLowerCase().replace(/^\[|\]$/g, "") : undefined;
  const lookup = guardedLookup(opts.resolve ?? hooks.resolve ?? systemResolver, allow, trustName);
  const check = (u: string | URL): URL | null => fetchableUrl(u, trust, allow);
  const deadline = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
  const hop = {
    signal,
    maxBytes: opts.maxBytes,
    truncate: !!opts.truncate,
    accept: opts.accept ?? "*/*",
    userAgent: opts.userAgent ?? OUR_AGENT,
    lookup,
  };
  const redirects = opts.maxRedirects ?? MAX_REDIRECTS;
  let current: URL | null = check(url);
  for (let n = 0; current && n <= redirects; n++) {
    if (signal.aborted) return null;
    if (opts.mayOpen && !(await opts.mayOpen(current.toString()))) return null;
    const res = await oneHop(current, hop);
    if (res.kind === "refused") return null;
    if (res.kind === "body") {
      const body = decoded(res, opts.maxBytes);
      if (!body) return null;
      const type = body.headers["content-type"];
      return { status: body.status, url: current.toString(), headers: body.headers, contentType: typeof type === "string" ? type : null, buf: body.buf, truncated: body.truncated };
    }
    if (opts.manualRedirects) {
      const type = res.headers["content-type"];
      return { status: res.status, url: current.toString(), headers: res.headers, contentType: typeof type === "string" ? type : null, buf: Buffer.alloc(0), truncated: false };
    }
    let next: URL;
    try {
      next = new URL(res.location, current);
    } catch {
      return null;
    }
    current = check(next);
  }
  return null;
}

/**
 * GET a remote file that a crawled page named, as bytes. Null when it is not public, redirects
 * too often or somewhere that is not, answers anything but 2xx, is larger than `maxBytes`, or does
 * not finish within `timeoutMs` (or before `signal` aborts). Never throws.
 */
export async function fetchPublicBytes(
  url: string,
  opts: {
    maxBytes: number;
    timeoutMs: number;
    signal?: AbortSignal;
    accept?: string;
    maxRedirects?: number;
    resolve?: Resolver;
    allow?: AddressCheck;
  },
): Promise<{ buf: Buffer; url: string; contentType: string | null } | null> {
  const res = await fetchPublic(url, { ...opts, truncate: false });
  if (!res || res.status < 200 || res.status >= 300) return null;
  return { buf: res.buf, url: res.url, contentType: res.contentType };
}
