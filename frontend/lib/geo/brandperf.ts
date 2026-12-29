/**
 * Brand Performance — how AI assistants *portray* a brand, not just how often they
 * cite it.
 *
 * Two data sources are blended. DataForSEO supplies the hard counters (share of voice
 * from llm_mentions, plus native web sentiment from content_analysis), and the user's
 * own LLM reads the actual answers and quantifies them: sentiment split, business
 * drivers, strengths/weaknesses and prioritised opportunities.
 *
 * The AI half is strictly optional. Without an AI provider the report still ships with
 * SoV + web sentiment and `tier: "no-ai"` plus a note telling the user what they are
 * missing — which is why every AI-derived field defaults to empty rather than throwing.
 *
 * Competitor discovery: when the caller gives none we take the brand entities ChatGPT
 * co-mentions, minus the brand itself and minus generic category words. Discovered
 * competitors are then filtered again by mention volume — an entity mentioned more than
 * 5× the brand is a category giant, not a peer, and would flatten the SoV bar.
 *
 * Server-only.
 */

import { dfsPost, dfsPostAll, hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { aiConfigured, complete, type ChatMessage } from "@/lib/ai/provider";
import { brandFromDomain, normalizeDomain } from "./aivis-demo";
import { ownsHost } from "@/lib/geo/owns";
import { buildHeatmap, demoBrandPerfReport } from "./brandperf-demo";
import { AI_NAME_MAX, comparisonRows, competitorNames, sameBrand, sameName, scoresByName } from "./brandRows";
import {
  aggregatedMetrics,
  crossAggregatedMetrics,
  mentionsSearch,
  sumMentions,
  topDomains,
  type MentionTarget,
} from "./llm-mentions";
import type {
  BrandPerfCompetitor,
  BrandPerfDriver,
  BrandPerfPlatformSentiment,
  BrandPerfReport,
  BrandPerfTopDomain,
  BrandPerfTrendPoint,
  DriverSentiment,
  MentionAggregates,
  MentionSearchItem,
  MentionTopList,
  SentimentSplit,
} from "./types";

export type BrandPerformanceOpts = {
  domain: string;
  brand?: string;
  competitors?: string[];
  locationName?: string;
  languageCode?: string;
};

/** Progress callback — five phases, reported to the job poller. */
export type BrandPerfProgress = (progress: { phase: string; done: number; total: number }) => void;

type ConnotationCounts = { positive: number; negative: number; neutral: number };

type WebSentiment = {
  total: number;
  counts: ConnotationCounts;
  emotions: { anger: number; happiness: number; love: number; sadness: number; share: number; fun: number };
  topDomains: BrandPerfTopDomain[];
};

type PhrasePoint = { date: string; positive: number; negative: number; neutral: number };

/** Web-wide sentiment for the brand across the pages DataForSEO has indexed. */
async function contentSentiment(keyword: string): Promise<WebSentiment> {
  const result = await dfsPost<{
    total_count?: number;
    connotation_types?: Record<string, number>;
    sentiment_connotations?: Record<string, number>;
    top_domains?: Record<string, number>;
  }>("/content_analysis/summary/live", {
    keyword,
    internal_list_limit: 10,
    positive_connotation_threshold: 0.4,
    sentiments_connotation_threshold: 0.4,
  });
  const connotation = result.connotation_types ?? {};
  const emotions = result.sentiment_connotations ?? {};
  const domains = result.top_domains ?? {};
  return {
    total: Number(result.total_count) || 0,
    counts: {
      positive: Number(connotation.positive) || 0,
      negative: Number(connotation.negative) || 0,
      neutral: Number(connotation.neutral) || 0,
    },
    emotions: {
      anger: Number(emotions.anger) || 0,
      happiness: Number(emotions.happiness) || 0,
      love: Number(emotions.love) || 0,
      sadness: Number(emotions.sadness) || 0,
      share: Number(emotions.share) || 0,
      fun: Number(emotions.fun) || 0,
    },
    topDomains: Object.entries(domains)
      .map(([domain, count]) => ({ domain, count: Number(count) || 0 }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
  };
}

/** Monthly sentiment history — the trend chart. */
async function phraseTrends(keyword: string, dateFrom: string, dateTo: string): Promise<PhrasePoint[]> {
  const items = await dfsPostAll<{ date?: string; connotation_types?: Record<string, number> }>(
    "/content_analysis/phrase_trends/live",
    { keyword, date_from: dateFrom, date_to: dateTo, date_group: "month" },
  );
  return items
    .map((item) => {
      const connotation = item.connotation_types ?? {};
      return {
        date: String(item.date ?? "").slice(0, 7),
        positive: Number(connotation.positive) || 0,
        negative: Number(connotation.negative) || 0,
        neutral: Number(connotation.neutral) || 0,
      };
    })
    .filter((point) => point.date)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** Favourability = positive + half of neutral, as a percentage. */
function favorable(counts: ConnotationCounts): number {
  const total = counts.positive + counts.negative + counts.neutral;
  return total ? Math.round(((counts.positive + 0.5 * counts.neutral) / total) * 100) : 0;
}

const asString = (value: unknown): string => (typeof value === "string" ? value : "");
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const clampPct = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

/** First balanced `{…}` object in the model's reply, tolerating ``` fences. */
function extractJson(text: string): Record<string, unknown> | null {
  let body = text.trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) body = fenced[1].trim();
  const start = body.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < body.length; i++) {
    const ch = body[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        return JSON.parse(body.slice(start, i + 1)) as Record<string, unknown>;
      } catch {
        break;
      }
    }
  }
  return null;
}

/** Ask the model for JSON, retrying once — models occasionally answer with prose. */
async function askJson(
  system: string,
  user: string,
  maxTokens: number,
  temperature: number,
  attempts = 2,
): Promise<Record<string, unknown> | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    let reply: string | null;
    try {
      const messages: ChatMessage[] = [
        { role: "system", content: system },
        { role: "user", content: user },
      ];
      reply = await complete(messages, { maxTokens, temperature });
    } catch {
      break;
    }
    const parsed = reply ? extractJson(reply) : null;
    if (parsed) return parsed;
  }
  return null;
}

