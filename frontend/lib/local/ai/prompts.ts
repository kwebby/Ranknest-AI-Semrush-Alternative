/**
 * The questions a customer might ask an AI about a business like this one, made from its keywords,
 * category and town. Free: nothing is looked up. Client-safe.
 *
 * "Near me" means nothing to an AI asked from a data centre, so it becomes the town. Questions that
 * name another business are never made: the point is to see who the AI recommends.
 */

import { MAX_PROMPTS, PROMPT_MAX_CHARS } from "./types";

const clean = (s: string): string => s.replace(/\s+/g, " ").trim();
const lower = (s: string | null | undefined): string => clean(String(s ?? "")).toLowerCase();

/** "a dentist", "an orthodontist". */
const article = (noun: string): string => (/^[aeiou]/i.test(noun) && !/^(uni|eu|one)/i.test(noun) ? `an ${noun}` : `a ${noun}`);

/** A keyword with "near me" (and the like) swapped for the town, and the town added when it has none. */
export function withTown(keyword: string, city: string): string {
  const k = lower(keyword).replace(/\b(near me|nearby|near by|close to me|in my area)\b/g, "").replace(/\s+/g, " ").trim();
  if (!city) return k;
  return k.includes(city) ? k : `${k} in ${city}`;
}

/** Up to 20 prompts, most useful first. The same business always gets the same list. */
export function suggestPrompts(b: { category: string | null; city: string | null; keywords: string[] }, max = MAX_PROMPTS): string[] {
  const city = lower(b.city);
  const cat = lower(b.category);
  const where = city ? ` in ${city}` : "";
  const out: string[] = [];
  const add = (p: string) => {
    const t = clean(p).slice(0, PROMPT_MAX_CHARS);
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  if (cat) {
    add(`best ${cat}${where}`);
    add(`who's a good ${cat}${city ? ` near downtown ${city}` : ""}`);
    add(`which ${cat}${where} has the best reviews`);
  }
  // The user's keywords, as questions ("who's a good emergency dentist near downtown austin"), town and "near me" taken out first.
  const kinds = [...new Set(b.keywords.map((k) => withTown(k, "").replace(city ? new RegExp(`\\b${city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g") : /$^/, "").replace(/\s+/g, " ").trim()))].filter((k) => k && k !== cat);
  // A keyword that already says "best"/"top" ("best dentist near me") isn't asked as "best best dentist".
  const bare = (k: string) => k.replace(/^(?:the\s+)?(?:best|top(?:\s+rated)?|good)\s+/i, "");
  for (const k of kinds) add(`best ${bare(k)}${where}`);
  for (const k of kinds) add(`who's a good ${bare(k)}${city ? ` near downtown ${city}` : ""}`);
  if (cat) {
    add(`top rated ${cat}${where}`);
    add(`affordable ${cat}${where}`);
    add(`${cat}${where} open on saturday`);
    add(`recommend ${article(cat)}${where} for a family`);
    add(`I just moved to ${city || "town"}. Which ${cat} should I go to?`);
    add(`${cat}${where} with good parking`);
  }
  for (const k of kinds) add(`recommend ${article(bare(k))}${where}`);
  for (const k of kinds) add(`${k}${where}`);
  return out.slice(0, max);
}

/** The user's list, tidied: one line each, no repeats, at most 20. */
export function cleanPrompts(input: unknown): string[] {
  const list = Array.isArray(input) ? input : [];
  const out: string[] = [];
  for (const v of list) {
    if (typeof v !== "string") continue;
    // eslint-disable-next-line no-control-regex
    const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, PROMPT_MAX_CHARS);
    if (t.length < 3 || out.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
    out.push(t);
    if (out.length >= MAX_PROMPTS) break;
  }
  return out;
}
