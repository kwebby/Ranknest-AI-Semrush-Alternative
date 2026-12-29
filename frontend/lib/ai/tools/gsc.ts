/**
 * Search Console tools: the analytics explorer (gsc_analytics), URL Inspection
 * (indexation_inspect, which spends the property's daily quota) and the dashboard's insight
 * cards (insights_read, through the insights engine's read-only getInsightsStatus). All three
 * read the chat's own property (ctx.siteUrl) and nothing else. gsc_analytics breaks the
 * range down by query, country, device, search appearance or day, and narrows it to pages or
 * queries containing a text (the explorer's own requests, filtered).
 *
 * Queries and URLs come from Google — people's searches, the site's addresses — and go to the
 * model framed as data.
 *
 * Server-only.
 */

import { propertyDisplayName } from "@/lib/gsc/core";
import type { InsightCard, InsightKind } from "@/lib/gsc/insights/types";
import { RANGES } from "@/lib/gsc/ranges";
import type { AnalyticsKeyword, AnalyticsReport, DailyPoint, DimensionRow, RangeKey } from "@/lib/gsc/types";
import { askToSpend, asData, clean, define, hint, int, list, NOTE_MAX, num, pct, pickEnum, scopeOf, status, stopped, str } from "./kit";
import { compactRows, ROWS_DEFAULT, ROWS_MAX, sectionNote, withNote, type RowCol } from "./rows";
import { services } from "./services";
import type { ToolParameterSchema, ToolResult } from "./types";

export const NO_PROPERTY = "No Search Console property selected — connect one in Properties.";
export const GSC_NOT_CONNECTED = "Google Search Console isn't connected for this property. Authorize it in Properties.";

/** URL Inspection's daily allowance per property (lib/gsc/indexation INSPECT_DAILY_LIMIT). */
const INSPECT_DAILY_LIMIT = 2000;
/** At most this many in one chat call: a call holds the turn while Google answers each. */
const INSPECT_MAX = 20;

const notConnected = (err: unknown): ToolResult | null =>
  String((err as Error)?.message ?? "").includes("not_connected") ? hint(GSC_NOT_CONNECTED, "/properties") : null;

const round1 = (n: number) => Math.round(n * 10) / 10;

/** "https://kelmio.example/blog/x" → "/blog/x"; anything unparsable as given. */
const pathOf = (url: string): string => {
  try {
    const p = new URL(url).pathname;
    return p === "/" ? "/" : p.replace(/\/$/, "");
  } catch {
    return url;
  }
};

/* ───────────────────────────── gsc_analytics ───────────────────────────── */

const RANGE_KEYS = RANGES.map((r) => r.key) as RangeKey[];
const VIEWS = ["all", "topTraffic", "topRanking", "emerging", "zeroClick"] as const;
type View = (typeof VIEWS)[number];
const DIMENSIONS = ["queries", "countries", "devices", "search_appearance", "daily"] as const;
type Dimension = (typeof DIMENSIONS)[number];

const VIEW_WORDS: Record<View, string> = {
  all: "all queries by clicks",
  topTraffic: "queries with the most clicks",
  topRanking: "queries ranking 1-10, best first",
  emerging: "queries with many impressions but under 10 clicks",
  zeroClick: "queries with impressions and no clicks",
};

/** The singular and API spellings models reach for, read as the dimension they mean. */
const DIMENSION_ALIASES: Record<string, Dimension> = {
  query: "queries",
  keywords: "queries",
  country: "countries",
  device: "devices",
  searchappearance: "search_appearance",
  appearance: "search_appearance",
  date: "daily",
  day: "daily",
  days: "daily",
};

const dimensionOf = (value: unknown): Dimension => {
  const v = typeof value === "string" ? value.trim().toLowerCase().replace(/[\s-]/g, "_") : "";
  return (DIMENSIONS as readonly string[]).includes(v) ? (v as Dimension) : (DIMENSION_ALIASES[v.replace(/_/g, "")] ?? "queries");
};

