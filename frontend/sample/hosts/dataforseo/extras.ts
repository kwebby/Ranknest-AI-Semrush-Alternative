/** The rest of DataForSEO: the account, Google Trends, content analysis and Lighthouse. */
import { COMPETITORS, OTHER_SITES, sampleNow, seeded } from "../../world";
import { missing, ok, stamp, str, strings, type Payload, type Task } from "./envelope";
import { drifting, grownSince, today, wave } from "./drift";
import { normal, relatedTo } from "./keywords";
import { locationCode } from "./places";
import { OWN_NAME, nameOf, siteSize } from "./sites";

type Item = Record<string, unknown>;

/** A made-up balance that never changes, because nothing here costs money. */
export const BALANCE = 48.72;

export const account = (): Task => ok([{
  login: "sample@example.com", timezone: "UTC",
  rates: { limits: { day: { total: 0 }, minute: { total: 2000 } }, statistics: { day: { value: 0 }, minute: { value: 0 } } },
  money: { total: 100, balance: BALANCE, limits: { day: { total: 0 } }, statistics: { day: { value: 0 }, minute: { value: 0 } } },
  price: null, backlinks_subscription_expiry_date: null, llm_mentions_subscription_expiry_date: null,
}], 0);

const HOUR = 3_600_000, DAY = 24 * HOUR;

/** Google Trends. Each time range has the same step Google uses. */
export function trends(data: Payload): Task {
  const keywords = strings(data.keywords).map(normal);
  if (!keywords.length || keywords.length > 5) return missing("keywords");
  const ranges: Record<string, [span: number, step: number]> = { past_hour: [HOUR, 60_000], past_4_hours: [4 * HOUR, 60_000], past_day: [DAY, 8 * 60_000], past_7_days: [7 * DAY, HOUR], past_30_days: [30 * DAY, DAY], past_90_days: [90 * DAY, DAY], past_12_months: [364 * DAY, 7 * DAY], past_5_years: [1820 * DAY, 7 * DAY] };
  const range = str(data.time_range), now = sampleNow().getTime(), from = Date.parse(str(data.date_from)), to = Math.min(now, Date.parse(str(data.date_to)) || now);
  if (range && !ranges[range]) return missing("time_range");
  const [span, step] = Number.isFinite(from) ? [Math.max(DAY, to - from), to - from > 270 * DAY ? 7 * DAY : DAY] : (ranges[range || "past_7_days"] ?? ranges.past_7_days);
  const end = Number.isFinite(from) ? to : Math.floor(now / step) * step, count = Math.max(2, Math.round(span / step));
  const raw = keywords.map((k) => Array.from({ length: count }, (_, i) => {
    const t = end - (count - 1 - i) * step, d = new Date(t), winter = /winter|down|jacket|merino|snow/.test(k);
    const season = 1 + 0.3 * Math.cos(((d.getUTCMonth() + d.getUTCDate() / 31 - (winter ? 0 : 6)) / 12) * 2 * Math.PI);
    const week = step < 7 * DAY ? 1 + (d.getUTCDay() === 0 || d.getUTCDay() === 6 ? 0.14 : -0.03) : 1, hour = step < DAY ? 1 + 0.35 * Math.cos(((d.getUTCHours() - 19) / 24) * 2 * Math.PI) : 1;
    return season * week * hour * (0.86 + seeded(`trend|${k}|${Math.floor(t / step)}|${step}`) * 0.28) * (0.5 + seeded(`level|${k}`));
  }));
  const top = Math.max(...raw.flat()), values = raw.map((line) => line.map((v) => Math.max(1, Math.round((v / top) * 100))));
  // Related searches move up and down the list over time.
  const year = sampleNow().getUTCFullYear(), related = relatedTo(keywords[0]).map((q, i) => ({ q, at: i + wave(`related|${keywords[0]}|${q}`, today(), 9) * 2.5 })).sort((a, b) => a.at - b.at).map((x) => x.q), types = strings(data.item_types), want = (t: string) => !types.length || types.includes(t);
  const show = (t: number) => (step < DAY ? new Date(t).toISOString().slice(0, 16).replace("T", " ") : new Date(t).toISOString().slice(0, 10));
  const items: Item[] = [];
  if (want("google_trends_graph")) {
    items.push({
      type: "google_trends_graph", position: 1, title: "Interest over time", keywords,
      data: values[0].map((_, i) => { const t = end - (count - 1 - i) * step; return { date_from: show(t), date_to: show(step >= 7 * DAY ? t + 6 * DAY : t), timestamp: Math.round(t / 1000), missing_data: false, values: values.map((v) => v[i]) }; }),
      averages: values.map((v) => Math.round(v.reduce((a, b) => a + b, 0) / v.length)),
    });
  }
  if (want("google_trends_queries_list")) {
    const rising = [`${keywords[0]} ${year}`, ...related.filter((_, i) => i % 3 === 1)].slice(0, 12);
    items.push({ type: "google_trends_queries_list", position: 2, title: "Related queries", keywords, data: {
      top: related.slice(0, 20).map((query, i) => ({ query, value: Math.max(4, 100 - i * 5) })),
      rising: rising.map((query, i) => ({ query, value: i < 2 ? "Breakout" : `${(450 - i * 34).toLocaleString("en-US")}%` })),
    } });
  }
  return ok([{ keywords, type: "trends", location_code: data.location_name ? locationCode(str(data.location_name)) : null, language_code: str(data.language_code) || "en", check_url: `https://trends.google.com/trends/explore?q=${encodeURIComponent(keywords.join(","))}`, datetime: stamp(sampleNow()), items_count: items.length, items }], 0.009);
}

