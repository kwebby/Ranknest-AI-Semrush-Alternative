/**
 * Refuse writes that a web page on another site could have sent.
 *
 * The server listens on 127.0.0.1 and has no sign-in, so any page the user visits can
 * `fetch("http://127.0.0.1:7171/api/…", { method: "POST", mode: "no-cors", body })`. The
 * browser sends that without asking first as long as the body looks like a form or plain text,
 * and `req.json()` parses it all the same. Three checks close that door:
 *
 *  - `Host` must name the loopback interface (isAllowedHost). The server listens
 *    there, so any other name arrived through DNS rebinding: a page on attacker.example:7171
 *    whose name now resolves to 127.0.0.1. RANKNEST_ALLOWED_HOSTS adds names you chose. The browser treats that page as same-origin with
 *    the app — it sends `Sec-Fetch-Site: same-origin`, needs no preflight and reads every
 *    response — so the two checks below would both pass for it. Its requests still carry
 *    `Host: attacker.example:7171`, which is what gives it away. middleware.ts refuses these
 *    for every route; the check is repeated here so a write stays guarded if the middleware
 *    is ever skipped or fails open.
 *  - `Content-Type: application/json`. A cross-origin request with that type needs a CORS
 *    preflight, and nothing in this app answers one, so the browser never sends the request.
 *    A no-cors fetch cannot set the type at all (it falls back to text/plain).
 *  - `Sec-Fetch-Site` and `Origin`, when the browser sends them: anything but `same-origin` or
 *    `none`, or an Origin that is not this server's own (scheme, name AND port), is refused
 *    outright. Absent (curl, the app's own server-side calls, older browsers) is allowed — the
 *    type check still holds there. The port matters: another app on this machine
 *    (any local dev server) is "same-site" with 127.0.0.1:7171 and is still not the app.
 *
 * Every write the app's own pages make already sends JSON from the same origin, so none of
 * these checks changes anything for the user.
 *
 * Routes that predate this file never called refuseCrossSite, and a new one can forget to, so
 * middleware.ts also refuses every cross-site write to /api/** in one place (isCrossSiteWrite,
 * below). That guard reads only the browser's own headers, never the body type, so the app's
 * multipart uploads pass it; refuseCrossSite stays in the routes as the second wall. The few
 * GET routes that spend on every call (isSpendingRead, at the end) get the same header test in
 * the middleware, since an <img> on any page can send a GET.
 *
 * Pure and edge-safe: middleware.ts imports it too.
 */

import { NextResponse } from "next/server";
import { FILE_ROUTES } from "@/lib/pictures/saved";

/**
 * 127.0.0.1, localhost and [::1], with or without a port. Whole-value match, so nothing can
 * ride along after the name ("localhost:7171@attacker.example").
 */
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/;

/** A plain name or address with an optional port. No wildcards: each name is one you wrote out. */
const LISTED_HOST = /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:.]+\])(?::\d{1,5})?$/;

/**
 * True for a name in RANKNEST_ALLOWED_HOSTS ("box.local, 192.168.1.20:7171"). An entry without a port
 * matches any port. Empty by default. RanknestAI has no sign-in, so whoever can reach a listed name can
 * read the keys and spend them: the README says when this is reasonable.
 */
