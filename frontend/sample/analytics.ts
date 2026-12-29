/**
 * The made-up Google Analytics numbers. In the app's 28-day period they're the demo's own:
 * 31,260 sessions = 17,480 organic + 8,110 direct + 5,670 referral, and referral = 1,186 from AI assistants
 * + 1,590 from social networks + 2,894 from nine websites. Everything is added up from source and landing
 * page, so every report agrees. Other periods follow each kind of traffic day by day.
 */
import { dailyTotals, spread } from "./search";
import { PROPERTIES, WINDOW_END_BACK, day, iso, seeded } from "./world";

type Kind = "organic" | "direct" | "ai" | "social" | "site";
interface Source { kind: Kind; channel: string; source: string; medium: string; sessions: number; users: number; engaged: number; events: number; pages: [string, number][] }

const grid = (rows: [string, number[]][], at: number): [string, number][] => rows.map(([page, v]): [string, number] => [page, v[at]]).filter(([, n]) => n > 0);
const AI_GRID: [string, number[]][] = [["/guides/trail-running-shoes", [171, 88, 42, 21, 12, 0]], ["/blog/boots-vs-trail-runners", [126, 47, 31, 18, 9, 0]], ["/blog/waterproof-a-tent", [98, 31, 24, 14, 8, 6]], ["/guides/camping-stoves", [74, 52, 17, 11, 10, 0]], ["/blog/down-vs-synthetic", [61, 24, 16, 9, 7, 0]], ["/gear/ultralight-backpacks", [48, 14, 9, 8, 3, 11]], ["/", [34, 12, 8, 7, 5, 0]]];
const SOCIAL_GRID: [string, number[]][] = [["/guides/trail-running-shoes", [118, 46, 21, 71, 22, 28]], ["/blog/boots-vs-trail-runners", [142, 38, 12, 58, 14, 31]], ["/blog/day-hike-packing", [34, 61, 128, 12, 31, 16]], ["/blog/waterproof-a-tent", [87, 52, 34, 49, 9, 13]], ["/blog/winter-layering", [46, 57, 63, 28, 26, 19]], ["/guides/camping-stoves", [41, 28, 17, 23, 7, 11]], ["/", [0, 29, 11, 0, 49, 8]]];
const SITE_GRID: [string, number[]][] = [["/guides/trail-running-shoes", [312, 84, 267, 0, 0, 0, 41, 0, 0]], ["/gear/ultralight-backpacks", [0, 236, 0, 72, 0, 0, 132, 0, 0]], ["/blog/boots-vs-trail-runners", [148, 0, 96, 121, 44, 0, 0, 0, 0]], ["/blog/day-hike-packing", [0, 0, 0, 68, 0, 149, 0, 138, 52]], ["/", [88, 114, 68, 0, 0, 65, 0, 0, 0]], ["/guides/camping-stoves", [136, 78, 0, 0, 91, 0, 0, 0, 0]], ["/blog/waterproof-a-tent", [0, 0, 0, 95, 163, 0, 0, 0, 36]]];
const ORGANIC: [string, number][] = [["/", 1640], ["/guides/trail-running-shoes", 1480], ["/blog/waterproof-a-tent", 930], ["/blog/boots-vs-trail-runners", 780], ["/gear/ultralight-backpacks", 560], ["/blog/clean-a-sleeping-bag", 510], ["/blog/down-vs-synthetic", 480], ["/blog/tent-pole-repair", 470], ["/blog/wash-a-down-jacket", 430], ["/blog/winter-layering", 410], ["/blog/day-hike-packing", 390], ["/guides/sleeping-pad-r-value", 340], ["/guides/camping-stoves", 330], ["/gear/tents", 260], ["/gear/footwear", 240]];
const DIRECT: [string, number][] = [["/", 4200], ["/gear", 900], ["/outlet", 520], ["/stores", 410], ["/guides/trail-running-shoes", 380], ["/help/warranty", 290], ["/gear/tents", 260]];

