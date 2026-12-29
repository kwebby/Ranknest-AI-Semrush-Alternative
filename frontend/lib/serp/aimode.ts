/**
 * Google AI Mode — the one reader every caller shares: the SERP Analyzer's AI Mode view, AI Responses'
 * fifth answer, writing research, and AI Visibility's AI Mode checks (queued). Server-only.
 *
 * CONTRACT — other features import these; keep the names and shapes stable (types: ./aimode-types):
 *   AI_MODE_PATHS                 live · taskPost · tasksReady · taskGet(id) · languages
 *   aiModePayload(q)              the task payload every form sends (Live and task_post alike)
 *   aiModeTaskPayload(q, 1|2)     the same plus `priority` (1 standard, 2 priority) for task_post
 *   parseAiMode(raw)              → AiModeAnswer; takes a task result, a task, or a whole envelope;
 *                                 never throws; 40102 "No Search Results" → an empty answer
 *   citationsOf(answer)           → AiModeCitation[]: each cited domain once, by first position
 *   findCitation(citations, d)    → the citation of domain d (or a subdomain of it), or null
 *   checkAiModeLanguage(code)     → is the language one AI Mode answers in? Call it BEFORE any cost
 *                                 card, so an unsupported language is explained, never paid for
 *   normalizeAiModeLanguage(code) the sync mapping (pt → pt-BR, zh → zh-CN, en-US → en, …)
 *   aiModeLive(q)                 → { answer, cost }: one Live call (the single-query surfaces)
 *   demoAiModeAnswer(keyword)     the sample answer shown without a DataForSEO login
 *
 * What DataForSEO sends (docs, 2026-10-28): result.items holds ONE `ai_overview` item whose own
 * `items[]` are the answer's blocks — text elements with their own references / links / images,
 * tables, videos, shopping cards, ads (`ai_overview_paid`), code blocks, expandable sections — and
 * whose `references[]` is the sources panel. `check_url`, `spell` and `refinement_chips` sit beside
 * `items` on the result. The parser was built against the documented shapes (./__tests__/fixtures
 * holds made-up samples of them): every field may be missing or
 * null, and an item type it does not know is kept as text and listed in `unknownTypes`, so drift in
 * the real payload shows instead of silently dropping a block.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dfsGet, dfsLiveTask, hasDataForSeoCredentials, type DfsPayload } from "@/lib/dataforseo/client";
import type {
  AiModeAd,
  AiModeAnswer,
  AiModeCitation,
  AiModeComponent,
  AiModeDevice,
  AiModeFollowUp,
  AiModeImage,
  AiModeLanguageCheck,
  AiModeLink,
  AiModeOs,
  AiModePart,
  AiModePrice,
  AiModeProduct,
  AiModeRating,
  AiModeReference,
} from "./aimode-types";
import { aiModePageKey } from "./aimode-view";
import { ownsHost } from "@/lib/geo/owns";

export type * from "./aimode-types";

/* ───────────────────────────── requests ───────────────────────────── */

export const AI_MODE_PATHS = {
  live: "/serp/google/ai_mode/live/advanced",
  taskPost: "/serp/google/ai_mode/task_post",
  tasksReady: "/serp/google/ai_mode/tasks_ready",
  taskGet: (id: string) => `/serp/google/ai_mode/task_get/advanced/${encodeURIComponent(id)}`,
  languages: "/serp/google/ai_mode/languages",
} as const;

/** DataForSEO's limit on `keyword`, counted on what is sent (after % and + are escaped). */
export const AI_MODE_KEYWORD_MAX = 700;

/** "No Search Results": AI Mode had no answer for the query. Not a failure — an empty answer. */
export const AI_MODE_NO_RESULTS = 40102;

export interface AiModeQuery {
  keyword: string;
  /** A country (or region) as DataForSEO's location list spells it. Default "United States". */
  locationName?: string;
  /** Wins over locationName when set. */
  locationCode?: number;
  /** Any common code; mapped to AI Mode's own (normalizeAiModeLanguage). Default "en". */
  languageCode?: string;
  device?: AiModeDevice;
  /** Only a pair DataForSEO accepts is sent (windows/macos on desktop, android/ios on mobile). */
  os?: AiModeOs;
  /** Comes back in the task's `data`; ≤ 255 characters. */
  tag?: string;
}

const OS_BY_DEVICE: Record<AiModeDevice, AiModeOs[]> = { desktop: ["windows", "macos"], mobile: ["android", "ios"] };