function isListedHost(host: string): boolean {
  const name = host.trim().toLowerCase();
  if (!LISTED_HOST.test(name)) return false;
  return (process.env.RANKNEST_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .some((h) => LISTED_HOST.test(h) && (h === name || h === name.replace(/:\d{1,5}$/, "")));
}

function isAnsweredHost(host: string): boolean {
  return LOOPBACK_HOST.test(host.trim().toLowerCase()) || isListedHost(host);
}

/**
 * True when the request names this server by a loopback address or a listed name. Browsers always send `Host`;
 * a request without one (an HTTP/1.0 client, or a handler test that builds the Request itself)
 * is judged by the URL Next built for it.
 */
export function isAllowedHost(req: Request): boolean {
  let host = req.headers.get("host");
  if (host === null) {
    try {
      host = new URL(req.url).host;
    } catch {
      return false;
    }
  }
  return isAnsweredHost(host);
}

/**
 * True when `origin` is exactly this server: a name it answers to, and the same scheme, name and port
 * the request was sent to. Only a listed name may differ in scheme, because you may have put an
 * https proxy in front of it. Comparing the port is what tells this app apart from another program on
 * the same machine, which a bare loopback check cannot.
 */
function isOwnOrigin(origin: string, req: Request): boolean {
  let host = req.headers.get("host");
  try {
    const url = new URL(req.url);
    if (host === null) host = url.host;
    const own = new URL(`${url.protocol}//${host.trim()}`);
    const sent = new URL(origin);
    if (!isAnsweredHost(sent.host)) return false;
    return sent.origin === own.origin || (isListedHost(sent.host) && sent.host === own.host && /^https?:$/.test(sent.protocol));
  } catch {
    return false; // "null" (sandboxed frames, file://), and anything unreadable
  }
}

/**
 * True when the browser said the request came from a page that is not this app: an Origin other
 * than this server's own, port included. A bare loopback check let another app on this machine
 * through, and the backup upload, which the middleware does not run on, relies on this one
 * (app/api/backup/_lib/respond.ts). Browsers send Origin on every POST, same-site ones too.
 */
export function hasForeignOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  return origin !== null && !isOwnOrigin(origin, req);
}

/** True when the request is a JSON body, sent to a host this app answers to, that did not come from another page. */
export function isSameSiteJson(req: Request): boolean {
  if (!isAllowedHost(req) || isCrossSiteRequest(req)) return false;
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  return type === "application/json";
}

/** The 403 for a request that named a host this app doesn't answer to (middleware and guards). */
export function badHostResponse(): NextResponse {
  return NextResponse.json({ error: "bad_host" }, { status: 403, headers: { "Cache-Control": "no-store" } });
}

/** The 403 for a write, or a read that spends, that another page sent (middleware and refuseCrossSite). */
export function crossSiteResponse(): NextResponse {
  return NextResponse.json({ error: "cross_site" }, { status: 403, headers: { "Cache-Control": "no-store" } });
}

/**
 * For a POST, PUT or PATCH handler: a 403 to return as is — `{ error: "bad_host" }` for a
 * rebound page, `{ error: "cross_site" }` otherwise — or null when the request may go ahead.
 * Call it before reading the body.
 */
export function refuseCrossSite(req: Request): NextResponse | null {
  if (!isAllowedHost(req)) return badHostResponse();
  return isSameSiteJson(req) ? null : crossSiteResponse();
}

/**
 * refuseCrossSite for a file upload (AI chat attachments): the same host and cross-site
 * checks, with a multipart/form-data body instead of JSON. A form on another page can send
 * multipart without asking first, so the browser's own headers (isCrossSiteRequest) are what
 * refuse it; this only stops a JSON-only rule from refusing the app's own uploads.
 */
export function refuseCrossSiteUpload(req: Request): NextResponse | null {
  if (!isAllowedHost(req)) return badHostResponse();
  if (isCrossSiteRequest(req)) return crossSiteResponse();
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  return type === "multipart/form-data" ? null : crossSiteResponse();
}

/* ───────────────────────── the middleware's write guard ───────────────────────── */

/**
 * The methods that only read. Everything else changes something: POST, PUT, PATCH and DELETE are
 * all the routes use today, and a method a route answers later is judged too rather than let by.
 */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The Sec-Fetch-Site values the app's own traffic sends: `same-origin` from its pages, `none` for
 * something the user started themselves. `same-site` is NOT one of them: for a loopback
 * address the site ignores the port, so another app on this machine (any
 * local dev server) is "same-site" with 127.0.0.1:7171 and must be refused like any other site.
 */
const OWN_FETCH_SITES = new Set(["same-origin", "none"]);

/**
 * The path as the guards read it: percent escapes decoded, repeated slashes folded, any case, no
 * trailing slash. Next's router answers "/%61pi/gsc/sync" and "/API/gsc/sync" with a 404 today,
 * but the guards should not depend on that staying true. null when the path does not decode.
 */
function loosePath(pathname: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  path = path.replace(/[\\/]+/g, "/").toLowerCase();
  return path.length > 1 ? path.replace(/\/$/, "") : path;
}

/** True when `path` (already loose) is `prefix` or below it. */
function isUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * True when the path is under /api/, read loosely (loosePath). A path that does not decode counts
 * as /api: refused when it is cross-site, rather than guessed at.
 */
function isApiPath(pathname: string): boolean {
  const path = loosePath(pathname);
  return path === null || isUnder(path, "/api");
}

