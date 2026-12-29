/** DataForSEO's AI products: assistants' answers, the AI mentions database and AI search volume. */
import { LLM_MENTIONS_PRICE, LLM_RESPONSES_PRICE, LLM_SCRAPER_PRICE, llmAnswerRange, type LlmAnswerProvider } from "@/lib/dataforseo/prices";
import { day, sampleNow, seeded } from "../../world";
import { answerFor, citesDomain, knownQuestions, names, numbered, partMarkdown, type Answer, type Engine, type Source } from "./answers";
import { bad, missing, nothingFound, num, ok, sorted, stamp, str, strings, type Payload, type Task } from "./envelope";
import { ago, today } from "./drift";
import { keywordFacts, pastMonths, type Market } from "./keywords";
import { AI_LANGUAGES, locationCode } from "./places";
import { hostOf } from "./sites";


type Item = Record<string, unknown>;

/* ───────────────────────────── assistants' answers (LLM Responses) ───────────────────────────── */

const MODELS: Record<string, [name: string, reasoning: boolean, search: boolean][]> = {
  chat_gpt: [["gpt-5", true, true], ["gpt-5-mini", true, true], ["gpt-4.1", false, true], ["gpt-4.1-mini", false, true], ["gpt-4o", false, true], ["gpt-4o-mini", false, true], ["o3-mini", true, false]],
  gemini: [["gemini-2.5-pro", true, true], ["gemini-2.5-flash", true, true], ["gemini-2.5-flash-lite", true, true], ["gemini-2.0-flash", false, true]],
  claude: [["claude-sonnet-4-0", true, true], ["claude-opus-4-0", true, true], ["claude-haiku-4-5", true, true], ["claude-3-5-haiku-latest", false, true]],
  perplexity: [["sonar", false, true], ["sonar-pro", false, true], ["sonar-reasoning-pro", true, true], ["sonar-deep-research", true, true]],
};
const ENGINES: Record<string, Engine> = { chat_gpt: "chatgpt", gemini: "gemini", claude: "claude", perplexity: "perplexity" };

export const isProvider = (v: string): boolean => v in MODELS;
export const models = (provider: string): Item[] => (MODELS[provider] ?? []).map(([model_name, reasoning, web_search_supported]) => ({ model_name, reasoning, web_search_supported, task_post_supported: provider !== "perplexity" }));

/** Each provider marks its citations its own way, and the app reads each one. */
function sections(provider: string, a: Answer): Item[] {
  const note = (s: Source, more: Item = {}): Item => ({ title: s.title, url: s.url, ...more });
  if (provider === "claude") return a.parts.map((p) => ({ type: "text", text: partMarkdown(p), annotations: p.cites.map((i) => note(a.sources[i])) }));
  if (provider === "perplexity") return [{ type: "text", text: a.parts.map((p) => partMarkdown(p, (c) => c.map((i) => `[${i + 1}]`).join(""))).join("\n\n"), annotations: a.sources.map((s) => note(s)) }];
  let text = "";
  const annotations: Item[] = [];
  for (const p of a.parts) {
    if (text) text += "\n\n";
    const body = partMarkdown(p), start = text.length;
    text += body;
    for (const i of p.cites) {
      const s = a.sources[i];
      if (provider === "gemini") {
        const words = (p.text || p.bullets[0] || body).slice(0, 400), at = text.indexOf(words, start);
        annotations.push(note(s, { direct_url: s.url, start_index: at, end_index: at + words.length, text: words }));
      } else {
        // Numbered, because a site's name here would count as the answer naming that brand.
        const mark = `([${i + 1}](${s.url}?utm_source=openai))`;
        text += ` ${mark}`;
        annotations.push(note({ ...s, url: `${s.url}?utm_source=openai` }, { start_index: text.length - mark.length, end_index: text.length }));
      }
    }
  }
  return [{ type: "text", text, annotations }];
}

