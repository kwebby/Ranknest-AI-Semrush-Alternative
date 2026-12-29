/**
 * Reads the LLM Mentions endpoints' results for the audit's AI Visibility scopes. Pure and forgiving:
 * DataForSEO's docs disagree with their own samples in places, so each reader takes both spellings —
 *  - `offset` and `current_offset` (search_mentions' table says the second, its sample the first);
 *  - `items` null or [] (target_metrics: null in the table, [] in the sample);
 *  - a location key as a number or a string;
 *  - `page`/`domain` (current) or `key` (legacy top_pages) on top-list items;
 *  - a bucket's `total`, or no `total` at all (then the platform buckets are summed).
 * Anything that isn't the expected shape reads as nothing found, never as an exception.
 */

import type { AiPagePrompt, AiPlatformCount } from "../types";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const count = (v: unknown): number => {
  const x = typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(x) && x > 0 ? Math.round(x) : 0;
};
const text = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

export interface Metrics {
  mentions: number;
  volume: number;
  platforms: AiPlatformCount[];
}

const EMPTY: Metrics = { mentions: 0, volume: 0, platforms: [] };

/** "google" and "chat_gpt" as DataForSEO writes them; its model names mapped back to those two. */
export function platformKey(raw: unknown): string {
  const key = text(raw).trim().toLowerCase();
  if (!key) return "";
  if (key === "google" || key.includes("ai_overview") || key.includes("google")) return "google";
  if (key === "chat_gpt" || key.includes("gpt") || key.includes("chat")) return "chat_gpt";
  return key;
}

/** The platform buckets of a metrics object (aggregated_metrics, or one item of a list). */
function platformsOf(o: Obj): AiPlatformCount[] {
  const out = new Map<string, AiPlatformCount>();
  for (const raw of list(o.platform)) {
    const b = obj(raw);
    const platform = platformKey(b.key);
    if (!platform) continue;
    const at = out.get(platform) ?? { platform, mentions: 0, volume: 0 };
    at.mentions += count(b.mentions);
    at.volume += count(b.ai_search_volume);
    out.set(platform, at);
  }
  return [...out.values()].sort((a, b) => b.mentions - a.mentions);
}

/** A metrics object: its `total` when it has one, else the sum of its platform buckets. */
export function metricsOf(raw: unknown): Metrics {
  const o = obj(raw);
  const platforms = platformsOf(o);
  const total = obj(o.total);
  const hasTotal = "mentions" in total || "ai_search_volume" in total;
  return {
    mentions: hasTotal ? count(total.mentions) : platforms.reduce((s, p) => s + p.mentions, 0),
    volume: hasTotal ? count(total.ai_search_volume) : platforms.reduce((s, p) => s + p.volume, 0),
    platforms,
  };
}

/** target_metrics: every entity merged into one result, read from `aggregated_metrics`. */
export function parseTargetMetrics(result: unknown): Metrics {
  const r = obj(result);
  // Lite: aggregated_metrics is null and the rows are flat ({platform, metrics}).
  if (!r.aggregated_metrics && list(r.items).length) return metricsOfFlat(list(r.items));
  return r.aggregated_metrics ? metricsOf(r.aggregated_metrics) : EMPTY;
}

/** Flat Lite rows `{platform, metrics:{mentions, ai_search_volume}}`, summed. */
function metricsOfFlat(items: unknown[]): Metrics {
  const by = new Map<string, AiPlatformCount>();
  let mentions = 0;
  let volume = 0;
  for (const raw of items) {
    const it = obj(raw);
    const m = obj(it.metrics);
    const k = platformKey(it.platform) || "other";
    const at = by.get(k) ?? { platform: k, mentions: 0, volume: 0 };
    at.mentions += count(m.mentions);
    at.volume += count(m.ai_search_volume);
    by.set(k, at);
    mentions += count(m.mentions);
    volume += count(m.ai_search_volume);
  }
  return { mentions, volume, platforms: [...by.values()].sort((a, b) => b.mentions - a.mentions) };
}