const AI: [string, boolean, number, number, number][] = [["chatgpt.com", true, 541, 393, 19], ["perplexity.ai", false, 231, 192, 14], ["gemini.google.com", true, 133, 86, 5], ["copilot.microsoft.com", true, 79, 54, 3], ["claude.ai", true, 47, 40, 3], ["assistant.example", true, 15, 7, 0]];
const SOCIAL: [string, number, number, number][] = [["reddit.com", 402, 323, 11], ["m.facebook.com", 274, 143, 4], ["pinterest.com", 259, 121, 6], ["youtube.com", 213, 164, 9], ["l.instagram.com", 146, 57, 1], ["t.co", 112, 64, 2]];
const SITES: [string, number, number, number][] = [["trailreview.example", 598, 479, 22], ["peakgear.example", 455, 297, 13], ["runlab.example", 377, 315, 17], ["hikeclub.example", 291, 224, 8], ["campforum.example", 243, 212, 6], ["localtrails.example", 188, 107, 3], ["gearlist.example", 159, 64, 2], ["parksguide.example", 121, 77, 2], ["newsletter.example", 71, 62, 4]];
const sumOf = (pages: [string, number][]) => pages.reduce((s, [, n]) => s + n, 0);

/**
 * Visits from Google Maps and the Austin store's business profile (sample/hosts/dataforseo/local-world.ts). They're
 * part of Google's 16,020: the profile's website link is tagged utm_source=gbp, and Maps on a computer sends
 * maps.google.com. Google's own row keeps the rest, so the Organic Search total, users, engaged sessions and key
 * events add up as before.
 */
const STORE: [string, number][] = [["/stores", 330], ["/", 210]];
const MAPS_STORE: [string, number][] = [["/stores", 80], ["/", 40]];

const SOURCES: Source[] = [
  ...([["google", 15360, 12483, 9493, 178], ["bing", 980, 810, 606, 11], ["duckduckgo", 310, 248, 192, 4], ["yahoo", 170, 132, 104, 1]] as const).map(([source, sessions, users, engaged, events]): Source => ({ kind: "organic", channel: "Organic Search", source, medium: "organic", sessions, users, engaged, events, pages: ORGANIC })),
  { kind: "organic", channel: "Organic Search", source: "gbp", medium: "organic", sessions: 540, users: 439, engaged: 334, events: 16, pages: STORE },
  { kind: "organic", channel: "Organic Search", source: "maps.google.com", medium: "referral", sessions: 120, users: 98, engaged: 74, events: 4, pages: MAPS_STORE },
  { kind: "direct", channel: "Direct", source: "(direct)", medium: "(none)", sessions: 8110, users: 6020, engaged: 4396, events: 97, pages: DIRECT },
  // GA4 marks the assistants it knows with their own medium. Perplexity isn't one of them.
  ...AI.map(([source, tagged, users, engaged, events], i): Source => { const pages = grid(AI_GRID, i); return { kind: "ai", channel: "Referral", source, medium: tagged ? "ai-assistant" : "referral", sessions: sumOf(pages), users, engaged, events, pages }; }),
  ...SOCIAL.map(([source, users, engaged, events], i): Source => { const pages = grid(SOCIAL_GRID, i); return { kind: "social", channel: "Referral", source, medium: "referral", sessions: sumOf(pages), users, engaged, events, pages }; }),
  ...SITES.map(([source, users, engaged, events], i): Source => { const pages = grid(SITE_GRID, i); return { kind: "site", channel: "Referral", source, medium: "referral", sessions: sumOf(pages), users, engaged, events, pages }; }),
];
const KINDS: Kind[] = ["organic", "direct", "ai", "social", "site"];
const BASE = Object.fromEntries(KINDS.map((k) => [k, SOURCES.filter((s) => s.kind === k).reduce((n, s) => n + s.sessions, 0)])) as Record<Kind, number>;
/** GA4 only started marking AI assistants on this day. */
const TAGGED_SINCE = "2026-05-13";
/** How much each kind grows in a day. Visits from AI assistants grow fastest. */
const GROWTH: Record<Kind, number> = { organic: 0, direct: 0.0006, ai: 0.0082, social: 0.0009, site: 0.0011 };
const SPAN = 28;