/** Answers as Q/A pairs, truncated so a dozen fit inside the context window. */
function formatAnswers(items: MentionSearchItem[], limit: number): string {
  return items
    .slice(0, limit)
    .map(
      (item) =>
        `Q: ${String(item.question ?? "").slice(0, 160)}\nA: ${String(item.answer ?? "")
          .replace(/\s+/g, " ")
          .slice(0, 700)}`,
    )
    .join("\n---\n");
}

type BrandAnalysis = {
  split: SentimentSplit;
  score: number;
  drivers: BrandPerfDriver[];
  strengths: string[];
  weaknesses: string[];
  platformFavorable: { google: number; chatgpt: number };
  summary: string;
};

/** Read the brand's own answers and quantify how it is portrayed. */
async function analyzeBrand(
  brand: string,
  googleItems: MentionSearchItem[],
  chatItems: MentionSearchItem[],
): Promise<BrandAnalysis | null> {
  const user = [
    `Brand: "${brand}".`,
    "Below are real AI-assistant answers that mention the brand, grouped by platform.\n\n=== GOOGLE AI OVERVIEWS ===",
    formatAnswers(googleItems, 12) || "(none)",
    "\n=== CHATGPT ===",
    formatAnswers(chatItems, 12) || "(none)",
    '\nReturn ONLY this JSON:\n{\n  "sentiment": {"positive": <0-100>, "neutral": <0-100>, "negative": <0-100>},  // must sum ~100\n  "score": <0-100 overall favorability>,\n  "drivers": [{"name": "<business driver e.g. Pricing, Lens quality, Home try-on, Shipping, Customer support, Style selection>", "sentiment": "positive"|"neutral"|"negative", "frequency": <0-100 how often it\'s discussed>, "note": "<one short phrase>"}],  // 5-8 drivers\n  "strengths": ["<what AI praises>", ...],  // 3-5\n  "weaknesses": ["<recurring criticism / area for improvement>", ...],  // 3-5\n  "platformFavorable": {"google": <0-100>, "chatgpt": <0-100>},\n  "summary": "<2 sentences on how AI portrays the brand>"\n}',
  ].join("\n");
  const parsed = await askJson(
    "You are a brand perception analyst. You read the actual answers AI assistants give about a brand and quantify how the brand is portrayed. Be objective and ground every judgment in the supplied text. Reply with ONLY a JSON object, no prose.",
    user,
    4000,
    0.3,
  );
  if (!parsed) return null;

  const sentiment = (parsed.sentiment ?? {}) as Record<string, unknown>;
  const split: SentimentSplit = {
    positive: clampPct(Number(sentiment.positive) || 0),
    neutral: clampPct(Number(sentiment.neutral) || 0),
    negative: clampPct(Number(sentiment.negative) || 0),
  };
  const platformFavorable = (parsed.platformFavorable ?? {}) as Record<string, unknown>;
  const drivers: BrandPerfDriver[] = asArray(parsed.drivers)
    .map((raw) => {
      const driver = raw as Record<string, unknown>;
      const tone = asString(driver.sentiment).toLowerCase();
      return {
        name: asString(driver.name).slice(0, 40),
        sentiment: (tone === "positive" || tone === "negative" ? tone : "neutral") as DriverSentiment,
        frequency: clampPct(Number(driver.frequency) || 0),
        note: asString(driver.note).slice(0, 120) || undefined,
      };
    })
    .filter((driver) => driver.name)
    .slice(0, 8);

  return {
    split,
    score: clampPct(Number(parsed.score) || 0),
    drivers,
    strengths: asArray(parsed.strengths).map(asString).filter(Boolean).slice(0, 5),
    weaknesses: asArray(parsed.weaknesses).map(asString).filter(Boolean).slice(0, 5),
    platformFavorable: {
      google: clampPct(Number(platformFavorable.google) || 0),
      chatgpt: clampPct(Number(platformFavorable.chatgpt) || 0),
    },
    summary: asString(parsed.summary).slice(0, 400),
  };
}