/** A filter text as Search Console matches it: one line, bounded; it goes to Google, not the model. */
const filterText = (value: unknown): string =>
  str(value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, 200);

/** "+12%" / "−3%" for a delta already in percent. */
const signedDelta = (v: number): string => (Number.isFinite(v) ? `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(round1(v))}%` : "—");

const analyticsParams: ToolParameterSchema = {
  type: "object",
  properties: {
    range: { type: "string", enum: RANGE_KEYS, description: "Date range (default 28d), compared with the range before it." },
    dimension: { type: "string", enum: DIMENSIONS, description: "What to break the range down by (default queries)." },
    view: { type: "string", enum: VIEWS, description: "Which keyword list, for dimension queries (default topTraffic)." },
    page_contains: { type: "string", description: "Only the pages whose URL contains this text (e.g. /blog/seo-audit): totals, deltas and every breakdown then describe those pages." },
    query_contains: { type: "string", description: "Only the queries containing this text." },
    limit: { type: "number", description: `How many rows to list (default ${ROWS_DEFAULT}, at most ${ROWS_MAX}).` },
  },
};

/** A breakdown row (country, device, search appearance) as the note lists it. */
const dimensionCols = (h: string, total: number): RowCol<DimensionRow>[] => [
  { h, v: (r) => (h === "country" ? r.key.toUpperCase() : r.key), max: 40 },
  { h: "clicks", v: (r) => int(r.clicks) },
  { h: "share", v: (r) => (total ? pct(r.clicks / total) : "—") },
  { h: "impr.", v: (r) => int(r.impressions) },
  { h: "CTR", v: (r) => pct(r.ctr) },
  { h: "pos", v: (r) => r.position.toFixed(1) },
];

