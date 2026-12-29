/**
 * The single Google client: OAuth 2.0, the Search Console REST APIs (sites,
 * searchAnalytics, sitemaps, urlInspection), the Sheets export, plus the plain-HTTP
 * page crawler the indexation report uses for its "what does the page actually say"
 * second opinion.
 *
 * Everything here is a thin, dependency-free `fetch` wrapper: errors are thrown with
 * the API name, HTTP status and raw response body baked into the message, because the
 * route handlers classify failures by pattern-matching that text (a 403 becomes
 * `no_permission`, anything else `fetch_failed`).
 *
 * Server-only.
 */

import { inSignInTurn, oauthConfig, readTokens, signInCount, writeTokens } from "@/lib/gsc/store";
import { envValue } from "@/lib/env-file";
import { countWords, firstMeta, firstWords, readPage, visibleText } from "@/lib/html/page";
import { checkPublicUrl, fetchableUrl } from "@/lib/http/publicUrl";
import { fetchSite, keepsUsOut, NAMED_US } from "@/lib/http/robots";
import { sidecarHeaders } from "@/lib/http/sidecar";
import type {
  CrawlSnapshot,
  GoogleTokens,
  InspectionResult,
  OAuthConfig,
  SearchAnalyticsMetadata,
  SearchAnalyticsRequest,
  SearchAnalyticsRow,
  SiteEntry,
  SitemapEntry,
} from "@/lib/gsc/types";
import { OUR_AGENT } from "@/lib/http/agent";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const WEBMASTERS = "https://searchconsole.googleapis.com/webmasters/v3";

/**
 * Sheets + Analytics are requested up front so the export and GA features work
 * without a second consent screen; openid/email/profile only to label the account.
 */
const SCOPES = [
  "https://www.googleapis.com/auth/webmasters.readonly",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/analytics.readonly",
  "openid",
  "email",
  "profile",
];

/**
 * Google Drive backups. Per-file: the app sees only what it created itself (the
 * "RanknestAI Backups" folder and the backups in it), never the rest of the user's Drive.
 * NOT in SCOPES — it is asked for only when the user presses "Connect Google Drive"
 * (/api/gsc/auth/start?drive=1), so users who only use Search Console never see it.
 */
export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/** Scopes a caller may add to the sign-in on demand. */
const EXTRA_SCOPES = [DRIVE_FILE_SCOPE];

/* ── OAuth ───────────────────────────────────────────────────────────────── */

/**
 * `prompt=consent` + `access_type=offline` on every run: without it Google only
 * hands back a refresh token the very first time an account authorises the app, so a
 * re-connect after a token wipe would silently produce a session that dies in an hour.
 *
 * `extraScopes` is incremental authorization: `include_granted_scopes=true` makes the new
 * token cover everything the account already granted plus these, so adding Drive never
 * drops Search Console, and a later plain Search Console reconnect keeps Drive.
 *
 * `loginHint` (an e-mail) pre-selects that Google account. "Connect Google Drive" passes the
 * signed-in account's, because adding a scope is meant to extend that sign-in, not replace it
 * with whichever account the browser happens to have open; the callback still checks.
 */
export async function authUrl(
  state: string,
  origin?: string,
  extraScopes: string[] = [],
  opts: { loginHint?: string } = {},
): Promise<string> {
  const config = await oauthConfig(origin);
  const extra = EXTRA_SCOPES.filter((s) => extraScopes.includes(s));
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: [...SCOPES, ...extra].join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  const hint = opts.loginHint?.trim();
  if (hint && hint.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(hint)) params.set("login_hint", hint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/** Whether two Google account e-mails are the same account (Google treats case as insignificant). */
export function sameGoogleAccount(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
}

export async function exchangeCode(code: string, origin?: string): Promise<GoogleTokens> {
  const config = await oauthConfig(origin);
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: "authorization_code",
    }),
  });
  if (!res.ok) throw new Error(`Token exchange failed: ${res.status} ${await res.text()}`);

  const json = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in: number;
    scope?: string;
  };
  const tokens: GoogleTokens = {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expiry: Date.now() + 1000 * json.expires_in,
    scope: json.scope,
  };
  // best-effort: the connection is still valid if we can't read the profile
  tokens.email = await fetchEmail(tokens.access_token).catch(() => undefined);
  return tokens;
}