type CompetitorScore = {
  brand: string;
  sentiment: number;
  drivers: { name: string; frequency: number }[];
};

/**
 * Score the competitors' answers on the SAME driver names as the brand, so the heatmap
 * rows line up; without a brand analysis the model picks its own drivers per competitor.
 */
async function analyzeCompetitors(
  groups: { brand: string; items: MentionSearchItem[] }[],
  driverNames: string[] = [],
): Promise<CompetitorScore[] | null> {
  const withAnswers = groups.filter((group) => group.items.length);
  if (!withAnswers.length) return null;

  const blocks = withAnswers
    .map((group) => `### ${group.brand}\n${formatAnswers(group.items, 6) || "(no answers)"}`)
    .join("\n\n");
  const driverRule = driverNames.length
    ? `For "drivers", score EACH of these exact drivers 0-100 (how prominently it features in that competitor's answers; use 0 if absent): ${driverNames.join(", ")}. Use the driver names verbatim.`
    : 'For "drivers", identify 4-6 business drivers per competitor.';
  const user = [
    `Score each competitor's AI portrayal. ${driverRule}`,
    "",
    blocks,
    '\nReturn ONLY this JSON:\n{ "competitors": [ {"brand": "<exact name>", "sentiment": <0-100 favorability>, "drivers": [{"name": "<driver>", "frequency": <0-100>}] } ] }',
  ].join("\n");

  const parsed = await askJson(
    "You are a competitive brand analyst. Score how favorably AI assistants portray each competitor from the supplied answers. Reply with ONLY JSON.",
    user,
    3200,
    0.3,
  );
  if (!parsed) return null;

  return asArray(parsed.competitors)
    .map((raw) => {
      const competitor = raw as Record<string, unknown>;
      return {
        brand: asString(competitor.brand).slice(0, AI_NAME_MAX),
        sentiment: clampPct(Number(competitor.sentiment) || 0),
        drivers: asArray(competitor.drivers)
          .map((rawDriver) => {
            const driver = rawDriver as Record<string, unknown>;
            return { name: asString(driver.name).slice(0, 40), frequency: clampPct(Number(driver.frequency) || 0) };
          })
          .filter((driver) => driver.name),
      };
    })
    .filter((competitor) => competitor.brand);
}