/**
 * The keyword as DataForSEO must receive it: one line, `%` and `+` escaped (it decodes %## and turns
 * + into a space), at most 700 characters as sent — clipped on the user's text, so an escape is
 * never cut in half.
 */
function keywordField(raw: string): string {
  // eslint-disable-next-line no-control-regex
  let text = String(raw ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
  const escape = (s: string) => s.replace(/%/g, "%25").replace(/\+/g, "%2B");
  // An escaped character is at most 3 long, so dropping a third of the overflow never over-cuts. A cut
  // through an emoji (a surrogate pair) drops its lone first half, which would reach DataForSEO as garbage.
  while (escape(text).length > AI_MODE_KEYWORD_MAX) {
    text = text
      .slice(0, text.length - Math.max(1, Math.ceil((escape(text).length - AI_MODE_KEYWORD_MAX) / 3)))
      .replace(/[\ud800-\udbff]$/, "")
      .trimEnd();
  }
  return escape(text);
}

/** The payload every AI Mode request sends (Live and task_post). Throws on an empty keyword. */
export function aiModePayload(q: AiModeQuery): DfsPayload {
  const keyword = keywordField(q.keyword);
  if (!keyword) throw new Error("empty_keyword");
  const payload: DfsPayload = { keyword };
  if (typeof q.locationCode === "number" && Number.isFinite(q.locationCode) && q.locationCode > 0) payload.location_code = Math.round(q.locationCode);
  else payload.location_name = q.locationName?.trim() || "United States";
  payload.language_code = normalizeAiModeLanguage(q.languageCode || "en");
  const device: AiModeDevice = q.device === "mobile" ? "mobile" : "desktop";
  payload.device = device;
  if (q.os && OS_BY_DEVICE[device].includes(q.os)) payload.os = q.os;
  const tag = String(q.tag ?? "").trim();
  if (tag) payload.tag = tag.slice(0, 255);
  return payload;
}

/** task_post's payload: the same fields plus the queue (1 standard, 2 priority). */
export function aiModeTaskPayload(q: AiModeQuery, priority: 1 | 2 = 1): DfsPayload {
  return { ...aiModePayload(q), priority: priority === 2 ? 2 : 1 };
}

/* ───────────────────────────── languages ───────────────────────────── */

export interface AiModeLanguage {
  name: string;
  code: string;
}

/** The 43 languages DataForSEO's docs list for AI Mode (2026-10-28) — used without a login or when the list can't be read. */
export const AI_MODE_LANGUAGES_FALLBACK: AiModeLanguage[] = (
  [
    ["Arabic", "ar"], ["Bengali", "bn"], ["Bulgarian", "bg"], ["Chinese (Simplified)", "zh-CN"], ["Chinese (Traditional)", "zh-TW"],
    ["Croatian", "hr"], ["Czech", "cs"], ["Danish", "da"], ["Dutch", "nl"], ["English", "en"], ["Farsi", "fa"], ["Finnish", "fi"],
    ["French", "fr"], ["German", "de"], ["Greek", "el"], ["Hebrew", "he"], ["Hindi", "hi"], ["Hungarian", "hu"], ["Indonesian", "id"],
    ["Italian", "it"], ["Japanese", "ja"], ["Kannada", "kn"], ["Korean", "ko"], ["Lithuanian", "lt"], ["Malay", "ms"], ["Malayalam", "ml"],
    ["Marathi", "mr"], ["Norwegian", "no"], ["Polish", "pl"], ["Portuguese (Brazil)", "pt-BR"], ["Romanian", "ro"], ["Russian", "ru"],
    ["Serbian", "sr"], ["Slovak", "sk"], ["Spanish", "es"], ["Swedish", "sv"], ["Tamil", "ta"], ["Telugu", "te"], ["Thai", "th"],
    ["Turkish", "tr"], ["Ukrainian", "uk"], ["Urdu", "ur"], ["Vietnamese", "vi"],
  ] as const
).map(([name, code]) => ({ name, code }));

/**
 * Codes users and the other pickers use for a language AI Mode lists under another code. Portuguese
 * and Chinese are the two the plan names (the pickers send "pt" / "zh"). Only the bare codes map: a
 * region says which variety is meant, and pt-PT is not pt-BR (that one is refused, naming pt-BR).
 */
const LANGUAGE_ALIASES: Record<string, string> = { pt: "pt-BR", zh: "zh-CN" };

/** Old or alternative codes of a listed language, whatever region or script follows them (nb-NO → no). */
const BASE_ALIASES: Record<string, string> = { iw: "he", in: "id", nb: "no", nn: "no" };

/** Chinese by script or region: Traditional for Hant, Taiwan, Hong Kong and Macau, else Simplified. */
const chineseOf = (subtags: string[]): string => (subtags.some((t) => t === "hant" || t === "tw" || t === "hk" || t === "mo") ? "zh-TW" : "zh-CN");

/**
 * `code` as AI Mode lists it in `list`, or null. Exact codes first, then the bare aliases, then Chinese by
 * script/region (zh-Hans-CN, zh-Hant-TW), then the base language of a regional or scripted code (en-US →
 * en, nb-NO → no, iw-IL → he) — never a region the list names differently (pt-PT is not pt-BR).
 */
function matchLanguage(code: string, list: AiModeLanguage[]): string | null {
  const wanted = String(code ?? "").trim().replace(/_/g, "-").toLowerCase();
  if (!wanted) return null;
  const byLower = new Map(list.map((l) => [l.code.toLowerCase(), l.code]));
  const listed = (c: string) => byLower.get(c.toLowerCase()) ?? null;
  const direct = listed(wanted);
  if (direct) return direct;
  if (LANGUAGE_ALIASES[wanted]) return listed(LANGUAGE_ALIASES[wanted]);
  const [first, ...rest] = wanted.split("-");
  const base = BASE_ALIASES[first] ?? first;
  if (base === "zh") return listed(chineseOf(rest));
  return rest.length || base !== first ? listed(base) : null;
}

/** A listed code of the same language in another region or script ("pt-BR" for "pt-PT"), to suggest. */
function sameLanguageListed(code: string, list: AiModeLanguage[]): AiModeLanguage | null {
  const base = String(code ?? "").trim().replace(/_/g, "-").toLowerCase().split("-")[0];
  return base ? (list.find((l) => l.code.toLowerCase().split("-")[0] === base) ?? null) : null;
}

/** The code to send for `code` (sync, against the docs' list): mapped when AI Mode lists it, else as given. */
export function normalizeAiModeLanguage(code: string): string {
  return matchLanguage(code, AI_MODE_LANGUAGES_FALLBACK) ?? String(code ?? "").trim();
}

const LANGUAGES_TTL_MS = 7 * 86_400_000;
/** Under SEOFY_DATA_DIR, never cwd: cwd is the app's own code. */
const languagesFile = () => path.join(process.env.SEOFY_DATA_DIR || os.tmpdir(), ".data", "ai-mode-languages.json");
let languagesMemo: { at: number; list: AiModeLanguage[] } | null = null;

const cleanList = (rows: unknown): AiModeLanguage[] =>
  (Array.isArray(rows) ? rows : [])
    .map((r) => {
      const row = r as { language_name?: unknown; language_code?: unknown; name?: unknown; code?: unknown };
      return { name: String(row.language_name ?? row.name ?? "").trim(), code: String(row.language_code ?? row.code ?? "").trim() };
    })
    .filter((l) => l.code);

/**
 * The languages AI Mode answers in. DataForSEO's `/languages` is free, but it is still a request, so
 * the list is kept for a week (in memory and in the data folder). Without a login, or when the list
 * can't be read, the docs' 43 stand in — which is also what `refresh` falls back to.
 */
export async function aiModeLanguages(opts: { refresh?: boolean } = {}): Promise<{ languages: AiModeLanguage[]; source: "live" | "cache" | "builtin" }> {
  const now = Date.now();
  if (!opts.refresh && languagesMemo && now - languagesMemo.at < LANGUAGES_TTL_MS) return { languages: languagesMemo.list, source: "cache" };
  if (!opts.refresh) {
    try {
      const saved = JSON.parse(fs.readFileSync(languagesFile(), "utf8")) as { fetchedAt?: number; languages?: unknown };
      const list = cleanList(saved.languages);
      if (list.length && typeof saved.fetchedAt === "number" && now - saved.fetchedAt < LANGUAGES_TTL_MS) {
        languagesMemo = { at: saved.fetchedAt, list };
        return { languages: list, source: "cache" };
      }
    } catch {
      // no saved list yet, or an unreadable one: read it again
    }
  }
  if (!(await hasDataForSeoCredentials().catch(() => false))) return { languages: AI_MODE_LANGUAGES_FALLBACK, source: "builtin" };
  try {
    const list = cleanList(await dfsGet(AI_MODE_PATHS.languages));
    if (!list.length) return { languages: AI_MODE_LANGUAGES_FALLBACK, source: "builtin" };
    languagesMemo = { at: now, list };
    try {
      fs.mkdirSync(path.dirname(languagesFile()), { recursive: true });
      fs.writeFileSync(languagesFile(), JSON.stringify({ fetchedAt: now, languages: list }));
    } catch {
      // the memo still serves this run; the next start reads the list again
    }
    return { languages: list, source: "live" };
  } catch {
    return { languages: AI_MODE_LANGUAGES_FALLBACK, source: "builtin" };
  }
}

/** "German" for "de", "Afrikaans" for "af" — the user's language named, not its code. */
function languageName(code: string, list: AiModeLanguage[]): string {
  const listed = list.find((l) => l.code.toLowerCase() === code.toLowerCase())?.name;
  if (listed) return listed;
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code;
  } catch {
    return code;
  }
}

