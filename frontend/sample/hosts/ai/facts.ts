/**
 * The claims sample articles make, and what a fact-check finds for each one. It's always the same for the same
 * claim. The crawler's search (../crawler/search.ts) finds pages to match, and the AI's verdict (replies-content.ts) only goes by what
 * those pages say, so a verdict always has real pages behind it.
 *
 * SAFETY: only sentences from the sample guides, and the claims in field-notes.ts, are in here. Any other claim, such
 * as one about a real person, company or event, isn't known. So no page is found to back or dispute it, and it's
 * always "unverified".
 */
import { seeded } from "../../world";
import { FIELD_NOTES, type Note } from "./field-notes";
import { SECOND_LOOKS } from "./second-looks";
import { SITE_TOPICS, kindOf, topicFor, topicIsOutdoors, topicSentences, type Topic } from "./topics";
import { GENERAL_TIPS, OUTDOOR_TIPS, sentencesOf } from "./writing";

export interface Fact {
  /** The sentence, as the main guide says it. */
  says: string;
  /** The topic it comes from, or which general guide. */
  kind: string;
  /** What the pages about it are called. */
  subject: string;
  /** "unclear" claims are never on the pages found, so they're unverified. */
  stance: "supported" | "disputed" | "unclear";
  /** What the pages that disagree say. */
  instead?: string;
  /** General advice that's in many sample articles, so it's only used when there's nothing better to check. */
  tip?: boolean;
  /** It's in the "Field notes on…" articles instead of the main guide, and makes sense by itself. */
  notes?: boolean;
}

const ORDERS = "add always ask avoid begin boil brush buy carry change check choose clean close compare cook cover cut decide do don't download dry fill find fix gather get give go hang hold keep learn leave let line list look make mark match measure move never note open pack pick pitch plan prefer press put read remember remove replace rinse rub run save seal see set show spend spray stamp start stay store switch take tell test think tighten trust try tumble turn use wait walk wash wear weigh work write";
const VERB = /\b(?:is|are|isn't|aren't|was|were|has|have|can|can't|may|might|will|won't|do|does|don't|doesn't|lasts?|weighs?|needs?|keeps?|takes?|costs?|dry|dries|traps?|suits?|works?|wears?|makes?|loses?|gives?|helps?|carry|carries|fits?|saves?|protects?|renews?|tells?|lets?|adds?|gets?|stays?|holds?|shows?|matters?|covers?|makes?|rules?)\b/i;
/** Whether a sentence states something that could be checked. Instructions, parts of sentences, and sentences that rely on the one before, don't. */
export const isStatement = (s: string): boolean =>
  !new RegExp(`^(?:${ORDERS.split(" ").join("|")})\\b`, "i").test(s) && !/^(?:it|it's|its|they|they're|they'll|their|this|that|these|those|then|there|yes|no|if|when|once|you(?! can\b)|you'll|ones)\b/i.test(s) && !/\?$/.test(s)
  && VERB.test(s) && !/^(?:a little|a lot|sometimes|mostly|usually|not|only)\b/i.test(s) && !(/^\w+ing\b/.test(s) && !/\b(?:is|are|can|makes?|helps?|takes?|keeps?|matters?)\b/i.test(s));

