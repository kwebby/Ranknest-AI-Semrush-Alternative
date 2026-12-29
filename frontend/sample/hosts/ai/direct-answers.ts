/** Direct answers to a list of searches, for new sections, page edits and articles. They only use the sample guides. */
import { replyTo, subjectIn } from "./questions";
import { SITE_TOPICS, capitalise, sentencesOf, topicFor, topicIsOutdoors, type Topic } from "./topics";

const SMALL = new Set("a an the and or of to in on for with your you my is are do does did can could should would will how what which why when where who i it its this that be vs from at by as more much many need get use using".split(" "));
/** Words that ask for a guide to the whole subject, not one part of it. */
const BROAD = /^(?:best|better|good|top|guide|tip|advice|choos|pick|buy|new|late|right|review|20\d\d|about|know|explain)$/;
const stem = (w: string): string => w.replace(/(?:ings?|ies|ed|es|s|e)$/, "");
export const stems = (s: string): string[] => [...new Set((s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !SMALL.has(w)).map(stem))];
export const overlap = (a: string, b: string): number => { const x = new Set(stems(a)); return stems(b).filter((w) => x.has(w)).length; };

/** A search as a heading, such as "How do you pitch a tent in snow?". */
export const headingFor = (search: string): string => {
  const s = capitalise(search.trim().replace(/[?.!\s]+$/, ""));
  return /^(?:what|which|how (?!to\b)|why|when|where|who|is|are|can|could|should|do|does|will)\b/i.test(s) ? `${s}?` : s;
};

/** What a list of searches, and the page they're for, are about. */
export function subjectOf(page: string, searches: string[]): Topic {
  const own = page ? topicFor(page.replace(/^https?:\/\/[^/]+/, "").replace(/\/$/, "").split("/").pop()!.replace(/[-_]+/g, " ")) : null;
  if (own && SITE_TOPICS.includes(own)) return own;
  const all = searches.filter(Boolean).map((q) => replyTo(q)?.topic ?? topicFor(subjectIn(q) || q.toLowerCase())), times = (t: Topic) => all.filter((x) => x.id === t.id).length, most = [...all].sort((a, b) => times(b) - times(a));
  const known = most.find((t) => SITE_TOPICS.includes(t));
  if (known && times(known) * 3 >= all.length) return known;
  return (own && topicIsOutdoors(own) ? own : undefined) ?? most[0] ?? own ?? topicFor("planning a small project");
}

/** Whether a topic covers a whole area, so its name says nothing about what was asked. */
export const isBroad = (t: Topic): boolean => /^(?:your options|outdoor gear)$/.test(t.name);

export const tableOf = (t: Topic): string => ["| Option | Best for | Downside |", "| --- | --- | --- |", ...t.options.map((o) => `| ${o.join(" | ")} |`)].join("\n");