/** Daily points summed per week (Monday start) once a range is too long to list day by day. */
function weekly(points: DailyPoint[]): DailyPoint[] {
  const weeks = new Map<string, DailyPoint>();
  for (const p of points) {
    const d = new Date(`${p.date}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) continue;
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    const key = d.toISOString().slice(0, 10);
    const w = weeks.get(key) ?? { date: key, clicks: 0, impressions: 0 };
    w.clicks += p.clicks;
    w.impressions += p.impressions;
    weeks.set(key, w);
  }
  return [...weeks.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export const gscAnalyticsTool = define("gsc_analytics", analyticsParams, async (args, ctx) => {
  if (!ctx.siteUrl) return hint(NO_PROPERTY, "/properties");
  const s = services();
  const range = pickEnum(args.range, RANGE_KEYS, "28d");
  const view = pickEnum<View>(args.view, VIEWS, "topTraffic");
  const dimension = dimensionOf(args.dimension);
  const limit = num(args.limit, ROWS_DEFAULT, 1, ROWS_MAX);
  const filter = { pageContains: filterText(args.page_contains ?? args.page), queryContains: filterText(args.query_contains ?? args.query) };
  const filtered = !!(filter.pageContains || filter.queryContains);
  let data: AnalyticsReport;
  try {
    // A slice is the explorer's own requests with a "contains" filter on each (lib/gsc/service
    // getAnalyticsFiltered); the whole property is the cached explorer report the page reads.
    data = filtered
      ? await s.getAnalyticsFiltered(ctx.siteUrl, range, {
          ...(filter.pageContains ? { pageContains: filter.pageContains } : {}),
          ...(filter.queryContains ? { queryContains: filter.queryContains } : {}),
        })
      : await s.getAnalytics(ctx.siteUrl, range);
  } catch (err) {
    const nc = notConnected(err);
    if (nc) return nc;
    throw err;
  }
  const t = data.totals;
  const label = RANGES.find((r) => r.key === range)?.label ?? range;
  const previous = label.toLowerCase().replace("last ", "previous ");
  const sliceWords = [
    filter.pageContains ? `pages containing “${clean(filter.pageContains, 80)}”` : "",
    filter.queryContains ? `queries containing “${clean(filter.queryContains, 80)}”` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const window = `${data.window.startDate} to ${data.window.endDate}`;
  const totalsLine = `Totals${sliceWords ? ` for ${sliceWords}` : ""}: ${int(t.clicks)} clicks (${signedDelta(data.delta.clicks)}) · ${int(t.impressions)} impressions (${signedDelta(data.delta.impressions)}) · CTR ${pct(t.ctr)} (${signedDelta(data.delta.ctr)}) · avg position ${t.position.toFixed(1)} (${signedDelta(data.delta.position)}; + means it improved) — against the ${previous}`;
  const shareLine = (name: string, rows: DimensionRow[], n: number, upper = false) =>
    rows.length && t.clicks ? `${name}: ${rows.slice(0, n).map((r) => `${upper ? r.key.toUpperCase() : r.key} ${pct(r.clicks / t.clicks)}`).join(", ")}` : "";

  const base = {
    headline: `${data.property.displayName} · ${label}${sliceWords ? ` · ${sliceWords}` : ""}: ${int(t.clicks)} clicks · ${int(t.impressions)} impressions · CTR ${pct(t.ctr)} · avg pos ${t.position.toFixed(1)}`,
    metrics: [
      { label: "clicks", value: int(t.clicks), delta: round1(data.delta.clicks) },
      { label: "impressions", value: int(t.impressions), delta: round1(data.delta.impressions) },
      { label: "CTR", value: pct(t.ctr), delta: round1(data.delta.ctr) },
      { label: "avg position", value: t.position.toFixed(1), delta: round1(data.delta.position) },
    ],
    link: { href: "/reports", label: "Open Search Performance" },
  };
  const raw = { range, view, dimension, filter: filtered ? filter : null };

  if (dimension === "queries") {
    const rows: AnalyticsKeyword[] = data.keywords[view] ?? [];
    return {
      raw: { ...raw, rows: rows.length },
      summary: withNote(
        { ...base, table: { columns: ["Query", "Clicks", "Impr.", "Pos"], rows: rows.slice(0, 8).map((k) => [clean(k.query, 80), k.clicks, k.impressions, k.position.toFixed(1)]) } },
        (max) =>
          sectionNote(
            `SEARCH CONSOLE ${window}, ${VIEW_WORDS[view]}${sliceWords ? ` on ${sliceWords}` : ""} (${int(rows.length)} in the list; deltas are % against the ${previous})`,
            [
              { lines: [totalsLine, shareLine("Clicks by device", data.devices, 3), shareLine("Top countries by clicks", data.countries, 5, true)].filter(Boolean) },
              {
                lines: compactRows(rows.slice(0, limit), [
                  { h: "query", v: (k) => k.query, max: 70 },
                  { h: "clicks", v: (k) => int(k.clicks) },
                  { h: "impr.", v: (k) => int(k.impressions) },
                  { h: "CTR", v: (k) => pct(k.ctr) },
                  { h: "pos", v: (k) => k.position.toFixed(1) },
                  { h: "top page", v: (k) => pathOf(k.page), max: 70 },
                ]),
                empty: "(no queries in this view)",
              },
            ],
            max,
          ),
      ),
      export: {
        title: `${data.property.displayName} ${VIEW_WORDS[view]}${sliceWords ? ` (${sliceWords})` : ""} (${label})`,
        headers: ["Query", "Clicks", "Impressions", "CTR", "Position", "Top page"],
        rows: rows.map((k) => [k.query, k.clicks, k.impressions, Math.round(k.ctr * 10000) / 100, round1(k.position), k.page]),
      },
    };
  }

  if (dimension === "daily") {
    const days = data.daily;
    const prev = data.previousDaily;
    // The previous window lines up day for day: the nth day of each.
    const listed = days.length > 92 ? weekly(days) : days;
    const unit = days.length > 92 ? "week (Monday start; sums)" : "day";
    const best = [...days].sort((a, b) => b.clicks - a.clicks)[0];
    const worst = [...days].sort((a, b) => a.clicks - b.clicks)[0];
    const sum = (pts: DailyPoint[]) => pts.reduce((n, p) => n + p.clicks, 0);
    const last7 = sum(days.slice(-7));
    const prev7 = sum(days.slice(-14, -7));
    return {
      raw: { ...raw, rows: days.length },
      summary: withNote(
        {
          ...base,
          table: { columns: ["Date", "Clicks", "Impr."], rows: days.slice(-8).map((p) => [p.date, p.clicks, p.impressions]) },
        },
        (max) =>
          sectionNote(
            `SEARCH CONSOLE ${window}${sliceWords ? `, ${sliceWords}` : ""}, clicks and impressions per ${unit}`,
            [
              {
                lines: [
                  totalsLine,
                  ...(days.length
                    ? [
                        `Best day ${best.date} ${int(best.clicks)} clicks · worst ${worst.date} ${int(worst.clicks)} · average ${int(sum(days) / days.length)}/day${days.length >= 14 ? ` · last 7 days ${int(last7)} vs the 7 before ${int(prev7)}` : ""} · previous window ${int(sum(prev))} clicks in all`,
                      ]
                    : []),
                ],
              },
              {
                lines: compactRows(
                  [...listed].reverse(),
                  unit === "day"
                    ? [
                        { h: "date", v: (p: DailyPoint) => p.date },
                        { h: "clicks", v: (p: DailyPoint) => int(p.clicks) },
                        { h: "impr.", v: (p: DailyPoint) => int(p.impressions) },
                        { h: "same day, previous window", v: (p: DailyPoint) => { const i = days.indexOf(p); const q = i >= 0 ? prev[i - (days.length - prev.length)] : undefined; return q ? `${int(q.clicks)} / ${int(q.impressions)}` : "—"; }, max: 30 },
                      ]
                    : [
                        { h: "week of", v: (p: DailyPoint) => p.date },
                        { h: "clicks", v: (p: DailyPoint) => int(p.clicks) },
                        { h: "impr.", v: (p: DailyPoint) => int(p.impressions) },
                      ],
                ),
                empty: "(no daily data)",
              },
            ],
            max,
          ),
      ),
      export: {
        title: `${data.property.displayName} daily clicks${sliceWords ? ` (${sliceWords})` : ""} (${label})`,
        headers: ["Date", "Clicks", "Impressions", "Previous-window clicks", "Previous-window impressions"],
        rows: days.map((p, i) => {
          const q = prev[i - (days.length - prev.length)];
          return [p.date, p.clicks, p.impressions, q?.clicks ?? null, q?.impressions ?? null];
        }),
      },
    };
  }

  // countries, devices, search appearance: one breakdown the explorer already holds.
  const BREAKDOWN = {
    countries: { rows: data.countries, h: "country", words: "clicks by country (ISO 3-letter codes)", title: "Country" },
    devices: { rows: data.devices, h: "device", words: "clicks by device", title: "Device" },
    search_appearance: { rows: data.appearance, h: "appearance", words: "clicks by search appearance (rich results, video, AMP …)", title: "Search appearance" },
  }[dimension];
  const rows = BREAKDOWN.rows;
  return {
    raw: { ...raw, rows: rows.length },
    summary: withNote(
      {
        ...base,
        table: { columns: [BREAKDOWN.title, "Clicks", "Impr.", "Pos"], rows: rows.slice(0, 8).map((r) => [clean(dimension === "countries" ? r.key.toUpperCase() : r.key, 40), r.clicks, r.impressions, r.position.toFixed(1)]) },
      },
      (max) =>
        sectionNote(
          `SEARCH CONSOLE ${window}${sliceWords ? `, ${sliceWords}` : ""}, ${BREAKDOWN.words}`,
          [
            { lines: [totalsLine] },
            {
              lines: compactRows(rows.slice(0, limit), dimensionCols(BREAKDOWN.h, t.clicks)),
              empty: dimension === "search_appearance" ? "(no search appearance recorded for this property and range)" : "(no rows)",
            },
          ],
          max,
        ),
    ),
    export: {
      title: `${data.property.displayName} ${BREAKDOWN.words}${sliceWords ? ` (${sliceWords})` : ""} (${label})`,
      headers: [BREAKDOWN.title, "Clicks", "Impressions", "CTR", "Position"],
      rows: rows.map((r) => [r.key, r.clicks, r.impressions, Math.round(r.ctr * 10000) / 100, round1(r.position)]),
    },
  };
});

/* ───────────────────────────── indexation_inspect ───────────────────────────── */

const inspectParams: ToolParameterSchema = {
  type: "object",
  properties: {
    urls: { type: "array", items: { type: "string" }, description: "Pages of this property to inspect (up to 20). Omit to let it pick the likeliest problems." },
    max: { type: "number", description: "How many to inspect when picking (default 10, at most 20)." },
  },
};

export const indexationInspectTool = define("indexation_inspect", inspectParams, async (args, ctx) => {
  if (!ctx.siteUrl) return hint(NO_PROPERTY, "/properties");
  const s = services();
  const siteUrl = ctx.siteUrl;
  const urls = list(args.urls ?? args.url, INSPECT_MAX).filter((u) => /^https?:\/\//i.test(u));
  const wanted = urls.length ? Math.min(urls.length, num(args.max, INSPECT_MAX, 1, INSPECT_MAX)) : num(args.max, 10, 1, INSPECT_MAX);
  const used = await s.getInspectQuotaUsed(siteUrl).catch(() => 0);
  const left = Math.max(0, INSPECT_DAILY_LIMIT - used);
  if (!left) {
    return hint("Today's URL Inspection quota for this property is used up (2,000 a day). It resets tomorrow.", "/reports/indexation");
  }
  const count = Math.min(wanted, left);
  const refused = await askToSpend(ctx, [
    {
      title: `Inspect ${count} URL${count === 1 ? "" : "s"} with Google's URL Inspection`,
      detail: `Uses ${count} of this property's 2,000 daily inspections (${int(left)} left today).`,
      spend: "quota",
    },
  ]);
  if (refused) return refused;

  status(ctx, `Inspecting ${count} URL${count === 1 ? "" : "s"} with Google`);
  // Real time, not s.now(): inspectUrls stamps each page with the wall clock.
  const startedAt = new Date(Date.now() - 1000).toISOString();
  let result;
  try {
    result = await s.inspectUrls(siteUrl, { ...(urls.length ? { urls: urls.slice(0, count) } : {}), max: count, ...(ctx.signal ? { signal: ctx.signal } : {}) });
  } catch (err) {
    const nc = notConnected(err);
    if (nc) return nc;
    throw err;
  }
  if (ctx.signal?.aborted) return stopped();
  const asked = new Set(urls);
  const inspected = result.report.pages.filter((p) => (urls.length ? asked.has(p.url) : true) && p.inspectedAt && p.inspectedAt >= startedAt);
  const unknown = urls.filter((u) => !result.report.pages.some((p) => p.url === u));
  const notIndexed = inspected.filter((p) => p.status !== "indexed");
  return {
    raw: { inspected: result.inspected, quotaExhausted: result.quotaExhausted },
    summary: {
      headline: `Inspected ${result.inspected} URL${result.inspected === 1 ? "" : "s"} with Google: ${notIndexed.length} not indexed · quota ${int(result.report.quota.usedToday)}/${int(result.report.quota.limit)} used today`,
      table: {
        columns: ["Page", "Status", "Coverage"],
        rows: inspected.slice(0, 8).map((p) => [clean(pathOf(p.url), 80), p.status, clean(p.coverageState ?? "—", 60)]),
      },
      note: asData(
        `URL INSPECTION for ${propertyDisplayName(siteUrl)}`,
        [
          ...inspected.map(
            (p) =>
              `- ${clean(p.url, 140)} · ${p.status} · ${clean(p.coverageState ?? "no coverage state", 80)}${p.lastCrawlTime ? ` · last crawled ${p.lastCrawlTime.slice(0, 10)}` : ""}${p.googleCanonical && p.userCanonical && p.googleCanonical !== p.userCanonical ? ` · Google chose another canonical: ${clean(p.googleCanonical, 100)}` : ""}`,
          ),
          ...(unknown.length ? [`Not inspected — not in this property's page list (sitemap or Search Console pages): ${unknown.map((u) => clean(u, 100)).join(", ")}`] : []),
          ...(result.errors.length ? [`Errors from Google: ${result.errors.map((e) => clean(e, 160)).join("; ")}`] : []),
          ...(result.quotaExhausted ? ["Today's quota is now used up."] : []),
        ].join("\n"),
      ),
      link: { href: "/reports/indexation", label: "Open Indexation" },
    },
  };
});

