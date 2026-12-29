/**
 * Google: the sign-in's token and profile, Search Console, Analytics and Sheets. Drive is in ./drive.ts and
 * YouTube in feeds.ts. Only the two made-up sign-ins work here: the one setup.ts writes, and the one with
 * Drive that "Connect Google Drive" gets. Anything else is refused, as Google would refuse it.
 */
import fs from "node:fs";
import path from "node:path";
import { daysAgo } from "../asof";
import { GA_PROPERTIES, ReportError, runReport, type ReportRequest } from "../analytics";
import { googleError, json } from "../reply";
import { DRIVE_SCOPE, drive } from "../drive";
import { SearchError, searchAnalytics, type SearchRequest } from "../search";
import { findPage, pagesOf, sitemapsOf, urlOf, type Reason, type SitePage } from "../site";
import type { SampleRequest, SampleService } from "../types";
import { MEMBER, PROPERTIES, SAMPLE_KEY, day, seeded } from "../world";

const signedIn = (req: SampleRequest) => (req.headers.get("authorization") ?? "").startsWith(`Bearer ${SAMPLE_KEY}`);
const refused = () => googleError(401, "Request had invalid authentication credentials. Expected OAuth 2 access token.");
const when = (back: number, seedText: string) => new Date(day(back).getTime() + Math.floor(seeded(seedText) * 86_400_000)).toISOString().replace(/\.\d+Z$/, "Z");

/** What the sample sign-in is allowed to do. Google Drive is added only by "Connect Google Drive". */
export const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/webmasters.readonly", "https://www.googleapis.com/auth/spreadsheets", "https://www.googleapis.com/auth/analytics.readonly", "openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/userinfo.profile"].join(" ");

async function token(req: SampleRequest): Promise<Response> {
  const form = new URLSearchParams(await req.text()), type = form.get("grant_type");
  const proof = type === "refresh_token" ? form.get("refresh_token") : type === "authorization_code" ? form.get("code") : null;
  const plain = [`${SAMPLE_KEY}-google-code`, `${SAMPLE_KEY}-google-refresh`], withDrive = plain.map((p) => `${p}-drive`);
  // These exact values and nothing else, so a code or token from the real Google can never end up saved here.
  if (!proof || ![...plain, ...withDrive].includes(proof)) return json({ error: "invalid_grant", error_description: "Bad Request" }, 400);
  const drive = withDrive.includes(proof), end = drive ? "-drive" : "";
  return json({
    access_token: `${SAMPLE_KEY}-google-access${end}`, expires_in: 3599, token_type: "Bearer", scope: drive ? `${GOOGLE_SCOPES} ${DRIVE_SCOPE}` : GOOGLE_SCOPES,
    ...(type === "authorization_code" ? { refresh_token: `${SAMPLE_KEY}-google-refresh${end}` } : {}),
  });
}

/* ── Search Console ──────────────────────────────────────────────────────── */

const noAccess = (site: string) => googleError(403, `User does not have sufficient permission for site '${site}'. See also: https://support.google.com/webmasters/answer/2451999.`);

/** What URL Inspection says for each reason a page is or isn't in Google. */
const VERDICTS: Record<Exclude<Reason, "unknown">, { state?: string; verdict: string; robots?: string; indexing?: string; fetch?: string; crawled: boolean }> = {
  live: { state: "Submitted and indexed", verdict: "PASS", crawled: true },
  submitted: { state: "Submitted and indexed", verdict: "PASS", crawled: true },
  extra: { state: "Indexed, not submitted in sitemap", verdict: "PASS", crawled: true },
  crawled: { state: "Crawled - currently not indexed", verdict: "NEUTRAL", crawled: true },
  discovered: { state: "Discovered - currently not indexed", verdict: "NEUTRAL", crawled: false },
  unseen: { state: "URL is unknown to Google", verdict: "NEUTRAL", crawled: false },
  alternate: { state: "Alternate page with proper canonical tag", verdict: "NEUTRAL", crawled: true },
  noindex: { state: "Excluded by 'noindex' tag", verdict: "NEUTRAL", indexing: "BLOCKED_BY_META_TAG", crawled: true },
  redirect: { state: "Page with redirect", verdict: "NEUTRAL", fetch: "REDIRECT_ERROR", crawled: true },
  gone: { state: "Not found (404)", verdict: "NEUTRAL", fetch: "NOT_FOUND", crawled: true },
  duplicate: { state: "Duplicate, Google chose different canonical than user", verdict: "NEUTRAL", crawled: true },
  robots: { state: "Blocked by robots.txt", verdict: "NEUTRAL", robots: "DISALLOWED", fetch: "BLOCKED_ROBOTS_TXT", crawled: true },
  // Google gives no coverage state for a page whose server fails, so the app counts it as an error.
  failed: { verdict: "FAIL", fetch: "SERVER_ERROR", crawled: true },
};
/** Pages nobody has inspected yet turn out like this, in turn. */
const LATER: Exclude<Reason, "unknown">[] = ["crawled", "submitted", "submitted", "discovered", "submitted"];

