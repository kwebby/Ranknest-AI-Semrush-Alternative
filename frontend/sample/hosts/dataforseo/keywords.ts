/** Everything DataForSEO would know about one keyword, always the same for the same keyword and market. */
import { QUERIES, day, iso, sampleNow, seeded, type SampleQuery } from "../../world";
import { SITE_TOPICS, isOutdoors, topicFor } from "../ai/topics";
import { thisMonth, today, wave } from "./drift";
import { around, canAdd, canAsk, canStart, coreOf, kindOfSearch, natural, several } from "./phrases";
import { ownRanks } from "./rankings";

export interface Market { location: string; language: string }
export const DEFAULT_MARKET: Market = { location: "United States", language: "en" };

/** The steps Google Ads rounds search volumes to. */
const STEPS = [10, 20, 30, 40, 50, 70, 90, 110, 140, 170, 210, 260, 320, 390, 480, 590, 720, 880, 1000, 1300, 1600, 1900, 2400, 2900, 3600, 4400, 5400, 6600, 8100, 9900, 12100, 14800, 18100, 22200, 27100, 33100, 40500, 49500, 60500, 74000, 90500, 110000, 135000, 165000, 201000, 246000];
export const roundVolume = (n: number): number => STEPS.reduce((best, s) => (Math.abs(s - n) < Math.abs(best - n) ? s : best), STEPS[0]);

/** How a market's searches compare with the United States. */
const SIZE: Record<string, number> = { "United States": 1, "United Kingdom": 0.24, Canada: 0.14, Australia: 0.11, India: 0.32, Germany: 0.26, France: 0.2, Spain: 0.16, Italy: 0.17, Brazil: 0.22, Netherlands: 0.07, Mexico: 0.12, Japan: 0.21, China: 0.1 };
export const marketSize = (location: string): number => SIZE[location] ?? 0.03 + seeded(`market|${location}`) * 0.07;

export const normal = (keyword: string): string => keyword.toLowerCase().replace(/\s+/g, " ").trim();
export const mainQuery = (keyword: string): SampleQuery | undefined => QUERIES.find((q) => q.q === normal(keyword));

export type Intent = "informational" | "navigational" | "commercial" | "transactional";
export function intentOf(keyword: string): Intent {
  const k = normal(keyword);
  if (/^example\b|example(\.com| outdoors)|\b(login|sign in|website|official)\b|\.(com|example|org|net)\b/.test(k)) return "navigational";
  if (/\b(buy|price|prices|cheap|deal|deals|sale|shop|store|discount|coupon|near me|order|comprar|precio|kaufen|preis|acheter|prix|preço|comprare|prezzo)\b/.test(k)) return "transactional";
  if (/\b(best|top|review|reviews|vs|versus|compare|comparison|alternative|alternatives|mejor|mejores|beste|besten|test|meilleur|meilleure|melhor|migliore|migliori)\b/.test(k)) return "commercial";
  if (/\b(how|what|why|when|which|who|where|can|do|does|is|are|should|will|guide|tips|ideas|checklist|meaning|cómo|qué|wie|was|comment|que|como|come|cosa)\b/.test(k)) return "informational";
  return seeded(`intent|${k}`) < 0.6 ? "commercial" : "informational";
}

export interface KeywordFacts {
  keyword: string;
  volume: number;
  cpc: number;
  competition: number;
  level: "LOW" | "MEDIUM" | "HIGH";
  difficulty: number;
  intent: Intent;
  /** Twelve months, the newest first, ending with last month. */
  monthly: { year: number; month: number; search_volume: number }[];
  trend: { monthly: number; quarterly: number; yearly: number };
  features: string[];
  /** Monthly questions about it in AI assistants. */
  aiVolume: number;
  aiMonthly: { year: number; month: number; ai_search_volume: number; search_volume: number }[];
  words: number;
}

const pct = (now: number, then: number): number => (then ? Math.round(((now - then) / then) * 100) : 0);

/** The months before this one, the newest first. */
export function pastMonths(count: number, now = sampleNow()): { year: number; month: number }[] {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1 - i, 1));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
  });
}

/** The blocks Google shows for a keyword. The SERPs and the keyword data both use this, so they agree. */
export function featuresOf(keyword: string): string[] {
  const k = normal(keyword), intent = intentOf(k), r = (name: string) => seeded(`feature|${name}|${k}`);
  const out: string[] = [];
  if (intent === "transactional" && r("paid") < 0.8) out.push("paid");
  if (intent !== "navigational" && (mainQuery(k) ? r("ao") < 0.8 : r("ao") < (intent === "informational" ? 0.75 : 0.5))) out.push("ai_overview");
  out.push("organic");
  if (intent !== "navigational") out.push("people_also_ask");
  if (/near me/.test(k)) out.push("local_pack");
  if (intent === "commercial" || intent === "transactional") { if (r("products") < 0.7) out.push("popular_products"); if (r("forums") < 0.5) out.push("discussions_and_forums"); }
  if (/^how to|^how do/.test(k) ? r("video") < 0.8 : r("video") < 0.2) out.push("video");
  if (r("images") < 0.45) out.push("images");
  out.push("related_searches");
  return out;
}

