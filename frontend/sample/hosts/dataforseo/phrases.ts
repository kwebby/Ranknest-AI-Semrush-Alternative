/**
 * Builds searches that people could really type. No search uses a word twice ("camping hammock camping hammock"), and
 * words are only added where they make sense, so there's no "fuel canister for women" or "goal how to pack a backpack".
 */
import type { Topic } from "../ai/topics";

const clean = (s: string): string => s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").replace(/[?.!\s]+$/, "").trim();
const SMALL = new Set("a an the and or of to in on for with your you my is are do does did can could should would will how what which why when where who i it its this that be vs from at by as if not".split(" "));
const stem = (w: string): string => (/^(?:ultra)?light(?:weight)?$/.test(w) ? "light" : /^(?:cheap|affordable|budget)$/.test(w) ? "cheap" : w.replace(/(?:ies|es|s)$/, ""));

/** Whether a search says the same thing twice. Comparisons and "step by step" can repeat a word. */
export function repeats(search: string): boolean {
  const s = clean(search);
  if (/ vs\.? | versus | or /.test(s)) return false;
  const words = (s.replace(/\b(?:step[- ]by[- ]step|side[- ]by[- ]side|day[- ]to[- ]day)\b/g, " ").match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !SMALL.has(w)).map(stem);
  return new Set(words).size < words.length || (s.match(/ for /g) ?? []).length > 1;
}

const LEAD = /^(?:the |a |an )?(?:best|top[- ]rated|rated|top|good|cheap(?:est)?|affordable|budget|durable|new|compact|lightweight|small|most comfortable|professional)\s+(?=\S)/;
const WHAT_IT_IS = "reviews?|brands?|guides?|charts?|checklists?|tips|ideas|comparison|alternatives|mistakes|pros and cons|size guide";
const TRAIL = new RegExp(`\\s+(?:${WHAT_IT_IS}|common mistakes|explained|on sale|sale|prices?|cost|near me|online|accessories|on a budget|worth it|under \\$\\d+|20\\d\\d|for (?:men|women|kids|beginners|seniors|families|tall people))$`);

const isVs = (s: string): boolean => / vs\.? | versus /.test(s);
/** A question or a "how to", including its words for "which is better". */
export const isAsked = (s: string): boolean => /^(?:how|what|why|when|which|who|where|whose|can|could|do|does|is|are|should|will|would)\b/.test(clean(s));
/** A search for the user's own brand. */
const isBrand = (s: string): boolean => /^example\b|\bexample\.com\b|\bexample outdoors?\b/.test(s);

/** What a search is about: "top rated camping hammock 2026" is about a "camping hammock". Questions are kept as they are. */
export function coreOf(search: string): string {
  let s = clean(search).replace(/^what should (?:i|you) know about /, "").replace(/:? which (?:is better|should (?:i|you) choose)$/, "");
  // Choosing something is about the thing itself.
  s = s.replace(/^how to (?:choose|pick|buy|find) (?:(?:an?|the) )?(?:(?:best|right|good) )?(?=\S)/, "");
  if (isAsked(s) || isVs(s)) return s.replace(/\s+20\d\d$/, "");
  for (let was = ""; was !== s;) { was = s; s = s.replace(LEAD, "").replace(TRAIL, "").trim(); }
  return s;
}

/* ───────────────────────────── what kind of thing it is ───────────────────────────── */

/** Things people wear, or choose to fit their body. */
const WORN = /\b(?:boots?|shoes?|runners?|socks?|gaiters?|crampons?|jackets?|pants|trousers|hood(?:y|ies?)|gloves?|beanies?|hats?|(?:base )?layers?|backpacks?|packs?|daypacks?|rucksacks?|sleeping bags?|(?:trekking|hiking|walking) poles?)$/;
const GEAR = /\b(?:tents?|shelters?|sacks?|hammocks?|footprints?|stakes?|pads?|pillows?|stoves?|canisters?|cook sets?|mugs?|coolers?|headlamps?|lanterns?|filters?|bottles?|covers?|bags?|chairs?|tables?|kits?|tools?|cases?|liners?|quilts?|tarps?|mats?|snowshoes?|desks?|sprays?|poles?)$/;
const DOING = /\b(?:camping|hiking|backpacking|trekking|running|climbing|walking|cycling|kayaking|fishing|skiing|snowshoeing|yoga)$/;
const FIXING = /\b(?:repair|care|maintenance|fix|cleaning)$/;
const MEASURED = /\b(?:ratings?|lumens|r[- ]value|length|sizing|size|fill power|fill weight|capacity)$/;

/** What it is, and who or what it's for: "tents" and " for rain". */
const split = (core: string): [head: string, rest: string] => { const at = core.indexOf(" for "); return at < 0 ? [core, ""] : [core.slice(0, at), core.slice(at)]; };