/**
 * Can AI Mode answer in this language? Callers ask BEFORE the cost card: an unsupported language is
 * explained (with the ones that work), and nothing is paid for an error or an empty answer.
 */
export async function checkAiModeLanguage(code: string): Promise<AiModeLanguageCheck> {
  const { languages } = await aiModeLanguages();
  const given = String(code ?? "").trim() || "en";
  const match = matchLanguage(given, languages);
  if (match) return { ok: true, code: match, name: languageName(match, languages) };
  const name = languageName(given, languages);
  const sample = ["English", "Spanish", "German", "French", "Hindi", "Japanese"].filter((n) => languages.some((l) => l.name === n));
  // The same language in a variety AI Mode does answer in (pt-PT → pt-BR): named, never silently swapped.
  const sibling = sameLanguageListed(given, languages);
  return {
    ok: false,
    code: given,
    name,
    message: sibling
      ? `Google AI Mode doesn't answer in ${name}${name === given ? "" : ` (${given})`} yet; it answers in ${sibling.name} (${sibling.code}). Ask in that instead; nothing was charged.`
      : `Google AI Mode doesn't answer in ${name}${name === given ? "" : ` (${given})`} yet. It works in ${languages.length} languages${sample.length ? `, among them ${sample.join(", ")}` : ""}. Pick one of those to ask it; nothing was charged.`,
    supported: languages.map((l) => l.code),
  };
}

