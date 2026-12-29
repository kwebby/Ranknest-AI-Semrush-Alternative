/**
 * DataForSEO's search_mentions, top_mentioned_brands and historical answers as what the app keeps.
 * Pure and client-safe. Built against the shapes DataForSEO documents (./__tests__/fixtures holds made-up
 * samples of them), which contradict themselves in places: the table says `current_offset` and the
 * JSON `offset`; the table's monthly_searches is a list and a Help Center example's an object keyed by
 * month; fan_out_queries' sub-fields are undefined and that example's a list of strings. So every field
 * is optional and nothing throws: what cannot be read is left out, never a failed run.
 *
 * Everything here came from the web and from a model: it is clipped, its control characters are
 * removed (Postgres refuses a NUL in text or JSONB), and links are kept only when they are web pages.
 */

import { keywordKey } from "@/lib/geo/visibility/keywords";
import { excerptOf, hostKey, plainText, withEntityNames, type Who } from "@/lib/geo/visibility/parse";
import { ownsHost } from "@/lib/geo/owns";
import { webUrl } from "@/lib/geo/grounding/url";
import type { MentionBrandEntity, MentionMonth, MentionPlatform, MentionRecord, MentionSource, MonthlySearch, NamedBrand } from "./types";

/** What one row may store, however long the answer. */
export const CLIP = { question: 700, answer: 6000, title: 200, text: 300, url: 800, domain: 120, sources: 15, results: 15, brands: 30, brand: 120, category: 60, fanOut: 20, query: 200, months: 24, model: 80 };

type Obj = Record<string, unknown>;
const objs = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x): x is Obj => !!x && typeof x === "object" && !Array.isArray(x)) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
/**
 * No half an emoji: a clip can cut a surrogate pair, and Postgres refuses the whole batch of JSONB (a
 * paid run's rows) over one lone surrogate.
 */
export const wellFormed = (text: string): string => text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");
/** Text safe to store: no control characters (newlines kept where asked), clipped. */
function safe(v: unknown, max: number, keepLines = false): string {
  const text = str(v).replace(keepLines ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g : /[\u0000-\u001f\u007f]+/g, keepLines ? "" : " ").trim();
  return wellFormed(text.length > max ? text.slice(0, max) : text);
}
const int = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.min(2_147_483_647, Math.round(n))) : null;
};

/** "2025-11-09 04:05:50 +00:00" as an ISO time; null when it is not a date. */
export function isoOf(v: unknown): string | null {
  const raw = str(v).trim();
  if (!raw) return null;
  const at = Date.parse(raw.replace(/^(\d{4}-\d{2}-\d{2}) /, "$1T").replace(/ ?([+-]\d{2}):?(\d{2})$/, "$1:$2"));
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** The list ([{year, month, search_volume}]) or the object ({"2026-05": 4957}), oldest month first. */
export function monthlyOf(v: unknown): MonthlySearch[] {
  const out: MonthlySearch[] = [];
  for (const m of objs(v)) {
    const year = int(m.year);
    const month = int(m.month);
    const volume = int(m.search_volume ?? m.volume);
    if (year && month && month <= 12 && volume != null) out.push({ year, month, volume });
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, n] of Object.entries(v as Obj)) {
      const hit = /^(\d{4})-(\d{1,2})/.exec(k);
      const volume = int(n);
      if (hit && volume != null) out.push({ year: Number(hit[1]), month: Number(hit[2]), volume });
    }
  }
  return out.sort((a, b) => a.year - b.year || a.month - b.month).slice(-CLIP.months);
}

/** A list of strings, or of objects with the query under some name: the docs leave the sub-fields undefined. */
export function fanOutOf(v: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const q of Array.isArray(v) ? v : []) {
    const text = safe(typeof q === "string" ? q : str((q as Obj | null)?.query ?? (q as Obj | null)?.text ?? (q as Obj | null)?.keyword ?? (q as Obj | null)?.q), CLIP.query);
    const key = keywordKey(text);
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(text);
    }
    if (out.length >= CLIP.fanOut) break;
  }
  return out;
}