export type Kind = "brand" | "howto" | "asked" | "vs" | "worn" | "gear" | "doing" | "fixing" | "measured" | "other";
export function kindOfSearch(core: string): Kind {
  if (isBrand(core)) return "brand";
  if (isVs(core)) return "vs";
  if (/^how to /.test(core)) return "howto";
  if (isAsked(core)) return "asked";
  const [head] = split(core);
  return FIXING.test(head) ? "fixing" : MEASURED.test(head) ? "measured" : WORN.test(head) ? "worn" : GEAR.test(head) ? "gear" : DOING.test(head) ? "doing" : "other";
}

/** More than one of something: "water filters". Anything that's already plural stays as it is. */
export const several = (core: string): string => {
  const [s, rest] = split(core);
  return `${/s$/.test(s) ? s : /[^aeiou]y$/.test(s) ? s.replace(/y$/, "ies") : /(?:x|z|ch|sh)$/.test(s) ? `${s}es` : `${s}s`}${rest}`;
};
/** Things that are only ever called by their plural name, such as "hiking boots" and "gaiters". */
const PAIRS = /\b(?:boots|shoes|runners|socks|gaiters|crampons|pants|trousers|gloves|trekking poles|stakes|snowshoes)$/;
/** One of something: "a water filter". Pairs stay plural, as in "hiking boots". */
export const oneOf = (core: string): string => {
  const [s, rest] = split(core);
  if (PAIRS.test(s)) return core;
  const one = s.replace(/ies$/, "y").replace(/([^s])s$/, "$1");
  return `${/^(?:[aeio]|u(?!sed|ni))/.test(one) ? "an" : "a"} ${one}${rest}`;
};
/** It before another noun: "water filter mistakes" and "hiking boot mistakes". */
export const asPart = (core: string): string => (/\b(?:pants|trousers)$/.test(core) ? core : core.replace(/ies$/, "y").replace(/([^s])s$/, "$1"));

/* ───────────────────────────── searches around it ───────────────────────────── */

/** The searches people make around something, the most common first. None of them includes a year. */
function formsFor(core: string, kind: Kind): string[] {
  const items = several(core), one = oneOf(core), [head, rest] = split(core), thing = `${asPart(head)}${rest}`, task = core.replace(/^how to /, "");
  switch (kind) {
    case "brand": return ["example outdoors reviews", "example outdoors returns policy", "is example outdoors good quality", "example outdoors delivery times", "example outdoors size guide", "example outdoors warranty", "shops like example outdoors", "example outdoors gift cards", "where are example outdoors stores"];
    case "howto": return [`${core} for beginners`, `${core} step by step`, `how long does it take to ${task}`, `what do you need to ${task}`, `easiest way to ${task}`, `common mistakes when you ${task}`, `when should you ${task}`];
    case "doing": return [`${core} for beginners`, `what to pack for ${core}`, `${core} checklist`, `what to wear for ${core}`, `${core} tips`, `common ${core} mistakes`, `how to plan your first ${core} trip`, `how to stay safe when ${core}`];
    case "measured": return [`${core} explained`, `what ${core} do i need`, `${core} chart`, `how to choose the right ${core}`, `${core} for beginners`, `how to compare ${core}`, `common questions about ${core}`];
    case "fixing": return [`${core} step by step`, `${core} at home`, `what do you need for ${core}`, `how long does ${core} take`, `${core} for beginners`, `${core} cost`, `common ${core} mistakes`];
    case "worn": return [`best ${items}`, `${items} for women`, `${items} for men`, `how to choose ${one}`, `how should ${items} fit`, `${items} for beginners`, `how to care for ${one}`, `common mistakes when buying ${one}`, `how long do ${items} last`, `are expensive ${items} worth it`];
    case "gear": return [`best ${items}`, `how to choose ${one}`, `${items} for beginners`, `what to look for in ${one}`, `lightweight ${items}`, `how to care for ${one}`, `common mistakes when buying ${one}`, `how long do ${items} last`, `are expensive ${items} worth it`, `${thing} buying guide`];
    case "other": return [`best ${core}`, `${core} for beginners`, `how to choose ${core}`, `${core} explained`, `${core} checklist`, `${core} tips`, `common mistakes with ${core}`, `${core} examples`];
    default: return [];
  }
}

/** Only what makes sense, without the search itself, a repeat or another search that means the same. */
export function natural(list: string[], search = ""): string[] {
  const seen = new Set([clean(search)]);
  return list.map(clean).filter((s) => { if (!s || repeats(s) || seen.has(s)) return false; seen.add(s); return true; });
}