/** How people write about a brand. Known brands are mentioned more. */
const mentionsOf = (keyword: string): number => {
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, ""), k = squash(keyword);
  const site = COMPETITORS.find((d) => squash(nameOf(d)) === k || squash(d.split(".")[0]) === k);
  return k === "example" || k === squash(OWN_NAME) ? siteSize("example.com").domains * 2 + 78 : site ? siteSize(site).domains * 2 : 40 + Math.round(seeded(`mentions|${k}`) * 600);
};

const split = (total: number, seed: string): { positive: number; negative: number; neutral: number } => {
  const positive = Math.round(total * (0.42 + drifting(`positive|${seed}`, 0.4, 14) * 0.16)), negative = Math.round(total * (0.06 + drifting(`negative|${seed}`, 0.4, 14) * 0.08));
  return { positive, negative, neutral: Math.max(0, total - positive - negative) };
};

export function contentAnalysis(what: string, data: Payload): Task | undefined {
  const keyword = str(data.keyword);
  if (!keyword) return missing("keyword");
  const total = Math.max(1, Math.round(mentionsOf(keyword) * grownSince(`mentions|${keyword.toLowerCase()}`, 0.05, 0.02)));
  if (what === "summary") {
    const part = (name: string, low: number, high: number) => Math.round(total * (low + seeded(`${name}|${keyword}`) * (high - low)));
    const sites = OTHER_SITES.slice(0, 10), weights = sites.map((d) => 0.4 + seeded(`top|${d}|${keyword}`)), all = weights.reduce((a, b) => a + b, 0);
    return ok([{
      type: "content_analysis_summary", total_count: total, rank: 240, connotation_types: split(total, keyword),
      sentiment_connotations: { anger: part("anger", 0.01, 0.05), happiness: part("happiness", 0.15, 0.3), love: part("love", 0.06, 0.16), sadness: part("sadness", 0.01, 0.06), share: part("share", 0.1, 0.22), fun: part("fun", 0.08, 0.2) },
      top_domains: Object.fromEntries(sites.map((d, i) => [d, Math.max(1, Math.round((weights[i] / all) * total * 0.6))]).sort((a, b) => Number(b[1]) - Number(a[1]))),
      text_categories: null, page_types: { blogs: Math.round(total * 0.6), news: total - Math.round(total * 0.6) }, countries: { US: total }, languages: { en: total },
    }], 0.02 + 0.00003);
  }
  if (what === "phrase_trends") {
    const from = new Date(str(data.date_from)), to = new Date(Math.min(sampleNow().getTime(), Date.parse(str(data.date_to)) || Infinity));
    if (Number.isNaN(from.getTime())) return missing("date_from");
    const out: Item[] = [], months = Math.max(1, (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth() + 1);
    for (let i = 0; i < Math.min(60, months); i += 1) {
      const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1)), date = d.toISOString().slice(0, 10);
      const count = Math.max(2, Math.round((total / 24) * (0.7 + 0.6 * (i / months)) * (0.85 + seeded(`${keyword}|${date}`) * 0.3)));
      out.push({ type: "content_analysis_phrase_trends", date, total_count: count, rank: 240, connotation_types: split(count, `${keyword}|${date}`) });
    }
    return ok(out, 0.02 + 0.00003 * out.length);
  }
  return undefined;
}