let cached: { today: string; days: Map<string, Record<Kind, number>> } | null = null;
/** Sessions of each kind on each day, for the whole property. The 28-day period adds up to the demo's totals. */
function daily(now: Date): Map<string, Record<Kind, number>> {
  if (cached?.today === iso(now)) return cached.days;
  const { clicks } = dailyTotals(1, now), end = clicks.length - 1 - WINDOW_END_BACK, start = end - SPAN + 1;
  const days = new Map<string, Record<Kind, number>>();
  const dates = clicks.map((_, t) => iso(day(clicks.length - 1 - t, now)));
  dates.forEach((date) => days.set(date, { organic: 0, direct: 0, ai: 0, social: 0, site: 0 }));
  for (const kind of KINDS) {
    const weight = clicks.map((n, t) => {
      const noise = kind === "organic" ? 1 : 0.9 + seeded(`${kind} ${dates[t]}`) * 0.2;
      // Direct visits don't dip as much at weekends as searches do.
      return (kind === "direct" ? Math.sqrt(n) : n) * noise * Math.exp(GROWTH[kind] * (t - end));
    });
    const inPeriod = weight.slice(start, end + 1), scale = BASE[kind] / inPeriod.reduce((a, b) => a + b, 0);
    spread(BASE[kind], inPeriod).forEach((n, i) => { days.get(dates[start + i])![kind] = n; });
    weight.forEach((w, t) => { if (t < start || t > end) days.get(dates[t])![kind] = Math.round(w * scale); });
  }
  cached = { today: iso(now), days };
  return days;
}

/** A row for one source and landing page, before grouping. */
interface Leaf { date: string; channel: string; source: string; medium: string; page: string; sessions: number; users: number; engaged: number; events: number; views: number }

const share = (n: number, by: number) => (by === 1 ? n : Math.round(n * by));
function leaves(scale: number, start: string, end: string, perDay: boolean, now: Date): Leaf[] {
  const days = [...daily(now)].filter(([date]) => date >= start && date <= end);
  const stretches: [string, Record<Kind, number>][] = perDay ? days : [["", days.reduce((sum, [, d]) => { for (const k of KINDS) sum[k] += d[k]; return sum; }, { organic: 0, direct: 0, ai: 0, social: 0, site: 0 } as Record<Kind, number>)]];
  const out: Leaf[] = [];
  for (const [date, sums] of stretches) {
    for (const kind of KINDS) {
      const mine = SOURCES.filter((s) => s.kind === kind), sessions = spread(share(sums[kind], scale), mine.map((s) => s.sessions));
      mine.forEach((s, i) => {
        const n = sessions[i];
        if (!n) return;
        const by = n / s.sessions, medium = s.medium === "ai-assistant" && (date || end) < TAGGED_SINCE ? "referral" : s.medium;
        const split = (value: number) => spread(Math.round(value * by), per);
        const per = spread(n, s.pages.map(([, v]) => v));
        const users = split(s.users), engaged = spread(Math.min(n, Math.round(s.engaged * by)), per, per), events = split(s.events), views = split(s.sessions * (kind === "organic" ? 2.42 : kind === "direct" ? 3.1 : 2.05));
        s.pages.forEach(([page], k) => { if (per[k]) out.push({ date, channel: s.channel, source: s.source, medium, page, sessions: per[k], users: users[k], engaged: engaged[k], events: events[k], views: views[k] }); });
      });
    }
  }
  return out;
}

/* ── runReport ───────────────────────────────────────────────────────────── */

