/**
 * Where AI Visibility tracking gets its keywords, and the pure rules that shape the set.
 *
 * AI answers can only be checked one query at a time (no AI Mode database to look a domain up
 * in), so the keywords come first:
 *
 * - Search Console, for the header property's own site: EVERY query it reports —
 *    dimension `query` only, rowLimit 25,000, paging with startRow until a short
 *    page. Google hides rare queries for privacy, so "every keyword" is every keyword Search
 *    Console reports, and caps a site at 50,000 rows a day per search type.
 *  - DataForSEO Labs Ranked Keywords, for a competitor or a site without Search Console (paid,
 *    asked first): paged 1,000 at a time to the count the user asked for, with
 *    `ai_overview_reference` in item_types so the keywords whose AI Overview already cites the
 *    target come along (kept as `aioCited`).
 *  - The questions the old AI Visibility report found (free, from its saved report).
 *  - A pasted list.
 *
 * Exact duplicates (case, width, spacing) merge into one keyword; branded queries are tagged,
 * never dropped — they cite you trivially, so the user filters them, the app does not.
 *
 * The I/O (Google, DataForSEO) is passed in, so tests drive the paging with fixtures.
 */

import type { SearchAnalyticsRow } from "@/lib/gsc/types";
import type { KeywordFilter, KeywordSource, Selection, VisKeyword } from "./types";

/** AI Mode's keyword limit (the strictest of the platforms; ChatGPT allows 2,000). */
export const KEYWORD_MAX_CHARS = 700;
/** Search Console's page size, and its cap per site, day and search type. */
export const GSC_PAGE_ROWS = 25_000;
export const GSC_MAX_ROWS = 50_000;
/** Labs Ranked Keywords pages at most 1,000 items per call. */
export const LABS_PAGE_ITEMS = 1000;
/** The most keywords one set keeps (Search Console's own daily cap, plus room for the other sources). */
export const SET_MAX_KEYWORDS = 60_000;

/** The matching key: NFKC, lower case, whitespace collapsed. "Best  SEO" and "best seo" are one keyword. */
export function keywordKey(text: string): string {
  return String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** The display text: trimmed, spaces collapsed, clipped to what every platform accepts. */
export function cleanKeyword(text: string): string {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, KEYWORD_MAX_CHARS);
}