/** On globalThis's symbol registry, so every copy of this module reads the same mark. */
const RENEWAL_FAILURE = Symbol.for("ranknest.gsc.renewalFailure");

/**
 * Why renewing the sign-in failed, or null for any other error:
 *
 *   "refused"      Google answered with a 4xx: the sign-in has ended, and the user has to sign in again
 *   "unreachable"  Google couldn't be asked: no connection, a timeout, a 5xx or a broken answer
 *
 * It's a mark on the error, which stays exactly what it was (its class, name and message): others read
 * those, such as Drive backups. Don't read the message instead.
 */
export function renewalFailure(err: unknown): "refused" | "unreachable" | null {
  return (err as { [RENEWAL_FAILURE]?: "refused" | "unreachable" } | null | undefined)?.[RENEWAL_FAILURE] ?? null;
}

async function refresh(config: OAuthConfig, refreshToken: string): Promise<GoogleTokens> {
  /** Google's answer. 0: there wasn't one. */
  let status = 0;
  try {
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token: refreshToken,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: "refresh_token",
      }),
    });
    status = res.status;
    if (!res.ok) throw new Error(`Token refresh failed: ${res.status} ${await res.text()}`);

    const json = (await res.json()) as { access_token: string; expires_in: number; scope?: string };
    return {
      access_token: json.access_token,
      refresh_token: refreshToken, // Google doesn't re-issue it on refresh
      expiry: Date.now() + 1000 * json.expires_in,
      scope: json.scope,
    };
  } catch (err) {
    if (err && typeof err === "object" && Object.isExtensible(err)) {
      Object.defineProperty(err, RENEWAL_FAILURE, { value: status >= 400 && status < 500 ? "refused" : "unreachable", configurable: true });
    }
    throw err;
  }
}

/**
 * A usable access token, refreshing when it's within a minute of expiry.
 * null = not connected (no tokens, or expired with no refresh token to recover), or the user
 * disconnected or signed in again while it was being renewed. The renewal is then dropped: saving it
 * would bring the last sign-in back. The new sign-in's token isn't used instead, because the caller
 * began with the last one, and a Drive backup would carry on into the other account's Drive.
 */
export async function getAccessToken(): Promise<string | null> {
  const signIn = signInCount();
  const tokens = await readTokens();
  if (!tokens) return null;
  if (Date.now() < tokens.expiry - 60_000) return tokens.access_token;
  if (!tokens.refresh_token) return null;

  const config = await oauthConfig();
  const next = await refresh(config, tokens.refresh_token);
  next.email = tokens.email; // the refresh response has no profile
  // Drive backups read the granted scopes from here; never lose them to a response without one
  next.scope = next.scope ?? tokens.scope;
  return inSignInTurn(async () => {
    if (signInCount() !== signIn) return null;
    await writeTokens(next);
    return next.access_token;
  });
}

async function fetchEmail(accessToken: string): Promise<string | undefined> {
  const res = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.ok) return ((await res.json()) as { email?: string }).email;
  return undefined;
}

/* ── Search Console ──────────────────────────────────────────────────────── */

export async function listSites(accessToken: string): Promise<SiteEntry[]> {
  const res = await fetch(`${WEBMASTERS}/sites`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`sites.list failed: ${res.status} ${await res.text()}`);

  const json = (await res.json()) as { siteEntry?: SiteEntry[] };
  return (json.siteEntry ?? []).map((entry) => ({
    siteUrl: entry.siteUrl,
    permissionLevel: entry.permissionLevel,
  }));
}

