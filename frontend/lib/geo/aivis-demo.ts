/**
 * Client-safe AI Visibility helpers, plus the sample ("demo") bundle the page shows
 * before a live run.
 *
 * These live apart from lib/geo/aivis.ts because that module is server-only (it talks
 * to DataForSEO) — the views need the domain/brand helpers and the demo data in the
 * browser bundle.
 *
 * The demo numbers are hard-coded Harbor Lane figures on purpose: the page mounts with
 * a believable report so the layout is never empty, and `demo: true` drives the "Sample
 * report" banner. `chat_gpt` volumes are scaled to 15% of Google AI's because the
 * ChatGPT index is far smaller.
 */

import type {
  AiVisBundle,
  AiVisCoMention,
  AiVisCompare,
  AiVisCompareRow,
  AiVisMentionKeyword,
  AiVisPagePrompt,
  AiVisPlatformKey,
  AiVisPlatformRow,
  AiVisPrompt,
  AiVisReport,
  AiVisReportInput,
  AiVisSovRow,
  AiVisTopPage,
  AiVisTrendPoint,
  MonthlySearches,
} from "./types";
import { ownsHost } from "./owns";

/** `sc-domain:https://www.foo.com/bar` → `foo.com` */
export function normalizeDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");
}

/** `harbor-lane.example` → `harbor lane` — the default brand guess for a domain. */
export function brandFromDomain(input: string): string {
  return (normalizeDomain(input).split(".")[0] || normalizeDomain(input)).replace(/[-_]+/g, " ").trim();
}

/** Host of a URL; the input verbatim when it isn't parseable. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** 12345 → "12k" — the compact number format used across every GEO table. */
export function compact(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + "k";
  return String(Math.round(n));
}

function platformLabel(platform: string): string {
  const p = (platform || "").toLowerCase();
  if (p.includes("chat") || p.includes("gpt")) return "ChatGPT";
  if (p.includes("google") || p.includes("overview") || p.includes("ai_mode")) return "Google AI";
  return platform || "AI";
}

/** 0–100 citation-dominance score: 60% absolute reach, 40% share of the leader. */
export function visibilityScore(mentions: number, leader: number, total: number): number {
  if (!mentions || !total) return 0;
  return Math.max(
    0,
    Math.min(100, Math.round(100 * (0.6 * Math.sqrt(mentions / total) + 0.4 * (leader ? mentions / leader : 0)))),
  );
}

/** Keep the highest-volume row per keyword; input order is otherwise irrelevant. */
function dedupeKeywords(list: AiVisMentionKeyword[]): AiVisMentionKeyword[] {
  const best = new Map<string, AiVisMentionKeyword>();
  for (const kw of [...list].sort((a, b) => b.volume - a.volume)) {
    const key = kw.keyword.toLowerCase();
    if (!best.has(key)) best.set(key, kw);
  }
  return [...best.values()];
}

/**
 * Drop trailing months that are still filling up — a half-collected month reads as a
 * cliff on the chart. Mutates in place, exactly as the bundle does.
 */
function trimTrend(trend: AiVisTrendPoint[]): void {
  while (trend.length > 2) {
    const peak = Math.max(...trend.slice(0, -1).map((p) => p.volume));
    if (trend[trend.length - 1].volume < 0.4 * peak) trend.pop();
    else break;
  }
}

/**
 * Turn one platform's raw DataForSEO rows into a report.
 *
 * Everything the AI Visibility view renders is derived here: share of voice is
 * mentions/total across the returned domains (so it is share of the *measured* set, not
 * of the whole web), and the trend is assembled from the per-prompt monthly series with
 * the keyword's own AI monthly volumes as the fallback when no prompt carried one.
 */
