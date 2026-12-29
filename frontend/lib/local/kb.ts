/**
 * What the user's own website says, from its Knowledge Base, for the Local section. Server-only.
 *
 * Free and local: the Knowledge Base is already on this computer (lib/kb), and everything here reads it
 * with Postgres's own keyword search. No embeddings call, no request leaves the app.
 *
 * Which Knowledge Base (`kbFor`): the one of the business's own website (the site its Google profile links
 * to) when there is one, else the one of the property the business belongs to (lib/geo/fanout/kb: any
 * spelling of the same site). Either way it says which site it is, and whether that's the business's own,
 * so a page can say plainly "this is example.com's Knowledge Base, not brightsmiledentalatx.example's". Never a
 * Brain's summaries or an X profile's posts, which share the tables.
 *
 *  - Keyword gaps (`gapPages`): for each gap keyword, the site's best page about it (its words in the page's
 *    title, address or headings, not only somewhere in its text), with a confidence, or "no page yet".
 *  - NAP (`napCheck`): the business's name, address and phone as Google Maps shows them, against what the
 *    site's pages say: found, different (with what the page says), or missing, with the page.
 *  - Review replies (`replyFacts`): a few short facts from the site (opening hours, parking, booking, a
 *    service) that match what a review talks about, for the reply's writer to quote. Only from the
 *    business's own site: a fact from another site would be wrong in a public reply.
 *
 * Page text is the user's own website, but it's still only shown as text or quoted as data.
 */

import { createHash } from "node:crypto";
import { pg } from "@/lib/db/pg";
import { sameSiteKb, siteHostOf } from "@/lib/geo/fanout/kb";
import { plainHost } from "@/lib/geo/owns";
import { listKbProperties } from "@/lib/kb/store";
import { coreName, fold, foldWithMap } from "./ai/match";
import { stem } from "./gaps/types";
import { STOP } from "./reviews/stopwords";
import type { LocalBusiness } from "./types";

/* ───────────────────────────── which Knowledge Base ───────────────────────────── */

export interface LocalKb {
  /** The Knowledge Base's name in kb_pages: the property it was built for. */
  property: string;
  /** The website it holds ("example.com"), or null when that can't be told. */
  site: string | null;
  pages: number;
  lastSync: string | null;
  /**
   * True: it's the business's own website. False: it's the property's, and the business's website is
   * another one (`website`). Null: the business has no website on Google to compare with.
   */
  ownSite: boolean | null;
  /** The business's website, as its Google profile gives it. */
  website: string | null;
}

type Business = Pick<LocalBusiness, "property" | "domain">;

/** The Knowledge Base a business's checks read, or null when neither its website nor its property has one. */
export async function kbFor(b: Business): Promise<LocalKb | null> {
  const bases = (await listKbProperties().catch(() => [])).filter((base) => base.pages > 0);
  const website = b.domain ? plainHost(b.domain) || null : null;
  const mine = website ? sameSiteKb(`sc-domain:${website}`, bases) : null;
  const chosen = mine ?? sameSiteKb(b.property, bases);
  if (!chosen) return null;
  const site = siteHostOf(chosen.property);
  return { property: chosen.property, site, pages: chosen.pages, lastSync: chosen.lastSync, ownSite: website ? !!mine || site === website : null, website };
}

/** One plain sentence about the Knowledge Base a check read, for the page to show. */
export function kbNote(kb: LocalKb | null, b: Pick<LocalBusiness, "name">): string {
  if (!kb) return "There's no Knowledge Base for this business's website or its property yet. Sync the website in Knowledge Base, then look again.";
  if (kb.ownSite === false) {
    return `This is the Knowledge Base of ${kb.site ?? kb.property}, the property ${b.name} belongs to. Its own website is ${kb.website}: sync that site in Knowledge Base for an exact check.`;
  }
  return `Read from the Knowledge Base of ${kb.site ?? kb.property} (${kb.pages.toLocaleString("en-US")} pages${kb.lastSync ? `, synced ${kb.lastSync.slice(0, 10)}` : ""}).`;
}

/* ───────────────────────────── words ───────────────────────────── */