const cache = new Map<string, KeywordFacts>();

const safe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("\\{year\\}", "\\d{4}");
let added: { before: RegExp; after: RegExp; ask: RegExp[] } | null = null;
/** The main term in a search: "best tents for winter" and "how to choose tents" are both about "tents". */
export function mainTerm(keyword: string): string {
  added ??= {
    before: new RegExp(`^(?:${Object.values(ADD).flatMap((w) => w.before).map(safe).join("|")})\\s+(?=\\S)`),
    after: new RegExp(`(?<=\\S)\\s+(?:${Object.values(ADD).flatMap((w) => w.after).map(safe).join("|")})$`),
    ask: Object.values(ADD).flatMap((w) => w.ask).map((a) => new RegExp(`^${a.split("{k}").map(safe).join("(.+)")}$`)),
  };
  let k = keyword;
  for (const ask of added.ask) { const m = ask.exec(k); if (m) { k = m[1]; break; } }
  for (let i = 0; i < 4; i += 1) k = k.replace(added.before, "").replace(added.after, "");
  return k;
}

/** How much interest in a keyword rises and falls over the months. Search volumes are updated monthly, as Google's are. */
const interest = (keyword: string, month: number): number => 1 + 0.17 * wave(`interest|${keyword}`, month, 2);

/**
 * About how many times a month people in the US search for something. It fits the user's own Search Console
 * impressions, and a main term always has more searches than any longer search built on it.
 */
function searches(keyword: string): number {
  // On page one, nearly every search shows the site, so its impressions are about the number of searches.
  // Further down, it's shown for a smaller share of them.
  const seen = (k: string) => { const o = ownRanks().get(k); return o ? Math.max(10, o.impressions * (30 / 28) * (o.position <= 10 ? 1 : o.position <= 20 ? 2.5 : o.position <= 50 ? 6 : 9)) : null; };
  const own = seen(keyword), main = mainTerm(keyword);
  if (own !== null) return own;
  if (main !== keyword) return Math.max(10, searches(main) * (0.015 + seeded(`volume|${keyword}`) ** 2 * 0.4) * interest(keyword, thisMonth()));
  const date = iso(day(0));
  if (biggest.today !== date) {
    biggest.today = date;
    biggest.of = new Map();
    for (const q of ownRanks().keys()) { const m = mainTerm(q); biggest.of.set(m, Math.max(biggest.of.get(m) ?? 0, seen(q) ?? 0)); }
  }
  const words = keyword.split(" ").length;
  return Math.max((2500 + seeded(`volume|${keyword}`) ** 3 * 120_000) / Math.max(1, words - 1) ** 1.3 * interest(keyword, thisMonth()), (biggest.of.get(keyword) ?? 0) * 1.6);
}
/** The most searched query example.com ranks for, by main term. */
const biggest: { today: string; of: Map<string, number> } = { today: "", of: new Map() };