function sourcesOf(v: unknown, domain: string, max: number): MentionSource[] {
  const out: MentionSource[] = [];
  objs(v).forEach((s, i) => {
    const url = webUrl(s.url).slice(0, CLIP.url);
    // A link that isn't a web page ("javascript:…") isn't a source, whatever its domain field claims.
    if (!url && str(s.url).trim()) return;
    let host = hostKey(str(s.domain));
    if (!host && url) {
      try {
        host = hostKey(new URL(url).hostname);
      } catch {
        host = "";
      }
    }
    // A source with only a domain still counts.
    if (!url && !host) return;
    out.push({
      url,
      domain: safe(host, CLIP.domain),
      title: safe(s.title ?? s.source_name, CLIP.title),
      // `position` was the legacy endpoints' name for it.
      rank: int(s.rank ?? s.position) ?? i + 1,
      text: safe(s.snippet ?? s.description, CLIP.text),
      you: !!host && ownsHost(domain, host),
    });
  });
  return out.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0)).slice(0, max);
}

function brandsOf(v: unknown): MentionBrandEntity[] {
  const list = Array.isArray(v) ? v : [];
  const out: MentionBrandEntity[] = [];
  list.forEach((b, i) => {
    const o = (b ?? {}) as Obj;
    const title = safe(typeof b === "string" ? b : o.title ?? o.name, CLIP.brand);
    if (title) out.push({ title, category: safe(o.category, CLIP.category), rank: int(o.rank) ?? i + 1 });
  });
  return out.slice(0, CLIP.brands);
}

/**
 * The answer, clipped. A mention past the clip would be lost from the very thing the row is for, so a
 * long answer keeps its start and the part around the first mention.
 */
export function clipAnswer(raw: unknown, who: Who): string {
  const answer = safe(typeof raw === "string" ? withEntityNames(raw) : raw, 200_000, true);
  if (answer.length <= CLIP.answer) return answer;
  const lower = answer.toLowerCase();
  const brandAt = who.re ? answer.search(who.re) : -1;
  const at = brandAt >= 0 ? brandAt : who.domain ? lower.indexOf(who.domain) : -1;
  if (at < 0 || at < CLIP.answer - 600) return wellFormed(answer.slice(0, CLIP.answer));
  const head = Math.floor(CLIP.answer / 2);
  return wellFormed(`${answer.slice(0, head)}\n…\n${answer.slice(Math.max(head, at - 500), Math.max(head, at - 500) + CLIP.answer - head - 3)}`);
}

/** One item, or null when it has no question to file it under. */
export function recordOf(item: Obj, fallback: MentionPlatform, who: Who): MentionRecord | null {
  const question = safe(item.question, CLIP.question);
  const fkey = keywordKey(question);
  if (!fkey) return null;
  const platform: MentionPlatform = item.platform === "chat_gpt" || item.platform === "google" ? item.platform : fallback;
  const sources = sourcesOf(item.sources, who.domain, 200);
  const searchResults = sourcesOf(item.search_results, who.domain, 200);
  const cited = sources.find((s) => s.you) ?? null;
  const brandEntities = brandsOf(item.brand_entities);
  const answerText = plainText(str(item.answer));
  const named = !!who.re && (who.re.test(answerText) || brandEntities.some((b) => who.re!.test(b.title)));
  return {
    fkey,
    question,
    platform,
    model: safe(item.model_name, CLIP.model),
    locationCode: int(item.location_code) ?? 2840,
    languageCode: safe(item.language_code, 12) || "en",
    aiSearchVolume: int(item.ai_search_volume),
    monthly: monthlyOf(item.monthly_searches),
    firstResponseAt: isoOf(item.first_response_at),
    lastResponseAt: isoOf(item.last_response_at),
    webSearch: typeof item.is_web_search_based === "boolean" ? item.is_web_search_based : null,
    citedUrl: cited ? cited.url || `https://${cited.domain}` : null,
    citedRank: cited?.rank ?? null,
    named,
    read: searchResults.some((s) => s.you),
    // Your own entries are kept past the clip: a row must never lose the source that makes it yours.
    sources: keepYours(sources, CLIP.sources),
    searchResults: keepYours(searchResults, CLIP.results),
    brandEntities,
    fanOut: fanOutOf(item.fan_out_queries),
    answer: clipAnswer(item.answer, who),
    excerpt: safe(excerptOf(str(item.answer), who), 300),
  };
}