function inspect(site: string, raw: string): Response {
  const property = PROPERTIES.find((p) => p.siteUrl === site);
  if (!property) return noAccess(site);
  let url: URL;
  try { url = new URL(raw); } catch { return googleError(400, "Invalid value at 'inspection_url'."); }
  const inside = site.startsWith("sc-domain:") ? url.hostname === property.host || url.hostname.endsWith(`.${property.host}`) : raw.startsWith(site);
  if (!inside) return googleError(403, "You do not own this site, or the inspected URL is not part of this property.");
  const page: SitePage | undefined = findPage(url.hostname, `${url.pathname}${url.search}`);
  const waiting = page ? pagesOf(page.host).filter((p) => p.reason === "unknown").indexOf(page) : -1;
  const reason = !page ? "unseen" : page.reason === "unknown" ? LATER[waiting % LATER.length] : page.reason;
  const v = VERDICTS[reason], address = page ? urlOf(page) : raw;
  const canonical = reason === "alternate" ? address.split("?")[0] : address;
  return json({
    inspectionResult: {
      inspectionResultLink: "https://search.google.com/search-console/inspect",
      indexStatusResult: {
        verdict: v.verdict,
        ...(v.state ? { coverageState: v.state } : {}),
        robotsTxtState: v.crawled ? (v.robots ?? "ALLOWED") : "ROBOTS_TXT_STATE_UNSPECIFIED",
        indexingState: v.crawled ? (v.indexing ?? "INDEXING_ALLOWED") : "INDEXING_STATE_UNSPECIFIED",
        pageFetchState: v.crawled ? (v.fetch ?? "SUCCESSFUL") : "PAGE_FETCH_STATE_UNSPECIFIED",
        ...(v.crawled ? { lastCrawlTime: when(2 + Math.floor(seeded(`crawled ${address}`) * 25), address), crawledAs: "MOBILE" } : {}),
        ...(v.crawled && !["gone", "redirect", "failed", "robots"].includes(reason) ? { googleCanonical: reason === "duplicate" ? address.replace(/-copy$/, "") : canonical, userCanonical: reason === "duplicate" ? address : canonical } : {}),
        ...(page?.inSitemap && v.crawled ? { sitemap: sitemapsOf(page.host).filter((m) => m.pages.includes(page)).map((m) => `https://${page.host}${m.path}`) } : {}),
      },
    },
  });
}

async function searchConsole(req: SampleRequest): Promise<Response | undefined> {
  if (!signedIn(req)) return refused();
  const p = req.url.pathname;
  if (p === "/webmasters/v3/sites" && req.method === "GET") return json({ siteEntry: PROPERTIES.map((x) => ({ siteUrl: x.siteUrl, permissionLevel: x.permission })) });
  if (p === "/v1/urlInspection/index:inspect" && req.method === "POST") {
    const body = await req.json<{ inspectionUrl?: string; siteUrl?: string }>();
    return inspect(body.siteUrl ?? "", body.inspectionUrl ?? "");
  }
  const one = /^\/webmasters\/v3\/sites\/([^/]+)\/(searchAnalytics\/query|sitemaps)$/.exec(p);
  if (!one) return undefined;
  const site = decodeURIComponent(one[1]), property = PROPERTIES.find((x) => x.siteUrl === site);
  if (!property) return noAccess(site);
  if (one[2] === "sitemaps" && req.method === "GET") {
    return json({
      sitemap: sitemapsOf(property.host).map((m) => ({
        path: `https://${property.host}${m.path}`, lastSubmitted: when(120, `submitted ${m.path}`), lastDownloaded: when(m.errors ? 3 : 2, `read ${m.path}`),
        isPending: false, isSitemapsIndex: false, type: "sitemap", warnings: String(m.warnings), errors: String(m.errors), contents: [{ type: "web", submitted: String(m.pages.length), indexed: "0" }],
      })),
    });
  }
  if (one[2] !== "sitemaps" && req.method === "POST") {
    try {
      const asked = await req.json<SearchRequest>(), ago = daysAgo();
      // For an earlier day, the same length of time ending that much earlier, so nothing later can show up in it.
      const back = (date?: string) => (ago && date && !Number.isNaN(Date.parse(date)) ? new Date(Date.parse(date) - ago * 86_400_000).toISOString().slice(0, 10) : date);
      return json(searchAnalytics(site, { ...asked, startDate: back(asked.startDate), endDate: back(asked.endDate) }));
    } catch (err) {
      if (err instanceof SearchError) return googleError(err.status, err.message);
      throw err;
    }
  }
  return undefined;
}

