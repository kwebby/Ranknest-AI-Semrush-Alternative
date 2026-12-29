/**
 * Which businesses an AI answer names, and in what order. Client-safe and pure.
 *
 * Known businesses (this business and the places its scans found) are matched by name and website:
 * names are compared folded (case, accents, "&" = "and", apostrophes and punctuation ignored, spaces
 * optional, a trailing "LLC", "PLLC", "DDS" … or " - Austin" left off), so "Bright Smile Dental",
 * "BrightSmile Dental, PLLC" and "bright-smile dental" are one business. A website counts when the
 * answer writes it ("brightsmiledental.example").
 *
 * Businesses nobody scanned are found the way answers list them: a bold name or a heading starting a
 * line, a numbered line's leading name, and ChatGPT's business cards. Generic headings ("Top picks",
 * "Things to consider") are left out. The answer is someone else's words: this only reads them.
 *
 * Position = the business's place among the businesses the answer names, counting from 1: ChatGPT's
 * cards first in their order, then everything else in the order it first appears.
 */

import { ownsHost } from "@/lib/geo/owns";
import type { AiAnswer } from "./types";

export interface KnownBusiness {
  /** "c:<cid>" for a place, "you" for this business. */
  key: string;
  name: string;
  domain: string | null;
  cid: string | null;
  you?: boolean;
}

export interface Named {
  key: string;
  name: string;
  domain: string | null;
  cid: string | null;
  you: boolean;
  /** Matched to a place a scan found (or this business). */
  known: boolean;
  /** 1-based place in the answer's order. */
  position: number;
}

/* ───────────────────────────── folding ───────────────────────────── */

interface Folded {
  text: string;
  /** For each character of `text`, where it came from in the original. */
  at: number[];
}

const LETTER = /[\p{L}\p{N}]/u;

/**
 * Lower case, accents off, "&" and "+" as " and ", apostrophes dropped, every other mark a space,
 * spaces collapsed; with the original position of each character, so a match can be shown in place.
 */
export function foldWithMap(input: string): Folded {
  const out: string[] = [];
  const at: number[] = [];
  const push = (s: string, i: number) => {
    for (const ch of s) {
      if (ch === " " && (out.length === 0 || out[out.length - 1] === " ")) continue;
      out.push(ch);
      at.push(i);
    }
  };
  let i = 0;
  for (const ch of String(input ?? "")) {
    const code = ch.charCodeAt(0);
    if (code < 128) {
      // The common case, without Unicode work: letters and digits as they are (lower case), the rest a space.
      if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) push(ch, i);
      else if (code >= 65 && code <= 90) push(String.fromCharCode(code + 32), i);
      else if (ch === "&" || ch === "+") push(" and ", i);
      else if (ch !== "'" && ch !== "`") push(" ", i);
    } else if (/['’‘´]/.test(ch)) {
      /* dropped: "Dr. Lee’s" = "dr lees" */
    } else {
      const base = ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
      push(LETTER.test(base) ? base : " ", i);
    }
    i += ch.length;
  }
  while (out[out.length - 1] === " ") {
    out.pop();
    at.pop();
  }
  return { text: out.join(""), at };
}

export const fold = (s: string): string => foldWithMap(s).text;

const LEGAL = new Set(["llc", "pllc", "inc", "ltd", "limited", "pc", "pa", "corp", "co", "dds", "dmd", "md", "plc", "gmbh", "lp", "llp"]);

/** A business name as it's compared: folded, "LLC" and the like off the end, " - Austin" style branches off. */
export function coreName(name: string): string {
  const raw = String(name ?? "");
  // "Bright Smile Dental - South Austin", "Bright Smile Dental | Austin": the part before the dash, when it's a name on its own.
  const head = raw.split(/\s[-–—|]\s/)[0];
  const words = fold(head.length >= 4 ? head : raw).split(" ").filter(Boolean);
  while (words.length > 1 && LEGAL.has(words[words.length - 1])) words.pop();
  return words.join(" ");
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A pattern for a folded name in folded text: whole words, the spaces between them optional ("brightsmile"). */
function namePattern(core: string): RegExp | null {
  if (core.replace(/ /g, "").length < 4) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}])${core.split(" ").map(escapeRe).join(" ?")}(?![\\p{L}\\p{N}])`, "gu");
}

/** A website written in the text ("brightsmiledental.example"), folded the same way. */
function domainPattern(domain: string | null): RegExp | null {
  const d = fold(String(domain ?? "").replace(/^www\./, ""));
  if (!d || !d.includes(" ")) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(d)}(?![\\p{L}\\p{N}])`, "gu");
}

/** A known business's patterns, made once per list. `generic`: its name is only common words, so it counts only in capitals. */
interface Matcher {
  k: KnownBusiness;
  core: string;
  name: RegExp | null;
  domain: RegExp | null;
  generic: boolean;
}