const MORE_ORDERS = /^(?:allow|answer|explain|feel|include|link|offer|reproof|rewrite|sort)\b/i;
/** Stricter, for text that isn't from a sample guide. It leaves out labels with instructions, parts of sentences and notes to a writer. */
export const isFullStatement = (s: string): boolean => {
  const rest = s.replace(/^[^.:]{2,40}:\s+/, "").replace(/^./, (c) => c.toUpperCase());
  // "A head torch that takes ordinary batteries" only has a verb after "that", so it isn't a sentence.
  // "Downside: takes some setup" and "Best for complex needs" don't say what they're about.
  return isStatement(s) && isStatement(rest) && !/^best\b/i.test(rest) && VERB.exec(rest)?.index !== 0 && VERB.test(rest.replace(/\b(?:that|which|who)\s+(?:\w+ly\s+)?[\w']+/gi, "")) && !MORE_ORDERS.test(rest) && !/^\w+, (?:with|in|even|for|and|which)\b/i.test(rest)
    && !/^a list\b|\b(?:readers?|the (?:page|title|table|section|brief))\b|, so (?:give|put|keep|add|start|use|choose|check|take|try|make|leave|don't)\b/i.test(rest);
};

/** A sentence's words, in any language, without its punctuation. */
const plain = (text: string): string => text.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
/** Its numbers, in order, with anything that changes what they mean, such as a minus, "%" or "$". */
const numbers = (text: string): string => (text.match(/[-−–+<>≤≥~±$£€]?\s?\d[\d,./]*\s?[%°$£€]?/g) ?? []).map((n) => n.replace(/\s/g, "").replace(/[.,/]+$/, "")).join(" ");

/** Everyday names for outdoor gear. Only these can go in front of a claim, so no name someone typed ends up in a search. */
const NOUNS = ["sleeping bags", "sleeping pads", "sleeping mats", "water filters", "camp chairs", "camp tables", "rucksacks", "hammocks", "headlamps", "lanterns", "snowshoes", "crampons", "gaiters", "beanies", "coolers", "quilts", "jackets", "gloves", "socks", "boots", "shoes", "tents", "tarps", "poles", "bags"];
export const nounIn = (text: string): string | undefined => NOUNS.find((n) => new RegExp(`\\b${n.slice(0, -1)}s?\\b`, "i").test(text) && kindOf(topicFor(n)) === "gear");

let known: Map<string, Fact> | null = null;
/** Every known claim, by its words. */
export function facts(): Map<string, Fact> {
  if (known) return known;
  known = new Map();
  const add = (says: string, kind: string, unclear = false) => {
    const look = SECOND_LOOKS[kind], key = plain(says), instead = look?.points.find(([s]) => plain(s) === key)?.[1];
    if (!look || known!.has(key) || key.split(" ").length < 4) return;
    known!.set(key, { says, kind, subject: look.subject, stance: instead ? "disputed" : unclear ? "unclear" : "supported", ...(instead ? { instead } : {}), ...(unclear ? { tip: true } : {}) });
  };
  // Sentences that name the subject are only in that one guide, so they aren't claims the general guides share.
  const from = (t: Topic, kind: string) => { for (const s of [...topicSentences(t), ...t.faq.map(([, a]) => a)].flatMap(sentencesOf)) if (SITE_TOPICS.includes(t) || !plain(s).includes(plain(t.name.replace(/^how to /, "")))) add(s, kind); };
  for (const t of SITE_TOPICS) from(t, t.id);
  for (const kind of ["gear", "trip", "project", "task"]) from(topicFor(SECOND_LOOKS[kind].subject), kind);
  // In each guide, about one in four of the claims that could be checked is unclear. Two stay supported, or all of them when there are fewer.
  for (const kind of Object.keys(SECOND_LOOKS)) {
    const list = [...known].filter(([, f]) => f.kind === kind && f.stance === "supported" && isStatement(f.says)).sort(([a], [b]) => seeded(`unclear|${a}`) - seeded(`unclear|${b}`));
    for (const [, f] of list.slice(0, Math.max(0, Math.min(Math.ceil(list.length / 4), list.length - 2)))) f.stance = "unclear";
  }
  for (const [kind, notes] of Object.entries(FIELD_NOTES)) for (const { says, stance, instead } of notes) {
    if (!known.has(plain(says))) known.set(plain(says), { says, kind, subject: SECOND_LOOKS[kind].subject, stance, ...(instead ? { instead } : {}), notes: true });
  }
  // General tips are in sample articles, but not on any other page.
  for (const s of OUTDOOR_TIPS.flatMap(sentencesOf)) add(s, "trip", true);
  for (const s of GENERAL_TIPS.flatMap(sentencesOf)) add(s, "project", true);
  return known;
}

/** Splits off the exact words `standalone` puts in front of a claim, such as "For trail running shoes, ". Any other words stay part of the claim. */
function splitLead(claim: string): { about: string; noun?: string; rest: string } {
  const text = claim.trim(), comma = text.indexOf(", "), about = text.slice(0, Math.max(0, comma)), noun = NOUNS.find((n) => about === `For ${n}`);
  return noun || Object.values(SECOND_LOOKS).some((l) => l.about === about) ? { about, noun, rest: text.slice(comma + 2) } : { about: "", rest: text };
}

/**
 * The known claim this is, or null for anything else. Every word and number must match, and so must the words in
 * front of it. So nothing anyone adds or changes (a name in any language, a number or a "not") can be backed or disputed.
 */
export function factFor(claim: string): Fact | null {
  const { about, noun, rest } = splitLead(claim), fact = facts().get(plain(rest));
  if (!fact || numbers(rest) !== numbers(fact.says)) return null;
  if (noun) return fact.kind === "gear" ? { ...fact, subject: noun } : null;
  return !about || about === SECOND_LOOKS[fact.kind].about ? fact : null;
}

/** What an article is about. A title such as "Snowshoes: how to choose" names its subject before the colon. */
function subjectOf(title: string): Topic {
  const whole = topicFor(title), start = title.includes(": ") ? topicFor(title.split(": ")[0]) : whole;
  return !topicIsOutdoors(whole) && topicIsOutdoors(start) ? start : whole;
}
/** Which kind an article is. */
export const kindIn = (title: string): string => (/\bgifts?\b/i.test(title) ? "gifts" : kindOf(subjectOf(title)));
/** The field notes for an article: its own subject's, or the general ones when it's about something else. Never another subject's. */
export function notesAbout(title: string): Note[] {
  const kind = kindIn(title);
  return /^(gear|trip|project|task)?$/.test(kind) ? FIELD_NOTES[topicIsOutdoors(subjectOf(title)) ? "trip" : "project"] : (FIELD_NOTES[kind] ?? []);
}
/** The claim made by these exact words in an article, or null. Every word and number must match. */
export function noteFor(notes: Note[], words: string): Fact | null {
  const note = notes.find(({ from, says }) => plain(from ?? says) === plain(words) && numbers(from ?? says) === numbers(words));
  return note ? factFor(note.says) : null;
}

/** A claim that makes sense by itself: "Most pairs last 300 to 500 miles" also says what kind of pairs. */
export function standalone(sentence: string, fact: Fact | null, article: string): string {
  const look = fact && SECOND_LOOKS[fact.kind];
  if (!look || fact.notes || /^(?:For|In|On|At|With) [^,]{3,40}, /.test(sentence) || look.clear.test(sentence) || fact.stance === "unclear" && /^(trip|project)$/.test(fact.kind)) return sentence;
  const noun = fact.kind === "gear" ? nounIn(article) : undefined, about = noun ? `For ${noun}` : look.about;
  return `${about}, ${/^[A-Z][a-z']* /.test(sentence) ? sentence.charAt(0).toLowerCase() + sentence.slice(1) : sentence}`;
}

/** Whether a piece of text says a sentence, ignoring punctuation. */
export const saysIt = (text: string, sentence: string): boolean => ` ${plain(text)} `.includes(` ${plain(sentence)} `);