/* ── Analytics ───────────────────────────────────────────────────────────── */

async function analytics(req: SampleRequest): Promise<Response | undefined> {
  if (!signedIn(req)) return refused();
  const p = req.url.pathname;
  if (req.url.hostname.startsWith("analyticsadmin")) {
    if (p === "/v1beta/accountSummaries") {
      return json({ accountSummaries: [{ name: "accountSummaries/10000000", account: "accounts/10000000", displayName: "Example Outdoors", propertySummaries: GA_PROPERTIES.map((x) => ({ property: x.id, displayName: x.name, propertyType: "PROPERTY_TYPE_ORDINARY", parent: "accounts/10000000" })) }] });
    }
    const streams = /^\/v1beta\/(properties\/\d+)\/dataStreams$/.exec(p), found = streams && GA_PROPERTIES.find((x) => x.id === streams[1]);
    if (streams && !found) return googleError(403, "The caller does not have permission.");
    return found ? json({ dataStreams: [{ name: `${found.id}/dataStreams/1`, type: "WEB_DATA_STREAM", displayName: found.name, webStreamData: { measurementId: "G-SAMPLE0000", defaultUri: `https://${found.host}` } }] }) : undefined;
  }
  const report = /^\/v1beta\/(properties\/\d+):runReport$/.exec(p);
  if (!report || req.method !== "POST") return undefined;
  try {
    return json(runReport(report[1], await req.json<ReportRequest>()));
  } catch (err) {
    if (err instanceof ReportError) return googleError(err.status, err.message);
    throw err;
  }
}

/* ── Sheets ──────────────────────────────────────────────────────────────── */

/**
 * Keeps each exported sheet as a file in the demo's data folder. The app opens the address it's given in the
 * browser, so this one leads back to the app's own Library page and never to Google.
 */
async function sheets(req: SampleRequest): Promise<Response | undefined> {
  if (!signedIn(req)) return refused();
  const folder = path.join(process.env.SEOFY_DATA_DIR || ".", "sample-sheets");
  if (req.url.pathname === "/v4/spreadsheets" && req.method === "POST") {
    const body = await req.json<{ properties?: { title?: string } }>(), title = body.properties?.title ?? "Untitled spreadsheet";
    fs.mkdirSync(folder, { recursive: true });
    const id = `sample-sheet-${fs.readdirSync(folder).length + 1}`;
    fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify({ title, values: [] }));
    return json({ spreadsheetId: id, properties: { title }, spreadsheetUrl: `http://localhost:${process.env.PORT || 7172}/library?${new URLSearchParams({ sheet: id })}` });
  }
  const values = /^\/v4\/spreadsheets\/(sample-sheet-\d+)\/values\/[^/]+$/.exec(req.url.pathname);
  if (!values || req.method !== "PUT") return undefined;
  const file = path.join(folder, `${values[1]}.json`);
  if (!fs.existsSync(file)) return googleError(404, "Requested entity was not found.");
  const rows = (await req.json<{ values?: unknown[][] }>()).values ?? [];
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), values: rows }));
  return json({ spreadsheetId: values[1], updatedRows: rows.length, updatedColumns: rows[0]?.length ?? 0, updatedCells: rows.reduce((n, r) => n + r.length, 0) });
}

export const services: SampleService[] = [
  { name: "Google sign-in", match: (host) => host === "oauth2.googleapis.com", handle: (req) => (req.url.pathname === "/token" && req.method === "POST" ? token(req) : undefined) },
  {
    name: "Google profile", match: (host, url) => host === "www.googleapis.com" && url.pathname.startsWith("/oauth2/"),
    handle: (req) => (req.url.pathname !== "/oauth2/v2/userinfo" ? undefined : signedIn(req) ? json({ id: "100000000000000000001", email: MEMBER.email, verified_email: true, name: MEMBER.name }) : refused()),
  },
  { name: "Google Drive", match: (host, url) => host === "www.googleapis.com" && /^\/(upload\/)?drive\/v3\//.test(url.pathname), handle: drive },
  { name: "Search Console", match: (host) => host === "searchconsole.googleapis.com", handle: searchConsole },
  { name: "Google Analytics", match: (host) => host === "analyticsadmin.googleapis.com" || host === "analyticsdata.googleapis.com", handle: analytics },
  { name: "Google Sheets", match: (host) => host === "sheets.googleapis.com", handle: sheets },
];