/** Searches around one search. `t` is what it's about. The sample site's own topics have searches and questions of their own. */
export function around(search: string, t: Topic, year: number): string[] {
  const s = clean(search).replace(/^what should (?:i|you) know about /, ""), core = coreOf(s), kind = kindOfSearch(core), things = kind === "worn" || kind === "gear", questions = t.faq.map(([q]) => q);
  // "Best water filters 2026" makes sense, but "how to wash merino wool 2026" doesn't.
  const dated = things && !/\b20\d\d\b/.test(s) ? [/^best /.test(s) && !TRAIL.test(s) ? `${s} ${year}` : `best ${several(core)} ${year}`] : [];
  if (t.page) {
    const name = t.kind === "guide" && !isAsked(t.name) ? t.name : "";
    return natural([...t.keywords, ...questions, ...(name ? [...t.terms.slice(0, 4).map((term) => `${asPart(name)} ${term}`), `common ${asPart(name)} mistakes`, `${name} compared`] : []), ...dated], s);
  }
  // Two things are compared using the guide's own searches. A question it has no guide for uses its answers' questions.
  return natural([...(kind === "vs" ? [...t.keywords, ...questions] : kind === "asked" ? questions.filter((q) => !/ it | them /.test(` ${q} `)) : formsFor(core, kind)), ...(things ? [`${several(core)} compared`] : []), ...dated], s);
}

/** Whether words such as "best" can go before a search. They can't when it has one, or when it isn't a thing. */
export function canStart(search: string, words: string): boolean {
  const s = clean(search), kind = kindOfSearch(coreOf(s));
  if (LEAD.test(s) || repeats(`${words} ${s}`) || /\b20\d\d$/.test(s)) return false;
  if (words === "most comfortable") return kind === "worn" || /\b(?:pads?|mats?|pillows?|chairs?|hammocks?)$/.test(coreOf(s));
  if (words === "professional") return kind === "other";
  return kind === "worn" || kind === "gear" || (kind === "other" && /^(?:best|cheap|affordable|good|new|top rated|budget)$/.test(words));
}
/** Whether questions such as "how long do … last" make sense for a search. */
export const canAsk = (search: string): boolean => { const s = clean(search); return /^(?:worn|gear)$/.test(kindOfSearch(coreOf(s))) && !LEAD.test(s) && !/\b20\d\d$/.test(s) && !new RegExp(`\\b(?:${WHAT_IT_IS}|sale|prices?|cost)$`).test(s); };

/** Things people choose for the season, and things they can mend. */
const SEASONAL = /\b(?:boots|shoes|runners|socks|jackets?|pants|gloves?|layers?|tents?|hammocks?|sleeping (?:bags?|pads?)|stoves?)$/;
const REPAIRED = /\b(?:boots|shoes|jackets?|tents?|hammocks?|sleeping (?:bags?|pads?)|stoves?|backpacks?|packs?|trekking poles|filters?|chairs?|tables?|headlamps?)$/;

/** Whether something can be added to a search. "For women" only suits things that people wear or that have to fit. */
export function canAdd(search: string, words: string): boolean {
  const s = clean(search), core = coreOf(s), kind = kindOfSearch(core), w = clean(words);
  if (repeats(`${s} ${w}`)) return false;
  if (/^for (?:wom[ae]n|men|tall people|seniors|kids)$/.test(w)) return kind === "worn" && !/ for /.test(s);
  if (/^for /.test(w) && / for /.test(s)) return false;
  if (/^for (?:rain|(?:hot|cold) weather|summer|winter)$/.test(w)) return (SEASONAL.test(core) || kind === "doing") && !/\b(?:rain|winter|summer|snow|cold|season)\b/.test(s);
  if (/^(?:repair|maintenance|accessories)$/.test(w)) return REPAIRED.test(core);
  if (/^(?:checklist|ideas)$/.test(w) && (kind === "worn" || kind === "gear")) return false;
  if (/^20\d\d$/.test(w)) return (kind === "worn" || kind === "gear" || kind === "other") && !/\b20\d\d\b/.test(s);
  if (/^for small spaces$|^for large groups$/.test(w)) return /\b(?:tents?|chairs?|tables?|stoves?|desks?|coolers?|lanterns?|cook sets?)$/.test(core);
  if (/^(?:size guide|sizes)$/.test(w)) return kind === "worn";
  // "Reviews tips" and "checklist guide" don't mean anything.
  if (/\b20\d\d$/.test(s) || new RegExp(`\\b(?:${WHAT_IT_IS}|sale|prices?)$`).test(s)) return /^for (?:beginners|families)$|^online$/.test(w);
  if (kind === "other") return /^(?:for beginners|reviews|guide|price|comparison|checklist|tips|ideas|online|alternatives|pros and cons|on a budget|brands|20\d\d)$/.test(w);
  if (kind === "fixing") return /^(?:for beginners|near me|price|tips|guide|on a budget)$/.test(w);
  if (kind === "doing") return /^(?:for (?:beginners|kids)|checklist|tips|ideas|guide|on a budget|accessories|near me)$/.test(w);
  if (kind === "measured") return /^(?:guide|comparison|for beginners|tips)$/.test(w);
  if (kind === "brand") return /^(?:reviews|sale|online|near me|price|size guide)$/.test(w);
  return true;
}

/** Whether every word in a search suits what it's about. "Fuel canister for women" and "cooler for men tips" don't. */
export function suits(search: string): boolean {
  const s = clean(search), found = /^(.*?) for (?:wom[ae]n|men)\b/.exec(s);
  return !found || /^(?:worn|brand|howto|asked|vs)$/.test(kindOfSearch(coreOf(found[1])));
}
