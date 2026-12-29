/**
 * The "insight" tool family — GA4 traffic, indexation diagnosis, Search Console refresh and hourly. Catalog entries: ./meta/insight.ts; services: ./svc/insight.ts
 * (reach them through services()). Registered by ./registry.ts.
 *
 *  - ga_traffic: the Google Analytics 4 report the AI / Social / Referral traffic pages and the
 *    traffic overview show, for the chat's own property. Free and read-only. The AI view reads
 *    the report's own AI list (GA4's AI Assistant label joined with RanknestAI's referrer list),
 *    never a bucketing of channel names: "Paid Search" contains "ai" too.
 *  - indexation_diagnose: the Indexation page's "Why?" for one page — a crawl of the page plus
 *    the user's AI model when one is set up (asked first), the built-in checks when not. No URL
 *    Inspection quota. Only pages of the chat's property.
 *  - gsc_refresh: the Refresh button — a Search Console sync now. Free and reversible (the next
 *    sync replaces it again), so no card; the result says what moved.
 *  - gsc_hourly: the hourly panel on Performance. Hours Google is still collecting are marked, so
 *    the model never reads publication lag as a traffic drop.
 *
 * Source names, landing pages, page titles and the diagnosis (written from a crawled page) come
 * from outside the user's words, so they reach the model framed as data.
 *
 * Server-only.
 */

import { BRAND_ICONS } from "@/lib/brand-icons";
import type { GaBrandedSourceRow, GaChannelRow, GaFailureReason, GaPageRow, GaReport } from "@/lib/ga/report";
import type { AiDetection } from "@/lib/ga/sources";
import { isCrawlable, propertyBaseUrl, propertyDisplayName } from "@/lib/gsc/core";
import { datasetThrough } from "@/lib/gsc/insights/compute";
import { RANGES } from "@/lib/gsc/ranges";
import type { HourlyPoint, HourlyTraffic, IndexationPage, IndexStatus, RangeKey, StoredDataset } from "@/lib/gsc/types";
import { asData, askToSpend, bool, clean, define, fitLines, hint, int, NOTE_MAX, num, offLimits, pct, pickEnum, plural, shortDate, signed, status, stopped, str } from "./kit";
import { activeConfig } from "@/lib/ai/provider";
import { aiCallsText } from "@/lib/geo/fanout/answers";
import { aiLabel } from "@/lib/internal-links/readiness";
import { services } from "./services";
import type { ToolDefinition, ToolExportTable, ToolMetric, ToolParameterSchema, ToolResult, ToolSummary } from "./types";

/** A diagnosis's size, as app/api/gsc/indexation/recommend prices it: at most 4,000 tokens written (lib/gsc/indexation-ai), about 1,000 sent. */
const DIAGNOSIS_SIZE = { tokens: 5_000, out: 4_000 };

const NO_PROPERTY = "No Search Console property selected — connect one in Properties.";
const GSC_NOT_CONNECTED = "Google Search Console isn't connected for this property. Authorize it in Properties.";

const notConnected = (err: unknown): boolean => String((err as Error)?.message ?? err).includes("not_connected");

/** "https://kelmio.example/blog/x" → "/blog/x"; anything unparsable as given. */
const pathOf = (url: string): string => {
  try {
    const u = new URL(url);
    const p = u.pathname === "/" ? "/" : u.pathname.replace(/\/$/, "");
    return p + u.search;
  } catch {
    return url;
  }
};

/** A percent change as the cards print it: "+12.3%", "−4%", "±0%"; "" when there is none. */
const change = (value: number | null | undefined): string => {
  const s = signed(value, 1);
  return s ? `${s}%` : "";
};

/* ───────────────────────────── ga_traffic ───────────────────────────── */

const RANGE_KEYS = RANGES.map((r) => r.key) as RangeKey[];
const GA_VIEWS = ["overview", "ai", "social", "referral", "channels", "pages"] as const;
type GaView = (typeof GA_VIEWS)[number];
type GaOk = Extract<GaReport, { ok: true }>;

/** Where each view lives in the app. */
const GA_LINK: Record<GaView, { href: string; label: string }> = {
  overview: { href: "/reports", label: "Open All Reports" },
  ai: { href: "/reports/ai-traffic", label: "Open AI Traffic" },
  social: { href: "/reports/social-traffic", label: "Open Social Traffic" },
  referral: { href: "/reports/referrals", label: "Open Referrals" },
  channels: { href: "/reports", label: "Open All Reports" },
  pages: { href: "/reports/ai-traffic", label: "Open AI Traffic" },
};

/** The traffic each source view is about, as a sentence says it. */
const KIND_WORDS = { ai: "AI assistants", social: "social networks", referral: "referring sites" } as const;

/**
 * Each way the report can fail, as something the user can fix and where. All of them are
 * settings in the user's own Google account: the model relays the steps, it cannot do them.
 */