/* ───────────────────────────── the parser ───────────────────────────── */

type Raw = Record<string, unknown>;

const isObj = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/**
 * A URL the views may link to or load: http(s) only. Everything in the payload is someone else's text,
 * and a javascript: or data: address in a citation, an ad or a product would otherwise be rendered as is.
 */
const webUrl = (v: unknown): string => {
  const u = str(v).trim();
  return /^https?:\/\/[^\s]/i.test(u) ? u : "";
};

const bareHost = (host: string): string => host.trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
function hostOf(url: string): string {
  try {
    return bareHost(new URL(url).hostname);
  } catch {
    return "";
  }
}

/** Two references to one page are one source (the same key the views use to number citations). */
const pageKey = aiModePageKey;

/** Collects every reference once, in the order first seen, and numbers them. */
class ReferenceBook {
  readonly list: AiModeReference[] = [];
  private byKey = new Map<string, AiModeReference>();

  add(raw: unknown): AiModeReference | null {
    if (!isObj(raw)) return null;
    const url = webUrl(raw.url);
    if (!url) return null;
    const key = pageKey(url);
    const known = this.byKey.get(key);
    if (known) {
      // a later mention can carry what the first one lacked
      if (!known.title) known.title = str(raw.title);
      if (!known.text) known.text = str(raw.text);
      if (!known.source) known.source = str(raw.source);
      return known;
    }
    const ref: AiModeReference = {
      position: this.list.length + 1,
      source: str(raw.source),
      domain: bareHost(str(raw.domain)) || hostOf(url),
      url,
      title: str(raw.title),
      text: str(raw.text),
    };
    this.byKey.set(key, ref);
    this.list.push(ref);
    return ref;
  }

  /** A block's own references, numbered as in the flat list, each once. */
  addAll(raws: unknown): AiModeReference[] {
    const out: AiModeReference[] = [];
    for (const raw of arr(raws)) {
      const ref = this.add(raw);
      if (ref && !out.includes(ref)) out.push(ref);
    }
    return out;
  }
}