type Opportunities = { opportunities: BrandPerfReport["opportunities"]; insight: string };

/** Turn the assembled picture into ranked, actionable opportunities. */
async function buildOpportunities(brief: string): Promise<Opportunities | null> {
  const user = [
    brief,
    '\nReturn ONLY this JSON:\n{ "opportunities": [ {"title": "<short imperative>", "detail": "<1-2 sentences, specific & actionable>", "urgency": "high"|"medium"|"low"} ],  // 3-5, sorted by urgency\n  "insight": "<2-sentence executive summary>" }',
  ].join("\n");
  const parsed = await askJson(
    "You are a GEO (generative engine optimization) strategist. Turn a brand's AI-visibility + sentiment picture into prioritized, specific, actionable opportunities. Reply with ONLY JSON.",
    user,
    2000,
    0.5,
  );
  if (!parsed) return null;

  const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  return {
    opportunities: asArray(parsed.opportunities)
      .map((raw) => {
        const item = raw as Record<string, unknown>;
        const urgency = asString(item.urgency).toLowerCase();
        return {
          title: asString(item.title).slice(0, 100),
          detail: asString(item.detail).slice(0, 320),
          urgency: (urgency === "high" || urgency === "low" ? urgency : "medium") as "high" | "medium" | "low",
        };
      })
      .filter((item) => item.title)
      .sort((a, b) => rank[a.urgency] - rank[b.urgency])
      .slice(0, 5),
    insight: asString(parsed.insight).slice(0, 400),
  };
}

/** Await a facet, degrading to `fallback` instead of failing the whole report. */
async function settle<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch {
    return fallback;
  }
}

/** Category nouns DataForSEO returns as "brands"; never real competitors. */
const GENERIC_ENTITY =
  /^(eyewear|eyeglass|glasses|sunglass|optical|retailer|brand|company|store|product|online|prescription)/i;