function gaFailure(reason: GaFailureReason, message: string, siteUrl: string): ToolResult {
  const host = propertyDisplayName(siteUrl);
  switch (reason) {
    case "not_connected":
      return hint(
        "Google isn't connected, so there is no Google Analytics data to read. Connect it in Properties → Authorize with Google.",
        "/properties",
        "Nothing was read. Tell the user where to connect; you cannot connect Google for them.",
      );
    case "no_scope":
      return hint(
        "Google is connected without Google Analytics access. Reconnect in Properties → Disconnect → Authorize with Google, and allow Google Analytics (read-only).",
        "/properties",
        "Nothing was read. The saved Google login was granted before Analytics access was asked for; reconnecting asks for it. Relay that; you cannot reconnect for the user.",
      );
    case "api_disabled":
      return hint(
        "Google Analytics can't be read: the Google Analytics Admin API and Data API are not enabled in the Google Cloud project behind this app's Google connection.",
        "/properties",
        "Nothing was read. The user enables “Google Analytics Admin API” and “Google Analytics Data API” for the Cloud project behind GOOGLE_CLIENT_ID (console.cloud.google.com → APIs & Services → Library), then asks again. It is a switch in the user's own Google Cloud account: neither you nor the app can change it, so relay these steps as they are and suggest nothing else.",
      );
    case "no_property":
      return hint(
        `No Google Analytics 4 property has a web stream for ${host}, so there is no traffic to read.`,
        "/properties",
        `Nothing was read. RanknestAI finds the GA4 property on its own, by matching ${host} to a GA4 web stream the connected Google account can see; there is nothing to pick in the app. The user adds a web stream for this domain in Google Analytics (Admin → Data streams), or connects in Properties the Google account that owns it. Relay that; you cannot set it up.`,
      );
    default:
      return hint(
        `Google Analytics could not be read: ${clean(message, 160) || "Google gave no reason"}.`,
        "/reports/ai-traffic",
        "Nothing was read. Say so in one line; the user can try again from the AI Traffic page (Refresh).",
      );
  }
}

/** GA4's engagement rate is engaged sessions ÷ sessions, so this is the engaged-session count. */
const engaged = (row: { sessions: number; engagementRate: number }): number => Math.round(row.sessions * (row.engagementRate || 0));

const sum = <T>(rows: readonly T[], value: (row: T) => number): number => rows.reduce((total, row) => total + (value(row) || 0), 0);

const brandName = (row: GaBrandedSourceRow): string | null => (row.brand ? (BRAND_ICONS[row.brand]?.label ?? null) : null);

/** How an AI source was recognised, in the words of the AI Traffic page's "Detected by" column. */
const DETECTED: Record<AiDetection, string> = {
  both: "GA4 and RanknestAI",
  google: "GA4's AI Assistant label",
  ranknest: "RanknestAI's list (GA4 did not label it)",
  unknown: "RanknestAI's list (GA4's label could not be read)",
};

/** What the AI list is made of — the AI Traffic page's note above its table, as a sentence. */
function aiProvenance(report: GaOk): string {
  const info = report.aiClassification;
  let text: string;
  if (!info) text = "Sources RanknestAI recognises as AI assistants (a report saved before GA4's own AI Assistant label was read; refresh to add it).";
  else if (!info.googleLabelQueried) text = "GA4's AI Assistant label could not be read for this window, so the sources are RanknestAI's referrer detection alone.";
  else if (!info.googleLabelSeen) text = "GA4 labelled nothing ai-assistant in this window (the label exists from 13 May 2026), so every source is RanknestAI's referrer detection.";
  else text = `GA4 labelled ${int(info.googleSessions)} sessions ai-assistant; each source's row counts all its sessions, so the total runs a little higher.`;
  if (info?.googlePagesQueried === false) text += " The landing pages were matched by RanknestAI's list only.";
  return `${text} Google's AI Overviews and AI Mode are not in it: GA4 counts them as Organic Search.`;
}

const sourceLine = (row: GaBrandedSourceRow, withDetection: boolean): string => {
  const name = brandName(row);
  const source = clean(row.source, 80);
  return `- ${source}${name && name.toLowerCase() !== source.toLowerCase() ? ` (${name})` : ""} · ${int(row.sessions)} sessions · ${int(engaged(row))} engaged · ${int(row.keyEvents)} key events · ${int(row.totalUsers)} users${withDetection && row.detection ? ` · detected by ${DETECTED[row.detection] ?? row.detection}` : ""}`;
};

const pageLine = (page: GaPageRow): string =>
  `- ${clean(page.page || "(not set)", 120)} · ${int(page.total)} sessions · from ${page.sources
    .slice(0, 3)
    .map((s) => `${clean(s.source, 40)} ${int(s.sessions)}`)
    .join(", ")}`;

const channelLine = (row: GaChannelRow, total: number): string =>
  `- ${clean(row.channel, 60)} · ${int(row.sessions)} sessions (${total ? pct(row.sessions / total) : "—"}) · ${int(engaged(row))} engaged · ${int(row.keyEvents)} key events`;

/** The whole-site change against the previous window: the report keeps no per-source history. */
function deltaLine(report: GaOk, prev: string): string {
  const d = report.delta;
  const parts = [
    ["sessions", change(d.sessions)],
    ["users", change(d.totalUsers)],
    ["engagement rate", change(d.engagementRate)],
    ["key events", change(d.keyEvents)],
  ].filter(([, v]) => v);
  return parts.length ? `Against the ${prev}, for the whole site: ${parts.map(([k, v]) => `${k} ${v}`).join(", ")}.` : "";
}

const sourceRows = (report: GaOk, kind: keyof typeof KIND_WORDS): GaBrandedSourceRow[] =>
  (kind === "ai" ? report.ai : kind === "social" ? report.social : report.referrals) ?? [];

const pageRows = (report: GaOk, kind: keyof typeof KIND_WORDS): GaPageRow[] =>
  (kind === "ai" ? report.aiPages : kind === "social" ? report.socialPages : report.referralPages) ?? [];

const sourceExport = (title: string, rows: GaBrandedSourceRow[], withDetection: boolean): ToolExportTable => ({
  title,
  headers: ["Source", "Brand", "Sessions", "Engaged sessions", "Users", "Engagement rate %", "Key events", ...(withDetection ? ["Detected by"] : [])],
  rows: rows.map((r) => [
    r.source,
    brandName(r),
    r.sessions,
    engaged(r),
    r.totalUsers,
    Math.round((r.engagementRate || 0) * 1000) / 10,
    r.keyEvents,
    ...(withDetection ? [r.detection ? (DETECTED[r.detection] ?? r.detection) : null] : []),
  ]),
});