/**
 * True when the browser says another page sent this request, whatever its method or path. The
 * header half of isCrossSiteWrite, for a GET handler or a guard that has its own reason to care:
 *
 *  - `Sec-Fetch-Site` present and anything but `same-origin` or `none`. Every browser of the last
 *    few years sends it, and a page cannot set or remove it.
 *  - `Origin` present and anything but this server's own origin. Browsers send it on every
 *    cross-origin write, and on same-origin POSTs too, so it also covers a browser that predates
 *    Sec-Fetch-Site.
 *
 * A request with neither header passes: that is not a browser page but a program — the inbound
 * Search Console webhook, a scheduler calling /api/cron, curl, the server's own fetches (Node's
 * fetch sends neither). An address the user typed or a bookmark sends `none` and passes too.
 * The Host check is not part of this: the middleware runs isAllowedHost first. A read that spends
 * asks more of a program than this (isUnvouchedProgram).
 */
export function isCrossSiteRequest(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && !OWN_FETCH_SITES.has(site.trim().toLowerCase())) return true;
  const origin = req.headers.get("origin");
  return origin !== null && !isOwnOrigin(origin, req);
}

/**
 * The middleware's one guard for every write route: true for a POST, PUT, PATCH or DELETE to
 * /api/** that the browser says another page sent (isCrossSiteRequest). The body's type is never
 * read, so the app's own multipart uploads pass; the JSON-only rule stays per route, in
 * refuseCrossSite.
 */
export function isCrossSiteWrite(req: Request): boolean {
  if (READ_METHODS.has(req.method.toUpperCase())) return false;
  let pathname: string;
  try {
    pathname = new URL(req.url).pathname;
  } catch {
    return true;
  }
  return isApiPath(pathname) && isCrossSiteRequest(req);
}

/* ───────────────────────── reads that spend ───────────────────────── */

/**
 * GET routes that spend something on every call. The write guard lets every GET by, because
 * Google's OAuth return is a cross-site GET and so is any link into the app. These are not like
 * that: a page on any site can put `<img src="http://127.0.0.1:7171/api/cron">` in front of the
 * user and the server runs the job.
 *
 *  - /api/cron: a Search Console sync, a knowledge-base crawl (embeddings on the user's own
 *    key) and a Brand Voice rebuild for every property. GET and POST run the same job, and
 *    CRON_SECRET is normally unset.
 *  - /api/trends: `?q=` is a DataForSEO Google Trends call; /x and /x/trends are the X data provider's,
 *    /youtube spends YouTube Data API quota. The rest of the tree (cache, RSS) has no reason to be
 *    read from another site either, so the whole tree is covered.
 *  - /api/x/preview and /api/x/provider-status (the X data provider), and /api/thumbs/discover (a DataForSEO YouTube search).
 */
const SPENDING_READS = ["/api/cron", "/api/trends", "/api/x/preview", "/api/x/provider-status", "/api/thumbs/discover"];

/**
 * `force` and `refresh` are how the app asks a read to skip its cache and go to the network now:
 * a Search Console resync (/api/gsc/metrics, reports, analytics, and indexation, which spends URL
 * Inspection's daily quota), /api/overview, /api/ga/report, a provider's model list, the Drive
 * backup list. Judged on every /api path, whatever the value, so a route that takes the same
 * parameter later is covered without a list.
 */
const FRESH_PARAMS = ["force", "refresh"];

/**
 * True when the request asks for paid or quota-limited work even though it only reads: a path in
 * SPENDING_READS, or any /api path asked to skip its cache (FRESH_PARAMS). Method is not read —
 * GET runs these, Next answers HEAD with the GET handler, and POST is the write guard's anyway. A
 * path that does not decode counts, like isApiPath. The middleware refuses these when
 * isCrossSiteRequest says another page sent them, and when a program sent them without a secret
 * (isUnvouchedProgram); the app's own pages and an address the user typed still reach them.
 */
export function isSpendingRead(req: Request): boolean {
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return true;
  }
  const path = loosePath(url.pathname);
  if (path === null) return true;
  if (SPENDING_READS.some((prefix) => isUnder(path, prefix))) return true;
  return isUnder(path, "/api") && FRESH_PARAMS.some((name) => url.searchParams.has(name));
}

