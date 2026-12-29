/**
 * Query Fan-Out's "Opportunities": groups the searches AI runs into things to write. Each idea covers one subject and
 * goes on the page that fits it best. Searches that don't fit an idea are left out: unclear ones, and any for the
 * user's own brand. Pages are named by their title or address, never by the prompt's own codes, such as "P10".
 */
import { pagesOf } from "../../site";
import { coreOf, kindOfSearch, oneOf, repeats, several, suits, type Kind } from "../dataforseo/phrases";
import { stems } from "./direct-answers";
import { SITE_TOPICS, capitalise, topicFor, type Topic } from "./topics";

/** The most ideas the app takes (MAX_OPPORTUNITIES in lib/geo/fanout/opportunities.ts). */
const MOST = 15;
/** Undoes the escaping the app adds to data in prompts. */
const plain = (s: string): string => s.replace(/\\([\\`*_[\]<>|~])/g, "$1").trim();
const dataIn = (text: string): string => /\*\*BEGIN DATA\*\*([\s\S]*?)\*\*END DATA\*\*/.exec(text)?.[1]?.trim() ?? text;
const pagesIn = (data: string): Map<string, string> => new Map([...data.matchAll(/^(P\d+): (\S+)/gm)].map((m) => [m[1], plain(m[2])]));

/** A page's title when it's one of the sample site's, or else its address. */
function pageName(url: string): string {
  try {
    const { hostname, pathname } = new URL(url), path = pathname.replace(/\/$/, "") || "/", page = pagesOf(hostname).find((p) => p.path === path);
    return page ? `“${page.title.replace(/:.*$/, "")}”` : path === "/" ? "your home page" : path;
  } catch { return url; }
}

/* ───────────────────────────── what each search is about ───────────────────────────── */

interface Subject { id: string; name: string; kind: Kind; topic: Topic | null }
interface Search { n: number; query: string; keywords: string[] }

/** A search without the words people add to it, such as "step by step". */
const bare = (query: string): string => coreOf(coreOf(query.toLowerCase().replace(/\b20\d\d\b/g, " ").replace(/\s+/g, " ").replace(/^(?:what do you need to|how long does it take to|eas(?:y|iest) way to|common mistakes when you|when should you) (?=\w+ )/, "how to ")).replace(/\s+(?:step by step|at home|for free|for beginners|comparison|checklist|tips|ideas|common mistakes|mistakes|worth it)$/, "").replace(/ for (?:hiking|backpacking|camping)$/, ""));
/** It starts with a word that says nothing about the subject, or adds one that doesn't suit it ("fuel canister for women"). */
const unclear = (query: string): boolean => repeats(query) || !suits(query) || /^(?:goal|cost|forecast|layers|setup|preparation|upkeep|results|small test|first step|turnaround time)\s/.test(query.toLowerCase()) || /\brated\b/.test(query.replace(/\btop[- ]rated\b/i, ""));
const has = (longer: string, shorter: string): boolean => ` ${longer} `.includes(` ${shorter} `);

function subjectOf(s: Pick<Search, "query" | "keywords">, known: Set<string>): Subject | null {
  const core = bare(s.query), kind = kindOfSearch(core), from = s.keywords.map(bare);
  if (!core || kind === "brand" || from.length > 0 && from.every((k) => kindOfSearch(k) === "brand") && !SITE_TOPICS.includes(topicFor(core))) return null;
  // A task is its own subject, even when a guide to something else mentions it.
  if (kind === "howto" && !SITE_TOPICS.some((t) => t.name === core)) return { id: core, name: core, kind, topic: null };
  const listed = SITE_TOPICS.find((t) => [...t.keywords, ...t.faq.map(([q]) => q)].some((k) => bare(k) === core)), topic = kind === "measured" ? null : (listed ?? SITE_TOPICS.find((t) => t === topicFor(core)) ?? null);
  if (topic) return { id: topic.id, name: topic.name, kind: topic.kind === "howto" ? "howto" : topic.kind === "vs" ? "vs" : kindOfSearch(topic.name), topic };
  // "Weight rain jacket" is about rain jackets, because that's the longest subject in it that other searches share.
  const inside = [...known].filter((k) => k !== core && k.includes(" ") && has(core, k) && kindOfSearch(k) === kind).sort((a, b) => b.length - a.length)[0], name = inside ?? core;
  return { id: stems(name).sort().join(" "), name, kind: kindOfSearch(name), topic: null };
}

/** The subjects to choose from: what each search, and the keyword it came from, is about. */
const knownIn = (rows: Pick<Search, "query" | "keywords">[]): Set<string> => new Set(rows.flatMap((r) => [bare(r.query), ...r.keywords.map(bare)]).filter((core) => core && !repeats(core)));

/* ───────────────────────────── where it goes, and what it's called ───────────────────────────── */

const GENERIC = /^(?:gear|guid|blog|review|choos|siz|mistak|repair|how|your|best|help|post|page|new|collection|tag)$/;
/** How well a page fits a subject, from its address. It's 0 when it's about something else, the home page, a brand or only a part of the subject. */
function fit(url: string, s: Subject): number {
  let path = "";
  try { path = new URL(url).pathname.replace(/\/$/, ""); } catch { return 0; }
  if (!path || /^\/(?:brands|tags|help|stores|about|contact|reviews|outlet)(?:\/|$)/.test(path)) return 0;
  if (s.topic?.page === path) return 10;
  const last = path.split("/").pop()!, on = stems(last.replace(/-/g, " ")).filter((w) => !GENERIC.test(w)), want = stems(s.name.replace(/^how to /, ""));
  // A repair guide isn't the place for buying advice, and the other way round.
  if (/-repair$|^(?:fix|repair)-/.test(last) !== (s.kind === "fixing" || /\b(?:repair|fix)\b/.test(s.name))) return 0;
  const shared = want.filter((w) => on.includes(w)).length, things = s.kind === "worn" || s.kind === "gear";
  // A page about base layers also fits merino base layers.
  if (shared < want.length && !(s.topic && things && want.length > 2 && want.slice(-2).every((w) => on.includes(w)))) return 0;
  return shared + (on.length === shared ? 1 : 0) + (/-mistakes$/.test(last) ? -0.5 : /^\/guides\//.test(path) ? 0.3 : /^\/gear\/[^/]+$/.test(path) ? 0.2 : 0);
}

/**
 * Whether the site already has a page about this. If it isn't one the app offers, the idea is left out: it can't go
 * on that page, and a second page about the same thing would compete with it.
 */
function already(host: string, s: Subject): boolean {
  const pages = pagesOf(host).filter((p) => /^(?:live|extra|submitted|discovered|crawled|unseen)$/.test(p.reason) && !p.path.startsWith("/tags/")), want = stems(s.name.replace(/^how to /, ""));
  return pages.some((p) => p.path === s.topic?.page || (fit(`https://${host}${p.path}`, s) > 0 || (!/-repair$/.test(p.path) && want.every((w) => stems(p.title).includes(w)))));
}

const shown = (s: string): string => s.replace(/\br value\b/g, "R-value").replace(/\bcrm\b/g, "CRM").replace(/\bseo\b/g, "SEO");
/** A natural title for what a group of searches wants to know. */
function titleFor(s: Subject, queries: string[], section: boolean): string {
  const all = queries.join(" | ").toLowerCase(), asks = (re: RegExp) => re.test(all), compare = asks(/\b(?:compar\w+|alternatives?|pros and cons|vs)\b/), wrong = asks(/\bmistakes?\b/), start = asks(/\bbeginners?\b/), care = asks(/\b(?:wash|clean|care|smell|store)\b/);
  const name = shown(s.name);
  // A section can't have the same title as its page.
  if (s.kind === "howto" && section) { const task = name.replace(/^how to /, ""); return compare ? `Ways to ${task}, compared` : wrong ? `Mistakes to avoid when you ${task}` : `Questions people ask about how to ${task}`; }
  if (s.kind === "howto") return `${capitalise(name)}: ${wrong ? "steps and mistakes to avoid" : "a step-by-step guide"}`;
  if (s.kind === "vs") return `${capitalise(name)}: which should you choose?`;
  if (s.kind === "measured") return `${capitalise(name)}, explained`;
  if (s.kind === "doing") return `${capitalise(name)}: ${start ? "a guide for beginners" : "tips for your next trip"}`;
  if (s.kind !== "worn" && s.kind !== "gear") return `${capitalise(name)}: ${wrong ? "mistakes to avoid" : compare ? "pros, cons and alternatives" : start ? "a guide for beginners" : "what to know first"}`;
  const items = capitalise(shown(several(s.name)));
  return compare && wrong ? `${items} compared, with mistakes to avoid` : compare && care ? `${items}: how they compare, and how to look after them` : compare ? `${items} compared: how to choose` : wrong ? `${items}: mistakes to avoid` : care ? `How to look after ${shown(oneOf(s.name))}` : start ? `${items} for beginners: what to look for` : `How to choose ${shown(oneOf(s.name))}`;
}
const whyFor = (queries: string[], count: number, url: string | null): string => {
  const said = [...queries].sort((a, b) => a.length - b.length).slice(0, 2).map((q) => `“${q}”`).join(" and ");
  return `${count === 1 ? `AI looks for an answer to ${said}.` : `AI runs ${count} searches about this, such as ${said}.`} ${url ? `${url.endsWith("/") && !new URL(url).pathname.slice(1) ? "Your home page" : `Your page ${pageName(url)}`} covers the subject, but doesn't answer ${count === 1 ? "it" : "them"} directly.` : `None of your pages answers ${count === 1 ? "it" : "them"} directly.`}`;
};
const priorityFor = (count: number, keywords: number): "high" | "medium" | "low" => (count >= 5 || (count >= 3 && keywords > 1) ? "high" : count > 1 ? "medium" : "low");

/* ───────────────────────────── the two replies ───────────────────────────── */

/** Groups numbered searches by subject. */
export function fanoutGroups(user: string) {
  const data = dataIn(user), pages = pagesIn(data), host = /^Site: (?:https?:\/\/)?(?:www\.)?([^\s/]+)/m.exec(user)?.[1].toLowerCase() ?? "";
  const rows: Search[] = [...data.matchAll(/^(\d+)\. (.+?) — (.+)$/gm)].map((m) => ({ n: Number(m[1]), query: plain(m[2]), keywords: (/searched while answering: (.+)$/.exec(m[3])?.[1] ?? "").split(" · ").map(plain).filter(Boolean) })).filter((r) => !unclear(r.query));
  const known = knownIn(rows), groups = new Map<string, { subject: Subject; rows: Search[] }>();
  for (const r of rows) {
    const subject = subjectOf(r, known);
    if (subject) groups.set(subject.id, { subject: groups.get(subject.id)?.subject ?? subject, rows: [...(groups.get(subject.id)?.rows ?? []), r] });
  }
  const bestFor = (s: Subject) => [...pages].map(([id, url]) => ({ id, url, score: fit(url, s) })).filter((p) => p.score > 0).sort((a, b) => b.score - a.score)[0];
  const sorted = [...groups.values()].map((g) => ({ ...g, best: bestFor(g.subject) })).filter((g) => g.best || !already(host, g.subject)).sort((a, b) => b.rows.length - a.rows.length), shared = sorted.filter((g) => g.rows.length > 1);
  // One search on its own isn't worth a page, unless there's little else. Another part of the list may share its subject.
  const whole = [...data.matchAll(/^\d+\. /gm)].length < 60, use = whole && shared.length >= 3 ? shared : sorted;
  return {
    opportunities: use.slice(0, MOST).map(({ subject, rows: g, best }) => {
      const queries = g.map((r) => r.query);
      return {
        title: titleFor(subject, queries, !!best), type: best ? "section" : "article", page: best?.id ?? null, queries: g.map((r) => r.n),
        why: whyFor(queries, g.length, best?.url ?? null), priority: priorityFor(g.length, new Set(g.flatMap((r) => r.keywords)).size),
      };
    }),
  };
}

/** Merges the lists from several parts of a long analysis. Ideas about the same subject become one. */
export function fanoutMerged(user: string) {
  const data = dataIn(user), pages = pagesIn(data);
  const rows = [...data.matchAll(/^C(\d+)\. (.+?) — (article|section)(?: on (P\d+))?, (high|medium|low); (\d+) quer(?:y|ies): (.*?)(?: …)?\. Why: (.+)$/gm)].map((m) => ({ id: `C${m[1]}`, title: plain(m[2]), page: m[4] ?? null, count: Number(m[6]), queries: m[7].split(" · ").map(plain), priority: m[5] }));
  // What each idea is about comes from most of its searches, as it did when it was made.
  const known = knownIn(rows.flatMap((r) => r.queries.map((query) => ({ query, keywords: [] })))), groups = new Map<string, { subject: Subject; g: typeof rows }>();
  for (const r of rows) {
    const found = r.queries.flatMap((query) => subjectOf({ query, keywords: [] }, known) ?? []), times = (id: string) => found.filter((x) => x.id === id).length, subject = [...found].sort((a, b) => times(b.id) - times(a.id))[0] ?? { id: r.title, name: r.title, kind: "other" as const, topic: null };
    groups.set(subject.id, { subject: groups.get(subject.id)?.subject ?? subject, g: [...(groups.get(subject.id)?.g ?? []), r] });
  }
  const list = [...groups.values()].map(({ subject, g }) => {
    const queries = g.flatMap((r) => r.queries), count = g.reduce((n, r) => n + r.count, 0), offered = [...new Set(g.flatMap((r) => r.page ?? []))];
    const page = offered.map((id) => ({ id, score: fit(pages.get(id) ?? "", subject) })).sort((a, b) => b.score - a.score)[0]?.id ?? null;
    return { title: g.length > 1 ? titleFor(subject, queries, !!page) : g[0].title, type: page ? "section" : "article", page, from: g.map((r) => r.id), why: whyFor(queries, count, page ? (pages.get(page) ?? null) : null), priority: priorityFor(count, g.some((r) => r.priority === "high") ? 2 : 1), count };
  }).sort((a, b) => b.count - a.count);
  const shared = list.filter((x) => x.count > 1);
  return { opportunities: (shared.length >= 3 ? shared : list).slice(0, MOST).map(({ count: _count, ...x }) => x) };
}