const pagesExport = (title: string, groups: [string, GaPageRow[]][]): ToolExportTable => ({
  title,
  headers: ["Traffic", "Landing page", "Sessions", "Top sources"],
  rows: groups.flatMap(([kind, rows]) =>
    rows.map((p) => [kind, p.page, p.total, p.sources.slice(0, 5).map((s) => `${s.source} (${s.sessions})`).join("; ")]),
  ),
});

const channelsExport = (title: string, rows: GaChannelRow[], total: number): ToolExportTable => ({
  title,
  headers: ["Channel", "Sessions", "Share %", "Engaged sessions", "Users", "Engagement rate %", "Key events"],
  rows: rows.map((r) => [
    r.channel,
    r.sessions,
    total ? Math.round((r.sessions / total) * 1000) / 10 : 0,
    engaged(r),
    r.totalUsers,
    Math.round((r.engagementRate || 0) * 1000) / 10,
    r.keyEvents,
  ]),
});

/** Our own sentences first (numbers and provenance), then what Google sent framed as data. */
const noteOf = (ours: string, source: string, lines: string[]): string => {
  const head = ours ? `${ours}\n` : "";
  return head + asData(source, lines.length ? lines.join("\n") : "(nothing in this window)", NOTE_MAX - head.length);
};

const gaParams: ToolParameterSchema = {
  type: "object",
  properties: {
    view: {
      type: "string",
      enum: GA_VIEWS,
      description: "Which part (default overview): overview, ai (visits from AI assistants), social, referral, channels, pages (landing pages of AI, social and referral visits).",
    },
    range: { type: "string", enum: RANGE_KEYS, description: "Date range (default 28d), compared with the period before it." },
    limit: { type: "number", description: "How many sources or pages to list (default 20, at most 50)." },
    refresh: { type: "boolean", description: "Read Google Analytics again now instead of the copy saved in the last 24 hours. Only when the user asks for fresh numbers." },
  },
};

