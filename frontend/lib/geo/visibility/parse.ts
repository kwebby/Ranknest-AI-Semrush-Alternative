/**
 * One parser per platform, each turning a DataForSEO answer into the few facts a run keeps
 * (CheckFacts): was there an answer, is your domain a cited source and where, are you named, which
 * domains are cited, a short excerpt — plus ChatGPT's fan-out queries, brand entities and retrieved
 * pool (`g`, for Grounding) and the AI Overviews check's organic rank. The raw answer is never stored.
 *
 * Built against the response shapes DataForSEO documents (__tests__/fixtures holds made-up samples of
 * them). Real payloads can differ from the docs, so every field is optional here and nothing throws: an answer the parser cannot read is an
 * answer with no sources, never a failed run.
 *
 * Google AI Mode is read by lib/serp/aimode.ts (parseAiMode / citationsOf, shared with the SERP
 * Analyzer, AI Responses and writing research); ./aimode-facts.ts turns its answer into facts.
 */

import { normalizeDomain } from "@/lib/geo/aivis-demo";
import { ownsHost } from "@/lib/geo/owns";
import type { CheckFacts, CitedDomain, PoolFacts } from "./types";

/** Whose presence an answer is checked for. */
export interface Who {
  domain: string;
  brand: string;
  /** The brand as a word, any case or spacing ("harbor lane" matches "HarborLane"); null for a 1–2 letter brand. */
  re: RegExp | null;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A host as the report compares it: no scheme, no www., no port, no trailing dot ("kelmio.example." and "kelmio.example:8443" are kelmio.example). */
export function hostKey(raw: string): string {
  return normalizeDomain(String(raw ?? "")).replace(/:\d+$/, "").replace(/\.+$/, "");
}

export function whoOf(domain: string, brand: string): Who {
  const d = hostKey(domain);
  const words = brand.toLowerCase().split(/[\s_-]+/).filter(Boolean);
  const re = words.join("").length >= 3 ? new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escapeRe).join("[\\s_-]*")}(?![\\p{L}\\p{N}])`, "iu") : null;
  return { domain: d, brand: brand.trim() || d, re };
}

const EXCERPT_MAX = 240;
const DOMAINS_MAX = 30;
const YOUR_URLS_MAX = 5;
/** What one answer may store, however hostile the payload: a 100 KB URL or 5,000 sources stay small. */
const URL_MAX = 300;
const DOMAIN_MAX = 120;
const LIST_ITEM_MAX = 150;

const clip = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);

/**
 * A cited source is a web page: an http(s) URL (a "javascript:…" or "data:…" one is dropped, never
 * stored to be rendered as a link later) on a host name made of letters, digits, dots and hyphens.
 */
const isWebSource = (rawUrl: string, url: string, domain: string): boolean =>
  (!rawUrl.trim() || /^https?:\/\//i.test(url)) && /^[\p{L}\p{N}.-]+$/u.test(domain);

/** Google's own links in a Google answer (shopping, maps, more searches): not a competitor, not a citation. */
const GOOGLE_OWN = /(^|\.)(google\.[a-z.]+|gstatic\.com|googleusercontent\.com|googleapis\.com|googlesyndication\.com|g\.co|goo\.gl)$/i;
export const isGoogleOwn = (host: string): boolean => GOOGLE_OWN.test(hostKey(host));

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

/**
 * A cited URL as the report groups it: tracking parameters (ChatGPT appends utm_source=chatgpt.com
 * to every source) and text fragments (AI Overviews link "#:~:text=…") removed, so one page is one row.
 */
export function cleanUrl(url: string): string {
  const raw = String(url ?? "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) if (/^utm_/i.test(key)) u.searchParams.delete(key);
    return u.toString();
  } catch {
    return raw.replace(/#:~:text=.*$/, "");
  }
}

/**
 * ChatGPT's own mark-up for a thing it names, as DataForSEO passes it on:
 * U+E200 entity U+E202 ["brand","Kelmio Court"] U+E201. The user reads the name; any other mark of that
 * private range goes. Bounded quantifiers, so a hostile answer costs nothing.
 */
export function withEntityNames(text: string): string {
  return String(text ?? "")
    .replace(/\uE200?entity\uE202?\["[^"\]]{1,40}","([^"\]]{1,200})"[^\]]{0,200}\]\uE201?/g, "$1")
    .replace(/[\uE200-\uE2FF]/g, "");
}

/** Markdown to plain text for the excerpt: images and link targets dropped, emphasis unwrapped. */
export function plainText(markdown: string): string {
  return withEntityNames(markdown)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[\[(\d+)\]\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|]+/g, " ")
    .replace(/\\n|\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Around the first mention of the brand when there is one (that is the sentence the user wants), else the start. */
export function excerptOf(text: string, who: Who): string {
  const plain = plainText(text);
  if (plain.length <= EXCERPT_MAX) return plain;
  const at = who.re ? plain.search(who.re) : -1;
  const domainAt = at < 0 && who.domain ? plain.toLowerCase().indexOf(who.domain) : at;
  const start = domainAt > 80 ? domainAt - 80 : 0;
  // Never half an emoji: Postgres refuses JSONB with one, and the paid answer it's in.
  const cut = plain.slice(start, start + EXCERPT_MAX).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "").trim();
  return `${start > 0 ? "…" : ""}${cut}${start + EXCERPT_MAX < plain.length ? "…" : ""}`;
}

export interface SourceIn {
  url?: string | null;
  domain?: string | null;
}

/**
 * The facts every platform shares, from the answer's text and its sources in order. A source's
 * position is its 1-based place among the answer's distinct URLs; a domain's is its first source's.
 */
export function factsOf(input: { answered: boolean; text: string; sources: SourceIn[]; who: Who; brands?: string[]; dropGoogle?: boolean }): CheckFacts {
  const { who } = input;
  const urls: { url: string; domain: string }[] = [];
  const seen = new Set<string>();
  for (const s of input.sources) {
    if (!s || typeof s !== "object") continue;
    const rawUrl = typeof s.url === "string" ? s.url : "";
    const url = clip(cleanUrl(rawUrl), URL_MAX);
    const domain = clip(hostKey(String((typeof s.domain === "string" && s.domain) || hostOf(rawUrl) || "")), DOMAIN_MAX);
    const id = url || domain;
    if (!id || !domain || !domain.includes(".") || seen.has(id)) continue;
    if (!isWebSource(rawUrl, url, domain)) continue;
    seen.add(id);
    urls.push({ url, domain });
  }
  const domains: CitedDomain[] = [];
  const byDomain = new Set<string>();
  const yours: string[] = [];
  let position: number | null = null;
  urls.forEach((u, i) => {
    if (who.domain && ownsHost(who.domain, u.domain)) {
      if (position == null) position = i + 1;
      if (u.url && yours.length < YOUR_URLS_MAX && !yours.includes(u.url)) yours.push(u.url);
    }
    // Google's own links (shopping cards, more searches) keep their place in the answer's order — positions
    // stay the reader's (lib/serp/aimode citationsOf) — but are never a "competitor" or a share of citations.
    if (input.dropGoogle && isGoogleOwn(u.domain)) return;
    if (!byDomain.has(u.domain) && domains.length < DOMAINS_MAX) {
      byDomain.add(u.domain);
      domains.push({ d: u.domain, p: i + 1, u: u.url });
    }
  });
  const text = String(input.text ?? "");
  const brandFold = who.brand.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const namedByEntity =
    brandFold.length >= 3 && (input.brands ?? []).some((b) => String(b).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") === brandFold);
  // The domain as a word of its own: "x.co" is not in "box.com", "kelmio.example" is in "kelmio.example/blog".
  const domainRe = who.domain ? new RegExp(`(?<![\\p{L}\\p{N}.-])${escapeRe(who.domain)}(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])`, "iu") : null;
  // In the answer's words, its links' targets removed: "[this list](https://rival.com/best-kelmio-alternatives)"
  // doesn't name Kelmio, and a citation carried as a link is a citation, not a name. Results saved before this
  // keep what they were judged as (their answers aren't kept): a re-check of the keyword replaces them.
  const words = plainText(text);
  const mentioned = (who.re?.test(words) ?? false) || (domainRe?.test(words) ?? false) || namedByEntity;
  const answered = input.answered && (words.length > 0 || urls.length > 0);
  return {
    a: answered,
    c: position != null,
    m: answered && mentioned,
    p: position,
    y: yours,
    d: domains,
    x: answered ? excerptOf(text, who) : "",
  };
}

/** A parsed task that never produced an answer ("No Search Results", or an answer we could not read). */
export const noAnswer = (): CheckFacts => ({ a: false, c: false, m: false, p: null, y: [], d: [], x: "" });

const arr = <T = Record<string, unknown>>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
/** Only the object entries of a list: a null or a number among DataForSEO's items is skipped, never read. */
const objs = (v: unknown): Record<string, unknown>[] => arr<unknown>(v).filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x));
const srcOf = (s: Record<string, unknown>): SourceIn => ({ url: str(s.url), domain: str(s.domain) });
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** tasks[0].result[0] from an envelope, a task, or the result object itself. */
export function firstResult(raw: unknown): Record<string, unknown> | null {
  const o = obj(raw);
  if (!o) return null;
  if (Array.isArray(o.tasks)) return firstResult(o.tasks[0]);
  if ("result" in o && (Array.isArray(o.result) || o.result === null)) return obj(arr(o.result)[0]);
  return o;
}

/* ───────────────────────────── Google AI Overviews (organic SERP) ───────────────────────────── */

/**
 * serp/google/organic task_get/advanced with load_async_ai_overview: the `ai_overview` item's
 * references (top-level, then each element's), its markdown, and — the reason this check is a SERP
 * call — your organic rank in the top 10. No `ai_overview` item = Google showed none for the query.
 */
export function parseAiOverview(raw: unknown, who: Who): CheckFacts {
  const result = firstResult(raw);
  if (!result) return noAnswer();
  const items = objs(result.items);
  const organic = items.find((i) => i.type === "organic" && who.domain && ownsHost(who.domain, hostKey(str(i.domain) || hostOf(str(i.url)))));
  const rank = organic ? Number(organic.rank_group) || null : null;
  const rankFields = { r: rank, ru: organic ? clip(cleanUrl(str(organic.url)), URL_MAX) || null : null };
  const ao = items.find((i) => i.type === "ai_overview");
  if (!ao) return { ...noAnswer(), ...rankFields };
  const sources: SourceIn[] = objs(ao.references).map(srcOf);
  for (const el of objs(ao.items)) sources.push(...objs(el.references).map(srcOf));
  const text = str(ao.markdown) || objs(ao.items).map((el) => str(el.text) || str(el.markdown)).join(" ");
  return { ...factsOf({ answered: true, text, sources, who, dropGoogle: true }), ...rankFields };
}

/* ───────────────────────────── ChatGPT (LLM Scraper) ───────────────────────────── */

/**
 * ai_optimization/chat_gpt/llm_scraper task_get/advanced: the answer's `sources` — top-level AND every
 * item's (a navigation list can cite a page the top-level list leaves out), `markdown`,
 * `fan_out_queries` (kept: content ideas) and `brand_entities` (a brand ChatGPT names counts as a
 * mention even when the text spells it differently).
 */
export function parseChatGpt(raw: unknown, who: Who): CheckFacts {
  const result = firstResult(raw);
  if (!result) return noAnswer();
  const items = objs(result.items);
  const sources = [...objs(result.sources), ...items.flatMap((i) => objs(i.sources))].map(srcOf);
  const text = str(result.markdown) || items.map((i) => str(i.markdown)).join("\n");
  const brands = [...objs(result.brand_entities), ...items.flatMap((i) => objs(i.brand_entities))]
    .map((b) => clip(str(b.title).trim(), LIST_ITEM_MAX))
    .filter(Boolean);
  const uniqueBrands = [...new Set(brands)].slice(0, 20);
  const fanOut = [...new Set(arr<unknown>(result.fan_out_queries).filter((q): q is string => typeof q === "string").map((q) => clip(q.trim(), LIST_ITEM_MAX)).filter(Boolean))].slice(0, 20);
  const facts = factsOf({ answered: !!(text || sources.length), text, sources, who, brands: uniqueBrands });
  return { ...facts, f: fanOut, b: uniqueBrands, g: poolOf(objs(result.search_results).map(srcOf), facts.d, who) };
}

const POOL_OTHERS_MAX = 20;

/**
 * The retrieved pool (`search_results`: "all web search outputs the model retrieved … including
 * duplicates and unused entries"), compacted: its size, your URLs in it, and the domains in it the
 * answer did not cite. Always set on a ChatGPT answer — n = 0 says "ChatGPT reported no search
 * results", which the grounding view must tell apart from a check made before the pool was kept
 * (no `g` at all). An answer can cite pages that are not in its search_results, so a cited page
 * is never inferred to be outside the pool from this list alone.
 */
export function poolOf(results: SourceIn[], cited: CitedDomain[], who: Who): PoolFacts {
  const citedDomains = new Set(cited.map((d) => d.d));
  const seen = new Set<string>();
  const yours: string[] = [];
  const others: string[] = [];
  for (const s of results) {
    const rawUrl = typeof s.url === "string" ? s.url : "";
    const url = clip(cleanUrl(rawUrl), URL_MAX);
    const domain = clip(hostKey(String((typeof s.domain === "string" && s.domain) || hostOf(rawUrl) || "")), DOMAIN_MAX);
    const id = url || domain;
    if (!id || !domain || !domain.includes(".") || seen.has(id)) continue;
    if (!isWebSource(rawUrl, url, domain)) continue;
    seen.add(id);
    if (who.domain && ownsHost(who.domain, domain) && yours.length < YOUR_URLS_MAX && !yours.includes(id)) yours.push(id);
    if (!citedDomains.has(domain) && !others.includes(domain) && others.length < POOL_OTHERS_MAX) others.push(domain);
  }
  return { n: seen.size, y: yours, o: others };
}

/* ───────────────────────────── Gemini (LLM Scraper) ───────────────────────────── */

/** ai_optimization/gemini/llm_scraper task_get/advanced: `sources` (top-level, then per item) and `markdown`. */
export function parseGemini(raw: unknown, who: Who): CheckFacts {
  const result = firstResult(raw);
  if (!result) return noAnswer();
  const items = objs(result.items);
  const sources = [...objs(result.sources), ...items.flatMap((i) => objs(i.sources))].map(srcOf);
  const text = str(result.markdown) || items.map((i) => str(i.markdown)).join("\n");
  return factsOf({ answered: !!(text || sources.length), text, sources, who });
}

/* ───────────────────────────── Claude / Perplexity (LLM Responses) ───────────────────────────── */

/**
 * lib/dataforseo/llm.ts llmResponse's answer: its text and the sources its web search cited, in order —
 * and its `fan_out_queries` (kept as ChatGPT's are: Query Fan-Out records them for the keyword).
 */
export function parseLlmAnswer(answer: { answer?: string; sources?: { url?: string; title?: string }[]; fanOut?: unknown } | null | undefined, who: Who): CheckFacts {
  if (!answer) return noAnswer();
  const text = String(answer.answer ?? "");
  const sources = arr<{ url?: unknown } | null>(answer.sources).map((s) => ({ url: typeof s?.url === "string" ? s.url : "", domain: "" }));
  const facts = factsOf({ answered: !!(text || sources.length), text, sources, who });
  const fanOut = [...new Set(arr<unknown>(answer.fanOut).filter((q): q is string => typeof q === "string").map((q) => clip(q.trim(), LIST_ITEM_MAX)).filter(Boolean))].slice(0, 20);
  return fanOut.length ? { ...facts, f: fanOut } : facts;
}
