/**
 * The "link opportunities" engine: for every indexed page, work out the 2–4 phrases
 * it is ABOUT, then look for those phrases sitting in the body text of other indexed
 * pages that don't link to it yet. Each hit becomes a suggestion carrying the exact
 * sentence, so the user can see why before accepting.
 *
 * Entirely local — no AI, no API calls — because this runs over every page pair on the
 * site and has to be fast and free. (The AI auto-linker in /api/internal-links/autolink
 * is the opposite trade-off: one paragraph, one LLM call.)
 */

import type { IlEdgeSeed, IlPageSeed } from "./build";
import type { IlCrawledPage } from "./crawl";
import type { IlSuggestion } from "./types";

/** Everything this engine emits explains itself, so `reason` is required here. */
export type IlLinkOpportunity = IlSuggestion & { reason: string };

export interface IlSuggestOptions {
  /** Max suggestions pointing at any one target page. */
  perTarget?: number;
  /** Max suggestions asking any one source page to add links. */
  perSource?: number;
  max?: number;
}

/** Words too generic to be an anchor or a topic signal. */
const STOPWORDS = new Set(
  "the a an of for to and or in on at by with your you our we it is are be as that this these those how what why best top guide tips ways complete ultimate explained vs review reviews get make use using can will more most when where who which from into out about over under they them their its also than then 2023 2024 2025 2026".split(
    /\s+/,
  ),
);

/** Title noise that survives the stopword pass because it's multi-word or punctuation. */
const TITLE_NOISE_RE = /\b(how to|the|a|an|guide|explained|best|top|tips|ways|complete|ultimate)\b/gi;

const DEFAULT_PER_TARGET = 8;
const DEFAULT_PER_SOURCE = 5;
const DEFAULT_MAX = 3_000;
/** Below this much body text a page has nothing worth matching against. */
const MIN_SOURCE_CONTENT = 60;
const MAX_PHRASES_PER_TARGET = 4;

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The bi-/tri-grams that repeat in a body of text. Requiring count >= 2 is what
 * separates a topic from a passing mention.
 */
function topPhrases(text: string, extraStopwords: Set<string>, limit: number): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w) && !extraStopwords.has(w));
  if (words.length < 4) return [];

  const counts = new Map<string, number>();
  for (let i = 0; i < words.length - 1; i++) {
    const bigram = `${words[i]} ${words[i + 1]}`;
    counts.set(bigram, (counts.get(bigram) ?? 0) + 1);
    if (i < words.length - 2) {
      const trigram = `${bigram} ${words[i + 2]}`;
      counts.set(trigram, (counts.get(trigram) ?? 0) + 1);
    }
  }

  return [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit)
    .map(([phrase]) => phrase);
}

/** Public wrapper — /api/internal-links/analyze uses this to preview an article's topics. */
export function extractKeywords(text: string, brand: string[], limit = 10): string[] {
  return topPhrases(text, new Set(brand.map((b) => b.toLowerCase())), limit);
}

/**
 * The distinctive words in a property's domain ("mailflow" from mailflow.example).
 * They're stripped from titles and phrases — every page mentions the brand, so it
 * carries no topical signal and makes a terrible anchor.
 */
export function brandTokens(property: string): string[] {
  try {
    return new URL(property.startsWith("http") ? property : `https://${property.replace(/^sc-domain:/, "")}`).host
      .replace(/^www\./, "")
      .split(".")
      .filter((token) => token.length > 2 && !["com", "net", "org", "io", "co", "app"].includes(token));
  } catch {
    return [];
  }
}

/**
 * What a page is about, best signal first: its top Search Console query, then its
 * de-branded title, then repeated phrases from the body. Substrings of an already
 * picked phrase are skipped so we don't suggest "email marketing" and "email
 * marketing guide" for the same page.
 */