export const gaTrafficTool = define("ga_traffic", gaParams, async (args, ctx) => {
  if (!ctx.siteUrl) return hint(NO_PROPERTY, "/properties");
  const s = services();
  const siteUrl = ctx.siteUrl;
  const view = pickEnum<GaView>(args.view, GA_VIEWS, "overview");
  const range = pickEnum(args.range, RANGE_KEYS, "28d");
  const limit = num(args.limit, 20, 1, 50);
  const force = bool(args.refresh, false);
  const label = RANGES.find((r) => r.key === range)?.label ?? range;
  const prev = label.toLowerCase().replace("last ", "previous ");
  const host = propertyDisplayName(siteUrl);

  status(ctx, `Reading Google Analytics for ${host}`);
  // The overview is the dashboard's combined payload (Search Console beside GA4); every other view
  // is the GA4 report alone. Its channel buckets are not used: the GA4 channel rows are.
  const overview = view === "overview" ? await s.buildOverview(siteUrl, range, { force }) : null;
  const report = overview ? overview.ga : await s.buildGaReport(siteUrl, range, { force });
  if (!report.ok) return gaFailure(report.reason, report.message, siteUrl);

  const t = report.totals;
  const link = GA_LINK[view];
  const asOf = shortDate(report.generatedAt);
  const where = `${host} · ${label}`;
  const allMetrics: ToolMetric[] = [
    { label: "sessions", value: int(t.sessions), delta: report.delta.sessions },
    { label: "users", value: int(t.totalUsers), delta: report.delta.totalUsers },
    { label: "engagement rate", value: pct(t.engagementRate), delta: report.delta.engagementRate },
    { label: "key events", value: int(t.keyEvents), delta: report.delta.keyEvents },
  ];
  const raw = { view, range, gaProperty: report.gaProperty, generatedAt: report.generatedAt, sessions: t.sessions };

  if (view === "ai" || view === "social" || view === "referral") {
    const rows = sourceRows(report, view);
    const pages = pageRows(report, view);
    const total = sum(rows, (r) => r.sessions);
    const ai = view === "ai";
    // As GET /api/ga/report does when the user opens the page: the property's Brain learns the view.
    try {
      s.recordGaReport(siteUrl, report, view);
    } catch {
      // the Brain is best-effort
    }
    const ours = [
      ai ? aiProvenance(report) : "",
      deltaLine(report, prev),
      "Engaged sessions are sessions × GA4's engagement rate.",
    ]
      .filter(Boolean)
      .join(" ");
    const summary: ToolSummary = {
      headline: `${where}: ${int(total)} sessions from ${KIND_WORDS[view]}${t.sessions ? ` (${pct(total / t.sessions)} of all ${int(t.sessions)})` : ""} · ${plural(rows.length, "source")}`,
      metrics: [
        { label: `${ai ? "AI" : view === "social" ? "social" : "referral"} sessions`, value: int(total) },
        { label: "engaged sessions", value: int(sum(rows, engaged)) },
        { label: "key events", value: int(sum(rows, (r) => r.keyEvents)) },
        { label: "all sessions", value: int(t.sessions), delta: report.delta.sessions },
      ],
      table: {
        columns: ai ? ["Source", "Sessions", "Engaged", "Key events", "Detected by"] : ["Source", "Sessions", "Engaged", "Key events"],
        rows: rows.slice(0, 8).map((r) => {
          const cells: (string | number)[] = [clean(brandName(r) ?? r.source, 60), r.sessions, engaged(r), r.keyEvents];
          return ai ? [...cells, r.detection ? (DETECTED[r.detection] ?? r.detection) : "—"] : cells;
        }),
      },
      note: noteOf(ours, `GOOGLE ANALYTICS 4 for ${host}, ${label.toLowerCase()} as of ${asOf}: sources of visits from ${KIND_WORDS[view]}, then their landing pages`, [
        ...rows.slice(0, limit).map((r) => sourceLine(r, ai)),
        ...(pages.length ? [`Landing pages (${plural(pages.length, "page")}):`, ...pages.slice(0, Math.min(limit, 15)).map(pageLine)] : []),
      ]),
      link,
    };
    return { raw: { ...raw, sources: rows.length, pages: pages.length }, summary, export: sourceExport(`${KIND_WORDS[view]} traffic — ${host} (${label})`, rows, ai) };
  }

  if (view === "pages") {
    const groups: [string, GaPageRow[]][] = [
      ["AI assistants", report.aiPages ?? []],
      ["Social", report.socialPages ?? []],
      ["Referral", report.referralPages ?? []],
    ];
    const each = Math.max(3, Math.ceil(limit / 3));
    const top = groups
      .flatMap(([kind, rows]) => rows.map((p) => ({ kind, p })))
      .sort((a, b) => b.p.total - a.p.total)
      .slice(0, 8);
    const summary: ToolSummary = {
      headline: `${where}: landing pages of ${int(sum(report.aiPages ?? [], (p) => p.total))} AI-assistant, ${int(sum(report.socialPages ?? [], (p) => p.total))} social and ${int(sum(report.referralPages ?? [], (p) => p.total))} referral sessions`,
      metrics: allMetrics,
      table: { columns: ["Page", "From", "Sessions"], rows: top.map(({ kind, p }) => [clean(p.page || "(not set)", 80), kind, p.total]) },
      note: noteOf(
        "GA4 keeps landing pages for these three kinds of traffic; organic and direct landing pages are not in this report.",
        `GOOGLE ANALYTICS 4 for ${host}, ${label.toLowerCase()} as of ${asOf}: landing pages by kind of traffic`,
        groups.flatMap(([kind, rows]) => [`${kind} (${plural(rows.length, "page")}):`, ...(rows.length ? rows.slice(0, each).map(pageLine) : ["- none in this window"])]),
      ),
      link,
    };
    return { raw: { ...raw, pages: groups.map(([kind, rows]) => [kind, rows.length]) }, summary, export: pagesExport(`Landing pages — ${host} (${label})`, groups) };
  }

  // overview and channels: GA4's own channel groups, as Google names them.
  const channels = report.channels ?? [];
  const channelTotal = sum(channels, (r) => r.sessions) || t.sessions;
  const table = {
    columns: ["Channel", "Sessions", "Share", "Key events"],
    rows: channels.slice(0, 8).map((r) => [clean(r.channel, 60), r.sessions, channelTotal ? pct(r.sessions / channelTotal) : "—", r.keyEvents] as (string | number)[]),
  };
  const kinds = (["ai", "social", "referral"] as const).map((kind) => {
    const rows = sourceRows(report, kind);
    const top = rows
      .slice(0, 3)
      .map((r) => `${clean(brandName(r) ?? r.source, 40)} ${int(r.sessions)}`)
      .join(", ");
    return `From ${KIND_WORDS[kind]}: ${int(sum(rows, (r) => r.sessions))} sessions from ${plural(rows.length, "source")}${top ? ` — top: ${top}` : ""}`;
  });
  const search = overview?.search;
  const ours = [
    deltaLine(report, prev),
    search
      ? `Search Console for the same range: ${int(search.clicks)} clicks${change(search.deltaClicks) ? ` (${change(search.deltaClicks)})` : ""}, ${int(search.impressions)} impressions${change(search.deltaImpressions) ? ` (${change(search.deltaImpressions)})` : ""}.`
      : view === "overview"
        ? "Search Console numbers could not be read with it."
        : "",
    "Channels are GA4's own default channel groups. For AI assistants use view ai: it also counts assistants GA4 does not label.",
  ]
    .filter(Boolean)
    .join(" ");
  const summary: ToolSummary = {
    headline:
      view === "overview"
        ? `${where}: ${int(t.sessions)} sessions${change(report.delta.sessions) ? ` (${change(report.delta.sessions)})` : ""} · ${int(t.totalUsers)} users · ${pct(t.engagementRate)} engaged · ${int(t.keyEvents)} key events`
        : `${where}: ${int(t.sessions)} sessions across ${plural(channels.length, "channel")}`,
    metrics: view === "overview" && search
      ? [...allMetrics, { label: "search clicks", value: int(search.clicks), delta: search.deltaClicks }]
      : allMetrics,
    table,
    note: noteOf(ours, `GOOGLE ANALYTICS 4 for ${host}, ${label.toLowerCase()} as of ${asOf}: sessions by channel${view === "overview" ? ", then visits from AI assistants, social networks and referring sites" : ""}`, [
      ...channels.slice(0, limit).map((r) => channelLine(r, channelTotal)),
      ...(view === "overview" ? kinds : []),
    ]),
    link,
  };
  return { raw: { ...raw, channels: channels.length }, summary, export: channelsExport(`Channels — ${host} (${label})`, channels, channelTotal) };
});

/* ───────────────────────────── indexation_diagnose ───────────────────────────── */

const INDEXATION = "/reports/indexation";

const STATUS_WORDS: Record<IndexStatus, string> = {
  indexed: "indexed",
  "crawled-not-indexed": "crawled, not indexed",
  "discovered-not-indexed": "discovered, not indexed",
  excluded: "excluded",
  error: "error",
  unknown: "not inspected",
};

/**
 * The page `raw` names on the chat's property — a full URL of it, or a path ("/blog/x") — or null
 * when it is not one. A domain property covers its subdomains; a URL-prefix property only what
 * starts with its prefix, as Search Console reads them.
 */