const keepYours = (list: MentionSource[], max: number): MentionSource[] => {
  if (list.length <= max) return list;
  const head = list.slice(0, max);
  const yours = list.slice(max).filter((s) => s.you).slice(0, 3);
  return yours.length ? [...head.slice(0, max - yours.length), ...yours] : head;
};

export interface SearchPage {
  total: number;
  got: number;
  records: MentionRecord[];
}

/** One search_mentions result. Accepts `offset` and `current_offset`; `total_count` may be missing. */
export function parseSearch(result: unknown, platform: MentionPlatform, who: Who): SearchPage {
  const r = (result ?? {}) as Obj;
  const items = objs(r.items);
  const records = items.map((item) => recordOf(item, platform, who)).filter((x): x is MentionRecord => !!x);
  return { total: int(r.total_count) ?? items.length, got: items.length, records };
}

/**
 * One row per question × platform × market: a question can come back once per model. The row that
 * cites you wins, then the one that names you, then the newest answer.
 */
export function bestPerQuestion(records: MentionRecord[]): MentionRecord[] {
  const rank = (r: MentionRecord) => (r.citedUrl ? 2 : r.named ? 1 : 0);
  const byKey = new Map<string, MentionRecord>();
  for (const r of records) {
    const key = `${r.platform}|${r.locationCode}|${r.languageCode}|${r.fkey}`;
    const prev = byKey.get(key);
    if (!prev || rank(r) > rank(prev) || (rank(r) === rank(prev) && (r.lastResponseAt ?? "") > (prev.lastResponseAt ?? ""))) byKey.set(key, r);
  }
  return [...byKey.values()];
}

/** top_mentioned_brands: each item's `brand` and its `total`, else its platform facet. Most mentioned first. */
export function parseBrands(result: unknown, who: Who): NamedBrand[] {
  const out: NamedBrand[] = [];
  for (const item of objs((result as Obj | null)?.items)) {
    const brand = safe(item.brand ?? item.key, CLIP.brand);
    if (!brand) continue;
    const total = (item.total ?? {}) as Obj;
    const facet = objs(item.platform);
    const mentions = int(total.mentions) ?? facet.reduce((sum, f) => sum + (int(f.mentions) ?? 0), 0);
    const aiSearchVolume = int(total.ai_search_volume) ?? facet.reduce((sum, f) => sum + (int(f.ai_search_volume) ?? 0), 0);
    out.push({ brand, mentions, aiSearchVolume, you: !!who.re && who.re.test(brand) });
  }
  return out.sort((a, b) => b.mentions - a.mentions || a.brand.localeCompare(b.brand));
}

/** historical: one row per month, oldest first. */
export function parseHistory(result: unknown): MentionMonth[] {
  const out: MentionMonth[] = [];
  for (const item of objs((result as Obj | null)?.items)) {
    const year = int(item.year);
    const month = int(item.month);
    const m = (item.metrics ?? {}) as Obj;
    if (year && month && month <= 12) out.push({ year, month, mentions: int(m.mentions) ?? 0, aiSearchVolume: int(m.ai_search_volume) ?? 0 });
  }
  return out.sort((a, b) => a.year - b.year || a.month - b.month);
}