/** Words a local search adds that a page about the service doesn't say. */
const FILLER = new Set([
  "near", "me", "nearby", "best", "top", "good", "cheap", "affordable", "local", "open", "now", "closest", "around", "my", "area", "in", "the", "a",
  "an", "for", "of", "and", "to", "at", "on", "with", "hours", "hour", "24", "7", "today", "tonight", "same", "day",
]);

const tokens = (text: string): string[] => fold(text).split(" ").filter(Boolean);

/** Two words are the same word for a page: the same stem, or one a longer form of the other ("dentist" → "dentistry"). */
const sameWord = (a: string, b: string): boolean => {
  const x = stem(a), y = stem(b);
  if (x === y) return true;
  return Math.min(x.length, y.length) >= 5 && (x.startsWith(y) || y.startsWith(x));
};

/** What a keyword asks a page to be about: its words, without the filler, and without the town when anything else is left. */
export function keywordWords(keyword: string, cityWords: ReadonlySet<string> = new Set()): string[] {
  const words = [...new Set(tokens(keyword).filter((w) => w.length > 1 && !FILLER.has(w)))];
  const noTown = words.filter((w) => !cityWords.has(w));
  return noTown.length ? noTown : words;
}

/** The words of a page's address path: "/services/emergency-dentist/" → services, emergency, dentist. */
const pathWords = (url: string): string[] => {
  try {
    return tokens(decodeURIComponent(new URL(url).pathname).replace(/[/_.-]+/g, " "));
  } catch {
    return [];
  }
};

/** The key a gap keyword's match is kept under: the same folding the gap table uses (lib/local/gaps/types). */
export const gapKey = (keyword: string): string => keyword.toLowerCase().normalize("NFKC").replace(/\s+/g, " ").trim();

/* ───────────────────────────── keyword gaps ───────────────────────────── */

export type PageLevel = "high" | "medium" | "low" | "none";

export interface SitePage {
  /** The site's best page for the keyword; null: no page yet. */
  url: string | null;
  title: string | null;
  /** 0–1: how sure it is that the page is ABOUT the keyword, not only mentions it. */
  confidence: number;
  level: PageLevel;
  /** "page": the site has a page about it. "mention": only mentioned on a page. "none": no page yet, write one. */
  status: "page" | "mention" | "none";
}

export interface GapSite {
  kb: LocalKb | null;
  /** By gapKey(keyword). Empty with no Knowledge Base. */
  matches: Record<string, SitePage>;
  note: string;
}

/** How much of a keyword a page's title, address and headings say (0–1). */
export function headCoverage(words: string[], page: { url: string; title: string | null; headings: string[] }): number {
  if (!words.length) return 0;
  const head = [...tokens(page.title ?? ""), ...pathWords(page.url), ...page.headings.flatMap(tokens)];
  return words.filter((w) => head.some((t) => sameWord(t, w))).length / words.length;
}

export function pageOf(coverage: number, hit: { url: string; title: string | null } | null): SitePage {
  if (!hit) return { url: null, title: null, confidence: 0, level: "none", status: "none" };
  const confidence = Math.round((0.35 + 0.6 * coverage) * 100) / 100;
  const level: PageLevel = confidence >= 0.8 ? "high" : confidence >= 0.55 ? "medium" : "low";
  return { url: hit.url, title: hit.title ? hit.title.replace(/\s+/g, " ").trim().slice(0, 160) : null, confidence, level, status: level === "low" ? "mention" : "page" };
}

interface ChunkHit {
  i: number;
  url: string;
  title: string | null;
  heading_path: string | null;
  rank: number | string;
}

const BATCH = 200;
const MAX_KEYWORDS = 1000;
type Cache = Map<string, { at: number; value: Record<string, SitePage> }>;
const cache = ((globalThis as { __localKbGapCache?: Cache }).__localKbGapCache ??= new Map());
const CACHE_MS = 10 * 60_000;

/**
 * Each keyword's best page on the business's site. Free: one keyword search per batch over the Knowledge Base.
 * Every word of the keyword (less "near me" and the like, and the town) must be on the page; the confidence says
 * how many of them its title, address or headings carry.
 */