export function propertyPage(raw: string, siteUrl: string): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  let url: URL;
  try {
    url = text.startsWith("/")
      ? new URL(text, propertyBaseUrl(siteUrl))
      : new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
  url.hash = "";
  if (siteUrl.startsWith("sc-domain:")) {
    const domain = siteUrl.slice("sc-domain:".length).trim().toLowerCase().replace(/\.$/, "");
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    return domain && (host === domain || host.endsWith(`.${domain}`)) ? url.href : null;
  }
  let prefix: string;
  try {
    prefix = new URL(siteUrl).href;
  } catch {
    return null;
  }
  return url.href.startsWith(prefix) || `${url.href}/` === prefix ? url.href : null;
}

/** The page as the report spells it: exactly, or with / without the trailing slash. */
function findPage(pages: IndexationPage[], target: string): IndexationPage | null {
  const other = target.endsWith("/") ? target.slice(0, -1) : `${target}/`;
  return pages.find((p) => p.url === target) ?? pages.find((p) => p.url === other) ?? null;
}

/** What Google last said about the page, as one line of facts. */
function googleLine(page: IndexationPage): string {
  return [
    `Google: ${STATUS_WORDS[page.status] ?? page.status}`,
    `coverage: ${clean(page.coverageState ?? "not inspected", 80)}`,
    ...(page.verdict ? [`verdict: ${clean(page.verdict, 30)}`] : []),
    ...(page.robotsTxtState ? [`robots.txt: ${clean(page.robotsTxtState, 30)}`] : []),
    ...(page.indexingState ? [`indexing: ${clean(page.indexingState, 40)}`] : []),
    ...(page.pageFetchState ? [`fetch: ${clean(page.pageFetchState, 40)}`] : []),
    ...(page.lastCrawlTime ? [`last crawled ${page.lastCrawlTime.slice(0, 10)}`] : []),
    `in sitemap: ${page.inSitemap ? "yes" : "no"}`,
    `${int(page.impressions)} impressions, ${int(page.clicks)} clicks in the last 28 days`,
  ].join(" · ");
}