/** Words that are close enough for a sentence about one to help with another. */
const CLOSE = ["person people size space room place fit", "price cost cheap budget expensive value", "wash clean care store dry", "warm cold temperature winter", "light weight lightweight heavy ultralight", "wet rain waterproof damp dry", "start beginner first easy"].map((g) => new Set(g.split(" ").map(stem)));
const close = (a: string, b: string): boolean => CLOSE.some((g) => g.has(a) && g.has(b));
/** How well a sentence fits some words: one point for each word in it, or half for a similar one. */
const scoreOf = (words: string[], text: string): number => { const has = stems(text); return words.reduce((n, w) => n + (has.includes(w) ? 1 : has.some((x) => close(w, x)) ? 0.5 : 0), 0); };
/** Advice for common searches that a guide doesn't cover. */
const GENERAL: [asked: RegExp, only: RegExp, text: string][] = [
  [/\b(?:prices?|costs?|cheap\w*|budget|expensive|value|worth)\b/i, /./, "A higher price doesn't always mean a better choice. Spend more where a failure would spoil the trip, and save on things that are easy to replace."],
  [/\bbeginners?\b|\bfirst[- ]time\b/i, /./, "Keep it simple at first. Choose something that suits the trips you take most, and try it close to home."],
  [/\b(?:wom[ea]n|men)(?:'?s)?\b|\bkids?\b|\bwide\b/i, /^(?:trail-shoes|boots-vs-runners|base-layer|down-synthetic|backpack|sleeping-bag)$/, "Choose by fit, not by the label. Try a few, wearing what you'd normally take, and pick the most comfortable one."],
];

export interface Answered { heading: string; text: string }
/**
 * Answers each search under its own heading, with the answer in its first sentence. Searches that mean the same
 * share an answer, and no sentence is used twice. `left` has the searches our guides can't answer. `page` is what
 * the page says already, so its sentences come last. `said` is text that's already in the reply.
 */
export function answerAll(main: Topic, searches: string[], page = "", said: string[] = []): { answered: Answered[]; left: string[] } {
  const used = new Set<string>(said), already = page.toLowerCase().replace(/\s+/g, " "), answered: Answered[] = [], left: string[] = [], met = new Set<string>();
  const take = (list: string[]): string => { for (const s of list) used.add(s); return list.join(" "); };
  const words = new Set(stems([main.name, ...main.keywords, ...main.terms].join(" ")).filter((w) => !BROAD.test(w)));
  for (const search of searches) {
    const own = replyTo(search), about = own?.topic ?? topicFor(subjectIn(search) || search), t = about === main || !SITE_TOPICS.includes(about) ? main : about;
    // A search about something else is left out, not given an answer that happens to share a word.
    if (t === main && about !== main && !stems(search).some((w) => words.has(w))) { left.push(search); continue; }
    const name = new Set(stems(t.name)), special = stems(search).filter((w) => !BROAD.test(w) && !name.has(w));
    const key = `${t.id}|${special.sort().join(" ")}`;
    if (met.has(key) && !own) continue;
    met.add(key);
    const fresh = (list: string[]) => list.filter((s) => !used.has(s));
    let text = "";
    if (own && (SITE_TOPICS.includes(about) || about.name !== "your options")) text = take(fresh(sentencesOf(own.lead)));
    const compares = /\b(?:compar\w*|vs|versus|or|alternatives?|options?|pros and cons)\b/i.test(search);
    if (!text && compares && !used.has(tableOf(t))) { text = `${take(fresh(sentencesOf(t.short))) || "The best option depends on what you'll do most."}\n\n${tableOf(t)}`; used.add(tableOf(t)); }
    if (!text && /\b(?:mistakes?|avoid|wrong|problems?)\b/i.test(search)) text = take(fresh([`The most common mistake is ${t.mistakes[0].charAt(0).toLowerCase()}${t.mistakes[0].slice(1).replace(/\.$/, "")}.`, ...(t.mistakes[1] ? [`Another is ${t.mistakes[1].charAt(0).toLowerCase()}${t.mistakes[1].slice(1).replace(/\.$/, "")}.`] : [])]));
    if (!text && special.length) {
      // The sentence that shares the most words comes first, followed by the next one or two in its section.
      const parts = [...t.faq.map(([q, a]) => ({ from: q, list: sentencesOf(a), whole: true })), ...t.sections.flatMap((s) => s.text.map((_, i) => ({ from: s.heading, list: s.text.slice(i, i + 2), whole: false })))];
      const best = parts.map((p) => ({ list: fresh(p.list), score: scoreOf(special, p.whole ? `${p.from} ${p.list.join(" ")}` : (p.list[0] ?? "")) * 2 + scoreOf(special, p.from) - (already.includes((p.list[0] ?? "-").toLowerCase()) ? 0.5 : 0) })).filter((p) => p.list.length && p.score > 0).sort((a, b) => b.score - a.score)[0];
      // Advice written for the search is better than a sentence that only shares a word or two.
      const general = topicIsOutdoors(t) ? GENERAL.find(([asked, only, says]) => asked.test(search) && only.test(t.id) && !used.has(says)) : undefined;
      if (general && (!best || best.score < 4)) text = take([general[2]]); else if (best) text = take(best.list);
    }
    if (!text && !special.length) text = take(fresh(sentencesOf(t.short)));
    // A table that's already there answers a search to compare them.
    if (text) answered.push({ heading: headingFor(search), text }); else if ((special.length || own) && !(compares && used.has(tableOf(t)))) left.push(search);
  }
  return { answered, left };
}