export function buildAiVisReport(input: AiVisReportInput): AiVisReport {
  const sovRows = [...input.sovRows].filter((r) => r.key).sort((a, b) => b.mentions - a.mentions);
  const totalMentions = sovRows.reduce((sum, r) => sum + r.mentions, 0) || 1;
  const leader = sovRows[0]?.mentions ?? 0;
  const youIndex = sovRows.findIndex((r) => ownsHost(input.domain, r.key));
  const youRow = youIndex >= 0 ? sovRows[youIndex] : undefined;
  const youMentions = youRow?.mentions ?? 0;

  const sov: AiVisSovRow[] = sovRows.slice(0, 12).map((r, i) => ({
    domain: normalizeDomain(r.key),
    mentions: r.mentions,
    volume: r.ai_search_volume,
    share: r.mentions / totalMentions,
    isYou: ownsHost(input.domain, r.key),
    rank: i + 1,
  }));

  // Pages are matched to prompts by URL, so both sides go through the same normaliser.
  const normUrl = (url: string): string =>
    url
      .replace(/^https?:\/\//, "")
      .replace(/\/+$/, "")
      .toLowerCase();

  const topPages: AiVisTopPage[] = [...input.pageRows]
    .filter((r) => r.key)
    .sort((a, b) => b.mentions - a.mentions)
    .slice(0, 15)
    .map((r) => {
      const target = normUrl(r.key);
      return {
        url: r.key,
        mentions: r.mentions,
        volume: r.ai_search_volume,
        isYou: ownsHost(input.domain, hostOf(r.key)),
        prompts: input.promptItems
          .filter((item) => (item.sources ?? []).some((s) => normUrl(String(s.url ?? "")) === target))
          .map((item) => ({
            question: String(item.question ?? ""),
            volume: Number(item.ai_search_volume) || 0,
          }))
          .filter((p) => p.question)
          .sort((a, b) => b.volume - a.volume)
          .slice(0, 8),
      };
    });
  const citedPages = topPages.filter((p) => p.isYou).length;

  const brandNeedle = input.brand.toLowerCase();
  const coMentions: AiVisCoMention[] = [...input.brandRows]
    .filter((r) => r.key)
    .sort((a, b) => b.mentions - a.mentions)
    .slice(0, 10)
    .map((r) => {
      const name = r.key.toLowerCase();
      return {
        brand: r.key,
        mentions: r.mentions,
        volume: r.ai_search_volume,
        // substring either way: "harbor lane" should match "Harbor Lane Eyewear"
        isYou: name.includes(brandNeedle) || brandNeedle.includes(name),
      };
    });

  const monthly = new Map<string, number>();
  const addMonthly = (series: MonthlySearches | null | undefined): void => {
    if (!series) return;
    if (Array.isArray(series)) {
      for (const point of series) {
        if (point && typeof point.year === "number" && typeof point.month === "number") {
          const key = `${point.year}-${String(point.month).padStart(2, "0")}`;
          monthly.set(key, (monthly.get(key) ?? 0) + (Number(point.search_volume) || 0));
        }
      }
    } else {
      for (const [key, value] of Object.entries(series)) {
        monthly.set(key, (monthly.get(key) ?? 0) + (Number(value) || 0));
      }
    }
  };
  for (const item of input.promptItems) addMonthly(item.monthly_searches);
  if (monthly.size === 0 && input.kwMonthly) addMonthly(input.kwMonthly);
  const trend: AiVisTrendPoint[] = [...monthly.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([date, volume]) => ({ date, volume }));
  trimTrend(trend);

  const prompts: AiVisPrompt[] = input.promptItems
    .map((item) => {
      const sources = item.sources ?? [];
      const own = sources.find((s) => ownsHost(input.domain, String(s.domain ?? hostOf(String(s.url ?? "")))));
      return {
        question: String(item.question ?? ""),
        platform: platformLabel(String(item.platform ?? input.platform)),
        model: String(item.model_name ?? ""),
        volume: Number(item.ai_search_volume) || 0,
        cited: !!own,
        citedUrl: own ? String(own.url ?? "") : "",
        position: own && typeof own.position === "number" ? own.position : null,
        sources: sources.length,
      };
    })
    .filter((p) => p.question)
    .sort((a, b) => b.volume - a.volume);

  const platforms: AiVisPlatformRow[] = [];
  if (input.platformCounts.google) {
    platforms.push({
      platform: "Google AI",
      key: "google",
      mentions: input.platformCounts.google.mentions,
      volume: input.platformCounts.google.volume,
    });
  }
  if (input.platformCounts.chat_gpt) {
    platforms.push({
      platform: "ChatGPT",
      key: "chat_gpt",
      mentions: input.platformCounts.chat_gpt.mentions,
      volume: input.platformCounts.chat_gpt.volume,
    });
  }

  const mentionKeywords = dedupeKeywords(
    (input.domainItems ?? [])
      .map((item) => {
        const own = (item.sources ?? []).find((s) =>
          ownsHost(input.domain, String(s.domain ?? hostOf(String(s.url ?? "")))),
        );
        return {
          keyword: String(item.question ?? ""),
          platform: platformLabel(String(item.platform ?? input.platform)),
          citedUrl: own ? String(own.url ?? "") : "",
          position: own && typeof own.position === "number" ? own.position : null,
          volume: Number(item.ai_search_volume) || 0,
        };
      })
      .filter((k) => k.keyword),
  );

  return {
    domain: input.domain,
    brand: input.brand,
    locationName: input.locationName,
    languageCode: input.languageCode,
    platform: input.platform,
    generatedAt: input.generatedAt,
    demo: false,
    score: visibilityScore(youMentions, leader, totalMentions),
    mentions: input.total.mentions,
    citations: youMentions,
    citedPages,
    audience: input.total.audience,
    sovShare: youMentions / totalMentions,
    rank: youIndex >= 0 ? youIndex + 1 : null,
    trend,
    platforms,
    sov,
    topPages,
    coMentions,
    prompts,
    mentionKeywords,
  };
}

/** Trailing 12 months as `YYYY-MM`, oldest first. */
function lastTwelveMonths(generatedAt: string): string[] {
  const out: string[] = [];
  const now = new Date(generatedAt);
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

function demoReport(
  domainInput: string,
  brandInput: string,
  platform: AiVisPlatformKey,
  locationName: string,
  languageCode: string,
  generatedAt: string,
): AiVisReport {
  const domain = normalizeDomain(domainInput) || "example.com";
  const brand = brandInput || brandFromDomain(domain);
  const factor = platform === "chat_gpt" ? 0.15 : 1;
  const s = (n: number) => Math.max(1, Math.round(n * factor));

  const sovSeed: [string, number, number][] = [
    [domain, 7916, 8393680],
    ["youtube.com", 6303, 7484920],
    ["reddit.com", 3548, 2346170],
    ["brightspecs.example", 2058, 2977190],
    ["lumenooptical.example", 1690, 2304440],
    ["visionnotes.example", 1533, 2159200],
    ["framehouse.example", 1520, 2901020],
    ["google.com", 1301, 1539750],
    ["weeklyreview.example", 880, 1065200],
    ["wikipedia.org", 612, 498300],
  ];
  const totalMentions = sovSeed.reduce((sum, row) => sum + s(row[1]), 0);
  const sov: AiVisSovRow[] = sovSeed.map((row, i) => ({
    domain: row[0],
    mentions: s(row[1]),
    volume: s(row[2]),
    share: s(row[1]) / totalMentions,
    isYou: i === 0,
    rank: i + 1,
  }));

  const months = lastTwelveMonths(generatedAt);
  const wave = [0.82, 0.88, 0.95, 1.05, 1.12, 1, 0.92, 0.97, 1.08, 1.15, 1.04, 1.1];
  const trend: AiVisTrendPoint[] = months.map((date, i) => ({
    date,
    volume: s(11e5 * wave[i % wave.length]),
  }));

  const topPages: AiVisTopPage[] = (
    [
      [`https://${domain}/`, 205, 313860, true],
      ["https://www.weeklyreview.example/best-online-prescription-eyeglasses/", 320, 353150, false],
      [`https://${domain}/eyeglasses`, 79, 38740, true],
      ["https://www.brightspecs.example/", 136, 245930, false],
      [`https://${domain}/pd/instructions`, 103, 300490, true],
      ["https://www.lumenooptical.example/", 106, 231220, false],
      ["https://www.clearframes.example/", 119, 108020, false],
    ] as [string, number, number, boolean][]
  ).map((row) => ({
    url: row[0],
    mentions: s(row[1]),
    volume: s(row[2]),
    isYou: row[3],
    prompts: row[3]
      ? [
          { question: `is ${brand} worth it`, volume: s(4820) },
          { question: "best places to buy glasses online", volume: s(3910) },
          { question: `how much do ${brand} glasses cost`, volume: s(1180) },
        ]
      : [{ question: "best places to buy glasses online", volume: s(3910) }],
  }));

  const coMentions: AiVisCoMention[] = (
    [
      [brand, 156, 5394, true],
      ["BrightSpecs", 92, 3110, false],
      ["Lumeno Optical", 71, 2480, false],
      ["ClearFrames", 64, 2190, false],
      ["Lensmark", 51, 1760, false],
      ["Ovalo", 33, 980, false],
    ] as [string, number, number, boolean][]
  ).map((row) => ({ brand: row[0], mentions: s(row[1]), volume: s(row[2]), isYou: row[3] }));

  const prompts: AiVisPrompt[] = (
    [
      [`is ${brand} worth it`, 4820, true, `https://${domain}/`, 1],
      ["best places to buy glasses online", 3910, true, `https://${domain}/eyeglasses`, 3],
      [`${brand} vs lumeno optical`, 2740, true, `https://${domain}/`, 2],
      [`what are the disadvantages of ${brand}`, 1290, false, "", null],
      [`how much do ${brand} glasses cost`, 1180, true, `https://${domain}/pd/instructions`, 1],
      [`${brand} home try on review`, 940, true, `https://${domain}/`, 1],
      ["affordable prescription glasses brands", 760, false, "", null],
      [`does ${brand} take insurance`, 540, true, `https://${domain}/`, 2],
    ] as [string, number, boolean, string, number | null][]
  ).map((row) => ({
    question: row[0],
    platform: platformLabel(platform),
    model: platform === "chat_gpt" ? "gpt-5" : "gemini-2.5",
    volume: s(row[1]),
    cited: row[2],
    citedUrl: row[3],
    position: row[4],
    sources: 6,
  }));

  const mentionKeywords: AiVisMentionKeyword[] = (
    [
      ["prescription glasses online", 301e3, 3],
      ["blue light glasses", 201e3, 5],
      ["eye glasses prescription", 246e3, 3],
      ["where to buy eyeglasses", 90500, 2],
      ["affordable designer frames", 40500, 6],
      [`${brand} review`, 9800, 1],
    ] as [string, number, number][]
  ).map((row) => ({
    keyword: row[0],
    platform: platformLabel(platform),
    citedUrl: `https://${domain}/`,
    position: row[2],
    volume: s(row[1]),
  }));

  return {
    domain,
    brand,
    locationName,
    languageCode,
    platform,
    generatedAt,
    demo: true,
    note: "Sample data — add your DataForSEO credentials in Settings → API Keys to run a live AI Visibility report.",
    score: visibilityScore(sov[0].mentions, sov[0].mentions, totalMentions),
    mentions: s(14307),
    citations: sov[0].mentions,
    citedPages: topPages.filter((p) => p.isYou).length,
    audience: s(13263630),
    sovShare: sov[0].mentions / totalMentions,
    rank: 1,
    trend,
    platforms: [
      {
        platform: platform === "chat_gpt" ? "ChatGPT" : "Google AI",
        key: platform,
        mentions: s(14307),
        volume: s(13263630),
      },
    ],
    sov,
    topPages,
    coMentions,
    prompts,
    mentionKeywords,
  };
}

/** Merge the two per-engine reports into the "Both" view the tabs default to. */
export function combineAiVisReports(google: AiVisReport, chatgpt: AiVisReport): AiVisReport {
  const you = google.domain;

  const sovMap = new Map<string, { mentions: number; volume: number }>();
  for (const row of [...google.sov, ...chatgpt.sov]) {
    const prev = sovMap.get(row.domain) ?? { mentions: 0, volume: 0 };
    sovMap.set(row.domain, { mentions: prev.mentions + row.mentions, volume: prev.volume + row.volume });
  }
  const ranked = [...sovMap.entries()]
    .map(([domain, v]) => ({ domain, ...v }))
    .sort((a, b) => b.mentions - a.mentions);
  const totalMentions = ranked.reduce((sum, r) => sum + r.mentions, 0) || 1;
  const leader = ranked[0]?.mentions ?? 0;
  const youIndex = ranked.findIndex((r) => ownsHost(you, r.domain));
  const youMentions = youIndex >= 0 ? ranked[youIndex].mentions : 0;
  const sov: AiVisSovRow[] = ranked.slice(0, 12).map((r, i) => ({
    domain: r.domain,
    mentions: r.mentions,
    volume: r.volume,
    share: r.mentions / totalMentions,
    isYou: ownsHost(you, r.domain),
    rank: i + 1,
  }));

  const pageMap = new Map<string, { mentions: number; volume: number; isYou: boolean; prompts: AiVisPagePrompt[] }>();
  for (const page of [...google.topPages, ...chatgpt.topPages]) {
    const prev = pageMap.get(page.url) ?? { mentions: 0, volume: 0, isYou: page.isYou, prompts: [] };
    pageMap.set(page.url, {
      mentions: prev.mentions + page.mentions,
      volume: prev.volume + page.volume,
      isYou: prev.isYou || page.isYou,
      prompts: [...prev.prompts, ...page.prompts],
    });
  }
  const dedupePrompts = (list: AiVisPagePrompt[]): AiVisPagePrompt[] => {
    const best = new Map<string, number>();
    for (const p of list) best.set(p.question, Math.max(best.get(p.question) ?? 0, p.volume));
    return [...best.entries()]
      .map(([question, volume]) => ({ question, volume }))
      .sort((a, b) => b.volume - a.volume)
      .slice(0, 8);
  };
  const topPages: AiVisTopPage[] = [...pageMap.entries()]
    .map(([url, v]) => ({
      url,
      mentions: v.mentions,
      volume: v.volume,
      isYou: v.isYou,
      prompts: dedupePrompts(v.prompts),
    }))
    .sort((a, b) => b.mentions - a.mentions)
    .slice(0, 15);

  const brandMap = new Map<string, { mentions: number; volume: number; isYou: boolean }>();
  for (const row of [...google.coMentions, ...chatgpt.coMentions]) {
    const prev = brandMap.get(row.brand) ?? { mentions: 0, volume: 0, isYou: row.isYou };
    brandMap.set(row.brand, {
      mentions: prev.mentions + row.mentions,
      volume: prev.volume + row.volume,
      isYou: prev.isYou || row.isYou,
    });
  }
  const coMentions: AiVisCoMention[] = [...brandMap.entries()]
    .map(([brand, v]) => ({ brand, ...v }))
    .sort((a, b) => b.mentions - a.mentions)
    .slice(0, 10);

  const trendMap = new Map<string, number>();
  for (const p of [...google.trend, ...chatgpt.trend]) trendMap.set(p.date, (trendMap.get(p.date) ?? 0) + p.volume);
  const trend: AiVisTrendPoint[] = [...trendMap.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([date, volume]) => ({ date, volume }));
  trimTrend(trend);

  const prompts = [...google.prompts, ...chatgpt.prompts].sort((a, b) => b.volume - a.volume);

  const mentionKeywords = dedupeKeywords([...google.mentionKeywords, ...chatgpt.mentionKeywords]);

  const platforms: AiVisPlatformRow[] = [];
  if (google.mentions)
    platforms.push({ platform: "Google AI", key: "google", mentions: google.mentions, volume: google.audience });
  if (chatgpt.mentions)
    platforms.push({ platform: "ChatGPT", key: "chat_gpt", mentions: chatgpt.mentions, volume: chatgpt.audience });

  return {
    ...google,
    platform: "google",
    mentions: google.mentions + chatgpt.mentions,
    citations: google.citations + chatgpt.citations,
    citedPages: topPages.filter((p) => p.isYou).length,
    audience: google.audience + chatgpt.audience,
    score: visibilityScore(youMentions, leader, totalMentions),
    sovShare: youMentions / totalMentions,
    rank: youIndex >= 0 ? youIndex + 1 : null,
    trend,
    platforms,
    sov,
    topPages,
    coMentions,
    prompts,
    mentionKeywords,
  };
}

/** The sample bundle rendered on first paint (Google AI + ChatGPT + combined). */
export function demoAiVisBundle(
  domain: string,
  brand: string,
  locationName: string,
  languageCode: string,
  generatedAt: string,
): AiVisBundle {
  const google = demoReport(domain, brand, "google", locationName, languageCode, generatedAt);
  // ChatGPT's index is only indexed for en-US, so the sample always uses that locale.
  const chatgpt = demoReport(domain, brand, "chat_gpt", "United States", "en", generatedAt);
  const combined = combineAiVisReports(google, chatgpt);
  return {
    domain: google.domain,
    brand: google.brand,
    locationName,
    languageCode,
    generatedAt,
    demo: true,
    note: google.note,
    google,
    chatgpt,
    combined,
  };
}

/**
 * The sample "you vs competitors" table. Each competitor is stepped down from the
 * leader by a fixed amount and floored, so a long competitor list still produces a
 * plausible descending table instead of negative numbers.
 */
export function demoAiVisCompare(
  you: string,
  competitors: string[],
  platform: AiVisPlatformKey,
  locationName: string,
  languageCode: string,
  generatedAt: string,
): AiVisCompare {
  const seed: [string, number, number, number][] = [
    [normalizeDomain(you) || "example.com", 14464, 13635590, 7916],
    ...competitors.map(
      (competitor, i) =>
        [normalizeDomain(competitor), 6799 - 1200 * i, 9153860 - 15e5 * i, 3979 - 700 * i] as [
          string,
          number,
          number,
          number,
        ],
    ),
  ];
  const rows: AiVisCompareRow[] = seed.map((row, i) => ({
    key: row[0],
    label: row[0],
    brand: brandFromDomain(row[0]),
    mentions: Math.max(120, row[1]),
    audience: Math.max(5e4, row[2]),
    citations: Math.max(40, row[3]),
    score: visibilityScore(Math.max(40, row[3]), 7916, 25869),
    isYou: i === 0,
  }));
  return { generatedAt, demo: true, locationName, languageCode, platform, rows };
}