function targetPhrases(page: IlPageSeed, content: string, brand: Set<string>): string[] {
  const candidates: string[] = [];

  const topQuery = (page.topQuery || "").trim().toLowerCase();
  if (topQuery.length >= 4 && topQuery.split(" ").length <= 6) candidates.push(topQuery);

  let title = (page.title || "").toLowerCase();
  for (const token of brand) {
    if (token.length > 2) title = title.replace(new RegExp(`\\b${escapeRegex(token)}\\b`, "gi"), " ");
  }
  title = title
    .replace(/[—|:–]/g, " ")
    .replace(/\b\d+\b/g, " ")
    .replace(TITLE_NOISE_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  const titleWords = title.split(" ").filter((w) => w.length > 2 && !STOPWORDS.has(w));
  if (titleWords.length >= 2) candidates.push(titleWords.slice(0, 4).join(" "));

  candidates.push(...topPhrases(content, brand, 3));

  const picked: string[] = [];
  for (const candidate of candidates) {
    const phrase = candidate.trim();
    if (phrase.length < 5) continue;
    if (phrase.split(" ").length < 2) continue;
    if (picked.some((p) => p.includes(phrase) || phrase.includes(p))) continue;
    picked.push(phrase);
    if (picked.length >= MAX_PHRASES_PER_TARGET) break;
  }
  return picked;
}

/**
 * The sentence around the first occurrence of `phrase`, with ellipses where it was cut.
 * The word-boundary guard is \p{L}-based rather than \b so it works on accented text.
 */
function findContext(content: string, phrase: string): string | null {
  const match = new RegExp(`(^|[^\\p{L}])(${escapeRegex(phrase)})([^\\p{L}]|$)`, "iu").exec(content);
  if (!match || match.index == null) return null;
  const at = match.index + match[1].length;
  const from = Math.max(0, at - 90);
  const to = Math.min(content.length, at + phrase.length + 120);
  let snippet = content.slice(from, to).trim();
  if (from > 0) snippet = "…" + snippet;
  if (to < content.length) snippet += "…";
  return snippet;
}

/**
 * Every (source page, target page) pair where the source already talks about the
 * target's topic but doesn't link to it.
 *
 * Scoring rewards longer anchors (more specific = more useful) and pages that are
 * link-starved: `0.25 / (existing in-content inlinks + 1)`, so the first inbound link
 * to a page outranks the ninth link to a hub. Capped at 0.99 — nothing is certain.
 */
export function buildSuggestions(
  pages: IlPageSeed[],
  edges: IlEdgeSeed[],
  crawled: Map<string, IlCrawledPage>,
  brand: string[],
  opts: IlSuggestOptions = {},
): IlLinkOpportunity[] {
  const perTarget = opts.perTarget ?? DEFAULT_PER_TARGET;
  const perSource = opts.perSource ?? DEFAULT_PER_SOURCE;
  const max = opts.max ?? DEFAULT_MAX;

  const brandSet = new Set(brand.map((b) => b.toLowerCase()));
  const indexed = pages.filter((p) => p.indexed);
  const alreadyLinked = new Set(edges.map((e) => `${e.source}\0${e.target}`));

  const contextualInlinks = new Map<string, number>();
  for (const edge of edges) {
    if (edge.placement === "content" && !edge.nofollow) {
      contextualInlinks.set(edge.target, (contextualInlinks.get(edge.target) ?? 0) + 1);
    }
  }

  const phrasesByTarget = new Map<string, string[]>();
  for (const page of indexed) {
    phrasesByTarget.set(page.url, targetPhrases(page, crawled.get(page.url)?.content ?? "", brandSet));
  }

  // Per-source budget so one long article isn't asked to add forty links.
  const usedPerSource = new Map<string, number>();
  const suggestions: IlLinkOpportunity[] = [];

  for (const target of indexed) {
    const phrases = phrasesByTarget.get(target.url) ?? [];
    if (!phrases.length) continue;

    let addedForTarget = 0;
    for (const source of indexed) {
      if (addedForTarget >= perTarget || suggestions.length >= max) break;
      if (source.url === target.url) continue;
      if (alreadyLinked.has(`${source.url}\0${target.url}`)) continue;
      if ((usedPerSource.get(source.url) ?? 0) >= perSource) continue;

      const sourcePage = crawled.get(source.url);
      if (!sourcePage || sourcePage.content.length < MIN_SOURCE_CONTENT) continue;

      let hit: { phrase: string; context: string } | null = null;
      for (const phrase of phrases) {
        const context = findContext(sourcePage.content, phrase);
        if (context) {
          hit = { phrase, context };
          break;
        }
      }
      if (!hit) continue;

      const scarcity = 1 / ((contextualInlinks.get(target.url) ?? 0) + 1);
      const score = Math.min(0.99, 0.55 + Math.min(0.24, 0.07 * hit.phrase.split(" ").length) + 0.25 * scarcity);

      suggestions.push({
        targetUrl: target.url,
        sourceUrl: source.url,
        direction: "inlink",
        anchor: hit.phrase,
        context: hit.context,
        score: Math.round(100 * score) / 100,
        reason: "This page covers the topic but doesn't link to it",
      });
      usedPerSource.set(source.url, (usedPerSource.get(source.url) ?? 0) + 1);
      addedForTarget++;
    }
  }

  return suggestions.sort((a, b) => b.score - a.score).slice(0, max);
}