export async function gapPages(b: Business & Pick<LocalBusiness, "name" | "city">, keywords: string[]): Promise<GapSite> {
  const kb = await kbFor(b);
  const note = kbNote(kb, b);
  if (!kb) return { kb, matches: {}, note };
  const list = [...new Map(keywords.filter((k) => typeof k === "string" && k.trim()).map((k) => [gapKey(k), k])).values()].slice(0, MAX_KEYWORDS);
  const sig = createHash("sha1").update(JSON.stringify([kb.property, kb.pages, kb.lastSync, b.city, list])).digest("hex");
  const kept = cache.get(sig);
  if (kept && Date.now() - kept.at < CACHE_MS) return { kb, matches: kept.value, note };

  const town = new Set(tokens(b.city ?? ""));
  const asked = list.map((k) => ({ keyword: k, words: keywordWords(k, town) }));
  const matches: Record<string, SitePage> = {};
  const db = await pg();
  for (let i = 0; i < asked.length; i += BATCH) {
    const part = asked.slice(i, i + BATCH);
    const hits = db
      ? await db
          .query<ChunkHit>(
            `SELECT k.i::int AS i, m.url, m.title, m.heading_path, m.rank
               FROM unnest($2::text[]) WITH ORDINALITY AS k(q, i)
               CROSS JOIN LATERAL (
                 SELECT c.url, p.title, c.heading_path, ts_rank_cd(c.fts, plainto_tsquery('english', k.q)) AS rank
                   FROM kb_chunks c JOIN kb_pages p ON p.id = c.page_id
                  WHERE c.property = $1 AND p.deleted_at IS NULL AND k.q <> '' AND c.fts @@ plainto_tsquery('english', k.q)
                  ORDER BY rank DESC
                  LIMIT 8
               ) m`,
            [kb.property, part.map((a) => a.words.join(" "))],
          )
          .then((r) => r.rows)
          .catch(() => [] as ChunkHit[])
      : [];
    part.forEach((a, j) => {
      const mine = hits.filter((h) => Number(h.i) === j + 1);
      const pages = new Map<string, { url: string; title: string | null; headings: string[]; rank: number }>();
      for (const h of mine) {
        const p = pages.get(h.url) ?? { url: h.url, title: h.title, headings: [], rank: 0 };
        if (h.heading_path) p.headings.push(h.heading_path);
        p.rank = Math.max(p.rank, Number(h.rank) || 0);
        pages.set(h.url, p);
      }
      let best: { page: { url: string; title: string | null }; coverage: number; rank: number } | null = null;
      for (const p of pages.values()) {
        const coverage = headCoverage(a.words, p);
        if (!best || coverage > best.coverage || (coverage === best.coverage && p.rank > best.rank)) best = { page: p, coverage, rank: p.rank };
      }
      matches[gapKey(a.keyword)] = pageOf(best?.coverage ?? 0, best?.page ?? null);
    });
  }
  cache.set(sig, { at: Date.now(), value: matches });
  if (cache.size > 30) cache.delete(cache.keys().next().value as string);
  return { kb, matches, note };
}

/* ───────────────────────────── NAP ───────────────────────────── */

export type NapStatus = "found" | "different" | "missing";

export interface NapField {
  field: "name" | "address" | "phone";
  /** What Google Maps shows. Null: Google shows none, so there's nothing to compare. */
  google: string | null;
  status: NapStatus | null;
  /** The page that says it (or says something else). */
  url: string | null;
  /** When it's different: what that page says, a few words of the user's own page. */
  seen: string | null;
  /** How many pages say it the way Google does. */
  pages: number;
}

export interface NapReport {
  kb: LocalKb | null;
  fields: NapField[];
  note: string;
}

interface TextChunk {
  url: string;
  title: string | null;
  heading_path: string | null;
  content: string;
}

const CHUNKS = `SELECT c.url, p.title, c.heading_path, c.content FROM kb_chunks c JOIN kb_pages p ON p.id = c.page_id
                 WHERE c.property = $1 AND p.deleted_at IS NULL`;

async function chunksWhere(property: string, where: string, params: unknown[], limit = 300): Promise<TextChunk[]> {
  const db = await pg();
  if (!db) return [];
  return db
    .query<TextChunk>(`${CHUNKS} AND ${where} ORDER BY p.url, c.chunk_index LIMIT ${Math.max(1, Math.min(2000, limit))}`, [property, ...params])
    .then((r) => r.rows)
    .catch(() => []);
}