/**
 * searchAnalytics.query, returning the metadata block alongside the rows.
 *
 * The spread order matters and must stay: `{ rowLimit: 25000, ...query }` lets a caller
 * override rowLimit, and every other request field passes straight through.
 *
 * Errors carry the HTTP status and Google's body because callers have to tell one 400
 * from another — searchAnalytics.query answers 400 for mundane reasons (a property with
 * no search appearances, a malformed date) as well as for genuinely unsupported
 * requests, and the two need opposite handling.
 */
export async function searchAnalyticsRaw(
  accessToken: string,
  siteUrl: string,
  query: SearchAnalyticsRequest,
): Promise<{ rows: SearchAnalyticsRow[]; metadata?: SearchAnalyticsMetadata }> {
  const url = `${WEBMASTERS}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ rowLimit: 25000, ...query }),
  });
  if (!res.ok) {
    const body = await res.text();
    const err = new Error(`searchAnalytics.query failed: ${res.status} ${body}`) as Error & {
      status?: number;
      body?: string;
    };
    err.status = res.status;
    err.body = body;
    throw err;
  }

  const json = (await res.json()) as { rows?: SearchAnalyticsRow[]; metadata?: SearchAnalyticsMetadata };
  return { rows: json.rows ?? [], metadata: json.metadata };
}

/** rowLimit defaults to the API maximum so a single call covers the whole window. */
export async function searchAnalytics(
  accessToken: string,
  siteUrl: string,
  query: SearchAnalyticsRequest,
): Promise<SearchAnalyticsRow[]> {
  return (await searchAnalyticsRaw(accessToken, siteUrl, query)).rows;
}

/** One filtered daily-series request: which dimension, how it is matched, over which days. */
export interface SeriesRequest {
  dimension: "query" | "page";
  /**
   * "includingRegex" takes an RE2 expression and is how many keywords or pages share ONE call;
   * "equals" is the one-value fallback for when Google rejects the expression.
   */
  operator: "includingRegex" | "equals";
  expression: string;
  startDate: string;
  endDate: string;
}

/**
 * Daily rows ([<dimension>, "date"]) for the queries or pages a filter matches. Grouping by
 * query or page is the expensive kind of request in Google's load limits, so the dashboard
 * insights batch their featured keywords into one regex call per dimension rather than one call
 * each. Errors keep searchAnalyticsRaw's status and body so the caller can tell a rejected
 * expression (400) from everything else.
 */
export async function searchAnalyticsSeries(
  accessToken: string,
  siteUrl: string,
  req: SeriesRequest,
): Promise<SearchAnalyticsRow[]> {
  const result = await searchAnalyticsRaw(accessToken, siteUrl, {
    startDate: req.startDate,
    endDate: req.endDate,
    dimensions: [req.dimension, "date"],
    dimensionFilterGroups: [
      { groupType: "and", filters: [{ dimension: req.dimension, operator: req.operator, expression: req.expression }] },
    ],
  });
  return result.rows;
}

export async function listSitemaps(accessToken: string, siteUrl: string): Promise<SitemapEntry[]> {
  const url = `${WEBMASTERS}/sites/${encodeURIComponent(siteUrl)}/sitemaps`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`sitemaps.list failed: ${res.status} ${await res.text()}`);

  const json = (await res.json()) as {
    sitemap?: {
      path: string;
      lastSubmitted?: string;
      lastDownloaded?: string;
      isPending?: boolean;
      isSitemapsIndex?: boolean;
      warnings?: string | number;
      errors?: string | number;
      contents?: { type: string; submitted?: string | number; indexed?: string | number }[];
    }[];
  };
  // counts come back as strings (int64 over JSON)
  return (json.sitemap ?? []).map((entry) => ({
    path: entry.path,
    lastSubmitted: entry.lastSubmitted,
    lastDownloaded: entry.lastDownloaded,
    isPending: entry.isPending,
    isSitemapsIndex: entry.isSitemapsIndex,
    warnings: Number(entry.warnings ?? 0),
    errors: Number(entry.errors ?? 0),
    contents: (entry.contents ?? []).map((c) => ({
      type: c.type,
      submitted: Number(c.submitted ?? 0),
      indexed: Number(c.indexed ?? 0),
    })),
  }));
}

/**
 * Every <loc> in a sitemap, transparently walking one level of sitemap index.
 * Hard-capped so a huge site can't blow up memory or the request budget.
 *
 * An index's children are read newest first (sitemapChildrenNewestFirst), as the
 * dashboard's readSitemapEntries does: generators append, so on a site past the caps an
 * index-order read kept the oldest pages and never saw the new ones.
 */
export async function fetchSitemapUrls(
  sitemapUrl: string,
  opts: { maxUrls?: number; maxChildren?: number; trustHost?: string } = {},
): Promise<string[]> {
  const maxUrls = opts.maxUrls ?? 5000;
  const maxChildren = opts.maxChildren ?? 50;
  // A sitemap is the site's word, not the user's: a <loc> on this machine or a private network
  // is dropped here and never queued (only `trustHost`, the user's own dev box, may be local).
  const fetchable = (u: string): boolean => !!fetchableUrl(u, opts.trustHost);
  const locs = (xml: string): string[] =>
    [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decodeEntities(m[1].trim())).filter(fetchable);

  const root = await fetchText(sitemapUrl, opts.trustHost);
  if (!root) return [];
  if (!/<sitemapindex[\s>]/i.test(root)) return locs(root).slice(0, maxUrls);

  const children = sitemapChildrenNewestFirst(root).filter(fetchable).slice(0, maxChildren);
  const out: string[] = [];
  for (const child of children) {
    if (out.length >= maxUrls) break;
    const body = await fetchText(child, opts.trustHost);
    if (body) out.push(...locs(body));
  }
  return out.slice(0, maxUrls);
}

/** A sitemap URL with the site's own <lastmod> for it (epoch ms; null when absent or unreadable). */
export interface SitemapUrlEntry {
  url: string;
  lastmod: number | null;
}

/** What one read of a sitemap (or a sitemap index) covered, so a caller can say when it was partial. */
export interface SitemapRead {
  entries: SitemapUrlEntry[];
  /** Sitemap files behind the URLs: 1 for a plain sitemap, the (allowed) children for an index. */
  files: number;
  /** Of those, the files fetched and read. */
  read: number;
  /** Files that were tried and did not answer (an error status, a timeout, a network failure). */
  failed: number;
  /** Children skipped because `allowChild` refused their address (another host). */
  offHost: number;
  /** URLs were left out for the caps: children past maxChildren or past the URL cap, URLs past maxUrls, a body past maxBytes. */
  capped: boolean;
}

/** A sitemap body past this is read up to it and no further (the protocol's own ceiling is 50 MB). */
export const SITEMAP_MAX_BYTES = 8 * 1024 * 1024;

/**
 * A sitemap index's children, newest first: by the index's own <lastmod> for each child where it
 * gives one, else the later a child is listed the newer it is taken to be. WordPress, Yoast and
 * most generators append (post-sitemap.xml, post-sitemap2.xml, …, oldest posts first), so on a
 * site past the caps the newest pages sit in the last children, and an index-order read left
 * exactly those out.
 */
export function sitemapChildrenNewestFirst(indexXml: string): string[] {
  const kids: { url: string; at: number | null; i: number }[] = [];
  for (const m of indexXml.matchAll(/<sitemap[\s>]([\s\S]*?)<\/sitemap>/gi)) {
    const loc = m[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1];
    if (!loc) continue;
    const raw = m[1].match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1];
    const at = raw ? Date.parse(raw) : NaN;
    kids.push({ url: decodeEntities(loc.trim()), at: Number.isFinite(at) ? at : null, i: kids.length });
  }
  if (!kids.length) {
    // No <sitemap> wrappers: every <loc> is a child, in the order listed.
    for (const m of indexXml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) kids.push({ url: decodeEntities(m[1].trim()), at: null, i: kids.length });
  }
  const at = (k: { at: number | null }) => k.at ?? -Infinity;
  return kids.sort((a, b) => (at(b) === at(a) ? 0 : at(b) > at(a) ? 1 : -1) || b.i - a.i).map((k) => k.url);
}

/**
 * fetchSitemapUrls with each URL's <lastmod> kept, and a report of what was read: for the
 * dashboard's "new page not indexed", which runs on every dashboard open without the user
 * asking. The same one level of sitemap index and the same caps as the Indexation report, but
 *   - an index's children are read newest first (sitemapChildrenNewestFirst) and their URLs joined
 *     in that order, so the URL cap keeps the newest pages rather than the oldest; whatever fits
 *     under the caps is the same set of URLs the Indexation report reads (less refused children);
 *   - no child is fetched once the URLs already read reach the cap;
 *   - each body is read up to maxBytes (SITEMAP_MAX_BYTES), within one timeout for the whole
 *     response, and a child whose address `allowChild` refuses (another host) is never fetched.
 * Children are read four at a time — the one-by-one walk spent minutes on big indexes.
 */
export async function readSitemapEntries(
  sitemapUrl: string,
  opts: { maxUrls?: number; maxChildren?: number; maxBytes?: number; allowChild?: (url: string) => boolean } = {},
): Promise<SitemapRead> {
  const maxUrls = opts.maxUrls ?? 5000;
  const maxChildren = opts.maxChildren ?? 50;
  const maxBytes = opts.maxBytes ?? SITEMAP_MAX_BYTES;
  const entries = (xml: string): SitemapUrlEntry[] => {
    const out: SitemapUrlEntry[] = [];
    for (const block of xml.matchAll(/<url[\s>]([\s\S]*?)<\/url>/gi)) {
      const loc = block[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1];
      // Not a public address: never a page of the property, and never fetched (fetchSitemapUrls).
      if (!loc || !fetchableUrl(decodeEntities(loc.trim()))) continue;
      const raw = block[1].match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1];
      const parsed = raw ? Date.parse(raw) : NaN;
      out.push({ url: decodeEntities(loc.trim()), lastmod: Number.isFinite(parsed) ? parsed : null });
    }
    return out;
  };

  const root = await fetchTextCapped(sitemapUrl, maxBytes);
  if (!root) return { entries: [], files: 1, read: 0, failed: 1, offHost: 0, capped: false };
  if (!/<sitemapindex[\s>]/i.test(root.body)) {
    const all = entries(root.body);
    return { entries: all.slice(0, maxUrls), files: 1, read: 1, failed: 0, offHost: 0, capped: root.truncated || all.length > maxUrls };
  }

  const listed = sitemapChildrenNewestFirst(root.body);
  const allowed = listed.filter((url) => !!fetchableUrl(url) && (!opts.allowChild || opts.allowChild(url)));
  const children = allowed.slice(0, maxChildren);
  let capped = root.truncated || allowed.length > children.length;
  const bodies: SitemapUrlEntry[][] = new Array(children.length).fill(null).map(() => []);
  let cursor = 0;
  let collected = 0;
  let read = 0;
  let failed = 0;
  const worker = async (): Promise<void> => {
    while (cursor < children.length && collected < maxUrls) {
      const i = cursor++;
      const got = await fetchTextCapped(children[i], maxBytes);
      if (!got) {
        failed++;
        continue;
      }
      read++;
      if (got.truncated) capped = true;
      bodies[i] = entries(got.body);
      collected += bodies[i].length;
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, children.length) }, worker));
  if (cursor < children.length) capped = true;
  const all = bodies.flat();
  if (all.length > maxUrls) capped = true;
  return { entries: all.slice(0, maxUrls), files: allowed.length, read, failed, offHost: listed.length - allowed.length, capped };
}

/** readSitemapEntries' URLs alone (newest children first). */
export async function fetchSitemapEntries(
  sitemapUrl: string,
  opts: { maxUrls?: number; maxChildren?: number; maxBytes?: number; allowChild?: (url: string) => boolean } = {},
): Promise<SitemapUrlEntry[]> {
  return (await readSitemapEntries(sitemapUrl, opts)).entries;
}

/** URL Inspection API — the authoritative index status straight from Google. */
export async function inspectUrl(
  accessToken: string,
  siteUrl: string,
  inspectionUrl: string,
): Promise<InspectionResult> {
  const res = await fetch("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ inspectionUrl, siteUrl }),
  });
  if (!res.ok) throw new Error(`urlInspection failed: ${res.status} ${await res.text()}`);

  const json = (await res.json()) as { inspectionResult?: { indexStatusResult?: InspectionResult } };
  return json.inspectionResult?.indexStatusResult ?? {};
}

/* ── Page crawling ───────────────────────────────────────────────────────── */


/**
 * Fetch + parse a page. Prefers the sidecar crawl service (it renders JS) when
 * CRAWL_SERVICE_URL is set, and silently degrades to the inline regex crawler if the
 * service is missing, slow or errors — a crawl is never allowed to fail the request.
 */
export async function crawlPage(url: string): Promise<CrawlSnapshot> {
  // A URL from a sitemap or a report: only a public address is read, by either crawler (the
  // sidecar connects by itself, so it is only handed one whose name resolves to public addresses).
  if (!(await checkPublicUrl(url))) return crawlFailed(url, "not a public address");
  const base = (process.env.CRAWL_SERVICE_URL || (await envValue("CRAWL_SERVICE_URL")) || "").replace(/\/$/, "");
  if (base) {
    try {
      const res = await fetch(`${base}/crawl`, {
        method: "POST",
        headers: sidecarHeaders(base),
        body: JSON.stringify({ url }),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) return (await res.json()) as CrawlSnapshot;
    } catch {
      /* fall through to the inline crawler */
    }
  }
  return crawlInline(url);
}

/** The snapshot of a page that could not be read. */
function crawlFailed(url: string, error: string): CrawlSnapshot {
  return {
    statusCode: 0,
    ok: false,
    finalUrl: url,
    title: "",
    metaDescription: "",
    h1: "",
    canonical: "",
    robotsMeta: "",
    hasNoindex: false,
    wordCount: 0,
    excerpt: "",
    error,
  };
}

/** HTML past this is cut for the inline crawl: title, meta and the first 600 words come long before. */
const CRAWL_MAX_BYTES = 4 * 1024 * 1024;

async function crawlInline(url: string): Promise<CrawlSnapshot> {
  try {
    // Every hop checked as it connects (lib/http/publicUrl): a page may redirect anywhere.
    const res = await fetchSite(url, { maxBytes: CRAWL_MAX_BYTES, timeoutMs: 12_000, truncate: true, maxRedirects: 6, userAgent: OUR_AGENT });
    if (!res) return crawlFailed(url, (await keepsUsOut(url)) ? NAMED_US : "unreachable, or not a public address");

    const html = res.buf.toString("utf8");
    const page = readPage(html);
    const robotsMeta = firstMeta(page.names, "robots").toLowerCase();
    const text = visibleText(html);

    return {
      statusCode: res.status,
      ok: res.status >= 200 && res.status < 300,
      finalUrl: res.url || url,
      title: page.title,
      metaDescription: firstMeta(page.names, "description"),
      h1: page.h1[0] ?? "",
      canonical: page.canonical,
      robotsMeta,
      hasNoindex: /noindex/.test(robotsMeta),
      wordCount: countWords(text),
      excerpt: firstWords(text, 600),
    };
  } catch (err) {
    return crawlFailed(url, (err as Error).message);
  }
}

/**
 * Plain text fetch used for sitemaps — null on any failure, never throws. Public addresses only
 * (plus `trustHost`, the user's own dev box), each redirect checked: fetchTextCapped. A body
 * past SITEMAP_MAX_BYTES is cut there; only whole <loc>s are read from it.
 */
async function fetchText(url: string, trustHost?: string): Promise<string | null> {
  return (await fetchTextCapped(url, SITEMAP_MAX_BYTES, 20_000, trustHost))?.body ?? null;
}

/** May a sitemap read ask `url`? Exactly `trustHost` (the user's dev box), or a public address. */
async function sitemapReadable(url: string, trustHost?: string): Promise<boolean> {
  try {
    const u = new URL(url);
    if (trustHost && u.host.toLowerCase() === trustHost.toLowerCase() && fetchableUrl(u, trustHost)) return true;
  } catch {
    return false;
  }
  return !!(await checkPublicUrl(url));
}

/** Redirects a sitemap read follows, each one checked (fetchTextCapped). */
const SITEMAP_MAX_REDIRECTS = 6;

/**
 * A sitemap's text, for a body that may be huge: at most `maxBytes` of it (whether it was cut is
 * said), and one timeout for the whole response, so a server that drips a body cannot hold a
 * dashboard recompute forever. Null on any failure, never throws.
 *
 * Only public addresses, plus `trustHost` (the user's own dev box, that host alone): redirects
 * are followed by hand and every address is checked before it is asked (checkPublicUrl resolves
 * the name). A sitemap URL comes from Search Console, a robots.txt or a sitemap index, any of which
 * could name this machine. A site whose robots.txt names us is not asked either. That is a look before
 * fetch connects, where lib/http/robots' fetchSite checks the socket itself; sitemaps stay on fetch because
 * the dashboard's and the Indexation report's tests serve theirs through it. Pages are read with fetchSite.
 */
async function fetchTextCapped(url: string, maxBytes: number, timeoutMs = 20_000, trustHost?: string): Promise<{ body: string; truncated: boolean } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response | null = null;
    let current = url;
    for (let hop = 0; hop <= SITEMAP_MAX_REDIRECTS && !res; hop++) {
      if (!(await sitemapReadable(current, trustHost)) || (await keepsUsOut(current, trustHost))) return null;
      const got = await fetch(current, { headers: { "User-Agent": OUR_AGENT }, redirect: "manual", signal: controller.signal });
      const location = got.status >= 300 && got.status < 400 ? got.headers.get("location") : null;
      if (!location) {
        res = got;
        break;
      }
      await got.body?.cancel().catch(() => undefined);
      current = new URL(location, current).toString();
    }
    if (!res || !res.ok) return null;
    if (!res.body) {
      const text = await res.text();
      return text.length > maxBytes ? { body: text.slice(0, maxBytes), truncated: true } : { body: text, truncated: false };
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      if (size > maxBytes) {
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    const bytes = new Uint8Array(Math.min(size, maxBytes));
    let offset = 0;
    for (const chunk of chunks) {
      if (offset >= bytes.length) break;
      const take = chunk.subarray(0, bytes.length - offset);
      bytes.set(take, offset);
      offset += take.byteLength;
    }
    // A multi-byte character cut at the ceiling decodes as U+FFFD; only whole <url> blocks are used.
    return { body: new TextDecoder().decode(bytes), truncated };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'");
}

/* ── Sheets export ───────────────────────────────────────────────────────── */

/** Creates a new spreadsheet, writes header + rows from A1, returns its URL. */
export async function createSheet(
  accessToken: string,
  title: string,
  headers: string[],
  rows: (string | number)[][],
): Promise<string> {
  const created = await fetch("https://sheets.googleapis.com/v4/spreadsheets", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ properties: { title } }),
  });
  if (!created.ok) throw new Error(`sheets.create failed: ${created.status} ${await created.text()}`);

  const sheet = (await created.json()) as { spreadsheetId: string; spreadsheetUrl: string };
  const values = [headers, ...rows];
  const written = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${sheet.spreadsheetId}/values/A1?valueInputOption=RAW`,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ values }),
    },
  );
  if (!written.ok) throw new Error(`sheets.values.update failed: ${written.status} ${await written.text()}`);

  return sheet.spreadsheetUrl;
}