function diagnosisResult(page: IndexationPage, name: string, fresh: boolean): ToolResult {
  const ai = page.ai!;
  const path = pathOf(page.url);
  const byModel = ai.model && ai.model !== "heuristic";
  const recs = ai.recommendations ?? [];
  const crawl = page.crawl;
  const ours = [
    fresh ? "Diagnosed now" : `Saved diagnosis from ${shortDate(ai.generatedAt) || "earlier"} (refresh: true diagnoses again)`,
    byModel ? ` with the user's AI model (${clean(ai.model, 60)}).` : " with the built-in checks (no AI model used).",
    ai.note ? ` ${clean(ai.note, 220)}` : "",
    " No URL Inspection quota was used.",
    page.inspectedAt
      ? ` Google's fields are from URL Inspection on ${shortDate(page.inspectedAt)}.`
      : " Google has not inspected this page; indexation_inspect asks Google for its current state (uses the daily quota, asked first).",
  ].join("");
  const facts = [
    googleLine(page),
    ...(page.googleCanonical && page.userCanonical && page.googleCanonical !== page.userCanonical
      ? [`Canonical: Google chose ${clean(page.googleCanonical, 140)}; the page declares ${clean(page.userCanonical, 140)}`]
      : []),
    ...(crawl
      ? [
          `Our crawl: HTTP ${crawl.statusCode || "no answer"} · title “${clean(crawl.title || "(none)", 100)}” · noindex: ${crawl.hasNoindex ? "yes" : "no"} · canonical tag: ${clean(crawl.canonical || "(none)", 120)} · ${int(crawl.wordCount)} words`,
        ]
      : []),
    `Why: ${clean(ai.whyNotIndexed, 600)}`,
    `Fixes (${ai.priority} priority):`,
    ...recs.map((r, i) => `${i + 1}. ${clean(r, 300)}`),
  ];
  return {
    raw: { url: page.url, status: page.status, priority: ai.priority, model: ai.model, fresh },
    summary: {
      headline: `${clean(path, 100)} on ${name}: ${STATUS_WORDS[page.status] ?? page.status}${page.coverageState ? ` (${clean(page.coverageState, 70)})` : ""} — ${plural(recs.length, "fix", "fixes")}, ${ai.priority} priority`,
      metrics: [
        { label: "status", value: STATUS_WORDS[page.status] ?? page.status },
        { label: "priority", value: ai.priority },
        ...(crawl ? [{ label: "HTTP", value: String(crawl.statusCode || "—") }, { label: "words", value: int(crawl.wordCount) }] : []),
      ],
      table: { columns: ["#", "Fix"], rows: recs.slice(0, 8).map((r, i) => [i + 1, clean(r, 160)]) },
      note: `${ours}\n${asData(`INDEXATION DIAGNOSIS for ${clean(page.url, 160)} (Google's report, our crawl of the page, and the diagnosis written from them)`, facts.join("\n"), NOTE_MAX - ours.length - 1)}`,
      link: { href: INDEXATION, label: "Open Indexation" },
    },
    export: {
      title: `Why ${path} isn't indexed — ${name}`,
      headers: ["#", "Fix", "Priority"],
      rows: recs.map((r, i) => [i + 1, r, ai.priority]),
    },
  };
}

const diagnoseParams: ToolParameterSchema = {
  type: "object",
  properties: {
    url: { type: "string", description: "The page: a full URL on the selected property, or its path (/blog/post)." },
    refresh: { type: "boolean", description: "Diagnose again even when a diagnosis is saved (with an AI model set up, the user is asked again)." },
  },
  required: ["url"],
};

export const indexationDiagnoseTool = define("indexation_diagnose", diagnoseParams, async (args, ctx) => {
  if (!ctx.siteUrl) return hint(NO_PROPERTY, "/properties");
  const siteUrl = ctx.siteUrl;
  const name = propertyDisplayName(siteUrl);
  const asked = str(args.url, args.page);
  if (!asked) return hint("Not run: name the page to diagnose — a URL or a path of this property.", INDEXATION);
  if (!isCrawlable(siteUrl)) return hint(`Not run: ${clean(name, 80)} is not a website property, so there is no page to crawl.`, "/properties");
  const target = propertyPage(asked, siteUrl);
  if (!target) {
    return hint(
      `Not run: ${clean(asked, 120)} is not a page of ${name}, the property this chat is about.`,
      INDEXATION,
      "Nothing was crawled or spent. AI chat diagnoses pages of the chat's own property only. If the user means another site, they switch to it in the header's property picker and ask there; do not retry with another address.",
    );
  }
  const refused = offLimits(target, ctx, INDEXATION, "reads");
  if (refused) return refused;

  const s = services();
  let report;
  try {
    report = await s.indexationPages(siteUrl);
  } catch (err) {
    if (notConnected(err)) return hint(GSC_NOT_CONNECTED, "/properties");
    throw err;
  }
  const page = findPage(report.pages, target);
  const path = clean(pathOf(target), 120);
  if (!page) {
    return hint(
      `Not diagnosed: ${path} is not in ${name}'s page list (its sitemaps, the pages Search Console reports and pages inspected before).`,
      INDEXATION,
      "Nothing was crawled or spent: there is nothing from Google to explain it with. Check the address. A new page Google has not found yet is often missing from the sitemap — adding it there and linking to it from indexed pages is the usual first fix.",
    );
  }
  if (page.status === "indexed") {
    return {
      raw: { url: page.url, status: page.status },
      summary: {
        headline: `${path} on ${name} is indexed${page.impressions ? `: ${int(page.impressions)} impressions in the last 28 days` : ""}`,
        note: `Nothing was crawled or spent. ${
          page.impressions
            ? "Search Console reports impressions for it, so Google has it in the index."
            : `URL Inspection${page.inspectedAt ? ` on ${shortDate(page.inspectedAt)}` : ""} reported it indexed${page.coverageState ? ` (${clean(page.coverageState, 80)})` : ""}.`
        } If the user still cannot find it in Google, indexation_inspect asks Google for its current state (uses the daily URL Inspection quota, asked first).`,
        link: { href: INDEXATION, label: "Open Indexation" },
      },
    };
  }

  // A saved diagnosis is read back for free, as the page's "Why?" shows the saved one.
  if (page.ai && !bool(args.refresh, false)) return diagnosisResult(page, name, false);

  // With no AI model the diagnosis is the built-in one: nothing is spent, nothing to ask.
  const ai = await s.aiConfigured().catch(() => false);
  // The card names the model and the call's size, as the Indexation page's own question does.
  const cfg = ai ? await activeConfig().catch(() => null) : null;
  const no = await askToSpend(
    ctx,
    [
      ai && {
        title: `Diagnose why ${path} isn't indexed`,
        detail: `Crawls the page (no URL Inspection quota) and asks your AI model for the reasons and fixes. Saved on the Indexation report. ${aiCallsText(1, { ready: true, label: aiLabel(cfg) || "your AI model", plan: cfg?.kind === "plan" }, DIAGNOSIS_SIZE)}.`,
        spend: "ai",
      },
    ],
    { alternative: "What Google last reported for the page is on the Indexation report (the indexation tool, free)." },
  );
  if (no) return no;

  status(ctx, `Crawling ${path} and diagnosing it`);
  let diagnosed: IndexationPage;
  try {
    ({ page: diagnosed } = await s.recommendUrl(siteUrl, page.url));
  } catch (err) {
    if (notConnected(err)) return hint(GSC_NOT_CONNECTED, "/properties");
    if (String((err as Error)?.message ?? err).includes("unknown_url")) {
      return hint(`Not diagnosed: ${path} is no longer in ${name}'s page list.`, INDEXATION, "Nothing was spent. The page list was rebuilt meanwhile; check the address on the Indexation report.");
    }
    throw err;
  }
  if (ctx.signal?.aborted) return stopped();
  if (!diagnosed?.ai) return hint(`The diagnosis of ${path} came back empty.`, INDEXATION, "Say so in one line; the user can try again from the Indexation report (Why?).");
  // As POST /api/gsc/indexation/recommend does: the property's Brain learns the diagnosis.
  try {
    s.recordRecommendation(siteUrl, diagnosed.url, diagnosed);
  } catch {
    // the Brain is best-effort
  }
  return diagnosisResult(diagnosed, name, true);
});

/* ───────────────────────────── gsc_refresh ───────────────────────────── */

/**
 * A sync this soon after the last brings nothing new (Google publishes daily): not done twice. The
 * five reports' and indexation's `refresh` (./registry) hold the same gap.
 */
export const RESYNC_GAP_MS = 2 * 60_000;

/**
 * How long ago (ms) the property's Search Console data was synced, when that was under
 * RESYNC_GAP_MS; null when a sync may go ahead (no real sync yet, or an older one).
 */
export async function syncedJustNow(siteUrl: string): Promise<number | null> {
  const s = services();
  const before = await s.readGscDataset(siteUrl).catch(() => null);
  const age = before ? s.now() - Date.parse(before.generatedAt) : NaN;
  return before && !before.demo && age >= 0 && age < RESYNC_GAP_MS ? age : null;
}

/** The newest day the dataset holds any search data for. */
const lastDataDay = (d: StoredDataset): string | null =>
  (d.dataset.daily ?? [])
    .filter((p) => p.clicks > 0 || p.impressions > 0)
    .map((p) => p.date)
    .sort()
    .pop() ?? null;

/** The 28-day window's clicks and impressions: Google's own totals when the sync got them. */
const windowTotals = (d: StoredDataset): { clicks: number; impressions: number } =>
  d.dataset.totals?.current ?? { clicks: sum(d.dataset.current ?? [], (r) => r.clicks), impressions: sum(d.dataset.current ?? [], (r) => r.impressions) };

export const gscRefreshTool = define("gsc_refresh", { type: "object", properties: {} }, async (_args, ctx) => {
  if (!ctx.siteUrl) return hint(NO_PROPERTY, "/properties");
  const s = services();
  const siteUrl = ctx.siteUrl;
  const name = propertyDisplayName(siteUrl);
  const href = "/dashboard/performance";
  const before = await s.readGscDataset(siteUrl).catch(() => null);
  const age = before ? s.now() - Date.parse(before.generatedAt) : NaN;
  if (before && !before.demo && age >= 0 && age < RESYNC_GAP_MS) {
    return hint(
      `Search Console for ${name} was synced ${plural(Math.max(1, Math.round(age / 1000)), "second")} ago — data through ${shortDate(datasetThrough(before.generatedAt))}. Not synced again.`,
      href,
      "Nothing changed. Google publishes Search Console data once a day, so another sync this soon brings nothing new; answer from the data as it is.",
    );
  }

  status(ctx, `Syncing Search Console for ${name}`);
  let after: StoredDataset;
  try {
    after = await s.syncProperty(siteUrl);
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    if (notConnected(err)) return hint(GSC_NOT_CONNECTED, "/properties");
    if (/sufficient permission|does not have|\b403\b/i.test(message)) {
      return hint(
        `The connected Google account has no access to ${name} in Search Console, so it could not be synced.`,
        "/properties",
        "Nothing changed: the reports keep their last sync. The user connects, in Properties, a Google account that has this property in Search Console. Relay that; you cannot change access.",
      );
    }
    throw err;
  }

  const throughAfter = datasetThrough(after.generatedAt);
  const throughBefore = before ? datasetThrough(before.generatedAt) : null;
  const was = throughBefore
    ? throughBefore < throughAfter
      ? ` (was ${shortDate(throughBefore)})`
      : " (same window as before; its latest days were read again)"
    : " (first sync)";
  const now = windowTotals(after);
  const then = before && !before.demo ? windowTotals(before) : null;
  const newest = lastDataDay(after);
  const note = [
    `The 28-day window now runs to ${throughAfter}${newest && newest !== throughAfter ? `; the newest day with search data is ${newest}` : ""}.`,
    before
      ? ` Before this sync it ran to ${throughBefore} (synced ${shortDate(before.generatedAt)}${before.demo ? ", sample data" : ""}).`
      : " There was no earlier sync.",
    then ? ` Clicks in the window: ${int(then.clicks)} → ${int(now.clicks)}; impressions: ${int(then.impressions)} → ${int(now.impressions)}.` : ` Clicks in the window: ${int(now.clicks)}; impressions: ${int(now.impressions)}.`,
    " Rebuilt from this sync: Performance and the five Search Console reports (The Strikers, Get More Clicks, Search Trends, Cannibalization, Rank Higher).",
    " Not refreshed by it: the date-range explorer (gsc_analytics), Google Analytics and the Indexation report each keep their own copy for up to a day.",
    " Search Console runs about 3 days behind, so the newest days are still settling.",
  ].join("");
  return {
    raw: { property: siteUrl, revBefore: before?.rev ?? null, revAfter: after.rev, throughBefore, throughAfter },
    summary: {
      headline: `Search Console synced for ${name}: data now through ${shortDate(throughAfter)}${was}`,
      metrics: [
        { label: "data through", value: shortDate(throughAfter) },
        { label: "clicks (28 days)", value: int(now.clicks) },
        { label: "impressions (28 days)", value: int(now.impressions) },
      ],
      note,
      link: { href, label: "Open Performance" },
    },
  };
});

/* ───────────────────────────── gsc_hourly ───────────────────────────── */

const HOURLY_RANGES = { "24h": 24, "48h": 48, "7d": 168, "10d": 240 } as const;
type HourlyRange = keyof typeof HOURLY_RANGES;
const HOURLY_KEYS = Object.keys(HOURLY_RANGES) as HourlyRange[];
const HOURLY_LABEL: Record<HourlyRange, string> = { "24h": "24 hours", "48h": "48 hours", "7d": "7 days", "10d": "10 days" };

/**
 * The zone hours are shown in: this computer's, as the hourly panel on Performance shows them (the
 * app's server runs on the user's own machine). Google's own hours are Pacific.
 */
const localZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

const fmt = (ms: number, zone: string, opts: Intl.DateTimeFormatOptions): string => {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: zone, ...opts }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
  }
};