export function matchersOf(known: KnownBusiness[], ignore: Set<string> = new Set()): Matcher[] {
  return known.map((k) => {
    const core = coreName(k.name);
    const generic = core.split(" ").every((w) => GENERIC.has(w) || ignore.has(w));
    return { k, core, name: namePattern(core), domain: domainPattern(k.domain), generic };
  });
}

/** "Family Dental" as a name, not "a family dental practice": every word of the original starts with a capital. */
const capitalised = (original: string): boolean => original.split(/[^\p{L}\p{N}]+/u).filter(Boolean).every((w) => /^[\p{Lu}\p{N}]/u.test(w));

function spans(text: string, f: Folded, m: Matcher): [number, number][] {
  const out: [number, number][] = [];
  // The website first, so "brightsmiledental.example" is one match, not its name inside it.
  for (const re of [m.domain, m.name]) {
    if (!re) continue;
    re.lastIndex = 0;
    for (const hit of f.text.matchAll(re)) {
      const start = f.at[hit.index];
      const last = f.at[hit.index + hit[0].length - 1];
      // The end of the last character's own text (one UTF-16 unit, or two outside the BMP).
      const end = last + ((text.codePointAt(last) ?? 0) > 0xffff ? 2 : 1);
      if (re === m.name && m.generic && !capitalised(text.slice(start, end))) continue;
      if (!out.some(([s, e]) => start < e && end > s)) out.push([start, end]);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/** Every place a known business is written in `text`, as [start, end) in the original text (for highlighting). */
export function findAll(text: string, b: Pick<KnownBusiness, "name" | "domain">, ignore: Set<string> = new Set()): [number, number][] {
  const [m] = matchersOf([{ key: "", cid: null, ...b }], ignore);
  return spans(text, foldWithMap(text), m);
}

/* ───────────────────────────── names nobody scanned ───────────────────────────── */

const GENERIC = new Set([
  "top", "best", "pick", "picks", "summary", "tip", "tips", "why", "how", "what", "when", "where", "which", "who", "cost", "costs", "price", "prices", "pricing",
  "insurance", "location", "locations", "hour", "hours", "review", "reviews", "service", "services", "note", "notes", "conclusion", "overview", "key", "considerations",
  "consider", "factor", "factors", "option", "options", "recommendation", "recommendations", "bottom", "line", "highlight", "highlights", "pro", "pros", "con", "cons",
  "feature", "features", "address", "phone", "website", "rating", "ratings", "more", "other", "also", "final", "thoughts", "quick", "look", "here", "are", "is", "a",
  "an", "the", "and", "or", "for", "to", "of", "in", "on", "with", "your", "you", "my", "our", "need", "needs", "choose", "choosing", "choice", "choices", "list",
  "comparison", "compare", "faq", "faqs", "step", "steps", "things", "thing", "know", "about", "near", "me", "area", "areas", "nearby", "open", "now", "today", "emergency",
  "general", "family", "cosmetic", "specialty", "specialties", "specialist", "specialists", "good", "great", "highly", "rated", "affordable", "budget", "cheap", "popular",
  "local", "favorite", "favorites", "favourite", "notable", "mentions", "mention", "honorable", "honourable", "additional", "places", "place", "spots", "spot", "visit",
  "booking", "book", "appointment", "appointments", "contact", "details", "info", "information", "sources", "source", "takeaway", "takeaways", "verdict", "option",
]);

/** A line's leading name: a bold span or heading that starts it, or a numbered line's first words. */
const LEADS: RegExp[] = [
  /^\s{0,3}(?:#{1,6}\s*)?(?:\d{1,2}[.)]\s*|[-*•]\s+)?\*\*([^*\n]{2,90}?)\*\*/,
  /^\s{0,3}#{1,6}\s+(?:\d{1,2}[.)]\s*)?([^\n#]{2,90})$/,
  /^\s{0,3}\d{1,2}[.)]\s+([A-Z0-9][^\n:–—(]{1,70}?)(?=\s+[–—-]\s|:|\s\(|$)/,
];

/** A name worth listing, or null: 1–7 words written as a name, not a heading made of common words or a sentence. */
export function asBusinessName(raw: string, ignore: Set<string> = new Set()): string | null {
  const name = raw.replace(/\*\*/g, "").replace(/^[\s#>*-]+/, "").replace(/[\s:;,.–—-]+$/, "").trim();
  if (name.length < 2 || name.length > 80) return null;
  if (!/^[\p{Lu}\p{N}]/u.test(name)) return null;
  if (/[?!]|\b(is|are|was|were|will|can|should|you|your|we|our)\b/i.test(name) && name.split(" ").length > 3) return null;
  // Written as a name: every word longer than three letters starts with a capital ("Lone Star Smiles",
  // "Dr. Kim's Dental Studio"). Headings in sentence case ("What it costs", "Start with the problem") aren't.
  const long = name.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+/u, "")).filter((w) => w.replace(/[^\p{L}\p{N}]/gu, "").length > 3);
  if (long.some((w) => !/^[\p{Lu}\p{N}]/u.test(w))) return null;
  const words = fold(name).split(" ").filter(Boolean);
  if (!words.length || words.length > 7) return null;
  if (words.every((w) => GENERIC.has(w) || ignore.has(w) || /^\d+$/.test(w))) return null;
  return name;
}

/** Leading names of the answer's lines, in order, with where each starts. */
export function leadingNames(text: string, ignore: Set<string> = new Set()): { name: string; at: number }[] {
  const out: { name: string; at: number }[] = [];
  let offset = 0;
  for (const line of String(text ?? "").split("\n")) {
    for (const re of LEADS) {
      const m = re.exec(line);
      if (!m) continue;
      const name = asBusinessName(m[1], ignore);
      if (name) out.push({ name, at: offset + Math.max(0, line.indexOf(m[1])) });
      break;
    }
    offset += line.length + 1;
  }
  return out;
}

/* ───────────────────────────── one answer ───────────────────────────── */

interface Hit {
  key: string;
  name: string;
  domain: string | null;
  cid: string | null;
  you: boolean;
  known: boolean;
  at: number;
}

/** The known business a name or website is, when it's one. */
function knownFor(name: string, domain: string | null, matchers: Matcher[]): KnownBusiness | null {
  if (domain) {
    const byDomain = matchers.find((m) => m.k.domain && (ownsHost(m.k.domain, domain) || ownsHost(domain, m.k.domain)));
    if (byDomain) return byDomain.k;
  }
  const f = fold(name);
  const core = coreName(name);
  for (const m of matchers) {
    if (!m.core) continue;
    if (m.core === core) return m.k;
    if (m.name && !m.generic && new RegExp(m.name.source, "u").test(f)) return m.k;
  }
  return null;
}

/**
 * The businesses an answer names, in its order (see the file's note). `ignore`: words that alone
 * don't make a name (the town, the category), so "Austin Dentists" isn't listed as a business.
 */
export function namedIn(answer: Pick<AiAnswer, "text" | "listed">, known: KnownBusiness[] | Matcher[], ignore: Set<string> = new Set()): Named[] {
  const matchers: Matcher[] = known.length && "k" in known[0] ? (known as Matcher[]) : matchersOf(known as KnownBusiness[], ignore);
  const hits: Hit[] = [];
  const asKnown = (k: KnownBusiness, at: number): Hit => ({ key: k.key, name: k.name, domain: k.domain, cid: k.cid, you: !!k.you, known: true, at });
  // Businesses nobody scanned, by their core name: a card and the same name in the text are one business,
  // and so are "Austin Family Dental" and "Austin Family Dental South" (the first one's key).
  const unknown = new Map<string, string>();
  const unknownKey = (core: string, fallback: string): string => {
    for (const [other, key] of unknown) if (other === core || other.startsWith(`${core} `) || core.startsWith(`${other} `)) return key;
    unknown.set(core, fallback);
    return fallback;
  };
  answer.listed.forEach((l, i) => {
    const k = knownFor(l.name, l.domain, matchers);
    if (k) return void hits.push(asKnown(k, -1000 + i));
    const core = coreName(l.name);
    hits.push({ key: unknownKey(core, l.domain ? `d:${l.domain}` : `n:${core}`), name: l.name, domain: l.domain, cid: null, you: false, known: false, at: -1000 + i });
  });
  const folded = foldWithMap(answer.text);
  for (const m of matchers) {
    const first = spans(answer.text, folded, m)[0];
    if (first) hits.push(asKnown(m.k, first[0]));
  }
  for (const c of leadingNames(answer.text, ignore)) {
    if (knownFor(c.name, null, matchers)) continue;
    const core = coreName(c.name);
    if (!core) continue;
    hits.push({ key: unknownKey(core, `n:${core}`), name: c.name, domain: null, cid: null, you: false, known: false, at: c.at });
  }
  hits.sort((a, b) => a.at - b.at);
  const out: Named[] = [];
  const seen = new Set<string>();
  for (const h of hits) {
    if (seen.has(h.key)) continue;
    seen.add(h.key);
    out.push({ key: h.key, name: h.name, domain: h.domain, cid: h.cid, you: h.you, known: h.known, position: out.length + 1 });
  }
  return out;
}

/** Words that alone never make a business's name here: the town's and the category's. */
export function ignoreWords(b: { city: string | null; category: string | null; categories: string[] }): Set<string> {
  const words = [b.city ?? "", b.category ?? "", ...b.categories].flatMap((s) => fold(s).split(" ")).filter(Boolean);
  const out = new Set<string>();
  for (const w of words) {
    out.add(w);
    out.add(`${w}s`);
    if (w.endsWith("ist")) out.add(`${w.slice(0, -3)}al`).add(`${w.slice(0, -3)}istry`);
  }
  return out;
}
