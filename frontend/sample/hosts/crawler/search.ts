/**
 * The crawler's free web search. Every result is a made-up page that opens, and its title and text are read from it.
 *
 * - A keyword gets the same sites, in the same order, as the made-up Google.
 * - A claim from a sample guide gets pages that agree, disagree or don't mention it (../ai/facts.ts). They're always the
 *   same for the same claim, on every day. None are the user's own sites, so the sources are independent.
 * - Any other claim only gets pages that don't take a side, or none. SAFETY: no page ever backs or disputes it.
 */
import { COMPETITORS, OTHER_SITES, seeded } from "../../world";
import { slug } from "../../site";
import { factFor, nounIn, saysIt, type Fact } from "../ai/facts";
import { askedAbout, isOutdoors, kindOf, topicFor } from "../ai/topics";
import { SECOND_LOOKS } from "../ai/second-looks";
import { sentencesOf } from "../ai/writing";
import { resultsFor } from "../dataforseo/sites";
import { all, metaOf, parse, rendered, textOf, type El } from "./html";
import { notText, open } from "./read";

export interface Found { title: string; url: string; snippet: string }

/** Sites with articles. Forums and clubs only have their members' posts. */
const OUTDOOR = [...COMPETITORS, ...OTHER_SITES].filter((d) => !/forum|talk|club|guild|newsletter|maps/.test(d));
/** Sites for advice that isn't about the outdoors. */
const OTHER = ["small-steps.example", "project-notes.example", "plan-simply.example", "everyday-planning.example", "first-draft.example", "working-well.example"];

/** A claim is a whole sentence. Keywords don't end with a full stop. */
const isClaim = (query: string): boolean => /[.!]["”']?$/.test(query.trim()) && query.trim().split(/\s+/).length >= 4;

/** Where to look for pages about a claim. */
function pagesFor(claim: string, fact: Fact | null): string[] {
  // A claim that isn't about the outdoors gets no pages, because there aren't any about it.
  if (!fact && !isOutdoors(claim)) return [];
  // The subject is always one of ours. The claim's own words could be someone's name, so they're never used.
  const kind = fact?.kind ?? kindOf(topicFor(claim)), usual = /^(gear|trip|project|task)?$/.test(kind);
  const subject = fact?.subject ?? (usual ? (nounIn(claim) ?? SECOND_LOOKS.trip.subject) : SECOND_LOOKS[kind].subject), sites = (/^(project|task)$/.test(kind) ? OTHER : OUTDOOR).map((d) => ({ d, at: seeded(`source|${fact?.says ?? claim.toLowerCase()}|${d}`) })).sort((a, b) => a.at - b.at).map((x) => x.d);
  const main = slug(fact?.notes ? `field notes on ${subject}` : subject), second = slug(`a second look at ${subject}`), questions = slug(`common questions about ${subject}`);
  const paths = !fact ? [questions, questions, questions] : fact.stance === "supported" ? [main, main, main, main] : fact.stance === "disputed" ? [second, main, second, main] : [questions, second, questions, questions];
  return paths.map((path, i) => `https://${sites[i]}/${path === main && !fact?.notes ? "guides" : "articles"}/${path}`);
}

const wordsOf = (text: string): Set<string> => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).map((w) => w.replace(/(ing|ed|es|s)$/, "")));

/** The part of a page that best fits a search, in the page's own words. */
export function snippetFrom(root: El, query: string, fact: Fact | null, page = ""): string {
  const main = all(root, (e) => e.tag === "main" || e.tag === "article")[0] ?? root, wanted = wordsOf(query);
  // Each block is read by itself, so a heading never runs into the sentence below it. Blocks with links, such as "read next", are left out.
  const list = all(main, (e) => (e.tag === "p" || e.tag === "li") && !all(e, (x) => x.tag === "p" || x.tag === "a").length).map((e) => sentencesOf(textOf(e)));
  const exact = (says?: string) => (says ? list.flatMap((s) => s.map((_, i) => ({ s, i }))).find(({ s, i }) => saysIt(s[i], says)) : undefined);
  // A fact can be two sentences in a page's table or list, so it's looked for in the whole block too.
  const block = fact && [fact.instead, fact.says].map((says) => says && list.find((s) => saysIt(s.join(" "), says))).find(Boolean);
  // Pages about the same thing share some text, so each page shows a different sentence from its best five.
  const close = list.flatMap((s) => s.map((x, i) => ({ s, i, score: [...wordsOf(x)].filter((w) => wanted.has(w)).length }))).filter((x) => x.s[x.i].length > 30).sort((a, b) => b.score - a.score).slice(0, 5);
  const best = exact(fact?.instead) ?? exact(fact?.stance === "unclear" ? undefined : fact?.says) ?? close[Math.floor(seeded(`snippet|${page}`) * close.length)];
  if (block && fact.stance !== "unclear" && !exact(fact.instead) && !exact(fact.says)) return block.join(" ").slice(0, 320);
  return best ? `${best.s[best.i]}${best.s[best.i + 1] ? ` ${best.s[best.i + 1]}` : ""}`.slice(0, 320) : metaOf(root, "description").slice(0, 320);
}

async function result(url: string, query: string, fact: Fact | null): Promise<Found | null> {
  const r = await open(url);
  if (!("page" in r) || r.page.finalStatus !== 200 || notText(r.page.headers)) return null;
  const root = parse(rendered(r.page.html)), title = textOf(all(root, "title")[0]) || textOf(all(root, "h1")[0]);
  return title ? { title, url: r.page.final, snippet: snippetFrom(root, query, fact, r.page.final) } : null;
}

export async function search(raw: string, max: number): Promise<Found[]> {
  const query = raw.replace(/\s+/g, " ").trim().slice(0, 500), most = Math.max(1, Math.min(10, Math.round(max) || 6));
  if (!query || /^no results$/i.test(query)) return [];
  const fact = factFor(query);
  const urls = fact || isClaim(query) ? pagesFor(query, fact) : resultsFor(askedAbout(query), most + 6).map((r) => r.url);
  const out: Found[] = [];
  for (const url of [...new Set(urls)]) {
    if (out.length >= most) break;
    const found = await result(url, query, fact);
    if (found && !out.some((x) => x.url === found.url)) out.push(found);
  }
  return out;
}