/* ───────────────────────── tags that load files ───────────────────────── */

/** What the browser says it's loading for, in Sec-Fetch-Dest, when a tag or a style loads a file. */
const FILE_DESTS = new Set(["image", "audio", "video", "track", "font", "style", "script", "xslt", "manifest", "worker", "sharedworker", "serviceworker", "audioworklet", "paintworklet", "object", "embed"]);

/** The only /api routes that those may load: they send a picture. Matched exactly. */
// /api/local/tile: Google map tiles for the Local maps. Like /api/picture, it answers only an address the
// app's own code made (lib/pictures/key.ts), because a tile can be billed to the user's Maps key.
const PICTURE_ROUTES = [...FILE_ROUTES, "/api/picture", "/api/site-icon", "/api/local/tile"];

/**
 * True when a tag (<img> and the like) asks an /api route for something that route isn't for. The browser
 * sends the request from the app's own page, so isCrossSiteRequest lets it by. An AI's answer, a note or
 * saved data could hold such an address, and drawing it would run /api/cron or a paid search, or send
 * private text to one. Pages check each address first (lib/pictures). This holds if one forgets. Pages,
 * frames, downloads and fetch() are never refused here.
 */
export function isMisusedAsFile(req: Request): boolean {
  if (!FILE_DESTS.has((req.headers.get("sec-fetch-dest") ?? "").trim().toLowerCase())) return false;
  let path: string | null;
  try {
    path = loosePath(new URL(req.url).pathname);
  } catch {
    return true;
  }
  return path === null || (isUnder(path, "/api") && !PICTURE_ROUTES.includes(path));
}

/* ───────────────────────── programs that may spend ───────────────────────── */

/** The header a program the launcher trusts sends its per-launch token in (SEOFY_INTERNAL_TOKEN). */
export const INTERNAL_TOKEN_HEADER = "x-seofy-internal-token";

/** Equal strings, compared in time that does not depend on where they first differ. */
function sameSecret(sent: string | null | undefined, held: string | undefined): boolean {
  if (!held || typeof sent !== "string" || sent.length !== held.length) return false;
  let diff = 0;
  for (let i = 0; i < held.length; i++) diff |= sent.charCodeAt(i) ^ held.charCodeAt(i);
  return diff === 0;
}

/**
 * True for a request with neither browser header (no Sec-Fetch-Site, no Origin) that presents no
 * secret this server holds. Such a request is not a page, but it is not necessarily a program the
 * user set up either: Node's fetch sends neither header, so every crawler this server runs — the
 * Site Audit, llms.txt, sitemaps, the knowledge base — looks exactly like this when a crawled page,
 * a redirect or a sitemap aims it at http://127.0.0.1:<port>/api/cron. Those fetches are kept off
 * this machine (lib/http/publicUrl); this is the wall behind that, for the reads that spend.
 *
 * The secrets: `X-Seofy-Internal-Token: <SEOFY_INTERNAL_TOKEN>`, the token the launcher makes
 * at every start and hands the server in its env (scripts/start.mjs), for a caller it runs;
 * or CRON_SECRET, as /api/cron itself takes it (`Authorization: Bearer <secret>` or `?secret=`),
 * for a scheduler the user set up. A crawler can be aimed at any URL, but it cannot add a header
 * and does not know either secret. Nothing in the app calls a spending read without browser
 * headers today: the app's pages send Sec-Fetch-Site, and so does an address the user types.
 */
export function isUnvouchedProgram(req: Request): boolean {
  if (req.headers.get("sec-fetch-site") !== null || req.headers.get("origin") !== null) return false;
  if (sameSecret(req.headers.get(INTERNAL_TOKEN_HEADER), process.env.SEOFY_INTERNAL_TOKEN)) return false;
  const cron = process.env.CRON_SECRET;
  if (cron) {
    if (sameSecret(req.headers.get("authorization"), `Bearer ${cron}`)) return false;
    try {
      if (sameSecret(new URL(req.url).searchParams.get("secret"), cron)) return false;
    } catch {
      // an unreadable URL presents nothing
    }
  }
  return true;
}

/** The 403 for a program that asked for a read that spends without presenting a secret. */
export function secretRequiredResponse(): NextResponse {
  return NextResponse.json({ error: "secret_required" }, { status: 403, headers: { "Cache-Control": "no-store" } });
}