interface StringFilter { matchType?: string; value?: string; caseSensitive?: boolean }
export interface Filter {
  filter?: { fieldName?: string; stringFilter?: StringFilter; inListFilter?: { values?: string[]; caseSensitive?: boolean }; emptyFilter?: object };
  andGroup?: { expressions?: Filter[] }; orGroup?: { expressions?: Filter[] }; notExpression?: Filter;
}
export interface ReportRequest {
  dateRanges?: { startDate?: string; endDate?: string; name?: string }[]; dimensions?: { name?: string }[]; metrics?: { name?: string }[];
  dimensionFilter?: Filter; limit?: number | string; offset?: number | string;
  orderBys?: { desc?: boolean; metric?: { metricName?: string }; dimension?: { dimensionName?: string } }[];
}
export class ReportError extends Error { constructor(readonly status: number, message: string) { super(message); } }

const DIMENSIONS: Record<string, (l: Leaf) => string> = {
  date: (l) => l.date.replace(/-/g, ""), sessionDefaultChannelGroup: (l) => l.channel, sessionPrimaryChannelGroup: (l) => l.channel, sessionSource: (l) => l.source, sessionMedium: (l) => l.medium,
  sessionSourceMedium: (l) => `${l.source} / ${l.medium}`, landingPage: (l) => l.page, landingPagePlusQueryString: (l) => l.page,
};
const METRICS: Record<string, (l: Leaf) => number> = {
  sessions: (l) => l.sessions, totalUsers: (l) => l.users, activeUsers: (l) => l.users, engagedSessions: (l) => l.engaged, keyEvents: (l) => l.events, conversions: (l) => l.events, screenPageViews: (l) => l.views,
};

function matches(f: Filter | undefined, l: Leaf): boolean {
  if (!f) return true;
  if (f.andGroup) return (f.andGroup.expressions ?? []).every((x) => matches(x, l));
  if (f.orGroup) return (f.orGroup.expressions ?? []).some((x) => matches(x, l));
  if (f.notExpression) return !matches(f.notExpression, l);
  const one = f.filter;
  if (!one) return true;
  const read = DIMENSIONS[one.fieldName ?? ""];
  if (!read) throw new ReportError(400, `Field ${one.fieldName} is not a valid dimension.`);
  const value = read(l);
  if (one.emptyFilter) return value === "";
  if (one.inListFilter) {
    const fold = (v: string) => (one.inListFilter?.caseSensitive ? v : v.toLowerCase());
    return (one.inListFilter.values ?? []).some((v) => fold(v) === fold(value));
  }
  const s = one.stringFilter ?? {}, fold = (v: string) => (s.caseSensitive ? v : v.toLowerCase()), want = fold(s.value ?? ""), has = fold(value);
  switch (s.matchType ?? "EXACT") {
    case "EXACT": return has === want;
    case "CONTAINS": return has.includes(want);
    case "BEGINS_WITH": return has.startsWith(want);
    case "ENDS_WITH": return has.endsWith(want);
    case "FULL_REGEXP": case "PARTIAL_REGEXP": {
      const flags = s.caseSensitive ? "" : "i";
      try { return new RegExp(s.matchType === "FULL_REGEXP" ? `^(?:${s.value})$` : (s.value ?? ""), flags).test(value); } catch { throw new ReportError(400, "Invalid regular expression in a string filter."); }
    }
    default: throw new ReportError(400, `Invalid value at 'dimension_filter.filter.string_filter.match_type': "${s.matchType}"`);
  }
}

function dateOf(text: string | undefined, now: Date): string {
  const t = text ?? "", back = /^(\d+)daysAgo$/.exec(t);
  if (back) return iso(day(Number(back[1]), now));
  if (t === "today" || t === "yesterday") return iso(day(t === "today" ? 0 : 1, now));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new ReportError(400, `Invalid date: "${t}". Use YYYY-MM-DD, NdaysAgo, yesterday or today.`);
  return t;
}

/** The GA4 properties in the sample account, one for each site. */
export const GA_PROPERTIES = PROPERTIES.map((p, i) => ({ id: `properties/10000000${i + 1}`, name: `${p.label} (GA4)`, host: p.host, share: p.share }));