const links = (v: unknown): AiModeLink[] =>
  arr(v)
    .filter(isObj)
    .map((l) => ({ title: str(l.title), url: webUrl(l.url), domain: bareHost(str(l.domain)) || hostOf(webUrl(l.url)), description: str(l.description) }))
    .filter((l) => l.url || l.title);

const images = (v: unknown): AiModeImage[] =>
  arr(v)
    .filter(isObj)
    .map((i) => ({ url: webUrl(i.url), imageUrl: webUrl(i.image_url), alt: str(i.alt) }))
    .filter((i) => i.imageUrl);

function price(v: unknown): AiModePrice | null {
  if (!isObj(v)) return null;
  const p: AiModePrice = {
    current: num(v.current),
    regular: num(v.regular),
    max: num(v.max_value),
    currency: str(v.currency),
    displayed: str(v.displayed_price).trim(),
    isRange: v.is_price_range === true,
  };
  return p.current == null && !p.displayed ? null : p;
}

function rating(v: unknown): AiModeRating | null {
  if (!isObj(v)) return null;
  // The type says what the value means: "Max5" stars, "Percents" (92 = 92%), "CustomMax" (of rating_max).
  const r: AiModeRating = { value: num(v.value), votes: num(v.votes_count), max: num(v.rating_max), type: str(v.rating_type) };
  return r.value == null ? null : r;
}

const product = (p: Raw): AiModeProduct => ({
  title: str(p.title),
  url: webUrl(p.url),
  domain: bareHost(str(p.domain)) || hostOf(webUrl(p.url)),
  seller: str(p.seller),
  marketplace: str(p.marketplace),
  imageUrl: webUrl(p.image_url),
  snippet: str(p.snippet),
  price: price(p.price),
  rating: rating(p.rating),
});

const ad = (a: Raw): AiModeAd => ({
  title: str(a.title),
  url: webUrl(a.url),
  domain: bareHost(str(a.domain)) || hostOf(webUrl(a.url)),
  websiteName: str(a.website_name),
  breadcrumb: str(a.breadcrumb),
  snippet: str(a.snippet),
  imageUrl: images(a.images)[0]?.imageUrl ?? "",
});

/** A table's header and rows. DataForSEO's sample sends `table_header: null` with the header as the first content row. */
function tableOf(v: unknown): { header: string[]; rows: string[][] } {
  const t = isObj(v) ? v : {};
  const cells = (row: unknown) => arr(row).map((c) => str(c));
  let header = cells(t.table_header);
  let rows = arr(t.table_content).map(cells).filter((r) => r.length);
  if (!header.length && rows.length > 1) [header, rows] = [rows[0], rows.slice(1)];
  return { header, rows };
}

/** The refined query a chip searches for: its URL's q, else the keyword with the chip's words. */
function followUpQuery(url: string, title: string, keyword: string): string {
  try {
    const q = new URL(url, "https://www.google.com").searchParams.get("q")?.trim();
    if (q) return q;
  } catch {
    // not a URL: build it from the words
  }
  return [keyword, title].map((s) => s.trim()).filter(Boolean).join(" ");
}

function followUps(chips: unknown, keyword: string): AiModeFollowUp[] {
  const out: AiModeFollowUp[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown) => {
    if (!isObj(raw)) return;
    const title = str(raw.title).trim();
    if (!title) return;
    const url = str(raw.url);
    const query = followUpQuery(url, title, keyword);
    if (seen.has(query.toLowerCase())) return;
    seen.add(query.toLowerCase());
    out.push({ title, query, url });
  };
  const items = isObj(chips) ? arr(chips.items) : arr(chips);
  for (const chip of items) {
    push(chip);
    if (isObj(chip)) for (const option of arr(chip.options)) push(option);
  }
  return out;
}

/**
 * The result object out of whatever was passed: a task result (`tasks[0].result[0]`), the task, or
 * the whole envelope. `noResults` when the task said 40102.
 */
function unwrap(raw: unknown): { result: Raw | null; noResults: boolean } {
  let node: unknown = raw;
  if (isObj(node) && Array.isArray(node.tasks)) node = node.tasks[0];
  if (isObj(node) && "result" in node && ("status_code" in node || "path" in node || "data" in node || Array.isArray(node.result) || node.result === null)) {
    if (num(node.status_code) === AI_MODE_NO_RESULTS) return { result: null, noResults: true };
    node = arr(node.result)[0];
  }
  return { result: isObj(node) ? node : null, noResults: false };
}