/** "Mon 12 Oct, 13:00" in `zone`. */
const hourAt = (ms: number, zone: string): string => fmt(ms, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** "Mon 12 Oct" in `zone`. */
const dayOf = (ms: number, zone: string): string => fmt(ms, zone, { weekday: "short", day: "numeric", month: "short" });

const hourLine = (p: HourlyPoint, zone: string): string =>
  `- ${hourAt(p.epochMs, zone)} · ${int(p.clicks)} clicks · ${int(p.impressions)} impr.${p.position != null && p.impressions ? ` · pos ${p.position.toFixed(1)}` : ""}${p.filled ? " · no searches" : ""}${p.partial ? " · partial" : ""}`;

const hourlyParams: ToolParameterSchema = {
  type: "object",
  properties: {
    range: { type: "string", enum: HOURLY_KEYS, description: "How far back (default 24h): 24h, 48h, 7d or 10d (Google keeps 10 days of hourly data)." },
  },
};

export const gscHourlyTool = define("gsc_hourly", hourlyParams, async (args, ctx) => {
  if (!ctx.siteUrl) return hint(NO_PROPERTY, "/properties");
  const s = services();
  const siteUrl = ctx.siteUrl;
  const name = propertyDisplayName(siteUrl);
  const href = "/dashboard/performance";
  const range = pickEnum<HourlyRange>(args.range, HOURLY_KEYS, "24h");
  const hours = HOURLY_RANGES[range];
  const label = HOURLY_LABEL[range];

  let res: HourlyTraffic;
  try {
    res = await s.getHourlyTraffic(siteUrl, { hours });
  } catch (err) {
    // It answers every failure itself; this is the same "failed" for one that slipped through.
    res = { status: "failed", points: [], completeThrough: null, timeZone: "America/Los_Angeles", message: String((err as Error)?.message ?? err) };
  }
  if (res.status === "not_connected") return hint(GSC_NOT_CONNECTED, "/properties");
  if (res.status === "unsupported") {
    return hint("Google doesn't offer hourly data for this property.", href, "Nothing was read. Daily numbers are still there (gsc_analytics, gsc_metrics).");
  }
  if (res.status !== "ok") {
    return hint(
      `Hourly Search Console data could not be read${res.message ? `: ${clean(res.message, 160)}` : "."}`,
      href,
      "Nothing was read. Say so in one line; the hourly panel on Performance can try again.",
    );
  }
  const link = { href, label: "Open Performance" };
  if (!res.points.length) {
    return {
      raw: { range, hours, points: 0 },
      summary: {
        headline: `${name} · last ${label}: no searches yet`,
        note: "Google returned no hourly rows for this window: no search traffic yet, or Google is still processing the latest hours. It is not an error and not a drop.",
        link,
      },
    };
  }

  const zone = localZone();
  const points = res.points;
  const settled = points.filter((p) => !p.partial);
  const open = points.filter((p) => p.partial);
  const clicks = sum(settled, (p) => p.clicks);
  const impressions = sum(settled, (p) => p.impressions);
  const peak = settled.reduce<HourlyPoint | null>((best, p) => (!best || p.clicks > best.clicks || (p.clicks === best.clicks && p.impressions > best.impressions) ? p : best), null);
  const newestFirst = [...points].sort((a, b) => b.epochMs - a.epochMs);

  const ours = [
    `Times in ${zone} (this computer's time zone); Google counts hours in Pacific time.`,
    res.completeThrough != null
      ? ` Final through ${hourAt(res.completeThrough, zone)}: ${open.length ? `the ${plural(open.length, "hour")} after it ${open.length === 1 ? "is" : "are"} still being collected and will rise — partial, not a drop` : "every hour shown is final"}.`
      : " Google has not marked any hour final yet: every hour shown is partial and will rise.",
    open.length ? ` Partial hours so far: ${int(sum(open, (p) => p.clicks))} clicks, ${int(sum(open, (p) => p.impressions))} impressions.` : "",
    peak && peak.clicks + peak.impressions > 0 ? ` Busiest final hour: ${hourAt(peak.epochMs, zone)} (${int(peak.clicks)} clicks, ${int(peak.impressions)} impressions).` : "",
    ` "no searches" marks an hour Google left out because nothing happened in it.`,
  ].join("");

  let lines: string[];
  if (hours > 48) {
    // Ten days of hours is 240 lines: days first, then the last day hour by hour.
    const days = new Map<string, { clicks: number; impressions: number; hours: number; partial: number }>();
    for (const p of [...points].sort((a, b) => a.epochMs - b.epochMs)) {
      const key = dayOf(p.epochMs, zone);
      const day = days.get(key) ?? { clicks: 0, impressions: 0, hours: 0, partial: 0 };
      day.clicks += p.clicks;
      day.impressions += p.impressions;
      day.hours += 1;
      if (p.partial) day.partial += 1;
      days.set(key, day);
    }
    lines = [
      "By day:",
      ...[...days.entries()].map(([day, d]) => `- ${day} (${d.hours}h) · ${int(d.clicks)} clicks · ${int(d.impressions)} impr.${d.partial ? ` · ${d.partial} partial` : ""}`),
      "Last 24 hours, newest first:",
      ...newestFirst.slice(0, 24).map((p) => hourLine(p, zone)),
    ];
  } else {
    lines = ["Hour by hour, newest first:", ...newestFirst.map((p) => hourLine(p, zone))];
  }

  return {
    raw: { range, hours, points: points.length, partial: open.length, completeThrough: res.completeThrough },
    summary: {
      headline: `${name} · last ${label}: ${int(clicks)} clicks · ${int(impressions)} impressions in final hours${open.length ? ` · ${plural(open.length, "hour")} still being collected` : ""}`,
      metrics: [
        { label: "clicks", value: int(clicks) },
        { label: "impressions", value: int(impressions) },
        { label: "CTR", value: impressions ? pct(clicks / impressions) : "—" },
        { label: "partial hours", value: int(open.length) },
      ],
      table: {
        columns: ["Hour", "Clicks", "Impr.", "State"],
        rows: newestFirst.slice(0, 8).map((p) => [hourAt(p.epochMs, zone), p.clicks, p.impressions, p.partial ? "partial" : p.filled ? "no searches" : "final"]),
      },
      note: `${ours}\n${fitLines(lines, NOTE_MAX - ours.length - 1)}`,
      link,
    },
    export: {
      title: `Hourly search traffic — ${name} (last ${label})`,
      headers: ["Hour (Google)", `Local time (${zone})`, "Clicks", "Impressions", "CTR %", "Position", "Partial", "No searches"],
      rows: [...points]
        .sort((a, b) => a.epochMs - b.epochMs)
        .map((p) => [p.key, hourAt(p.epochMs, zone), p.clicks, p.impressions, Math.round(p.ctr * 10000) / 100, p.position == null ? null : Math.round(p.position * 10) / 10, p.partial, p.filled]),
    },
  };
});

export const insightTools: ToolDefinition[] = [gaTrafficTool, indexationDiagnoseTool, gscRefreshTool, gscHourlyTool];