/* ───────────────────────────── insights_read ───────────────────────────── */

const KIND_WORDS: Record<InsightKind, string> = {
  declining: "Lost the most clicks",
  increasing: "Gained the most clicks",
  new_keyword: "New keyword",
  new_page: "New page in Search",
  // The card counts new or updated pages (a <lastmod> is no birth date), so not "New page":
  // "Not indexed" is what Google says, and what the card is about.
  not_indexed: "Not indexed",
  research: "Suggested next look",
};

const cardLine = (c: InsightCard): string =>
  `- ${KIND_WORDS[c.kind] ?? c.kind}: "${clean(c.subject, 140)}"${c.change?.text ? ` — ${clean(c.change.text, 80)}` : ""}${c.cause ? ` (cause: ${c.cause})` : ""}${c.more ? ` · ${int(c.more)} more like it` : ""}${c.coverageState ? ` · Google: ${clean(c.coverageState, 60)}` : ""}${c.line ? ` — ${clean(c.line, 200)}` : ""}${c.href ? ` [${c.href}]` : ""}`;

export const insightsReadTool = define("insights_read", { type: "object", properties: {} }, async (_args, ctx) => {
  if (!ctx.siteUrl) return hint(NO_PROPERTY, "/properties");
  // Read-only: the stored cards, never a recompute (that calls Google and the user's AI). The
  // chat's Brain rides along, so a property outside it is refused rather than read.
  const res = await services().readInsights(ctx.siteUrl, scopeOf(ctx));
  if (res.status === "not_connected") return hint(GSC_NOT_CONNECTED, "/properties");
  if (res.status === "no_property") return hint(res.message || NO_PROPERTY, "/properties");
  if (res.status === "demo") return hint("This property shows demo data, so there are no insight cards.", "/properties");
  if (!res.cards.length) {
    return hint(
      res.status === "error" ? `The dashboard insights could not be read${res.message ? `: ${clean(res.message, 160)}` : "."}` : "No dashboard insight cards for this property yet — they are worked out when the dashboard opens.",
      "/dashboard",
    );
  }
  const name = propertyDisplayName(ctx.siteUrl);
  // A stale read says why (a recompute cut off, say): the cards may then lack parts.
  const why = res.status === "stale" && res.message ? `${clean(res.message, 200)}\n` : "";
  return {
    raw: { property: ctx.siteUrl, dataThrough: res.dataThrough, cards: res.cards.length },
    summary: {
      headline: `${res.cards.length} insight card${res.cards.length === 1 ? "" : "s"} for ${name}${res.dataThrough ? ` · Search Console data through ${res.dataThrough}` : ""}${res.status === "stale" ? " (being refreshed)" : ""}`,
      table: {
        columns: ["Insight", "About", "Change"],
        rows: res.cards.slice(0, 8).map((c) => [KIND_WORDS[c.kind] ?? c.kind, clean(c.subject, 80), clean(c.change?.text ?? "", 40)]),
      },
      note:
        why +
        asData(
          `DASHBOARD INSIGHTS for ${name} (last 28 days against the 28 before; subjects are search queries and page addresses)`,
          res.cards.map(cardLine).join("\n"),
          NOTE_MAX - why.length,
        ),
      link: { href: "/dashboard", label: "Open the dashboard" },
    },
  };
});

export const gscTools = [gscAnalyticsTool, indexationInspectTool, insightsReadTool];