const whole = (c: TextChunk): string => `${c.title ?? ""}\n${c.heading_path ?? ""}\n${c.content}`;
const like = (word: string): string => `%${word.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** A few words of the original text around [start, end) of its folded form: what the page says, as text. */
function excerpt(text: string, start: number, end: number, at: number[]): string {
  const a = at[Math.max(0, start)] ?? 0;
  const z = (at[Math.min(at.length - 1, end - 1)] ?? text.length - 1) + 1;
  return text.slice(a, z).replace(/\s+/g, " ").trim().slice(0, 100);
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a sequence of folded words is written in folded text, as whole words. */
const findWords = (folded: string, words: string[]): RegExpExecArray | null =>
  words.length ? new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escapeRe).join(" ?")}(?![\\p{L}\\p{N}])`, "u").exec(folded) : null;

/** Words of a name in another form: the same word, or the same first four letters ("dental", "dentistry"). */
const nameWord = (a: string, b: string): boolean => sameWord(a, b) || (a.length >= 5 && b.length >= 5 && a.slice(0, 4) === b.slice(0, 4));

export function checkName(name: string, chunks: TextChunk[]): Omit<NapField, "field" | "google"> {
  const core = coreName(name).split(" ").filter(Boolean);
  const urls = new Set<string>();
  let near: { url: string; seen: string } | null = null;
  for (const c of chunks) {
    const text = whole(c);
    const f = foldWithMap(text);
    if (findWords(f.text, core)) {
      urls.add(c.url);
      continue;
    }
    // Written another way: every other word of the name right after its first, in some form ("Bright Smile
    // Dentistry" for "Bright Smile Dental"). Two-word names only count when both words are there.
    if (near || core.length < 2) continue;
    const first = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(core[0])}(?![\\p{L}\\p{N}])`, "gu");
    for (const m of f.text.matchAll(first)) {
      const words = f.text.slice(m.index).split(" ").slice(1, core.length + 2);
      const hits = core.slice(1).filter((w) => words.some((t) => nameWord(t, w))).length;
      if (hits === core.length - 1) {
        const span = f.text.slice(m.index).split(" ").slice(0, core.length).join(" ");
        near = { url: c.url, seen: excerpt(text, m.index, m.index + span.length, f.at) };
        break;
      }
    }
  }
  if (urls.size) return { status: "found", url: [...urls][0], seen: null, pages: urls.size };
  if (near) return { status: "different", url: near.url, seen: near.seen, pages: 0 };
  return { status: "missing", url: null, seen: null, pages: 0 };
}

const UNIT = new Set(["suite", "ste", "unit", "apt", "apartment", "floor", "fl", "room", "rm", "building", "bldg", "#", "no"]);
const STREET = new Set([
  "st", "street", "ave", "avenue", "rd", "road", "blvd", "boulevard", "dr", "drive", "ln", "lane", "way", "ct", "court", "pl", "place", "pkwy",
  "parkway", "hwy", "highway", "cir", "circle", "ter", "terrace", "sq", "square", "n", "s", "e", "w", "north", "south", "east", "west", "ne", "nw", "se", "sw",
]);

/** The parts of a street address that identify it: the number, the street's own words, the postcode. */
export function addressParts(address: string): { number: string | null; street: string[]; postcode: string | null } {
  const [line = "", ...rest] = address.split(",");
  const number = /^\s*(\d+[a-z]?)\b/i.exec(line)?.[1]?.toLowerCase() ?? null;
  const words = tokens(line.replace(/#\s*\w+/g, " "));
  const street: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (UNIT.has(w)) break;
    if (/^\d/.test(w) || STREET.has(w) || w.length < 2) continue;
    street.push(w);
  }
  const tail = rest.join(",");
  const postcode =
    /\b\d{5}(?:-\d{4})?\b/.exec(tail)?.[0] ??
    /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.exec(tail)?.[0] ??
    /\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/i.exec(tail)?.[0] ??
    /\b\d{4}\b/.exec(tail)?.[0] ??
    null;
  return { number, street, postcode };
}

export function checkAddress(address: string, chunks: TextChunk[]): Omit<NapField, "field" | "google"> {
  const { number, street, postcode } = addressParts(address);
  const urls = new Set<string>();
  let other: { url: string; seen: string } | null = null;
  if (!street.length) return { status: "missing", url: null, seen: null, pages: 0 };
  const streetRe = new RegExp(`(?<![\\p{L}\\p{N}])${street.map(escapeRe).join(" ")}(?![\\p{L}\\p{N}])`, "gu");
  const pcFolded = postcode ? fold(postcode) : null;
  for (const c of chunks) {
    const text = whole(c);
    const f = foldWithMap(text);
    let same = false;
    for (const m of f.text.matchAll(streetRe)) {
      // The house number just before the street's name ("4301 guadalupe", "4301 n guadalupe").
      const before = f.text.slice(Math.max(0, m.index - 30), m.index);
      const n = /(\d+[a-z]?)(?: [\p{L}]{1,12}){0,2} ?$/u.exec(before)?.[1] ?? null;
      if (!number || n === number) {
        same = true;
        break;
      }
      // The street, with another number: an old address, or a typo. Without a number it says nothing.
      if (n && !other) {
        const start = m.index - (before.length - before.lastIndexOf(n));
        other = { url: c.url, seen: excerpt(text, start, m.index + m[0].length + 20, f.at) };
      }
    }
    if (same) {
      urls.add(c.url);
      continue;
    }
    if (!other && pcFolded) {
      const pc = findWords(f.text, pcFolded.split(" "));
      // The postcode without the street: the page gives another address in the same area.
      if (pc && f.text.slice(Math.max(0, pc.index - 80), pc.index).match(/\d+ ?[\p{L}]/u)) {
        other = { url: c.url, seen: excerpt(text, Math.max(0, pc.index - 60), pc.index + pc[0].length, f.at) };
      }
    }
  }
  if (urls.size) return { status: "found", url: [...urls][0], seen: null, pages: urls.size };
  if (other) return { status: "different", url: other.url, seen: other.seen, pages: 0 };
  return { status: "missing", url: null, seen: null, pages: 0 };
}

const digits = (s: string): string => s.replace(/\D/g, "");
/** The part of a number that's the same however it's written: the last ten digits (without a country code). */
const phoneKey = (s: string): string => digits(s).slice(-10);
const PHONE_RE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,5}\)|\d{2,5})[\s.-]\d{3,4}[\s.-]?\d{3,4}\b/g;

export function checkPhone(phone: string, chunks: TextChunk[]): Omit<NapField, "field" | "google"> {
  const key = phoneKey(phone);
  if (key.length < 7) return { status: "missing", url: null, seen: null, pages: 0 };
  const urls = new Set<string>();
  let other: { url: string; seen: string } | null = null;
  for (const c of chunks) {
    const numbers = [...c.content.matchAll(PHONE_RE)].map((m) => m[0]).filter((n) => digits(n).length >= 9 && digits(n).length <= 15);
    if (numbers.some((n) => phoneKey(n) === key) || digits(c.content).includes(key)) urls.add(c.url);
    else if (!other && numbers.length) other = { url: c.url, seen: numbers[0].trim() };
  }
  if (urls.size) return { status: "found", url: [...urls][0], seen: null, pages: urls.size };
  if (other) return { status: "different", url: other.url, seen: other.seen, pages: 0 };
  return { status: "missing", url: null, seen: null, pages: 0 };
}

/** The business's name, address and phone on Google Maps, against what its website's pages say. Free. */
export async function napCheck(b: Business & Pick<LocalBusiness, "name" | "address" | "phone">): Promise<NapReport> {
  const kb = await kbFor(b);
  const note = kbNote(kb, b);
  const blank = (field: NapField["field"], google: string | null): NapField => ({ field, google, status: null, url: null, seen: null, pages: 0 });
  if (!kb) return { kb, note, fields: [blank("name", b.name || null), blank("address", b.address), blank("phone", b.phone)] };

  const fields: NapField[] = [];
  // Name: pages with the name's first main word (the rest is checked in the text).
  const core = coreName(b.name).split(" ").filter(Boolean);
  const longest = [...core].sort((x, y) => y.length - x.length)[0];
  const nameChunks = longest ? await chunksWhere(kb.property, `(coalesce(p.title,'') || ' ' || coalesce(c.heading_path,'') || ' ' || c.content) ILIKE $2`, [like(core[0].length >= 3 ? core[0] : longest)], 600) : [];
  fields.push(b.name ? { field: "name", google: b.name, ...checkName(b.name, nameChunks) } : blank("name", null));

  if (b.address) {
    const { street, postcode } = addressParts(b.address);
    const wanted = [...street.slice(0, 1).map(like), ...(postcode ? [like(postcode)] : [])];
    const chunks = wanted.length ? await chunksWhere(kb.property, `(coalesce(c.heading_path,'') || ' ' || c.content) ILIKE ANY($2::text[])`, [wanted], 600) : [];
    fields.push({ field: "address", google: b.address, ...checkAddress(b.address, chunks) });
  } else fields.push(blank("address", null));

  if (b.phone) {
    const key = phoneKey(b.phone);
    const chunks = key.length >= 7 ? await chunksWhere(kb.property, `(regexp_replace(c.content, '\\D', '', 'g') LIKE $2 OR c.content ~ '[0-9][0-9 ().+-]{7,}[0-9]')`, [`%${key}%`], 600) : [];
    fields.push({ field: "phone", google: b.phone, ...checkPhone(b.phone, chunks) });
  } else fields.push(blank("phone", null));

  return { kb, note, fields };
}

/* ───────────────────────────── facts for a review reply ───────────────────────────── */

export type FactTopic = "hours" | "parking" | "booking" | "service";

export interface SiteFact {
  topic: FactTopic;
  /** One or two short sentences of the site, without links, email addresses or phone numbers. */
  text: string;
  /** The page it's from: for the user, never sent to the AI. */
  url: string;
}

const TOPIC_RE: Record<Exclude<FactTopic, "service">, RegExp> = {
  hours: /\b(hours?|opening|open(?:s|ed)? (?:on|at|late|early|until)|closed|closing|weekends?|saturdays?|sundays?|evenings?|after work|lunch ?time)\b/i,
  parking: /\b(park(?:ing|ed)?|garage|car ?park|parking lot)\b/i,
  booking: /\b(book(?:ed|ing)?|appointments?|schedul(?:e|ed|ing)|reschedul\w*|online form)\b/i,
};

/** Which of the topics a review talks about. */
export function reviewTopics(text: string | null | undefined): Exclude<FactTopic, "service">[] {
  const t = String(text ?? "");
  return (Object.keys(TOPIC_RE) as Exclude<FactTopic, "service">[]).filter((k) => TOPIC_RE[k].test(t));
}

/** A site's text as a fact: no Markdown, links, email addresses or phone numbers, one line, short. */
export function cleanFact(raw: string, max = 200): string {
  const text = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, " ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, " ")
    .replace(PHONE_RE, " ")
    .replace(/[#*_`>|<{}[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6)).trim()}…`;
}

const sentencesOf = (content: string): string[] =>
  content
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((s) => s.trim())
    .filter(Boolean);

const DAY_RE = /\b(mon|tues?|wed(nes)?|thu(rs?)?|fri|sat(ur)?|sun)(day)?s?\b|\bweekdays?\b|\bweekends?\b/i;
const TIME_RE = /\b\d{1,2}(:\d{2})?\s?(am|pm|a\.m\.|p\.m\.)\b|\b\d{1,2}:\d{2}\b|\bclosed\b/i;

/** The site's opening hours, as written: the lines that name a day and a time. */
function hoursFact(chunks: TextChunk[]): SiteFact | null {
  for (const c of chunks) {
    const lines = sentencesOf(c.content).filter((s) => DAY_RE.test(s) && TIME_RE.test(s) && s.length <= 160);
    if (lines.length) return { topic: "hours", text: cleanFact(`Opening hours: ${lines.slice(0, 7).join("; ")}`), url: c.url };
  }
  return null;
}

/** A sentence that gives a link, an email address or a phone number: never a fact (a reply must not carry them). */
const CONTACT = new RegExp(`https?:|\\bwww\\.|@|${PHONE_RE.source}`, "i");

/** The shortest sentence of these pages that says `re`, at least a few words long. */
function sentenceFact(topic: FactTopic, chunks: TextChunk[], re: RegExp, prefer?: RegExp): SiteFact | null {
  const found: { s: string; url: string; score: number }[] = [];
  for (const c of chunks) {
    for (const s of sentencesOf(c.content)) {
      if (CONTACT.test(s)) continue;
      const clean = cleanFact(s, 220);
      if (clean.length < 20 || !re.test(clean)) continue;
      found.push({ s: clean, url: c.url, score: (prefer?.test(`${c.url} ${c.title ?? ""}`) ? 0 : 1000) + clean.length });
    }
  }
  found.sort((a, b) => a.score - b.score);
  return found[0] ? { topic, text: cleanFact(found[0].s), url: found[0].url } : null;
}

/** Words of a review worth looking for in the site's page titles: not common words, not the business's or its town's. */
function reviewWords(text: string, b: Pick<LocalBusiness, "name" | "city" | "category">): string[] {
  const own = new Set(tokens(`${b.name} ${b.city ?? ""} ${b.category ?? ""}`));
  // The other topics' words (parking, book, Saturdays …) have facts of their own.
  const topical = (w: string) => Object.values(TOPIC_RE).some((re) => re.test(w));
  return [...new Set(tokens(text).filter((w) => w.length >= 4 && !STOP.has(w) && !own.has(w) && !/^\d+$/.test(w) && !topical(w)))];
}

/** A service the review names that the site has a page about: that page's title and a sentence that says it. */
async function serviceFact(kb: LocalKb, words: string[]): Promise<SiteFact | null> {
  if (!words.length) return null;
  const chunks = await chunksWhere(kb.property, `(coalesce(p.title,'') || ' ' || coalesce(c.heading_path,'')) ILIKE ANY($2::text[])`, [words.slice(0, 20).map(like)], 200);
  let best: { c: TextChunk; hit: string[] } | null = null;
  for (const c of chunks) {
    const head = tokens(`${c.title ?? ""} ${c.heading_path ?? ""}`);
    const hit = words.filter((w) => head.some((t) => sameWord(t, w)));
    if (hit.length && (!best || hit.length > best.hit.length)) best = { c, hit };
  }
  if (!best) return null;
  const re = new RegExp(`(?<![\\p{L}])(${best.hit.map((w) => escapeRe(stem(w))).join("|")})`, "iu");
  const said = sentenceFact("service", [best.c], re);
  const title = cleanFact(best.c.title ?? "", 80);
  const text = said ? `${title ? `${title}: ` : ""}${said.text}` : title;
  return text ? { topic: "service", text: cleanFact(text), url: best.c.url } : null;
}

/**
 * A few short facts from the business's own website that match what a review talks about (opening hours,
 * parking, booking, a service it names), for the reply's writer. None when the Knowledge Base isn't the
 * business's own site, or the review says nothing they'd answer. Free; never throws.
 */
export async function replyFacts(b: Business & Pick<LocalBusiness, "name" | "city" | "category">, review: { text: string | null }, max = 3): Promise<SiteFact[]> {
  try {
    const text = String(review.text ?? "").slice(0, 2500);
    if (!text.trim()) return [];
    const kb = await kbFor(b);
    if (!kb || kb.ownSite === false) return [];
    const out: SiteFact[] = [];
    for (const topic of reviewTopics(text)) {
      if (out.length >= max) break;
      let fact: SiteFact | null = null;
      if (topic === "hours") {
        fact = hoursFact(await chunksWhere(kb.property, `c.content ~* '(mon|tue|wed|thu|fri|sat|sun)[a-z]*' AND c.content ~* '[0-9]'`, [], 100));
      } else if (topic === "parking") {
        fact = sentenceFact("parking", await chunksWhere(kb.property, `c.content ~* '\\mpark(ing|ed)?\\M'`, [], 100), /\bpark(ing|ed)?\b/i, /contact|visit|location|direction|find/i);
      } else {
        fact = sentenceFact("booking", await chunksWhere(kb.property, `c.content ~* '\\m(book|booking|appointment|appointments|schedule)\\M'`, [], 100), /\b(book|booking|appointments?|schedule)\b/i, /book|appointment|schedule|contact/i);
      }
      if (fact) out.push(fact);
    }
    if (out.length < max) {
      const service = await serviceFact(kb, reviewWords(text, b));
      if (service && !out.some((f) => f.text === service.text)) out.push(service);
    }
    return out.slice(0, max);
  } catch {
    return [];
  }
}