/** The 18-month window the sentiment trend is charted over. */
function trendWindow(generatedAt: string): { from: string; to: string } {
  const now = new Date(generatedAt);
  const to = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const start = new Date(now.getFullYear(), now.getMonth() - 17, 1);
  return { from: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-01`, to };
}

/** Run a full Brand Performance analysis. `onProgress` drives the job poller. */
export async function brandPerformance(
  opts: BrandPerformanceOpts,
  onProgress?: BrandPerfProgress,
): Promise<BrandPerfReport> {
  const domain = normalizeDomain(opts.domain);
  if (!domain) throw new Error("empty_target");
  const brand = opts.brand?.trim() || brandFromDomain(domain);
  const locale = {
    locationName: opts.locationName || "United States",
    languageCode: opts.languageCode || "en",
  };
  const generatedAt = new Date().toISOString();

  if (!(await hasDataForSeoCredentials()))
    return demoBrandPerfReport(domain, brand, locale.locationName, locale.languageCode, generatedAt);

  const hasAi = await aiConfigured();

  onProgress?.({ phase: "Finding competitors", done: 0, total: 5 });
  let competitors = competitorNames(opts.competitors ?? [], brand).slice(0, 4);
  if (!competitors.length) {
    const discovered = await settle<Partial<MentionAggregates>>(
      aggregatedMetrics([{ keyword: brand }], "chat_gpt", locale),
      {},
    );
    competitors = competitorNames((discovered.brand_entities_title ?? []).map((row) => row.key), brand)
      .filter((name) => !sameBrand(name, brand) && !GENERIC_ENTITY.test(name))
      .slice(0, 4);
  }

  onProgress?.({ phase: "Collecting AI mentions", done: 1, total: 5 });
  const targets = [
    { aggregation_key: brand, target: [{ keyword: brand }] },
    ...competitors.map((name) => ({ aggregation_key: name, target: [{ keyword: name }] })),
  ];
  const window = trendWindow(generatedAt);
  const emptyTop: MentionTopList = { total: { mentions: 0, audience: 0 }, rows: [] };

  // An AI answer can cite your site as a source without ever writing your brand name —
  // and for many brands that is ALL the visibility they have. Searching the name alone
  // then reports a flat zero. So we also search the domain as a source, exactly as
  // AI Visibility does, and fold the results into the brand's own numbers.
  const domainTarget = (host: string): MentionTarget[] => [{ domain: host, search_scope: ["sources"] }];

  const [
    googleCross,
    chatCross,
    googleItems,
    chatItems,
    googleDomains,
    chatDomains,
    web,
    phrases,
    competitorItems,
    googleDomainAgg,
    chatDomainAgg,
    googleDomainItems,
    googleWwwItems,
    chatDomainItems,
    chatWwwItems,
  ] = await Promise.all([
      settle(crossAggregatedMetrics(targets, "google", locale), { groups: [] }),
      settle(crossAggregatedMetrics(targets, "chat_gpt", locale), { groups: [] }),
      settle(mentionsSearch([{ keyword: brand }], "google", locale, 30), []),
      settle(mentionsSearch([{ keyword: brand }], "chat_gpt", locale, 30), []),
      settle(topDomains([{ keyword: brand }], "google", locale, "sources"), emptyTop),
      settle(topDomains([{ keyword: brand }], "chat_gpt", locale, "sources"), emptyTop),
      settle<WebSentiment | null>(contentSentiment(brand), null),
      settle<PhrasePoint[]>(phraseTrends(brand, window.from, window.to), []),
      // competitor answers are only worth fetching when a model can read them
      hasAi
        ? Promise.all(competitors.map((name) => settle(mentionsSearch([{ keyword: name }], "google", locale, 12), [])))
        : Promise.resolve([] as MentionSearchItem[][]),
      settle<Partial<MentionAggregates>>(aggregatedMetrics(domainTarget(domain), "google", locale), {}),
      settle<Partial<MentionAggregates>>(aggregatedMetrics(domainTarget(domain), "chat_gpt", locale), {}),
      settle(mentionsSearch(domainTarget(domain), "google", locale, 30), []),
      settle(mentionsSearch(domainTarget("www." + domain), "google", locale, 30), []),
      settle(mentionsSearch(domainTarget(domain), "chat_gpt", locale, 30), []),
      settle(mentionsSearch(domainTarget("www." + domain), "chat_gpt", locale, 30), []),
    ]);

  /** Answers where the site is cited, de-duped against the name-matched ones. */
  const dedupe = (...lists: MentionSearchItem[][]): MentionSearchItem[] => {
    const seen = new Set<string>();
    const out: MentionSearchItem[] = [];
    for (const item of lists.flat()) {
      const key = `${item.platform ?? ""}::${item.question ?? ""}::${(item.answer ?? "").slice(0, 120)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  };
  const googleAnswers = dedupe(googleItems, googleDomainItems, googleWwwItems);
  const chatAnswers = dedupe(chatItems, chatDomainItems, chatWwwItems);

  /** Mentions + volume the domain earned as a cited source, per platform. */
  const citedCounts = (agg: Partial<MentionAggregates>) => sumMentions(agg.platform);
  const domainGoogle = citedCounts(googleDomainAgg);
  const domainChat = citedCounts(chatDomainAgg);
  const domainMentionTotal = domainGoogle.mentions + domainChat.mentions;
  const domainVolumeTotal = domainGoogle.volume + domainChat.volume;

  const merged = new Map<string, { mentions: number; volume: number; sources: { key: string; mentions: number }[] }>();
  const googleMentions = new Map<string, number>();
  const chatMentions = new Map<string, number>();
  for (const group of googleCross.groups) googleMentions.set(group.key, group.mentions);
  for (const group of chatCross.groups) chatMentions.set(group.key, group.mentions);
  for (const group of [...googleCross.groups, ...chatCross.groups]) {
    const prev = merged.get(group.key) ?? { mentions: 0, volume: 0, sources: [] };
    merged.set(group.key, {
      mentions: prev.mentions + group.mentions,
      volume: prev.volume + group.volume,
      sources: [...prev.sources, ...group.sourcesDomain.map((s) => ({ key: s.key, mentions: s.mentions }))],
    });
  }

  // Fold the site's source-citations into the brand's own totals, so Share of Voice and
  // the headline counts credit answers that cite you without naming you. Competitors are
  // still name-matched only, so this can flatter the brand slightly — which is the right
  // trade against reporting a hard zero for a site AI demonstrably cites.
  if (domainMentionTotal > 0) {
    const prev = merged.get(brand) ?? { mentions: 0, volume: 0, sources: [] };
    merged.set(brand, {
      mentions: prev.mentions + domainMentionTotal,
      volume: prev.volume + domainVolumeTotal,
      sources: [...prev.sources, ...(googleDomainAgg.sources_domain ?? []).map((s) => ({ key: s.key, mentions: s.mentions }))],
    });
    googleMentions.set(brand, (googleMentions.get(brand) ?? 0) + domainGoogle.mentions);
    chatMentions.set(brand, (chatMentions.get(brand) ?? 0) + domainChat.mentions);
  }

  // The user always has a row, even with no mentions: without one, the rank would fall back to #1.
  if (!merged.has(brand)) merged.set(brand, { mentions: 0, volume: 0, sources: [] });

  const brandMentions = merged.get(brand)?.mentions ?? 0;
  // an entity mentioned >5× the brand is a category giant, not a peer
  const peers = [...merged.keys()].filter(
    (key) => sameName(key, brand) || brandMentions === 0 || (merged.get(key) as { mentions: number }).mentions <= 5 * brandMentions,
  );
  const peerEntries = peers.map((key) => [key, merged.get(key)!] as const);
  const audience = merged.get(brand)?.volume ?? 0;

  onProgress?.({ phase: "Analyzing sentiment", done: 2, total: 5 });
  let analysis: BrandAnalysis | null = null;
  let competitorScores: CompetitorScore[] | null = null;
  if (hasAi) {
    analysis = await analyzeBrand(brand, googleAnswers, chatAnswers);
    const others = peers.filter((key) => !sameName(key, brand));
    const scored = competitors.filter((name) => others.some((key) => sameName(key, name)));
    // The AI writes the names in its answer, so each score is matched to a competitor it was asked about.
    competitorScores = scoresByName(
      await analyzeCompetitors(
        scored.map((name) => ({ brand: name, items: competitorItems[competitors.indexOf(name)] ?? [] })),
        analysis?.drivers.map((driver) => driver.name) ?? [],
      ),
      others,
    );
  }

  const webSplit: SentimentSplit | null = web
    ? (() => {
        const { positive, neutral, negative } = web.counts;
        const total = positive + neutral + negative || 1;
        return {
          positive: Math.round((positive / total) * 100),
          neutral: Math.round((neutral / total) * 100),
          negative: Math.round((negative / total) * 100),
        };
      })()
    : null;
  const webFavorable = web ? favorable(web.counts) : 0;
  const split = analysis?.split ?? webSplit ?? { positive: 0, neutral: 0, negative: 0 };
  const score = analysis?.score ?? webFavorable;

  const comparison = comparisonRows(peerEntries, brand, score, competitorScores);
  const competitorRows: BrandPerfCompetitor[] = comparison.rows;
  const { sov, rank: sovRank } = comparison;

  const domainCounts = new Map<string, number>();
  for (const row of [...googleDomains.rows, ...chatDomains.rows]) {
    domainCounts.set(normalizeDomain(row.key), (domainCounts.get(normalizeDomain(row.key)) ?? 0) + row.mentions);
  }
  const topDomainRows: BrandPerfTopDomain[] = [...domainCounts.entries()]
    .map(([name, count]) => ({ domain: name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  // "citations" = how often our own domain is the cited source
  const citations = [...domainCounts.entries()]
    .filter(([name]) => ownsHost(domain, name))
    .reduce((max, [, count]) => Math.max(max, count), 0);

  const heatmap =
    hasAi && analysis
      ? buildHeatmap([
          { brand, drivers: analysis.drivers.map((driver) => ({ name: driver.name, frequency: driver.frequency })) },
          ...(competitorScores ?? []).map((competitor) => ({ brand: competitor.brand, drivers: competitor.drivers })),
        ])
      : { brands: [], rows: [] };

  const trend: BrandPerfTrendPoint[] = phrases.map((point) => ({
    date: point.date,
    positive: point.positive,
    neutral: point.neutral,
    negative: point.negative,
    favorable: favorable({ positive: point.positive, neutral: point.neutral, negative: point.negative }),
  }));

  const platformSentiment: BrandPerfPlatformSentiment[] = analysis
    ? [
        { platform: "Google AI", favorable: analysis.platformFavorable.google, mentions: googleMentions.get(brand) ?? 0 },
        { platform: "ChatGPT", favorable: analysis.platformFavorable.chatgpt, mentions: chatMentions.get(brand) ?? 0 },
      ]
    : [];

  onProgress?.({ phase: "Synthesizing insights", done: 3, total: 5 });
  let opportunities: BrandPerfReport["opportunities"] = [];
  let insight = "";
  if (hasAi && analysis) {
    const brief = `Brand: ${brand} (${domain}). Market: ${locale.locationName}.
AI Share of Voice: ${sov}% (rank ${sovRank} of ${competitorRows.length}). Mentions: ${brandMentions}. Citations of own domain: ${citations}.
Sentiment score: ${score} (positive ${split.positive} / neutral ${split.neutral} / negative ${split.negative}).
Top business drivers: ${analysis.drivers.map((driver) => `${driver.name} (${driver.sentiment})`).join(", ")}.
Strengths: ${analysis.strengths.join("; ")}.
Weaknesses: ${analysis.weaknesses.join("; ")}.
Competitors (brand: SoV% / sentiment): ${competitorRows
      .filter((row) => !row.isYou)
      .map((row) => `${row.brand} ${row.sov}%/${row.sentiment}`)
      .join(", ")}.`;
    const built = await buildOpportunities(brief);
    if (built) {
      opportunities = built.opportunities;
      insight = built.insight;
    }
  }

  onProgress?.({ phase: "Building report", done: 5, total: 5 });
  return {
    domain,
    brand,
    locationName: locale.locationName,
    languageCode: locale.languageCode,
    generatedAt,
    demo: false,
    note: hasAi
      ? undefined
      : "Configure an AI provider in Settings → API Keys to unlock sentiment drivers, strengths/weaknesses, the competitor heatmap, and strategic opportunities. Showing Share of Voice + native web sentiment.",
    tier: hasAi ? "full" : "no-ai",
    sov,
    sovRank: sovRank || 1,
    mentions: brandMentions,
    citations,
    audience,
    sentiment: { split, score, summary: analysis?.summary ?? "" },
    webSentiment:
      web && webSplit
        ? { total: web.total, split: webSplit, favorable: webFavorable, emotions: web.emotions }
        : null,
    competitors: competitorRows,
    drivers: analysis?.drivers ?? [],
    heatmap,
    strengths: analysis?.strengths ?? [],
    weaknesses: analysis?.weaknesses ?? [],
    platformSentiment,
    trend,
    topDomains: topDomainRows,
    opportunities,
    insight,
  };
}