/** `local` is the answer to a local question (./local-ai.ts), when it is one. */
export function llmResponse(provider: string, data: Payload, local: Answer | null = null): Task {
  const prompt = str(data.user_prompt), model = str(data.model_name);
  if (!prompt || prompt.length > 500) return missing("user_prompt");
  const known = MODELS[provider].find(([name]) => name === model || model.startsWith(`${name}-`));
  if (!known) return missing("model_name");
  const search = data.web_search === true && known[2], full = local ?? answerFor(prompt, ENGINES[provider]);
  // Without web search, an assistant gives no sources or fan-out.
  const a: Answer = search ? full : { ...full, sources: full.sources.slice(0, 1), fanOut: [], parts: full.parts.map((p) => ({ ...p, cites: [] })) };
  let parts = sections(provider, a);
  if (!search) parts = parts.map((s) => ({ ...s, annotations: null }));
  const limit = num(data.max_output_tokens, 2048) * 4;
  if (parts.reduce((n, s) => n + String(s.text).length, 0) > limit) parts = parts.map((s) => ({ ...s, text: String(s.text).slice(0, limit), annotations: (s.annotations as Item[] | null)?.filter((x) => x.end_index == null || Number(x.end_index) <= limit) ?? null }));
  const out = Math.round(parts.reduce((n, s) => n + String(s.text).length, 0) / 4), thinking = known[1] ? 180 + Math.round(seeded(`think|${provider}|${prompt}`) * 300) : 0;
  const range = llmAnswerRange(provider as LlmAnswerProvider, model), share = seeded(`cost|${provider}|${prompt}`);
  const price = search ? range.low + (range.high - range.low) * share * 0.25 : range.low * (0.1 + share * 0.2);
  const spent = Math.max(0, price - LLM_RESPONSES_PRICE.liveBase);
  const items: Item[] = [];
  if (known[1]) items.push({ type: "reasoning", sections: [{ type: "summary_text", text: "I looked for recent, practical sources, compared their advice and kept the points they agree on.", annotations: null }] });
  items.push({ type: "message", sections: parts });
  return ok([{ model_name: model, input_tokens: Math.round(prompt.length / 4) + (search ? 6200 : 40), output_tokens: out, reasoning_tokens: thinking, web_search: search, money_spent: Math.round(spent * 1e6) / 1e6, datetime: stamp(sampleNow()), items, fan_out_queries: a.fanOut.length ? a.fanOut : null }], spent + LLM_RESPONSES_PRICE.liveBase);
}

/* ───────────────────────────── what people see in ChatGPT and Gemini (LLM Scraper) ───────────────────────────── */

export const scraperLanguages = (): Item[] => AI_LANGUAGES.map(([language_name, language_code]) => ({ language_name, language_code }));

/** `local` is the answer to a local question (./local-ai.ts), and ChatGPT's block of the places it names. */
export function scraped(provider: string, data: Payload, market: Market, price = LLM_SCRAPER_PRICE.live, local: { answer: Answer; places: Item | null } | null = null): Task {
  const keyword = str(data.keyword);
  if (!keyword || keyword.length > 2000) return missing("keyword");
  if (!AI_LANGUAGES.some(([, code]) => code === market.language)) return missing("language_code");
  let asked = keyword;
  try { asked = decodeURIComponent(keyword.replace(/\+/g, " ")); } catch { /* it has a plain % in it */ }
  if (/^(no results|zzz+)$/i.test(asked)) return nothingFound(price);
  const gpt = provider === "chat_gpt", a = local?.answer ?? answerFor(asked, gpt ? "chatgpt" : "gemini", market.language), kind = gpt ? "chat_gpt" : "gemini";
  const link = (s: Source) => (gpt ? `${s.url}?utm_source=chatgpt.com` : s.url);
  const source = (s: Source): Item => ({ type: `${kind}_source`, title: s.title, snippet: s.text, domain: s.domain, url: link(s), thumbnail: null, source_name: s.site, publication_date: null, markdown: null });
  // Numbered, because a site's name here would count as the answer naming that brand.
  const marks = (cites: number[]) => cites.map((i) => ` ([${i + 1}](${link(a.sources[i])}))`).join("");
  const brands = a.brands.map((b) => ({ type: `${kind}_brand_entity`, title: b.title, category: b.category, markdown: null, urls: null }));
  const texts: Item[] = a.parts.map((p, i) => ({ type: `${kind}_text`, rank_group: i + 1, rank_absolute: i + 1, markdown: partMarkdown(p, marks), sources: p.cites.map((c) => source(a.sources[c])), brand_entities: null }));
  // A local answer's places come in their own block after the first paragraph, as ChatGPT shows them.
  const items = local?.places ? [texts[0], local.places, ...texts.slice(1)].map((item, i) => ({ ...item, rank_absolute: i + 1 })) : texts;
  return ok([{
    keyword: asked, location_code: locationCode(market.location), language_code: market.language, model: gpt ? "gpt-5" : "gemini-2.5-flash", check_url: gpt ? "https://chatgpt.com/" : "https://gemini.google.com/", datetime: stamp(sampleNow()),
    markdown: a.parts.map((p) => partMarkdown(p, marks)).join("\n\n"),
    search_results: gpt ? a.read.map((s) => ({ type: `${kind}_search_result`, url: s.url, domain: s.domain, title: s.title, description: s.text, breadcrumb: s.domain })) : null,
    sources: a.sources.map(source), fan_out_queries: gpt ? a.fanOut : null, brand_entities: gpt ? brands : null, se_results_count: a.read.length, item_types: local?.places ? [`${kind}_text`, "chat_gpt_local_businesses"] : [`${kind}_text`], items_count: items.length,
    items,
  }], price);
}