export function keywordFacts(raw: string, market: Market = DEFAULT_MARKET): KeywordFacts {
  const keyword = normal(raw), key = `${market.location}|${market.language}|${keyword}|${day(0).toISOString().slice(0, 10)}`;
  const known = cache.get(key);
  if (known) return known;
  const r = (name: string) => seeded(`${name}|${keyword}`);
  const words = keyword.split(" ").filter(Boolean).length, main = mainQuery(keyword), intent = intentOf(keyword);

  const base = searches(keyword);
  const volume = roundVolume(base * marketSize(market.location));
  const difficulty = main
    ? Math.round(30 + seeded(`kd|${keyword}`) * 25)
    : Math.max(3, Math.min(88, Math.round(6 + Math.log10(base + 10) * 11 + r("kd") * 22 - words * 2.5 + wave(`kd|${keyword}`, today(), 24) * 2)));
  const cpcRange: Record<Intent, [number, number]> = { informational: [0.12, 0.8], navigational: [0.05, 0.3], commercial: [0.55, 2.4], transactional: [0.7, 3.2] };
  const [low, high] = cpcRange[intent];
  const competition = Math.round((intent === "informational" ? 0.04 + r("competition") * 0.35 : 0.4 + r("competition") * 0.6) * 100) / 100;

  // Outdoor searches peak in summer, or in winter for cold-weather gear. Others barely change.
  const winter = /winter|snow|down|synthetic|jacket|merino|base layer|thermal|4 season|cold/.test(keyword);
  const swing = isOutdoors(keyword) ? 0.28 : 0.08, peak = winter ? 1 : 7, growth = (r("growth") - 0.35) * 0.3;
  const monthly = pastMonths(12).map((m, i) => {
    const season = 1 + swing * Math.cos(((m.month - peak) / 12) * 2 * Math.PI) + (seeded(`${keyword}|${m.year}-${m.month}`) - 0.5) * 0.08;
    const then = ownRanks().has(keyword) ? 1 : interest(keyword, thisMonth() - 1 - i) / interest(keyword, thisMonth());
    return { ...m, search_volume: roundVolume(volume * season * then * (1 + growth * (0.5 - i / 11))) };
  });
  const v = monthly.map((m) => m.search_volume);
  const aiVolume = Math.max(1, Math.round(volume * (0.03 + r("ai") * 0.06) * (intent === "informational" ? 1.6 : 1)));
  // The main number is the newest month's, as in the service's ChatGPT replies. The app's 12-month change compares the newest and oldest months.
  const aiMonthly = pastMonths(12).map((m, i) => {
    const n = i === 0 ? aiVolume : Math.max(1, Math.round(aiVolume * (1 - i * 0.035) * (0.94 + seeded(`ai|${keyword}|${m.year}-${m.month}`) * 0.12)));
    return { ...m, ai_search_volume: n, search_volume: n };
  });
  const facts: KeywordFacts = {
    keyword, volume, words, intent, difficulty, competition, monthly, aiVolume, aiMonthly,
    cpc: Math.round((low + r("cpc") * (high - low)) * (1 + 0.08 * wave(`cpc|${keyword}`, today(), 20)) * 100) / 100,
    level: competition < 0.34 ? "LOW" : competition < 0.67 ? "MEDIUM" : "HIGH",
    trend: { monthly: pct(v[0], v[1]), quarterly: pct(v[0] + v[1] + v[2], v[3] + v[4] + v[5]), yearly: pct(v[0], v[11]) },
    features: featuresOf(keyword),
  };
  if (cache.size > 20_000) cache.clear();
  cache.set(key, facts);
  return facts;
}

/* ───────────────────────────── related keywords ───────────────────────────── */

type Words = { before: string[]; after: string[]; ask: string[] };
/** How people add words to a search, by language. {k} is the subject. */
const ADD: Record<string, Words> = {
  en: {
    before: ["best", "cheap", "lightweight", "top rated", "affordable", "good", "small", "new", "most comfortable", "durable", "budget", "professional"],
    after: ["for women", "for men", "for beginners", "for kids", "reviews", "guide", "near me", "sale", "price", "comparison", "checklist", "tips", "ideas", "under $100", "under $200", "for winter", "for summer", "for travel", "size guide", "pros and cons", "for small spaces", "for large groups", "online", "brands", "alternatives", "for hot weather", "for cold weather", "for rain", "{year}", "on a budget", "for tall people", "for seniors", "accessories", "maintenance", "repair"],
    ask: ["how to choose {k}", "what are the best {k}", "how much do {k} cost", "are {k} worth it", "where to buy {k}", "how long do {k} last", "what to look for in {k}", "why are {k} so expensive", "which {k} should i buy", "how to compare {k}", "do i need {k}", "can you repair {k}", "when to replace {k}", "how to care for {k}"],
  },
  es: { before: ["mejores", "comprar", "baratos", "tipos de"], after: ["para principiantes", "precio", "opiniones", "comparativa", "para mujer", "para hombre", "ofertas", "consejos", "online", "{year}", "cerca de mí", "para invierno"], ask: ["cómo elegir {k}", "qué son {k}", "cuánto cuestan {k}", "dónde comprar {k}", "cuánto duran {k}"] },
  de: { before: ["beste", "günstige", "leichte", "gute"], after: ["test", "kaufen", "preis", "für anfänger", "für damen", "für herren", "vergleich", "erfahrungen", "angebote", "tipps", "{year}", "für den winter"], ask: ["wie wählt man {k}", "was kosten {k}", "wo kann man {k} kaufen", "wie lange halten {k}", "welche {k} sind gut"] },
  fr: { before: ["meilleur", "acheter", "comparatif"], after: ["pas cher", "prix", "avis", "pour débutant", "femme", "homme", "promo", "conseils", "en ligne", "{year}", "pour l'hiver"], ask: ["comment choisir {k}", "quel prix pour {k}", "où acheter {k}", "quelle est la durée de vie de {k}"] },
  pt: { before: ["melhor", "comprar", "tipos de"], after: ["barato", "preço", "para iniciantes", "feminino", "masculino", "promoção", "dicas", "comparação", "online", "{year}", "para inverno"], ask: ["como escolher {k}", "quanto custa {k}", "onde comprar {k}", "quanto tempo dura {k}"] },
  it: { before: ["migliori", "comprare", "tipi di"], after: ["prezzo", "recensioni", "per principianti", "donna", "uomo", "offerte", "consigli", "confronto", "online", "{year}", "per l'inverno"], ask: ["come scegliere {k}", "quanto costa {k}", "dove comprare {k}", "quanto dura {k}"] },
};