/** multi_target_metrics: one metrics set per target set, by its key. */
export function parseMultiTargetMetrics(result: unknown): Map<string, Metrics> {
  const out = new Map<string, Metrics>();
  for (const raw of list(obj(result).items)) {
    const item = obj(raw);
    const key = text(item.key);
    if (key) out.set(key, metricsOf(item));
  }
  return out;
}

/** Is this address on the site (its own host, www or any subdomain)? */
export function isOwnUrl(url: string, domain: string): boolean {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    host = String(url).toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#:].*$/, "");
  }
  const d = domain.toLowerCase().replace(/^www\./, "");
  return !!host && !!d && (host === d || host.endsWith(`.${d}`));
}

export interface TopPage extends Metrics {
  url: string;
}

/**
 * top_mentioned_pages: the cited pages of the matching answers, from EVERY site. Only the site's own are
 * kept; `other` is how many rows belonged to other sites (billed all the same).
 */
export function parseTopPages(result: unknown, domain: string): { pages: TopPage[]; other: number; total: number } {
  const r = obj(result);
  const pages: TopPage[] = [];
  let other = 0;
  for (const raw of list(r.items)) {
    const item = obj(raw);
    const url = text(item.page ?? item.key ?? item.url).trim();
    if (!url) continue;
    if (!isOwnUrl(url, domain)) {
      other++;
      continue;
    }
    pages.push({ url, ...(item.metrics ? metricsOfFlat([item]) : metricsOf(item)) });
  }
  // Lite gives one row per page × market × platform: put each page's rows together.
  const merged = new Map<string, TopPage>();
  for (const p of pages) {
    const at = merged.get(p.url);
    if (!at) {
      merged.set(p.url, { ...p, platforms: [...p.platforms] });
      continue;
    }
    at.mentions += p.mentions;
    at.volume += p.volume;
    for (const pl of p.platforms) {
      const same = at.platforms.find((x) => x.platform === pl.platform);
      if (same) {
        same.mentions += pl.mentions;
        same.volume += pl.volume;
      } else at.platforms.push({ ...pl });
    }
  }
  return { pages: [...merged.values()].sort((a, b) => b.mentions - a.mentions || b.volume - a.volume), other, total: count(r.total_count) };
}

/** The address as the parsers compare it: host without www, lower case; path without a trailing slash. */
export function urlKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return String(url).toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  }
}

/** Markdown to plain text, for the answer excerpt. */
function plainText(markdown: string): string {
  return markdown
    .replace(/\[\[\d+\]\]\([^)]*\)/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>]+/g, "")
    .replace(/^\s*[-+]\s+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** How much of an answer is kept: enough to read why it cited the page. */
export const ANSWER_EXCERPT = 600;

export interface SearchPage {
  total: number;
  offset: number;
  prompts: AiPagePrompt[];
}

/**
 * search_mentions: the answers and their questions. `url`, when given, is the page the search was for:
 * its place among each answer's sources becomes the prompt's `rank`.
 */
export function parseSearchMentions(result: unknown, url?: string): SearchPage {
  const r = obj(result);
  const want = url ? urlKey(url) : "";
  const prompts: AiPagePrompt[] = [];
  for (const raw of list(r.items)) {
    const item = obj(raw);
    const question = text(item.question ?? item.keyword).trim();
    if (!question) continue;
    const sources = list(item.sources).map(obj);
    let rank: number | null = null;
    if (want) {
      const i = sources.findIndex((s) => urlKey(text(s.url)) === want);
      if (i >= 0) rank = count(sources[i].rank ?? sources[i].position) || i + 1;
    }
    const answer = plainText(text(item.answer));
    prompts.push({
      question: question.slice(0, 500),
      platform: platformKey(item.platform ?? item.model_name) || "other",
      volume: count(item.ai_search_volume),
      answer: answer.length > ANSWER_EXCERPT ? `${answer.slice(0, ANSWER_EXCERPT).replace(/\s+\S*$/, "")}…` : answer,
      rank,
      sources: sources.length,
    });
  }
  return {
    total: count(r.total_count) || prompts.length,
    offset: count(r.offset ?? r.current_offset),
    prompts,
  };
}