const KNOWN_TOP = new Set(["ai_overview"]);

/** An answer with nothing in it, for a query that got none (40102, an empty result, or no payload). */
export function emptyAiModeAnswer(keyword = "", languageCode = ""): AiModeAnswer {
  return { keyword, locationCode: null, languageCode, checkUrl: "", datetime: "", spell: null, markdown: "", parts: [], references: [], followUps: [], empty: true, unknownTypes: [] };
}

/** One AI Mode answer out of DataForSEO's payload. Never throws; anything missing reads as empty. */
export function parseAiMode(raw: unknown): AiModeAnswer {
  const { result } = unwrap(raw);
  if (!result) return emptyAiModeAnswer();

  const keyword = str(result.keyword);
  const answer = emptyAiModeAnswer(keyword, str(result.language_code));
  answer.locationCode = num(result.location_code);
  answer.checkUrl = webUrl(result.check_url);
  answer.datetime = str(result.datetime);
  if (isObj(result.spell) && str(result.spell.keyword)) answer.spell = { keyword: str(result.spell.keyword), type: str(result.spell.type) };
  answer.followUps = followUps(result.refinement_chips, keyword);

  const items = arr(result.items).filter(isObj);
  const unknown = new Set<string>();
  for (const item of items) if (!KNOWN_TOP.has(str(item.type))) unknown.add(str(item.type) || "(untyped)");
  // Every ai_overview item, in order (the docs show one; a second is merged rather than dropped), else
  // the first item that looks like an answer.
  const typed = items.filter((i) => str(i.type) === "ai_overview");
  const fallback = items.find((i) => typeof i.markdown === "string" || Array.isArray(i.items));
  const overviews = typed.length ? typed : fallback ? [fallback] : [];

  const book = new ReferenceBook();
  const parts: AiModePart[] = [];
  // The sources panels first: Google's own order, which is what "cited at position N" means.
  for (const overview of overviews) book.addAll(overview.references);
  for (const overview of overviews) {
    for (const el of arr(overview.items).filter(isObj)) {
      const type = str(el.type);
      switch (type) {
        case "ai_overview_element":
          parts.push({ kind: "text", title: str(el.title), text: str(el.text), markdown: str(el.markdown), references: book.addAll(el.references), links: links(el.links), images: images(el.images) });
          break;
        case "ai_overview_table_element": {
          const { header, rows } = tableOf(el.table);
          parts.push({ kind: "table", markdown: str(el.markdown), header, rows, references: book.addAll(el.references) });
          break;
        }
        case "ai_overview_video_element":
          parts.push({
            kind: "video",
            title: str(el.title),
            url: webUrl(el.url),
            domain: bareHost(str(el.domain)) || hostOf(webUrl(el.url)),
            source: str(el.source),
            snippet: str(el.snippet),
            imageUrl: webUrl(el.image_url),
            date: str(el.date) || str(el.timestamp),
          });
          break;
        case "ai_overview_shopping":
          parts.push({ kind: "shopping", title: str(el.title), markdown: str(el.markdown), products: arr(el.items).filter(isObj).map(product).filter((p) => p.title || p.url) });
          break;
        case "ai_overview_paid":
          parts.push({ kind: "ads", text: str(el.text), markdown: str(el.markdown), ads: arr(el.items).filter(isObj).map(ad).filter((a) => a.title || a.url) });
          break;
        case "ai_overview_code_block_element":
          parts.push({ kind: "code", language: str(el.code_type), code: str(el.text) });
          break;
        case "ai_overview_expanded_element":
          parts.push({
            kind: "expanded",
            title: str(el.title),
            text: str(el.text),
            components: arr(el.components)
              .filter(isObj)
              .map(
                (c): AiModeComponent => ({
                  title: str(c.title),
                  text: str(c.text),
                  markdown: str(c.markdown),
                  references: book.addAll(c.references),
                  links: links(c.links),
                  images: images(c.images),
                }),
              ),
          });
          break;
        default: {
          // A block this parser does not know: its text (its own, or its nested items') kept as a
          // paragraph with the pages it cites, and its type named for drift checks.
          unknown.add(type || "(untyped)");
          const salvaged = salvage(el);
          if (salvaged.text || salvaged.refs.length) {
            parts.push({ kind: "text", title: str(el.title), text: str(el.text), markdown: salvaged.text, references: book.addAll(salvaged.refs), links: links(el.links), images: images(el.images) });
          }
        }
      }
    }
  }

  answer.parts = parts;
  answer.references = book.list;
  const own = overviews.map((o) => str(o.markdown).trim()).filter(Boolean);
  // Each overview's own Markdown when every one has it, else rebuilt from the blocks (nothing dropped).
  answer.markdown = own.length && own.length === overviews.length ? own.join("\n\n") : parts.map(partMarkdown).filter(Boolean).join("\n\n");
  answer.unknownTypes = [...unknown].filter((t) => t !== "ai_overview");
  answer.empty = !answer.markdown.trim() && !parts.length && !answer.references.length;
  return answer;
}