/* ───────────────────────────── AI search volume ───────────────────────────── */

export function aiVolume(data: Payload, market: Market): Task {
  const keywords = strings(data.keywords);
  if (!keywords.length || keywords.length > 1000) return missing("keywords");
  const items = keywords.map((k) => { const f = keywordFacts(k, market); return { keyword: f.keyword, ai_search_volume: f.aiVolume, ai_monthly_searches: f.aiMonthly }; });
  return ok([{ location_code: locationCode(market.location), language_code: market.language, items_count: items.length, items }], 0.01 + 0.0001 * items.length);
}

/* ───────────────────────────── the AI mentions database ───────────────────────────── */

/** How many days before today the database first had a question. */
const firstAsked = (question: string): number => 40 + Math.round(seeded(`first|${question}`) * 320);

interface Saved { question: string; platform: "google" | "chat_gpt"; answer: Answer; volume: number }
const saved = new Map<string, Saved[]>();

function records(platform: string, market: Market): Saved[] {
  const key = `${platform}|${market.location}|${today()}`, known = saved.get(key);
  if (known) return known;
  // Only the questions it had by that day.
  const rows = knownQuestions().filter((question) => firstAsked(question) >= ago()).map((question): Saved => ({ question, platform: platform === "chat_gpt" ? "chat_gpt" : "google", answer: answerFor(question, platform === "chat_gpt" ? "chatgpt" : "ai_overview"), volume: keywordFacts(question.replace(/[?.:]/g, ""), market).aiVolume })).sort((a, b) => b.volume - a.volume);
  if (saved.size > 40) saved.clear();
  saved.set(key, rows);
  return rows;
}

interface Entity { keyword?: string; domain?: string; url?: string; include_subpaths?: boolean; search_scope?: string[]; search_filter?: string; include_subdomains?: boolean }

