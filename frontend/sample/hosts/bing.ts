/**
 * Bing Webmaster Tools' API, made up on ssl.bing.com and www.bing.com:
 *
 *   GET  /webmaster/api.svc/json/{Method}?apikey=…&siteUrl=…
 *   POST the same, with a JSON body (SubmitUrlBatch)
 *
 * Answers are Bing's wire format: `{"d": …}`, every object starting with its `__type`, dates as
 * "\/Date(ms-0800)\/" at Pacific midnight. Faults are HTTP 400 `{"ErrorCode":3,"Message":"InvalidApiKey"}`;
 * a URL outside the site in SubmitUrlBatch is HTTP 200 with a fault body, as third parties report. Only a
 * key starting with SAMPLE_KEY works. The numbers come from ../bing/data.ts.
 */

import {
  BING_SAMPLE_SITES,
  bingClock,
  bingCrawl,
  bingCrawlIssues,
  bingDaily,
  bingDate,
  bingFeeds,
  bingLinks,
  bingPageWeeks,
  bingQueryPages,
  bingQueryWeeks,
  bingQuota,
  findSite,
  spendQuota,
  type BingSampleSite,
  type SampleRow,
} from "../bing/data";
import { text } from "../reply";
import type { SampleRequest, SampleService } from "../types";
import { SAMPLE_KEY } from "../world";

const NS = "Microsoft.Bing.Webmaster.Api";
const PREFIX = "/webmaster/api.svc/json/";

/** An object as Bing writes it: its type first. */
const typed = (type: string, fields: Record<string, unknown>) => ({ __type: `${type}:#${NS}`, ...fields });

/** The JSON as Bing sends it, slashes in its dates escaped ("\/Date(…)\/"). */
function wire(body: unknown, status = 200): Response {
  const json = JSON.stringify(body).replace(/"\/Date\((-?\d+(?:[+-]\d{4})?)\)\/"/g, '"\\/Date($1)\\/"');
  return text(json, "application/json; charset=utf-8", status);
}
const ok = (d: unknown) => wire({ d });
const FAULTS: Record<number, string> = { 3: "InvalidApiKey", 7: "InvalidUrl", 8: "InvalidParameter", 13: "NotAllowed", 14: "NotAuthorized" };
const fault = (code: number, status = 400) => wire({ ErrorCode: code, Message: FAULTS[code] ?? "UnknownError" }, status);

const weekRows = (weeks: Map<string, SampleRow[]>) =>
  [...weeks.entries()].flatMap(([friday, rows]) =>
    rows.map((r) =>
      typed("QueryStats", {
        AvgClickPosition: r.clickPosition,
        AvgImpressionPosition: r.position,
        Clicks: r.clicks,
        Date: bingDate(friday),
        Impressions: r.impressions,
        Query: r.key,
      }),
    ),
  );