/**
 * What an unknown block says: its own Markdown or text, else its nested items' (a container of
 * elements, like the known ones), a few levels deep — and every reference found on the way.
 */
function salvage(el: Raw, depth = 0): { text: string; refs: unknown[] } {
  const refs: unknown[] = [...arr(el.references)];
  const own = str(el.markdown) || str(el.text);
  if (own || depth >= 4) return { text: own, refs };
  const pieces: string[] = [];
  for (const child of arr(el.items).filter(isObj)) {
    const inner = salvage(child, depth + 1);
    const line = inner.text || str(child.title);
    if (line) pieces.push(line);
    refs.push(...inner.refs);
  }
  return { text: pieces.join("\n\n"), refs };
}

/** A block as Markdown, for an answer whose own `markdown` is missing. */
function partMarkdown(part: AiModePart): string {
  switch (part.kind) {
    case "text":
      return part.markdown || [part.title && `### ${part.title}`, part.text].filter(Boolean).join("\n\n");
    case "table":
      // From the cells first: the element's Markdown can carry citation links in its header cells.
      if (!part.header.length) return part.markdown;
      return [part.header, part.header.map(() => "---"), ...part.rows].map((r) => `| ${r.map((c) => c.replace(/\|/g, "/")).join(" | ")} |`).join("\n");
    case "shopping":
      return part.markdown;
    case "ads":
      return "";
    case "code":
      return part.code ? `\`\`\`${part.language}\n${part.code}\n\`\`\`` : "";
    case "video":
      return part.title ? `[${part.title}](${part.url})` : "";
    case "expanded":
      return [part.title && `### ${part.title}`, part.text, ...part.components.map((c) => c.markdown || c.text)].filter(Boolean).join("\n\n");
  }
}

/* ───────────────────────────── citations ───────────────────────────── */

/**
 * The answer's words without its links' targets: AI Mode writes every citation as a link ("[[3]](url)",
 * "[Argos](url)"), so the cited domain sits in its Markdown — reading that as the brand being NAMED
 * would make "cited but not named" impossible. Citation markers and images go, a link keeps its text.
 * Every check of "is the brand named in the answer" reads this, not `markdown` (AI chat's ai_responses,
 * AI Visibility's tracking).
 */
export function aiModeWords(answer: Pick<AiModeAnswer, "markdown"> | string | null | undefined): string {
  const markdown = typeof answer === "string" ? answer : (answer?.markdown ?? "");
  return markdown
    .replace(/\[\[\d+\]\]\([^)]*\)/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
}

/** Each cited site once, at its first position among the answer's sources, with every page of it cited. */
export function citationsOf(answer: Pick<AiModeAnswer, "references"> | null | undefined): AiModeCitation[] {
  const byDomain = new Map<string, AiModeCitation>();
  for (const ref of answer?.references ?? []) {
    const domain = ref.domain || hostOf(ref.url);
    if (!domain) continue;
    const known = byDomain.get(domain);
    if (known) {
      if (!known.urls.includes(ref.url)) known.urls.push(ref.url);
      continue;
    }
    byDomain.set(domain, { domain, position: ref.position, url: ref.url, title: ref.title, urls: [ref.url] });
  }
  return [...byDomain.values()].sort((a, b) => a.position - b.position);
}

/** "https://www.Example.com/x" → "example.com" */
const domainOf = (value: string): string => {
  const v = String(value ?? "").trim().toLowerCase();
  if (!v) return "";
  return /^[a-z]+:\/\//.test(v) ? hostOf(v) : bareHost(v.split(/[/?#]/)[0]);
};