/** "https://www.Example.com/Blog/" → "example.com/Blog": how a page target is compared with a cited page. */
function pageKey(url: string): string {
  try {
    const u = new URL(url);
    return `${hostOf(u.hostname)}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

/** A page target matches a page in the list: that page, or (`subpaths`) anything below it. */
function hitsPage(list: Source[], url: string, subpaths: boolean): boolean {
  const want = pageKey(url);
  if (!want) return false;
  return list.some((s) => {
    const have = pageKey(s.url);
    return have === want || (subpaths && have.startsWith(`${want}/`));
  });
}

function hits(row: Saved, e: Entity): boolean {
  const scope = strings(e.search_scope), any = !scope.length || scope.includes("any");
  if (e.url) {
    // What the model read (search_results) is ChatGPT's alone.
    return ((any || scope.includes("sources")) && hitsPage(row.answer.sources, e.url, e.include_subpaths === true)) || (row.platform === "chat_gpt" && (any || scope.includes("search_results")) && hitsPage(row.answer.read, e.url, e.include_subpaths === true));
  }
  if (e.domain) {
    // The app asks for the www and bare domain separately. The sample sites don't use www, so that search finds nothing.
    if (/^www\./i.test(e.domain)) return false;
    return ((any || scope.includes("sources")) && citesDomain(row.answer.sources, e.domain)) || ((any || scope.includes("search_results")) && citesDomain(row.answer.read, e.domain));
  }
  const word = str(e.keyword);
  if (!word) return false;
  return ((any || scope.includes("question")) && row.question.toLowerCase().includes(word.toLowerCase()) && !/^example/i.test(word)) || ((any || scope.includes("answer") || scope.includes("brand_entities")) && names(row.answer, word));
}

/** The answers on the platforms asked for: one, or both when `platform` is left out (ChatGPT only in its market). */
const found = (target: unknown, platforms: string[], market: Market): Saved[] => {
  const entities = (Array.isArray(target) ? target : []) as Entity[], keep = entities.filter((e) => e.search_filter !== "exclude"), drop = entities.filter((e) => e.search_filter === "exclude");
  return platforms.flatMap((platform) => records(platform, market)).filter((r) => keep.every((e) => hits(r, e)) && !drop.some((e) => hits(r, e)));
};

/** The checks DataForSEO makes on a target: 1 to 10 entities, one of them included, and page targets written as its docs ask. */
function targetProblem(target: unknown): Task | null {
  if (!Array.isArray(target) || !target.length || target.length > 10) return missing("target");
  const entities = target as Entity[];
  if (!entities.some((e) => e && e.search_filter !== "exclude")) return missing("search_filter");
  for (const e of entities) {
    if (!e || typeof e !== "object") return missing("target");
    if (e.url !== undefined) {
      const url = str(e.url);
      if (!/^https?:\/\/[^/\s]+/i.test(url) || url.length > 2000) return missing("url");
      if (e.include_subpaths === true && url.includes("?")) return missing("url");
      if (strings(e.search_scope).some((x) => !["any", "sources", "search_results"].includes(x))) return missing("search_scope");
    }
    if (e.domain !== undefined && (/^[a-z]+:\/\//i.test(str(e.domain)) || str(e.domain).length > 63)) return missing("domain");
  }
  return null;
}

const group = (rows: Saved[], keys: (r: Saved) => string[], limit = 10): Item[] => {
  const out = new Map<string, { mentions: number; ai_search_volume: number }>();
  for (const r of rows) for (const key of new Set(keys(r))) { const g = out.get(key) ?? { mentions: 0, ai_search_volume: 0 }; g.mentions += 1; g.ai_search_volume += r.volume; out.set(key, g); }
  return [...out].map(([key, g]) => ({ type: "group_element", key, ...g })).sort((a, b) => b.mentions - a.mentions || b.ai_search_volume - a.ai_search_volume).slice(0, limit);
};

const facets = (rows: Saved[], market: Market, limit: number): Item => ({
  location: group(rows, () => [String(locationCode(market.location))]), language: group(rows, () => [market.language]), platform: group(rows, (r) => [r.platform]),
  sources_domain: group(rows, (r) => r.answer.sources.map((s) => s.domain), limit), search_results_domain: group(rows, (r) => r.answer.read.map((s) => s.domain), limit),
  brand_entities_title: group(rows, (r) => (r.platform === "chat_gpt" ? r.answer.brands.map((b) => b.title) : []), limit), brand_entities_category: group(rows, (r) => (r.platform === "chat_gpt" ? r.answer.brands.map((b) => b.category) : []), limit),
});

/** The current endpoints' totals: every answer counted once, with its AI search volume. */
const totalOf = (rows: Saved[]): Item => ({ mentions: rows.length, ai_search_volume: rows.reduce((n, r) => n + r.volume, 0) });
const metrics = (rows: Saved[], market: Market, limit: number): Item => ({ ...facets(rows, market, limit), total: totalOf(rows) });

/** Lite's flat rows: one per platform (market and language are one each here), with its metrics. */
const flat = (rows: Saved[], market: Market, extra: Item = {}): Item[] =>
  group(rows, (r) => [r.platform], 2).map((g) => ({ ...extra, location: locationCode(market.location), language: market.language, platform: g.key, metrics: { mentions: g.mentions, ai_search_volume: g.ai_search_volume } }));

/** The average of the 12 months below, when the newest month is 1. */
const AVERAGE = 1 - 5.5 * 0.035;

/**
 * One saved answer. As in the service's own replies, ChatGPT's volume is the newest month's, and
 * Google's is close to the 12-month average, like Google Ads.
 */
function mention(r: Saved, market: Market): Item {
  const gpt = r.platform === "chat_gpt", a = r.answer, first = day(firstAsked(r.question), new Date()), last = day(1 + Math.round(seeded(`last|${r.question}`) * 12));
  const link = (s: Source, i: number): Item => ({ rank: i + 1, position: i + 1, source_name: s.site, snippet: s.text, title: s.title, domain: s.domain, url: s.url, thumbnail: null, publication_date: null, markdown: null });
  return {
    platform: r.platform, model_name: gpt ? "gpt-5" : "google_ai_overview", location_code: locationCode(market.location), language_code: market.language, question: r.question, is_web_search_based: true,
    answer: a.parts.map((p) => partMarkdown(p, gpt ? undefined : numbered(a))).join("\n\n"), sources: a.sources.map(link), search_results: gpt ? a.read.map(link) : null,
    ai_search_volume: r.volume, monthly_searches: pastMonths(12).map((m, i) => ({ ...m, search_volume: Math.max(1, Math.round((gpt ? r.volume : r.volume / AVERAGE) * (1 - i * 0.035))) })),
    first_response_at: stamp(new Date(first.getTime() + 4 * 3_600_000)), last_response_at: stamp(new Date(Math.max(first.getTime(), last.getTime()) + 5 * 3_600_000)),
    brand_entities: gpt ? a.brands.map((b, i) => ({ rank: i + 1, title: b.title, category: b.category })) : null, fan_out_queries: gpt ? a.fanOut : null,
  };
}

const { perRequest, perRow } = LLM_MENTIONS_PRICE;
/** The counts of a question set over time. They grow to the number found today. */
const monthsSince = (now = sampleNow()): { year: number; month: number }[] => { const from = Date.UTC(2025, 7, 1), out: { year: number; month: number }[] = []; for (let d = new Date(from); d <= now; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) out.push({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 }); return out; };

export function mentions(what: string, data: Payload, market: Market): Task | undefined {
  // Left out, both platforms answer (ChatGPT only in its one market); asked for, just that one.
  const both = data.platform === undefined, platform = both ? "" : str(data.platform) || "google";
  if (!both && platform !== "google" && platform !== "chat_gpt") return missing("platform");
  const gptMarket = market.location === "United States" && market.language === "en";
  if (platform === "chat_gpt" && !gptMarket) return bad(40501, "Invalid Field: 'location_code'. chat_gpt data is available for the United States and English only.");
  const platforms = both ? (gptMarket ? ["google", "chat_gpt"] : ["google"]) : [platform];
  const limit = Math.max(1, Math.min(1000, num(data.limit, 100))), inner = num(data.internal_list_limit, what === "target_metrics" ? 10 : 5);
  const lite = what.endsWith("_lite"), base = lite ? what.slice(0, -5) : what;
  if (what === "cross_aggregated_metrics") {
    const targets = (Array.isArray(data.targets) ? data.targets : []) as { aggregation_key?: string; target?: unknown }[];
    if (!targets.length || targets.length > 10) return missing("targets");
    const items = targets.map((t) => { const rows = found(t.target, platforms, market); return { key: t.aggregation_key, ...facets(rows, market, inner) }; });
    return ok([{ total: null, items_count: items.length, items }], perRequest + perRow);
  }
  if (base === "multi_target_metrics" && !lite) {
    const targets = (Array.isArray(data.targets) ? data.targets : []) as { key?: unknown; target?: unknown }[];
    if (targets.length < 2 || targets.length > 10) return missing("targets");
    for (const t of targets) {
      if (!str(t?.key) || str(t.key).length > 250) return missing("key");
      const problem = targetProblem(t.target);
      if (problem) return problem;
    }
    const sets = targets.map((t) => ({ key: str(t.key), rows: found(t.target, platforms, market) }));
    const all = [...new Set(sets.flatMap((x) => x.rows))];
    const items = sorted(sets.map((x) => ({ key: x.key, ...metrics(x.rows, market, inner) })), data.order_by ?? ["total.mentions,desc"]);
    return ok([{ total_count: items.length, offset: 0, items_count: items.length, aggregated_metrics: metrics(all, market, inner), items }], perRequest + perRow * items.length);
  }
  const problem = Array.isArray(data.target) && data.target.length ? targetProblem(data.target) : missing("target");
  if (problem) return problem;
  const rows = found(data.target, platforms, market);
  switch (base) {
    case "search": case "search_mentions": {
      if (lite) return undefined;
      if (!rows.length) return nothingFound(perRequest);
      const offset = num(data.offset, 0), items = sorted(rows.map((r) => mention(r, market)), data.order_by).slice(offset, offset + limit);
      return ok([{ total_count: rows.length, current_offset: offset, search_after_token: null, items_count: items.length, items }], perRequest + perRow * items.length);
    }
    case "aggregated_metrics":
      if (lite) return undefined;
      if (!rows.length) return nothingFound(perRequest);
      return ok([{ total: facets(rows, market, inner), items_count: 0, items: null }], perRequest + perRow);
    case "target_metrics":
      // As in the docs' sample: no items, the answers merged into aggregated_metrics, billed as one row.
      if (lite) return ok([{ total_count: 0, offset: 0, items_count: 0, aggregated_metrics: null, items: flat(rows, market) }], perRequest + perRow);
      return ok([{ total_count: 0, offset: 0, items_count: 0, items: [], aggregated_metrics: metrics(rows, market, inner) }], perRequest + perRow);
    case "top_domains": case "top_pages": {
      if (lite) return undefined;
      if (!rows.length) return nothingFound(perRequest);
      const pages = what === "top_pages", from = (r: Saved) => (str(data.links_scope) === "search_results" ? r.answer.read : r.answer.sources).map((s) => (pages ? s.url : s.domain));
      const items = group(rows, from, num(data.items_list_limit, 10)).map((g) => ({ ...facets(rows.filter((r) => from(r).includes(String(g.key))), market, inner), key: g.key }));
      return ok([{ total: facets(rows, market, inner), items_count: items.length, items }], perRequest + perRow);
    }
    case "top_mentioned_pages": case "top_mentioned_domains": {
      if (!rows.length) return nothingFound(perRequest);
      const pages = base === "top_mentioned_pages", field = pages ? "page" : "domain", scope = str(data.links_scope) || "sources";
      if (scope !== "sources" && scope !== "search_results") return missing("links_scope");
      // What a model read is ChatGPT's alone; every site in the matching answers is listed, not only the target's.
      const from = (r: Saved) => (scope === "search_results" ? (r.platform === "chat_gpt" ? r.answer.read : []) : r.answer.sources).map((s) => (pages ? s.url : s.domain));
      const groups = group(rows, from, Number.MAX_SAFE_INTEGER);
      const offset = Math.max(0, num(data.offset, 0));
      if (lite) {
        const all = groups.flatMap((g) => flat(rows.filter((r) => from(r).includes(String(g.key))), market, { [field]: g.key }));
        const items = all.slice(offset, offset + limit);
        return ok([{ total_count: all.length, offset, items_count: items.length, aggregated_metrics: null, items }], perRequest + perRow * items.length);
      }
      const every = sorted(groups.map((g) => { const these = rows.filter((r) => from(r).includes(String(g.key))); return { [field]: g.key, ...metrics(these, market, inner) }; }), data.order_by ?? ["total.mentions,desc"]);
      const items = every.slice(offset, offset + limit);
      return ok([{ total_count: every.length, offset, items_count: items.length, aggregated_metrics: metrics(rows, market, inner), items }], perRequest + perRow * items.length);
    }
    case "top_mentioned_brands": {
      if (lite) return undefined;
      const items = group(rows, (r) => r.answer.brands.map((b) => b.title), limit).map((g, i) => ({ rank: i + 1, brand: g.key, total: { mentions: g.mentions, ai_search_volume: g.ai_search_volume }, platform: [{ type: "group_element", key: platform || "chat_gpt", mentions: g.mentions, ai_search_volume: g.ai_search_volume }] }));
      return items.length ? ok([{ items_count: items.length, items }], perRequest + perRow * items.length) : nothingFound(perRequest);
    }
    case "historical": {
      if (lite) return undefined;
      // Each month is the same whichever day it's read on, and the last one is what's there now.
      const months = monthsSince(), all = monthsSince(new Date()).length, volume = rows.reduce((n, r) => n + r.volume, 0), level = (i: number) => (all < 2 ? 1 : 0.35 + 0.65 * (i / (all - 1)));
      const items = months.map((m, i) => { const size = level(i) / level(months.length - 1); return { ...m, metrics: { mentions: Math.round(rows.length * size), ai_search_volume: Math.round(volume * size) } }; });
      return rows.length ? ok([{ items_count: items.length, items }], perRequest + perRow * items.length) : nothingFound(perRequest);
    }
    default: return undefined;
  }
}