export function runReport(id: string, req: ReportRequest, now = new Date()) {
  const property = GA_PROPERTIES.find((p) => p.id === id);
  if (!property) throw new ReportError(403, "User does not have sufficient permissions for this property.");
  const dims = (req.dimensions ?? []).map((d) => d.name ?? ""), metrics = (req.metrics ?? []).map((m) => m.name ?? "");
  for (const d of dims) if (!DIMENSIONS[d] && d !== "dateRange") throw new ReportError(400, `Field ${d} is not a valid dimension.`);
  for (const m of metrics) if (!METRICS[m] && m !== "engagementRate" && m !== "bounceRate") throw new ReportError(400, `Field ${m} is not a valid metric.`);
  if (!metrics.length) throw new ReportError(400, "At least one metric is needed.");
  const ranges = req.dateRanges?.length ? req.dateRanges : [{ startDate: "28daysAgo", endDate: "yesterday" }];
  const several = ranges.length > 1, shown = several && !dims.includes("dateRange") ? [...dims, "dateRange"] : dims;

  const groups = new Map<string, { keys: string[]; leaves: Leaf[] }>();
  ranges.forEach((r, i) => {
    const start = dateOf(r.startDate, now), end = dateOf(r.endDate, now);
    for (const l of leaves(property.share, start, end, dims.includes("date"), now)) {
      if (!matches(req.dimensionFilter, l)) continue;
      const keys = shown.map((d) => (d === "dateRange" ? (r.name ?? `date_range_${i}`) : DIMENSIONS[d](l))), key = keys.join("\u0000");
      const g = groups.get(key);
      if (g) g.leaves.push(l); else groups.set(key, { keys, leaves: [l] });
    }
  });
  const sum = (list: Leaf[], read: (l: Leaf) => number) => list.reduce((s, l) => s + read(l), 0);
  const value = (list: Leaf[], metric: string): number => {
    const sessions = sum(list, METRICS.sessions);
    if (metric === "engagementRate") return sessions ? sum(list, METRICS.engagedSessions) / sessions : 0;
    if (metric === "bounceRate") return sessions ? 1 - sum(list, METRICS.engagedSessions) / sessions : 0;
    const n = sum(list, METRICS[metric]);
    // Someone who came from two places is one user in the total, so it's a little less than the parts.
    return (metric === "totalUsers" || metric === "activeUsers") && !shown.length ? Math.round(n * 0.977) : n;
  };
  const rows = [...groups.values()].map((g) => ({ keys: g.keys, values: metrics.map((m) => value(g.leaves, m)) }));
  const order = req.orderBys?.length ? req.orderBys : [{ desc: true, metric: { metricName: metrics[0] } }];
  rows.sort((a, b) => {
    for (const o of order) {
      const m = metrics.indexOf(o.metric?.metricName ?? ""), d = shown.indexOf(o.dimension?.dimensionName ?? "");
      const diff = m >= 0 ? a.values[m] - b.values[m] : d >= 0 ? (a.keys[d] < b.keys[d] ? -1 : a.keys[d] > b.keys[d] ? 1 : 0) : 0;
      if (diff) return o.desc ? -diff : diff;
    }
    return a.keys.join() < b.keys.join() ? -1 : 1;
  });
  const skip = Number(req.offset ?? 0) || 0, limit = Number(req.limit ?? 10_000) || 10_000;
  const text = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(6))));
  const list = rows.slice(skip, skip + limit).map((r) => ({ dimensionValues: r.keys.map((v) => ({ value: v })), metricValues: r.values.map((v) => ({ value: text(v) })) }));
  return {
    dimensionHeaders: shown.map((name) => ({ name })),
    metricHeaders: metrics.map((name) => ({ name, type: name.endsWith("Rate") ? "TYPE_FLOAT" : "TYPE_INTEGER" })),
    ...(list.length ? { rows: list } : {}), rowCount: rows.length, metadata: { currencyCode: "USD", timeZone: "America/Los_Angeles" }, kind: "analyticsData#runReport",
  };
}