function siteMethod(method: string, site: BingSampleSite, params: URLSearchParams): Response | undefined {
  const clock = bingClock();
  switch (method) {
    case "getrankandtrafficstats":
      return ok(bingDaily(site, clock).map((d) => typed("RankAndTrafficStats", { Clicks: d.clicks, Date: bingDate(d.date), Impressions: d.impressions })));
    case "getquerystats":
      return ok(weekRows(bingQueryWeeks(site, clock)));
    case "getpagestats":
      return ok(weekRows(bingPageWeeks(site, clock)));
    case "getquerypagestats": {
      const query = (params.get("query") ?? "").trim().replace(/^"(.*)"$/, "$1");
      if (!query) return fault(8);
      return ok(weekRows(bingQueryPages(site, clock, query)));
    }
    case "getcrawlstats":
      return ok(
        bingCrawl(site, clock).map((d) =>
          typed("CrawlStats", {
            AllOtherCodes: d.other,
            BlockedByRobotsTxt: d.blocked,
            Code2xx: d.code2xx,
            Code301: d.code301,
            Code302: d.code302,
            Code4xx: d.code4xx,
            Code5xx: d.code5xx,
            ConnectionTimeout: d.timeouts,
            ContainsMalware: d.malware,
            CrawlErrors: d.errors,
            CrawledPages: d.crawled,
            Date: bingDate(d.date),
            DnsFailures: d.dnsFailures,
            InIndex: d.inIndex,
            InLinks: d.inLinks,
          }),
        ),
      );
    case "getcrawlissues":
      return ok(bingCrawlIssues(site).map((i) => typed("UrlWithCrawlIssues", { HttpCode: i.httpCode, InLinks: i.inLinks, Issues: i.issues, Url: i.url })));
    case "getlinkcounts": {
      const page = Number(params.get("page") ?? "0");
      if (!Number.isInteger(page) || page < 0 || page > 32767) return fault(8);
      const { links, totalPages } = bingLinks(site, page);
      return ok(typed("LinkCounts", { Links: links.map((l) => typed("LinkCount", { Count: l.count, Url: l.url })), TotalPages: totalPages }));
    }
    case "getfeeds":
      return ok(
        bingFeeds(site, clock).map((f) =>
          typed("Feed", { Compressed: false, FileSize: f.fileSize, LastCrawled: f.lastCrawled, Status: "Success", Submitted: f.submitted, Type: "Sitemap", Url: f.url, UrlCount: f.urlCount }),
        ),
      );
    case "geturlsubmissionquota": {
      const q = bingQuota(site, clock);
      return ok(typed("UrlSubmissionQuota", { DailyQuota: q.daily, MonthlyQuota: q.monthly }));
    }
  }
  return undefined;
}

async function submit(req: SampleRequest): Promise<Response> {
  let body: { siteUrl?: unknown; urlList?: unknown };
  try {
    body = await req.json();
  } catch {
    return fault(8);
  }
  const site = findSite(typeof body.siteUrl === "string" ? body.siteUrl : null);
  if (!site) return fault(14);
  const list = Array.isArray(body.urlList) ? body.urlList : null;
  if (!list || !list.length || list.length > 500) return fault(8);
  const inside = (u: unknown) => {
    try {
      const url = new URL(String(u));
      return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.replace(/^www\./, "") === site.host;
    } catch {
      return false;
    }
  };
  // Third parties report this one as HTTP 200 with a fault body.
  if (!list.every(inside)) return fault(7, 200);
  const clock = bingClock();
  const left = bingQuota(site, clock);
  if (list.length > left.daily || list.length > left.monthly) return wire({ ErrorCode: 13, Message: "Quota exceeded for this site" }, 400);
  spendQuota(site, clock, list.length);
  return ok(null);
}

async function handle(req: SampleRequest): Promise<Response | undefined> {
  const path = req.url.pathname;
  if (!path.toLowerCase().startsWith(PREFIX)) return undefined;
  const method = path.slice(PREFIX.length).toLowerCase();
  if (!/^[a-z]+$/.test(method)) return text("Endpoint not found.", "text/html", 404);
  // The key: in the address, or (OAuth, on www.bing.com) as a Bearer token.
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const key = req.url.searchParams.get("apikey") ?? (req.url.hostname === "www.bing.com" ? bearer : "");
  if (!key.startsWith(SAMPLE_KEY)) return fault(3);

  const writes = method === "submiturlbatch";
  if (writes !== (req.method === "POST")) return text("Method not allowed.", "text/html", 405);
  if (writes) return submit(req);
  if (method === "getusersites") {
    return ok(
      BING_SAMPLE_SITES.map((s) =>
        typed("Site", { AuthenticationCode: "SAMPLE0000000000", DnsVerificationCode: "BingSiteAuth: SAMPLE0000000000", IsVerified: true, Url: s.url }),
      ),
    );
  }
  const raw = req.url.searchParams.get("siteUrl");
  if (!raw) return fault(7);
  const site = findSite(raw);
  if (!site) return fault(14);
  return siteMethod(method, site, req.url.searchParams) ?? text("Endpoint not found.", "text/html", 404);
}

export const services: SampleService[] = [
  { name: "Bing Webmaster Tools", match: (host, url) => (host === "ssl.bing.com" || host === "www.bing.com") && url.pathname.toLowerCase().startsWith(PREFIX), handle },
];