/** The words of a keyword, lower case: "Kelmio.example login" → ["kelmio", "com", "login"]. */
const tokens = (text: string): string[] => keywordKey(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Everyday words that are also brand names. As a lone brand word they would tag "square footage
 * calculator" branded for square.com and "notion of time" for notion.so, so they count only as part
 * of the domain ("notion so", "square com") or as a term the user added on the Keywords tab.
 */
const EVERYDAY = new Set(
  (
    "app apps sea square linear notion box zoom slack stripe shop store stores target apple amazon pages page word words mail home homes web site " +
    "sites link links cloud data code design studio labs lab hub base flow form forms blog news health care money bank pay cash card cards buy sell " +
    "deal deals book books music video videos photo photos travel trip food fit fitness gym car cars auto house plan plans task tasks team teams work " +
    "works chat talk call meet mind brain smart simple easy fast best top pro plus one first next new open free get make build grow learn play game " +
    "games art write writer read note notes docs sheet sheets drive loom pitch frame ghost medium discord signal telegram snap booking compass " +
    "robinhood chase capital discover wise affirm sprout buffer later surfer jasper copy quill ring nest bolt spark wave pulse peak summit focus " +
    "vision insight bright clear sharp swift nova atlas orbit apex echo zen bloom craft forge path guide map maps tools tool kit market shopping " +
    "local global digital media social search rank seo ai bot robot planet earth sun moon star stars sky ocean river lake mountain forest garden " +
    "coffee tea wine beer pizza burger bread salt sugar honey green blue red black white gold silver"
  ).split(" "),
);

/**
 * The brand terms a keyword is checked against, as space-separated words: the brand and the
 * domain's first label (with its words joined too, "harborlane"), the domain itself ("kelmio com")
 * and whatever the user added. A lone word under 3 letters, or an everyday word, is not a term on
 * its own (above); the user's own terms always are.
 */
export function brandTermsFor(target: string, brand: string, extra: string[] = []): string[] {
  const host = String(target ?? "").toLowerCase().replace(/^www\./, "");
  const label = (host.split(".")[0] ?? "").replace(/[-_]+/g, " ");
  const terms = new Set<string>();
  const add = (text: string, forced: boolean) => {
    const words = tokens(text);
    const joined = words.join("");
    if (!words.length || joined.length < 3) return;
    if (!forced && EVERYDAY.has(joined)) return;
    terms.add(words.join(" "));
    if (words.length > 1) terms.add(joined);
  };
  add(brand, false);
  add(label, false);
  // The domain written out always counts: "notion.so pricing" is branded even though "notion" alone is not.
  const domainWords = tokens(host);
  if (domainWords.length > 1) terms.add(domainWords.join(" "));
  for (const t of extra) add(t, true);
  return [...terms];
}

/**
 * Branded = a brand term appears as whole words: "kelmio seo" and "Kelmio.example login" for kelmio.example,
 * "harborlane prices" for Harbor Lane — never a substring ("application" is not "app", "seat" is
 * not "sea") and never two words glued ("kelm io" is not "kelmio").
 */
export function isBranded(keyword: string, terms: string[]): boolean {
  const kw = tokens(keyword);
  if (!kw.length) return false;
  return terms.some((term) => {
    const t = term.split(" ").filter(Boolean);
    if (!t.length) return false;
    for (let i = 0; i + t.length <= kw.length; i++) {
      let all = true;
      for (let j = 0; j < t.length; j++) {
        if (kw[i + j] !== t[j]) {
          all = false;
          break;
        }
      }
      if (all) return true;
    }
    return false;
  });
}

/**
 * The language a keyword's script gives away, or null for Latin script (whose language the run's
 * market decides). Good enough to filter by and to skip what a platform cannot answer; it does
 * not tell English from French, and does not pretend to.
 */
export function detectLang(keyword: string): string | null {
  const text = String(keyword ?? "");
  if (/[぀-ヿ]/.test(text)) return "ja";
  if (/[가-힯ᄀ-ᇿ]/.test(text)) return "ko";
  if (/[一-鿿]/.test(text)) return "zh";
  if (/[Ѐ-ӿ]/.test(text)) return "ru";
  if (/[؀-ۿ]/.test(text)) return "ar";
  if (/[֐-׿]/.test(text)) return "he";
  if (/[Ͱ-Ͽ]/.test(text)) return "el";
  if (/[฀-๿]/.test(text)) return "th";
  if (/[ऀ-ॿ]/.test(text)) return "hi";
  return null;
}

/** What one source says about one keyword before it is merged into the set. */
export interface KeywordInput {
  keyword: string;
  source: KeywordSource;
  impressions?: number | null;
  clicks?: number | null;
  position?: number | null;
  volume?: number | null;
  rank?: number | null;
  url?: string | null;
  aioCited?: boolean | null;
}

const n = (v: unknown): number | null => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * Merge inputs into a set (a Map by key, changed in place, also returned). Rules:
 *  - exact duplicates within the inputs merge: Search Console rows sum clicks and impressions and
 *    average position weighted by impressions (Google can return one query in two spellings that
 *    fold the same);
 *  - a source that is fetched again REPLACES what it said before (a refreshed Search Console window
 *    is the new truth, not an addition), other sources' fields are kept;
 *  - `branded` and `lang` are worked out from the text.
 */
export function mergeKeywords(
  set: Map<string, VisKeyword>,
  inputs: KeywordInput[],
  brandTerms: string[],
  opts: { max?: number } = {},
): Map<string, VisKeyword> {
  const max = opts.max ?? SET_MAX_KEYWORDS;
  // Fold this batch first, so a query twice in one Search Console answer sums instead of replacing.
  const batch = new Map<string, KeywordInput & { posWeight: number }>();
  for (const input of inputs) {
    const keyword = cleanKeyword(input.keyword);
    const key = keywordKey(keyword);
    if (!key) continue;
    const prev = batch.get(key);
    const imp = n(input.impressions);
    if (!prev) {
      batch.set(key, { ...input, keyword, posWeight: imp && n(input.position) != null ? imp * Number(input.position) : 0 });
      continue;
    }
    if (input.source === "gsc") {
      const total = (n(prev.impressions) ?? 0) + (imp ?? 0);
      prev.posWeight += imp && n(input.position) != null ? imp * Number(input.position) : 0;
      prev.impressions = total;
      prev.clicks = (n(prev.clicks) ?? 0) + (n(input.clicks) ?? 0);
      prev.position = total ? prev.posWeight / total : (prev.position ?? n(input.position));
    } else {
      prev.volume = n(prev.volume) ?? n(input.volume);
      prev.rank = n(prev.rank) != null && n(input.rank) != null ? Math.min(Number(prev.rank), Number(input.rank)) : (n(prev.rank) ?? n(input.rank));
      prev.url = prev.url || input.url || null;
      prev.aioCited = !!(prev.aioCited || input.aioCited);
    }
  }

  for (const [key, input] of batch) {
    const existing = set.get(key);
    if (!existing && set.size >= max) continue;
    const row: VisKeyword = existing ?? {
      key,
      keyword: input.keyword,
      sources: [],
      branded: isBranded(input.keyword, brandTerms),
      lang: detectLang(input.keyword),
      impressions: null,
      clicks: null,
      position: null,
      checkedImpressions: null,
      volume: null,
      rank: null,
      url: null,
      aioCited: null,
    };
    if (!row.sources.includes(input.source)) row.sources = [...row.sources, input.source];
    if (input.source === "gsc") {
      // Search Console's spelling is the one people typed: it wins the display text.
      row.keyword = input.keyword;
      row.impressions = n(input.impressions) ?? 0;
      row.clicks = n(input.clicks) ?? 0;
      row.position = n(input.position) != null ? Math.round(Number(input.position) * 10) / 10 : null;
    } else if (input.source === "labs") {
      row.volume = n(input.volume);
      row.rank = n(input.rank);
      row.url = input.url || null;
      row.aioCited = input.aioCited ?? null;
    }
    set.set(key, row);
  }
  return set;
}

/**
 * After a Search Console refresh: keywords from Search Console that the new window did not report
 * are marked stale ("not in the latest window") — their numbers are from an earlier window, so they
 * are shown as such and sort after the current ones; reported ones are current again.
 */
export function markGscStale(rows: VisKeyword[], seen: Set<string>): VisKeyword[] {
  return rows.map((r) => (r.sources.includes("gsc") ? { ...r, gscStale: !seen.has(r.key) } : r));
}

/** Re-tag every keyword after the user edits the brand terms. */
export function retagBranded(rows: VisKeyword[], brandTerms: string[]): VisKeyword[] {
  return rows.map((r) => ({ ...r, branded: isBranded(r.keyword, brandTerms) }));
}

/**
 * "Changed" for "re-check keywords whose impressions changed": never checked, or impressions moved
 * by at least 25% and 10 impressions since the last run that included the keyword.
 */
export function impressionsChanged(row: Pick<VisKeyword, "impressions" | "checkedImpressions">): boolean {
  if (row.checkedImpressions == null) return true;
  const now = row.impressions ?? 0;
  const then = row.checkedImpressions;
  const diff = Math.abs(now - then);
  return diff >= 10 && diff >= 0.25 * Math.max(1, then);
}

/** The user's filters. The default (an empty filter) keeps every keyword. */
export function applyFilter(rows: VisKeyword[], filter: KeywordFilter = {}): VisKeyword[] {
  const search = keywordKey(filter.search ?? "");
  const langs = filter.langs?.length ? new Set(filter.langs) : null;
  const sources = filter.sources?.length ? new Set(filter.sources) : null;
  const minImp = Math.max(0, Number(filter.minImpressions) || 0);
  return rows.filter((r) => {
    if (filter.branded === "exclude" && r.branded) return false;
    if (filter.branded === "only" && !r.branded) return false;
    if (minImp && (r.impressions ?? 0) < minImp) return false;
    if (langs && !langs.has(r.lang ?? "latin")) return false;
    if (sources && !r.sources.some((s) => sources.has(s))) return false;
    if (search && !r.key.includes(search)) return false;
    if (filter.changedOnly && !impressionsChanged(r)) return false;
    return true;
  });
}

/**
 * "Top" order: Search Console impressions, then Labs search volume, then clicks; keywords with
 * neither (pasted, found by AI Visibility) after them, in the order they were added.
 */
export function byTop(a: VisKeyword, b: VisKeyword): number {
  return (
    // Keywords no longer in the latest Search Console window go after the current ones.
    Number(!!a.gscStale) - Number(!!b.gscStale) ||
    (b.impressions ?? -1) - (a.impressions ?? -1) ||
    (b.volume ?? -1) - (a.volume ?? -1) ||
    (b.clicks ?? -1) - (a.clicks ?? -1)
  );
}

/** The keywords a run checks: filtered, then the top N or all of them (top 100 by default). */
export function selectKeywords(rows: VisKeyword[], filter: KeywordFilter, selection: Selection): VisKeyword[] {
  const kept = applyFilter(rows, filter);
  const sorted = [...kept].sort(byTop);
  return selection.mode === "all" ? sorted : sorted.slice(0, Math.max(1, Math.floor(selection.top) || 100));
}

/** Counts the filter panel shows next to each choice. */
export function facetCounts(rows: VisKeyword[]): {
  total: number;
  branded: number;
  langs: { lang: string; count: number }[];
  sources: Partial<Record<KeywordSource, number>>;
  changed: number;
  withImpressions: number;
} {
  const langs = new Map<string, number>();
  const sources: Partial<Record<KeywordSource, number>> = {};
  let branded = 0;
  let changed = 0;
  let withImpressions = 0;
  for (const r of rows) {
    if (r.branded) branded++;
    if (impressionsChanged(r)) changed++;
    if ((r.impressions ?? 0) > 0) withImpressions++;
    const lang = r.lang ?? "latin";
    langs.set(lang, (langs.get(lang) ?? 0) + 1);
    for (const s of r.sources) sources[s] = (sources[s] ?? 0) + 1;
  }
  return {
    total: rows.length,
    branded,
    langs: [...langs.entries()].map(([lang, count]) => ({ lang, count })).sort((a, b) => b.count - a.count),
    sources,
    changed,
    withImpressions,
  };
}

/* ───────────────────────────── Search Console ───────────────────────────── */

const ymd = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * The window "every keyword" covers: the last three months (Search Console's own default view),
 * ending 3 days back because the last couple of days are still settling.
 */
export function gscWindow(at: Date = new Date()): { startDate: string; endDate: string } {
  const end = new Date(at);
  end.setUTCDate(end.getUTCDate() - 3);
  const start = new Date(end);
  start.setUTCDate(end.getUTCDate() - 89);
  return { startDate: ymd(start), endDate: ymd(end) };
}

/** One page of searchAnalytics.query rows from `startRow` (dimension query, 25,000 rows). */
export type GscPageFetcher = (startRow: number, rowLimit: number) => Promise<SearchAnalyticsRow[]>;

/**
 * Every query Search Console reports for the window: page after page until one comes back short
 * (or empty), never past GSC_MAX_ROWS. Returns the rows as keyword inputs and how many pages it took.
 */
export async function gscKeywords(fetchPage: GscPageFetcher, opts: { maxRows?: number } = {}): Promise<{ inputs: KeywordInput[]; pages: number; rows: number }> {
  const maxRows = opts.maxRows ?? GSC_MAX_ROWS;
  const inputs: KeywordInput[] = [];
  let startRow = 0;
  let pages = 0;
  while (startRow < maxRows) {
    const limit = Math.min(GSC_PAGE_ROWS, maxRows - startRow);
    const rows = await fetchPage(startRow, limit);
    pages++;
    for (const row of rows ?? []) {
      // Google's rows, but a page can carry anything: a row without a string query is skipped.
      const keyword = row && Array.isArray(row.keys) ? row.keys[0] : undefined;
      if (typeof keyword !== "string" || !keyword.trim()) continue;
      inputs.push({
        keyword,
        source: "gsc",
        impressions: n(row.impressions) ?? 0,
        clicks: n(row.clicks) ?? 0,
        position: n(row.position),
      });
    }
    const got = rows?.length ?? 0;
    if (got < limit) break;
    startRow += got;
  }
  return { inputs, pages, rows: inputs.length };
}

/* ───────────────────────────── DataForSEO Labs ───────────────────────────── */

/** The slice of a Ranked Keywords item this reads (docs: dataforseo_labs/google/ranked_keywords/live). */
export interface LabsItem {
  keyword_data?: { keyword?: string; keyword_info?: { search_volume?: number | null } | null; keyword_properties?: { detected_language?: string | null } | null } | null;
  ranked_serp_element?: { serp_item?: { type?: string; rank_group?: number | null; url?: string | null } | null } | null;
}

export interface LabsPage {
  totalCount: number;
  items: LabsItem[];
  cost: number;
}

/** POST one Ranked Keywords page: the payload's `offset`/`limit` set by the pager. */
export type LabsPageFetcher = (payload: Record<string, unknown>) => Promise<LabsPage>;

/** The Ranked Keywords request for one page (exported for the cost card's wording and tests). */
export function labsPayload(target: string, locationName: string, languageCode: string, offset: number, limit: number): Record<string, unknown> {
  return {
    target,
    location_name: locationName,
    language_code: languageCode,
    // ai_overview_reference: the keywords whose AI Overview cites the target, from DataForSEO's
    // SERP database — kept as `aioCited`, since that much AI Overview data comes almost free.
    item_types: ["organic", "ai_overview_reference"],
    order_by: ["keyword_data.keyword_info.search_volume,desc"],
    limit,
    offset,
  };
}

/**
 * Ranked keywords for `target`, paged LABS_PAGE_ITEMS at a time until `wanted` keywords, the
 * target's total, or a short page. A keyword can come back twice (organic and AI Overview
 * reference); the merge folds those, so the set may end a little under `wanted`.
 */
export async function labsKeywords(
  fetchPage: LabsPageFetcher,
  target: string,
  opts: { locationName: string; languageCode: string; wanted: number; offset?: number },
): Promise<{ inputs: KeywordInput[]; calls: number; items: number; cost: number; totalCount: number; offset: number }> {
  const wanted = Math.max(1, Math.floor(opts.wanted));
  const inputs: KeywordInput[] = [];
  // Where the set's last fetch stopped: what is already held is never paid for again.
  let offset = Math.max(0, Math.floor(opts.offset ?? 0));
  let calls = 0;
  let cost = 0;
  let totalCount = 0;
  while (offset < wanted) {
    const limit = Math.min(LABS_PAGE_ITEMS, wanted - offset);
    const page = await fetchPage(labsPayload(target, opts.locationName, opts.languageCode, offset, limit));
    calls++;
    cost += page.cost;
    totalCount = page.totalCount;
    for (const item of page.items) {
      const keyword = item.keyword_data?.keyword;
      if (!keyword) continue;
      const serp = item.ranked_serp_element?.serp_item;
      const aio = serp?.type === "ai_overview_reference";
      inputs.push({
        keyword,
        source: "labs",
        volume: n(item.keyword_data?.keyword_info?.search_volume),
        rank: aio ? null : n(serp?.rank_group),
        url: serp?.url ?? null,
        aioCited: aio,
      });
    }
    offset += page.items.length;
    if (page.items.length < limit || offset >= totalCount) break;
  }
  return { inputs, calls, items: inputs.length, cost, totalCount, offset };
}

/* ───────────────────────────── other sources ───────────────────────────── */

/** A pasted list: one keyword per line (or separated by ;), blanks and repeats dropped. */
export function parsePasted(text: string, max = 10_000): KeywordInput[] {
  const seen = new Set<string>();
  const out: KeywordInput[] = [];
  for (const line of String(text ?? "").split(/[\n\r;]+/)) {
    // A list copied from a doc: "- best seo tools", "2) ai seo" — the bullet is not the keyword.
    const keyword = cleanKeyword(line.replace(/^\s*(?:[-*•]|\d{1,4}[.)])\s+/, ""));
    const key = keywordKey(keyword);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ keyword, source: "paste" });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * The questions the old AI Visibility report found for this domain (its saved bundle): prompts
 * where AI Overviews or ChatGPT name or cite the site, and the keywords it is cited for. Free.
 */
export function discoveredQuestions(bundle: unknown): KeywordInput[] {
  const b = (bundle ?? {}) as { google?: { prompts?: { question?: string }[]; mentionKeywords?: { keyword?: string }[] }; chatgpt?: { prompts?: { question?: string }[]; mentionKeywords?: { keyword?: string }[] } };
  const out: KeywordInput[] = [];
  for (const report of [b.google, b.chatgpt]) {
    for (const p of report?.prompts ?? []) if (p?.question) out.push({ keyword: p.question, source: "discover" });
    for (const k of report?.mentionKeywords ?? []) if (k?.keyword) out.push({ keyword: k.keyword, source: "discover" });
  }
  return out;
}