/**
 * The site's citation, or null. `domain` is the site: its subdomains count (blog.example.com for example.com),
 * its parent domain doesn't, unless the site's option says so (lib/geo/owns.ts).
 */
export function findCitation(citations: AiModeCitation[], domain: string): AiModeCitation | null {
  const d = domainOf(domain);
  if (!d) return null;
  return citations.find((c) => ownsHost(d, c.domain)) ?? null;
}

/* ───────────────────────────── Live ───────────────────────────── */

/**
 * One Live call ($0.004 at list price, lib/dataforseo/prices) — the SERP Analyzer, AI Responses and
 * writing research. `cost` is what DataForSEO says it charged. A 40102 is an empty answer, not an
 * error; any other task error throws ("dataforseo task <code>: …"), as dfsPost's do.
 */
export async function aiModeLive(q: AiModeQuery, opts: { timeoutMs?: number } = {}): Promise<{ answer: AiModeAnswer; cost: number | null }> {
  const payload = aiModePayload(q);
  // AI Mode writes its answer while the call waits (13 s in the docs' own example), so it gets longer than a SERP.
  const task = await dfsLiveTask<unknown>(AI_MODE_PATHS.live, payload, { timeoutMs: opts.timeoutMs ?? 120_000 });
  const keyword = q.keyword.trim();
  if (task.statusCode === AI_MODE_NO_RESULTS) return { answer: emptyAiModeAnswer(keyword, String(payload.language_code)), cost: task.cost };
  if (task.statusCode >= 40000) throw new Error(`dataforseo task ${task.statusCode}: ${task.statusMessage || "error"}`);
  const answer = parseAiMode(task.result[0] ?? null);
  if (!answer.keyword) answer.keyword = keyword;
  if (!answer.languageCode) answer.languageCode = String(payload.language_code);
  // One line per run when the payload carries blocks this reader does not know: how drift from the
  // documented shape shows up in real answers.
  if (answer.unknownTypes.length) console.warn(`[ai-mode] block types not drawn as such: ${answer.unknownTypes.join(", ")} (keyword "${keyword.slice(0, 80)}")`);
  return { answer, cost: task.cost };
}

/* ───────────────────────────── the sample ───────────────────────────── */

/** The answer shown without a DataForSEO login: every kind of block once, plainly a sample. */
export function demoAiModeAnswer(keyword: string): AiModeAnswer {
  const topic = keyword.trim() || "the topic";
  const book = new ReferenceBook();
  const guide = book.add({ source: "Example Guide", domain: "example.com", url: "https://example.com/guide", title: `${topic}: the complete guide`, text: "A sample source." })!;
  const review = book.add({ source: "Review Hub", domain: "reviewhub.example", url: "https://reviewhub.example/compare", title: `${topic} compared`, text: "A sample comparison." })!;
  const forum = book.add({ source: "Forum", domain: "forum.example", url: "https://forum.example/thread", title: `What people say about ${topic}`, text: "A sample discussion." })!;
  const parts: AiModePart[] = [
    {
      kind: "text",
      title: "",
      text: `This is a sample Google AI Mode answer for “${topic}”.`,
      markdown: `This is a **sample** Google AI Mode answer for “${topic}” — connect DataForSEO in Settings to see the real one.[[1]](${guide.url})`,
      references: [guide],
      links: [],
      images: [],
    },
    {
      kind: "text",
      title: "What to compare",
      text: "Price, reviews and fit.",
      markdown: "### What to compare\n\n- **Price** — set a budget first.[[2]](https://reviewhub.example/compare)\n- **Reviews** — read the recent ones.[[3]](https://forum.example/thread)",
      references: [review, forum],
      links: [],
      images: [],
    },
    { kind: "table", markdown: "", header: ["Option", "Best for", "Price"], rows: [["Option A", "Beginners", "$"], ["Option B", "Most people", "$$"], ["Option C", "Experts", "$$$"]], references: [review] },
  ];
  return {
    keyword: topic,
    locationCode: null,
    languageCode: "en",
    checkUrl: `https://www.google.com/search?q=${encodeURIComponent(topic)}&udm=50`,
    datetime: "",
    spell: null,
    markdown: parts.map(partMarkdown).join("\n\n"),
    parts,
    references: book.list,
    followUps: [`${topic} for beginners`, `best ${topic}`, `${topic} price`].map((query) => ({ title: query, query, url: "" })),
    empty: false,
    unknownTypes: [],
  };
}