const plainSubject = (keyword: string): string => normal(keyword).replace(/^(best|cheap|top|good|buy|mejores?|beste|meilleurs?|melhor(?:es)?|migliori)\s+/, "").replace(/\s+\d{4}$/, "");
const isSentence = (k: string): boolean => /^(how|what|why|when|which|who|where|can|do|does|is|are|should|will|whose|could)\b/.test(k) || / vs\.? /.test(k);
const QUESTION = /^(how|what|why|which|who|when|where|can|could|do|does|are|is|should|will|whose) /;

/** Searches that contain the seed, as keyword_suggestions returns them. */
export function suggestionsFor(seed: string, language = "en"): string[] {
  const k = normal(seed).replace(/[?.!\s]+$/, ""), add = ADD[language.slice(0, 2)], year = String(sampleNow().getUTCFullYear());
  if (!k) return [];
  const out = new Set<string>([k]);
  const fill = (s: string) => s.replace("{year}", year);
  const kind = kindOfSearch(coreOf(k)), english = language.startsWith("en");
  if (isSentence(k) || !add) {
    // What can follow a "how to", a comparison or any other question.
    const ends = !english && add ? add.after.map(fill)
      : / vs\.? /.test(k) ? ["for beginners", "for winter", "for summer", "for travel", "cost", "pros and cons", "comparison", year]
        : /^how to /.test(k) ? ["for beginners", "at home", "step by step", "in winter", "in summer", "on a budget", "without special tools", "for the first time", "quickly", "safely", "with kids", "by yourself", "properly", "video"] : [];
    return [k, ...natural(ends.map((end) => `${k} ${end}`), k)];
  }
  // Words are only added where they make sense, so there's no "fuel canister for women" or "tips tips".
  const ends = add.after.map(fill).filter((a) => !english || canAdd(k, a)), starts = plainSubject(k) === k ? add.before.filter((b) => !english || canStart(k, b)) : [];
  for (const a of ends) out.add(`${k} ${a}`);
  for (const b of starts) out.add(`${b} ${k}`);
  if (!english || canAsk(k)) for (const a of add.ask) out.add(a.replace("{k}", english ? several(k) : k));
  else if (kind === "other") for (const a of [`how to choose ${k}`, `what is ${k}`, `how much does ${k} cost`, `is ${k} worth it`]) if (!/^(?:best|top|cheap) |s$/.test(k)) out.add(a);
  // "Best camping stove for winter" makes sense, but "good camping stove tips" doesn't.
  for (const b of starts.slice(0, 6)) for (const a of english ? ends.filter((e) => /^(?:for |under |\d)/.test(e) && !/^(?:good|new|small)$/.test(b)) : ends.slice(0, 12)) out.add(`${b} ${k} ${a}`);
  return [k, ...natural([...out], k)];
}

/** Searches about the same subject, whether or not they contain the seed's words. */
export function relatedTo(seed: string, language = "en"): string[] {
  const k = normal(seed), english = language.startsWith("en"), core = english ? coreOf(k) : plainSubject(k), topic = topicFor(core), out = new Set<string>();
  if (english) for (const x of around(k, topic, sampleNow().getUTCFullYear())) out.add(x);
  for (const x of suggestionsFor(core, language)) out.add(x);
  return natural([...out], k);
}
export const isQuestion = (k: string): boolean => QUESTION.test(k);

/* ───────────────────────────── what the sample sites rank for ───────────────────────────── */

export interface SiteKeyword { keyword: string; page: string; topic: string }
let all: { on: string; list: SiteKeyword[] } | null = null;

/** Every keyword the sample sites can rank for: example.com's own queries, each topic's keywords, and their longer versions. */
export function siteKeywords(): SiteKeyword[] {
  const on = day(0).toISOString().slice(0, 10);
  if (all?.on === on) return all.list;
  const seen = new Map<string, SiteKeyword>();
  const add = (keyword: string, page: string, topic: string) => { const k = normal(keyword); if (k && !seen.has(k)) seen.set(k, { keyword: k, page, topic }); };
  for (const q of QUERIES) add(q.q, q.page, topicFor(q.q).id);
  for (const t of SITE_TOPICS) for (const k of t.keywords) add(k, t.page, t.id);
  for (const t of SITE_TOPICS) for (const k of t.keywords.slice(0, 4)) for (const s of suggestionsFor(k).slice(0, 24)) add(s, t.page, t.id);
  for (const x of ownRanks().values()) add(x.query, new URL(x.url).pathname, topicFor(x.query).id);
  all = { on, list: [...seen.values()] };
  return all.list;
}