/** Lighthouse scores. They fit the sample site: good, with a few slower pages. */
export function lighthouse(data: Payload): Task {
  const url = str(data.url);
  if (!/^https?:\/\//i.test(url)) return missing("url");
  const mobile = data.for_mobile !== false, r = (name: string) => drifting(`lighthouse|${name}|${url}|${mobile}`, 0.15, 4);
  // Pages have been getting faster.
  const slow = (/guides|gear/.test(url) ? 1.25 : 1) * (2 - grownSince(`speed|${url}`, 0.05)), device = mobile ? 1 : 0.55;
  const lcp = (1900 + r("lcp") * 1500) * slow * device, cls = Math.round(r("cls") ** 2 * 180) / 1000, tbt = (60 + r("tbt") * 280) * slow * device, fcp = lcp * (0.5 + r("fcp") * 0.15);
  const score = (value: number, good: number, poor: number) => Math.max(0.1, Math.min(1, 1 - ((value - good * 0.6) / (poor - good * 0.6)) * 0.9));
  const performance = Math.round((score(lcp, 2500, 4000) * 0.35 + score(tbt, 200, 600) * 0.35 + score(cls, 0.1, 0.25) * 0.2 + score(fcp, 1800, 3000) * 0.1) * 100) / 100;
  const category = (id: string, title: string, value: number): Item => ({ id, title, score: Math.round(value * 100) / 100 });
  const audit = (id: string, title: string, numericValue: number, unit: string, value: number): Item => ({ id, title, score: Math.round(value * 100) / 100, numericValue, numericUnit: unit, displayValue: unit === "millisecond" ? (numericValue > 1000 ? `${(numericValue / 1000).toFixed(1)} s` : `${Math.round(numericValue)} ms`) : String(numericValue) });
  return ok([{
    lighthouseVersion: "12.0.0", requestedUrl: url, finalUrl: url, fetchTime: sampleNow().toISOString(),
    categories: { performance: category("performance", "Performance", performance), accessibility: category("accessibility", "Accessibility", 0.86 + r("a11y") * 0.13), "best-practices": category("best-practices", "Best Practices", 0.88 + r("best") * 0.12), seo: category("seo", "SEO", 0.9 + r("seo") * 0.1) },
    audits: {
      "largest-contentful-paint": audit("largest-contentful-paint", "Largest Contentful Paint", lcp, "millisecond", score(lcp, 2500, 4000)), "cumulative-layout-shift": audit("cumulative-layout-shift", "Cumulative Layout Shift", cls, "unitless", score(cls, 0.1, 0.25)),
      "total-blocking-time": audit("total-blocking-time", "Total Blocking Time", tbt, "millisecond", score(tbt, 200, 600)), "first-contentful-paint": audit("first-contentful-paint", "First Contentful Paint", fcp, "millisecond", score(fcp, 1800, 3000)),
      "speed-index": audit("speed-index", "Speed Index", fcp * 1.4, "millisecond", score(fcp, 1800, 3000)), interactive: audit("interactive", "Time to Interactive", lcp * 1.2, "millisecond", score(lcp, 2500, 4000)),
    },
  }], 0.00425);
}

