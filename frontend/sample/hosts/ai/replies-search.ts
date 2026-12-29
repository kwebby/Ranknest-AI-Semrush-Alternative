/** Replies for the SEO and AI search tasks: each one reads the figures and text in its request and uses only those. */
import { daysAgo } from "../../asof";
import { siteName } from "../../site";
import { COMPETITORS, OTHER_SITES, sampleNow, seeded } from "../../world";
import { isQuestion, keywordFacts, normal, relatedTo, suggestionsFor } from "../dataforseo/keywords";
import { around, asPart, coreOf, kindOfSearch, natural, repeats, several } from "../dataforseo/phrases";
import { replyTo } from "./questions";
import { capitalise, isOutdoors, topicFor, topicSentences } from "./topics";
import { phraseFor, sentencesOf } from "./writing";

const at = (text: string, re: RegExp): string => re.exec(text)?.[1]?.trim() ?? "";
const number = (text: string, re: RegExp): number => Number(at(text, re).replace(/,/g, "")) || 0;
/** Undoes the escaping the app adds to data in prompts. */
const plain = (s: string): string => s.replace(/\\([\\`*_[\]<>|~])/g, "$1").trim();
const dataIn = (text: string): string => /\*\*BEGIN DATA\*\*([\s\S]*?)\*\*END DATA\*\*/.exec(text)?.[1]?.trim() ?? text;
const unique = (list: string[]): string[] => { const seen = new Set<string>(); return list.filter((x) => { const k = normal(x); if (!k || seen.has(k)) return false; seen.add(k); return true; }); };
const list = (items: string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/* ───────────────────────────── keywords and prompts ───────────────────────────── */

export function expandKeywords(user: string): string[] {
  const seed = at(user, /Seed keyword: "([^"]+)"/) || "your topic", count = Math.max(10, number(user, /at least (\d+)/) || 30);
  return unique([...relatedTo(seed), ...suggestionsFor(seed)]).filter((k) => k !== normal(seed)).slice(0, count + 6);
}

export function promptIdeas(user: string, system: string): { category: string; prompt: string }[] {
  // What the brand sells, when the topic is the brand itself.
  const seed = at(user, /Topic: "([^"]+)"/), core = kindOfSearch(coreOf(seed)) === "brand" ? "outdoor gear" : coreOf(seed), topic = (/^how to /.test(core) ? null : replyTo(core)?.topic) ?? topicFor(core), each = number(user, /around (\d+) concise/) || 8;
  const kind = topic.page ? (topic.kind === "guide" ? kindOfSearch(topic.name) : topic.kind) : kindOfSearch(core), thing = kind === "worn" || kind === "gear", name = thing ? several(topic.page ? topic.name : core) : topic.page ? topic.name : core, outdoors = isOutdoors(name) || thing;
  const real = [...user.matchAll(/^- (.+)$/gm)].map((m) => normal(m[1])), near = around(core, topic, sampleNow().getUTCFullYear());
  const categories = at(system, /Prefer these categories: ([^.]+)\./).split(",").map((c) => c.trim()).filter(Boolean);
  const task = /^(?:how|what) to /.test(name) ? name.replace(/^(?:how|what) to\s+/, "") : "", be = /s$/.test(name) ? "are" : "is", mistakes = (topic.page ? topic.mistakes : []).map((m) => `is ${m.charAt(0).toLowerCase()}${m.slice(1).replace(/\.$/, "")} a mistake`);
  const own = topic.page ? topic.faq.map(([q]) => q) : near.filter(isQuestion), meanings = topic.page ? topic.terms.slice(0, 7) : [];
  const who = outdoors ? ["for beginners", "for families", "for winter", "for long trips", "for travel"] : ["for beginners", "for small teams", "for freelancers", "for large teams"];
  const HOW = /^how (to|do|can)/, ASK = /^(what|why|when|which|who|where|can|is|are|do|does|should) /, PAIN = /(not|problem|fix|wrong|fail|leak|hurt|mistake)/, MEANS = /^(what is|what are|what does|define)/;
  // Doing something, comparing two things and choosing something all need different words. There's no "best clean a sleeping bag".
  const ideas: Record<"how" | "ask" | "pain" | "compare" | "best" | "means" | "use", string[]> = task ? {
    how: [...(/^how /.test(name) ? [name, `${name} step by step`, `${name} for the first time`, `${name} on a budget`] : [`how to choose what to ${task}`]), `how can i ${task} quickly`, `how do beginners ${task}`, `how do i ${task} without making a mistake`],
    ask: [...own, `when should i ${task}`, `can a beginner ${task}`, `is it hard to ${task}`], pain: [`common mistakes when you ${task}`, `what can go wrong when you ${task}`, ...mistakes],
    compare: [`ways to ${task} compared`, ...topic.keywords.filter((k) => / vs | or /.test(k)), `should i ${task} myself or ask someone to help`],
    best: [`best way to ${task}`, `easiest way to ${task}`, `cheapest way to ${task}`, `quickest way to ${task}`, `best time to ${task}`], means: [`what is the right way to ${task}`, ...meanings.filter((t) => !task.includes(t)).map((t) => `what does ${t} mean`)],
    use: [`tips for beginners who want to ${task}`, ...(outdoors ? [`should i ${task} before a trip`, `do i need to ${task} for winter`, `do i need to ${task} for short trips`] : [`is it worth it for a small team to ${task}`])],
  } : kind === "vs" ? {
    how: [`how to choose between ${name.replace(/ vs\.? /, " and ")}`, `how to compare ${name.replace(/ vs\.? /, " and ")}`], ask: own.length ? own : topic.faq.map(([q]) => q), pain: mistakes, compare: [name, ...topic.keywords.filter((k) => / vs | or /.test(k))],
    best: topic.keywords.filter((k) => /^best |alternatives/.test(k)), means: topic.faq.filter(([q]) => /^what /i.test(q)).map(([q]) => q), use: who.map((w) => `${name} ${w}`),
  } : thing ? {
    how: [`how to choose ${name}`, `how to compare ${name}`, `how to save money on ${name}`, `how to care for ${name}`, `how to get the most from ${name}`, `how to avoid mistakes when buying ${name}`], ask: [...own, `are ${name} worth it`, `when should i replace ${name}`, `who needs ${name}`],
    pain: [`common problems with ${name}`, `what can go wrong with ${name}`, `how to fix problems with ${name}`, ...mistakes], compare: [`${name} compared`, `cheap or expensive ${name}`, `new or used ${name}`, `${name} pros and cons`, ...topic.keywords.filter((k) => / vs | or /.test(k))],
    best: [`best ${name}`, ...who.map((w) => `best ${name} ${w}`), `best ${name} this year`, `alternatives to ${name}`], means: [`what are ${name} used for`, ...meanings.map((t) => `what does ${t} mean for ${name}`)], use: who.map((w) => `${name} ${w}`),
  } : {
    how: [`how to get started with ${name}`, `how to learn about ${name}`, `how to avoid mistakes with ${name}`, `how can i get better at ${name}`].slice(0, kind === "measured" ? 3 : 4), ask: [...own, `what should i know about ${name}`, `${be} ${name} worth learning about`, `where can i learn about ${name}`],
    pain: [`common problems with ${name}`, `common mistakes with ${name}`, `what can go wrong with ${name}`, ...mistakes], compare: [`${name} options compared`, `${name} pros and cons`, `${name} compared`],
    best: [`best tips for ${name}`, `best guide to ${name}`, `best ${name} checklist`, `best way to learn about ${name}`], means: [`what ${be} ${name}`, `what does ${name} mean`, ...meanings.map((t) => `what does ${t} mean`)], use: who.map((w) => `${name} ${w}`),
  };
  const asks: [RegExp, RegExp, string[]][] = [
    [/how-?to/i, HOW, ideas.how], [/question/i, ASK, ideas.ask], [/pain|problem/i, PAIN, ideas.pain], [/compar/i, / vs | or |compared/, ideas.compare],
    [/best|alternative/i, /^(best|top|cheap|easiest|quickest)/, ideas.best], [/defin/i, MEANS, ideas.means], [/use|case/i, / for /, ideas.use],
  ];
  return (categories.length ? categories : ["How-tos", "Questions", "Comparisons"]).flatMap((category) => {
    const ask = asks.find(([re]) => re.test(category)) ?? asks[1];
    return unique([...real.filter((q) => ask[1].test(q)).slice(0, 3), ...ask[2]]).map((p) => normal(p.replace(/[?.]/g, ""))).filter((p) => p.length > 3 && p.length < 120 && !repeats(p)).slice(0, each).map((prompt) => ({ category, prompt }));
  });
}

export function predictFanout(user: string) {
  const k = plain(at(dataIn(user), /Keyword:\s*(.+)/)) || "your topic", topic = replyTo(k)?.topic ?? topicFor(coreOf(k)), year = sampleNow().getUTCFullYear(), near = around(k, topic, year);
  const core = coreOf(k), kind = kindOfSearch(core), items = several(core), thing = kind === "worn" || kind === "gear", task = kind === "howto" ? core.replace(/^how to /, "") : "", compares = / vs | or |\bcompar|alternatives|pros and cons/;
  const types: [string, string[]][] = [
    ["implicit", (topic.page ? topic.faq.map(([q]) => q) : near.filter(isQuestion)).slice(0, 3)],
    ["comparative", [...(thing ? [`${items} compared`, `${core} alternatives`] : []), ...near.filter((q) => compares.test(q)).slice(0, 2)]],
    // The sample site's own guides have words to add, such as "winter tent snow load".
    ["entity", topic.page && topic.kind === "guide" ? topic.terms.slice(1, 3).map((t) => `${asPart(topic.name)} ${t}`) : []],
    ["reformulation", thing ? [`${core} buying guide`, `which ${core} should i buy`] : task ? [`easiest way to ${task}`, `${core} step by step`] : kind === "doing" || kind === "other" ? [`guide to ${core}`, `getting started with ${core}`] : []],
    ["recency", thing ? [`best ${items} ${year}`, `new ${items} ${year}`] : kind === "other" && !/\b20\d\d\b/.test(core) ? [`${core} ${year}`] : []],
  ];
  const listed = natural(types.flatMap(([, qs]) => qs), k), typeOf = (q: string) => types.find(([, qs]) => natural(qs).includes(q))![0], related = near.filter((q) => !listed.includes(q) && !compares.test(q)).slice(0, Math.max(4, 10 - listed.length));
  return { queries: [...related.map((q) => ({ query: q, type: "related" })), ...listed.map((q) => ({ query: q, type: typeOf(q) }))].map((q) => ({ ...q, query: q.query.split(" ").slice(0, 12).join(" ") })) };
}

/* ───────────────────────────── pages AI cites ───────────────────────────── */

export function citedPagesReport(user: string) {
  const keyword = plain(at(user, /^Keyword: (.+)$/m)), topic = topicFor(keyword), blocks = dataIn(user).split(/^### Page /m).slice(1);
  const ours = blocks.find((b) => /^\d+ — OUR PAGE/.test(b)), read = blocks.filter((b) => b !== ours && /^Facts:/m.test(b)), canRead = !!ours && /^Facts:/m.test(ours);
  const words = (b: string) => number(b, /Facts: (\d[\d,]*\d|\d) words/), tables = read.filter((b) => number(b, /(\d+) tables/) > 0).length, average = read.length ? Math.round(read.reduce((n, b) => n + words(b), 0) / read.length) : 0;
  const heads = topic.sections;
  return {
    summary: `${read.length} cited page${read.length === 1 ? " was" : "s were"} read for “${keyword}”. ${canRead ? `Your page has ${words(ours!)} words; the cited pages average ${average}.` : "Your page couldn't be read, or you don't have one yet, so these fixes describe the page to create."} The clearest way to improve is to answer the question sooner, with details people can check.`,
    why: [`They answer “${keyword}” near the top of the page.`, "They split the subject into short sections with clear headings.", ...(tables ? [`${tables} of them ${tables === 1 ? "compares" : "compare"} the options in a table.`] : ["They list specific choices instead of giving general advice."]), "They answer related questions on the same page."],
    lacks: canRead ? [/never answers/.test(ours!) ? "It doesn't answer the question directly." : "Its answer could be shorter and closer to the top.", ...(number(ours!, /(\d+) tables/) ? [] : ["It has no table that compares the options."]), ...(/no date/.test(ours!) ? ["It doesn't show when it was last updated."] : []), ...(/no author/.test(ours!) ? ["It doesn't show who wrote it."] : [])] : ["There's no page of yours to compare."],
    fixes: [
      { title: "Answer the question in the first paragraph", priority: "high", where: canRead ? "The first paragraph" : "The start of the new page", passage: `${topic.short} ${heads[0].text[0]} ${heads[0].text[1]}`, why: "AI answers often use a short passage that makes sense on its own." },
      { title: `Add a section: ${heads[1].heading.toLowerCase()}`, priority: "high", where: "New section after the first answer", passage: `${heads[1].text.join(" ")} ${topic.faq[0][1]}`, why: "It covers a part of the subject the cited pages explain." },
      { title: "Compare the options in a table", priority: "medium", where: "New section before the FAQ", passage: `${topic.options.map(([n, b, d]) => `${n} is best for ${b.toLowerCase()}. Its downside: ${d.toLowerCase()}.`).join(" ")} Choose the one that suits what you'll do most often.`, why: "A table makes each choice easy to check and quote." },
      { title: "Answer two related questions", priority: "low", where: "New section: FAQ", passage: `${topic.faq.slice(0, 2).map(([q, a]) => `${q} ${a}`).join(" ")} ${topic.faq[2][1]}`, why: "Related searches often lead to the same page." },
    ],
    dontCopy: ["Don't copy another page's wording or structure. Explain it in your own words, from your own experience.", "Don't repeat a figure unless you can check it yourself."],
  };
}

/* ───────────────────────────── links between pages ───────────────────────────── */

export function autolinks(user: string, system: string) {
  const text = at(user, /Paragraph:\n"""([\s\S]*?)"""/), linked = [...user.matchAll(/^- “(.+?)” → (\S+)$/gm)], most = /ALREADY contains a link/.test(system) ? 1 : number(system, /at most (\d+) spots?/) || 2;
  let free = text;
  for (const [, words] of linked) free = free.replace(words, (w) => "·".repeat(w.length));
  const links: { anchor: string; url: string; reason?: string }[] = [];
  for (const m of user.matchAll(/^\d+\. (\S+) — (.+?) — /gm)) {
    if (links.length >= most || linked.some(([, , url]) => url === m[1])) continue;
    const anchor = phraseFor(free, { url: m[1], title: m[2] });
    if (!anchor) continue;
    links.push({ anchor, url: m[1], ...(linked.length ? { reason: `It explains ${anchor.toLowerCase()} in more detail` } : {}) });
    free = free.replace(anchor, "·".repeat(anchor.length));
  }
  return { links };
}

export function inlinks(user: string) {
  const page = { url: at(user, /^URL: (\S+)/m), title: at(user, /^Title: (.+)$/m) }, seen = new Set<string>(), links: { paragraph: number; anchor: string }[] = [];
  for (const m of user.matchAll(/^\[(\d+)\] (\S+) — [^\n]*\n"""([\s\S]*?)"""/gm)) {
    const anchor = seen.has(m[2]) ? null : phraseFor(m[3], page);
    if (anchor && links.length < 5) { links.push({ paragraph: Number(m[1]), anchor }); seen.add(m[2]); }
  }
  return { links };
}

/* ───────────────────────────── audits ───────────────────────────── */

const auditFacts = (u: string) => ({
  target: at(u, /Target: (\S+)/), pages: at(u, /· (\d[\d,]*\d|\d) pages crawled/), health: at(u, /Site Health: (\d+)/), geo: at(u, /GEO Score: (\d+)/), errors: at(u, /Issues: (\d[\d,]*\d|\d) errors/), warnings: at(u, /, (\d[\d,]*\d|\d) warnings/),
  orphans: at(u, /(\d+) orphans/), depth: at(u, /max depth (\d+)/), blocked: at(u, /AI crawlers blocked: (.+)/), llms: /llms\.txt: present/.test(u), jsOnly: number(u, /JS-only content: (\d+)/),
  issues: [...u.matchAll(/^(ERROR|WARNING|NOTICE) (.+?) — (\d+) pages? \((\d+)%\)/gm)].map((m) => ({ severity: m[1], label: m[2], pages: Number(m[3]) })),
  categories: at(u, /GEO categories: (.+)/).split(", ").map((c) => ({ name: c.replace(/ \d+\/100$/, ""), score: number(c, /(\d+)\/100/) })).filter((c) => c.name).sort((a, b) => a.score - b.score),
});

/** "1 page" or "25 pages". */
const some = (n: number | string, word: string): string => `${n} ${word}${String(n) === "1" ? "" : "s"}`;

export function auditSeo(u: string) {
  const f = auditFacts(u), top = f.issues.filter((i) => i.severity !== "NOTICE"), shown = [...top, ...f.issues.filter((i) => i.severity === "NOTICE")].slice(0, 8);
  const priorities = shown.map((i, n) => ({ title: `${i.label}${i.pages ? ` (${some(i.pages, "page")})` : ""}`, impact: i.severity === "ERROR" || n < 2 ? "high" : i.severity === "WARNING" ? "medium" : "low", detail: "Start with your most visited pages. Fix the template if several pages have the same problem, then crawl the site again to check." }));
  if (priorities.length < 6) priorities.push({ title: "Link to pages that are hard to reach", impact: "medium", detail: `The crawl found ${some(f.orphans || 0, "orphan page")}. Link to the useful ones from related pages.` }, { title: "Crawl again after the fixes", impact: "low", detail: "Compare the scores and issue counts with this audit." });
  return {
    verdict: `Site Health is ${f.health}/100 across ${some(f.pages, "crawled page")}, with ${some(f.errors, "error")} and ${some(f.warnings, "warning")}. ${top.length ? `The biggest problems are ${list(top.slice(0, 3).map((i) => `“${i.label}” (${some(i.pages, "page")})`))}.` : "The crawl found no serious problems."} Fix errors first, because they can stop Google from reading or indexing a page. ${f.orphans && f.orphans !== "0" ? `${some(f.orphans, "page")} ${f.orphans === "1" ? "has" : "have"} no internal links, so visitors and Google may miss ${f.orphans === "1" ? "it" : "them"}.` : "Every page the crawl found has an internal link."} The deepest page is ${some(f.depth || 0, "click")} from the start.`,
    priorities: priorities.slice(0, 8),
  };
}

export function auditGeo(u: string) {
  const f = auditFacts(u), blocked = f.blocked && f.blocked !== "none" ? f.blocked.split(", ") : [], weak = f.categories.slice(0, 2);
  return {
    verdict: `AI search readiness is ${f.geo}/100. ${blocked.length ? `robots.txt blocks ${list(blocked.slice(0, 4))}, so those assistants may not be able to read the site.` : "robots.txt doesn't block any of the AI crawlers checked."} llms.txt is ${f.llms ? "published" : "missing"}. ${weak.length ? `The weakest areas are ${list(weak.map((c) => `${c.name} (${c.score}/100)`))}.` : ""} ${f.jsOnly ? `${some(f.jsOnly, "page")} ${f.jsOnly === 1 ? "needs" : "need"} JavaScript to show some of their content, which some AI crawlers can't run.` : "The main content doesn't need JavaScript."}`.replace(/\s+/g, " "),
    actions: [
      ...(blocked.length ? [`Review the robots.txt rules for ${list(blocked.slice(0, 3))}, and allow the ones you want to show your content.`] : ["Check robots.txt after each site change, so AI crawlers stay allowed."]),
      f.llms ? "Update llms.txt when you add an important page." : "Publish an llms.txt file that lists your most useful pages.",
      ...weak.map((c) => `Improve ${c.name}, which scored ${c.score}/100. Start with your most visited pages.`), "Answer each page's main question in its first paragraph.", "Show who wrote each guide and when it was last updated.", "Add structured data that matches what's on the page.", ...(f.jsOnly ? [`Include the main content in the HTML of pages that need JavaScript.`] : ["Use clear headings and short sections that make sense on their own."]),
    ].slice(0, 8),
  };
}

export function whyNotIndexed(u: string) {
  const v = (name: string) => at(u, new RegExp(`^\\s*${name}: (.+)$`, "m")), state = v("GSC coverageState"), status = Number(v("HTTP status")), words = Number(v("word count")), url = v("URL");
  const noindex = v("has noindex") === "true" || /noindex/i.test(state), robots = /DISALLOWED|blocked by robots/i.test(`${v("robotsTxtState")} ${state}`), google = v("Google-selected canonical"), own = v("declared canonical tag");
  const other = /^https?:/.test(google) && google.replace(/\/$/, "") !== url.replace(/\/$/, ""), copy = other || /duplicate|alternate page/i.test(state), fixes: string[] = [];
  let why: string, priority = "medium";
  if (status >= 400) { why = `The page returned HTTP ${status}, so Google can't index it.`; priority = "high"; fixes.push(status >= 500 ? "Check the server's error log, and fix the error this page returns." : "Restore the page, or redirect it to the closest useful page.", "Update the sitemap and internal links so they use the working address."); }
  else if (noindex) { why = "The page has a noindex instruction, which tells Google to leave it out."; priority = "high"; fixes.push("Remove noindex if you want this page in Google. If not, leave it and take the page out of the sitemap.", "Check both the robots meta tag and the X-Robots-Tag header."); }
  else if (robots) { why = "robots.txt stops Google from crawling this page."; priority = "high"; fixes.push("Change the robots.txt rule that blocks this address.", "Test the address in Search Console after the change."); }
  else if (copy) { why = `Google thinks this page is a copy${other ? ` of ${google}` : " of another page"}.`; fixes.push(`Choose which page to keep${own && own !== "(none)" ? ` (this page's canonical tag is ${own})` : ""}, and use the same address in canonical tags, links and the sitemap.`, "If both pages are needed, give each a different purpose and content."); }
  else if (/discovered/i.test(state)) { why = "Google has found this page but hasn't crawled it yet. That can happen when few pages link to it, or when Google puts other pages first."; fixes.push("Link to it from two or three related pages that Google already crawls often.", "Check that the server responds quickly and the sitemap is up to date."); }
  else if (/crawled/i.test(state)) { why = `Google crawled this page but hasn't indexed it. ${words && words < 300 ? `It has only ${words} words, so it may not add enough.` : "It may be too similar to other pages, or not useful enough."}`; fixes.push(words && words < 300 ? `Add the details people need. The page has ${words} words now.` : "Compare it with the pages that rank, and add something they don't have.", "Merge it with a similar page if both answer the same question."); }
  else { why = `Google reports “${state || "unknown"}”. The page itself returned HTTP ${status || "unknown"}, so check how Google finds and chooses it.`; fixes.push("Run URL Inspection again to get Google's latest reason."); }
  if (v("In sitemap") === "false" && !noindex && status < 400) fixes.push("Add the page to your XML sitemap.");
  if (v("h1") === "(none)") fixes.push("Add one clear main heading that says what the page covers.");
  if (v("meta description") === "(none)") fixes.push("Write a short meta description that matches the page.");
  fixes.push("When you've made these changes, request indexing in Search Console.");
  if (fixes.length < 3) fixes.push("Check the page again in a week.");
  return { whyNotIndexed: why, recommendations: fixes.slice(0, 6), priority };
}

/* ───────────────────────────── dashboard insight lines ───────────────────────────── */

/** Every line repeats its card's own figures in order, as the app requires. */
export function insightLines(user: string) {
  const rows = [...user.matchAll(/^\[([a-z_]+)\] (.+)$/gm)], lines: Record<string, string> = {};
  let research = "Compare your top pages with the results that rank above them.";
  for (const [, kind, text] of rows) {
    const change = /clicks (\d[\d,]*\d|\d) → (\d[\d,]*\d|\d)/.exec(text), seen = /— (\d[\d,]*\d|\d) impressions/.exec(text), waiting = /: (\d[\d,]*\d|\d) not indexed/.exec(text), q = /: "([^"]+)"/.exec(text)?.[1];
    if (kind === "declining" && change) { lines[kind] = `It went from ${change[1]} to ${change[2]} clicks. Check its page and today's results first.`; if (q && q.length < 60) research = `Check why "${q}" lost clicks, starting with its page.`; }
    else if (kind === "increasing" && change) lines[kind] = `It went from ${change[1]} to ${change[2]} clicks, so keep its page up to date.`;
    else if (kind === "new_keyword" && seen) lines[kind] = `It already has ${seen[1]} impressions. Check that one page answers it fully.`;
    else if (kind === "new_page" && seen) lines[kind] = `Google has started showing it, with ${seen[1]} impressions so far.`;
    else if (kind === "not_indexed" && waiting) lines[kind] = `${waiting[1]} new pages aren't indexed yet. Check the newest one first.`;
  }
  return { lines, research };
}

/* ───────────────────────────── search results and backlinks ───────────────────────────── */

const serpFacts = (u: string) => {
  const keyword = at(u, /Keyword: "([^"]+)"/), rows = [...u.matchAll(/^#(\d+) (\S+) — "(.+?)"(?: \(.*\))?\n?(?: {3}(.+))?$/gm)].map((m) => ({ rank: Number(m[1]), domain: m[2], title: m[3], text: m[4] ?? "" }));
  return { keyword, topic: topicFor(keyword), rows, features: at(u, /SERP features: (.+)/), engine: at(u, /Engine: ([^·\n]+)/) };
};

export function serpOverview(u: string) {
  const f = serpFacts(u), facts = keywordFacts(f.keyword), top = f.rows.slice(0, 3).map((r) => r.domain), texts = unique([...f.rows.flatMap((r) => sentencesOf(r.text)).filter((s) => /[.!?]$/.test(s) && s.length > 30), ...topicSentences(f.topic)]);
  return {
    intent: { informational: "Learn how and why", navigational: "Find one website", commercial: "Compare options before buying", transactional: "Buy something now" }[facts.intent],
    summary: `People searching for “${f.keyword}” want practical help. ${top.length ? `The top results come from ${list(top)}.` : "This page is mainly one written answer."} ${f.features && f.features !== "none" ? `The page also shows ${f.features.toLowerCase()}, so plain links have to compete for attention.` : "It's mostly plain results, so clear titles matter."} To compete, answer the question early, compare real choices and include details people can check.`,
    facts: texts.slice(0, 10), relatedKeywords: relatedTo(f.keyword).slice(0, 18),
  };
}

export function serpTopics(u: string) {
  const { keyword, topic } = serpFacts(u), n = topic.name.replace(/^how to\s+/, "").replace(/^what to\s+/, "");
  return { topicIdeas: unique([topic.title, ...topic.sections.map((s) => `${capitalise(n)}: ${s.heading.toLowerCase()}`), ...topic.faq.map(([q]) => q), ...topic.mistakes.map((m) => `The mistake to avoid: ${m.toLowerCase()}`), ...topic.gaps, `${capitalise(n)} for beginners`, `${capitalise(n)}: a checklist`, `${capitalise(n)} on a small budget`, `What ${n} costs over a year`, `${capitalise(n)}: the words you need to know`, `How to tell it's time to change your ${n}`, `${capitalise(keyword)}: our answer in two minutes`, `${capitalise(n)}: questions from our readers`, `A simple plan for ${n}`]).slice(0, 20) };
}

export function serpSocial(u: string) {
  const { topic } = serpFacts(u), t = topic.title, [a, b, c] = topic.sections;
  return { social: [
    { platform: "X", ideas: [`One thing to check first: ${a.text[0]}`, `A short thread: ${topic.mistakes.length} mistakes to avoid`, `A poll: ${topic.options[0][0].toLowerCase()} or ${topic.options[1][0].toLowerCase()}?`] },
    { platform: "Instagram", ideas: [`A carousel: ${t}`, `A before-and-after showing: ${b.heading.toLowerCase()}`, `A checklist to save: ${topic.terms.slice(0, 3).join(", ")}`] },
    { platform: "YouTube", ideas: [t, `${capitalise(topic.name)}: the options compared`, `I made this mistake: ${topic.mistakes[0].toLowerCase()}`] },
    { platform: "LinkedIn", ideas: [`What ${c.heading.toLowerCase()} teaches you about making a choice`, `A simple way to compare options: ${topic.options.map((o) => o[0].toLowerCase()).join(", ")}`, "A short story about the detail people miss most"] },
    { platform: "TikTok", ideas: [`A 20-second tip: ${a.text[0]}`, `A quick test of ${topic.options[0][0].toLowerCase()}`, `A common question, answered: ${topic.faq[0][0]}`] },
  ] };
}

const linkFacts = (u: string) => ({
  target: at(u, /Target: (\S+)/), rank: at(u, /Domain rank: (\S+)\/1000/), spam: at(u, /Spam score: (\S+)\/100/), health: at(u, /Health: (\d+)/), links: at(u, /Backlinks: (\d[\d,]*\d|\d)/), domains: at(u, /Referring domains: (\d[\d,]*\d|\d)/), follow: at(u, /Dofollow: (\d+)%/),
  broken: at(u, /Broken backlinks: (\d[\d,]*\d|\d)/), editorial: at(u, /Editorial placement: (\d+)%/), gained: at(u, /velocity: \+(\d[\d,]*\d|\d)/), lost: at(u, /velocity: \+[\d,]+ \/ -(\d[\d,]*\d|\d)/), subnet: at(u, /domains\/subnet ≈ (\d[\d.]*\d|\d)/), anchor: at(u, /Top anchors: "([^"]*)"/), rivals: at(u, /Backlink competitors: (.+)/).split(", ").map((x) => x.replace(/ \(.*/, "")).filter(Boolean).slice(0, 3), page: at(u, /Top linked pages: (\S+)/),
});

export function linkVerdict(u: string) {
  const f = linkFacts(u);
  return {
    verdict: `${f.target} has ${f.links} backlinks from ${f.domains} referring domains and a link health score of ${f.health}/100. Its domain rank is ${f.rank}/1000 and its spam score is ${f.spam}/100. In the last 30 days it gained ${f.gained} referring domains and lost ${f.lost}. ${f.rivals.length ? `${list(f.rivals)} ${f.rivals.length === 1 ? "shares" : "share"} the most linking sites with it, so compare with ${f.rivals.length === 1 ? "that site" : "those sites"} first.` : ""}`.trim(),
    strengths: [`${f.domains} different sites link to it.`, `${f.follow}% of the links are dofollow.`, `${f.editorial}% are placed in a page's main content.`, `There are about ${f.subnet} linking domains for each network, which looks varied.`],
    risks: [`${f.broken} backlinks point to pages that no longer work.`, `It lost ${f.lost} referring domains in the last 30 days.`, `The spam score is ${f.spam}/100, so check the links with the highest scores.`, `The most common anchor is “${f.anchor}”. Watch for one phrase being used too often.`],
  };
}

export function linkActions(u: string) {
  const f = linkFacts(u);
  return { opportunities: [
    `Fix or redirect the pages behind the ${f.broken} broken backlinks first.`, `Run Backlink Gap against ${f.rivals.length ? list(f.rivals) : "your closest competitors"}, and list the sites that link to them but not to you.`, `Improve ${f.page || "your most-linked page"}, then show it to sites that link to similar pages.`,
    `Find out why ${f.lost} referring domains stopped linking in the last 30 days, and contact the most useful ones.`, "Publish one useful checklist or comparison that other sites would want to link to.", `Use varied, natural link text instead of repeating “${f.anchor}”.`, "Review links with high spam scores. Only disavow links you're sure are harmful.", "Link from your most-linked pages to the pages you want to rank.",
  ] };
}

/* ───────────────────────────── brands and AI answers ───────────────────────────── */

export function answersCompared(user: string, system: string) {
  const question = at(user, /USER PROMPT:\n"([^"]*)"/), topic = topicFor(question), labels = at(system, /using exactly these names: ([^.]+)\./).split(", ");
  const answers = [...user.matchAll(/<answer assistant="([^"]+)">\n([\s\S]*?)\n<\/answer>/g)].map((m) => ({ label: m[1], text: m[2] }));
  const brands = new Map<string, string[]>();
  for (const a of answers) for (const m of a.text.matchAll(/\*\*([A-Z][^*\n]{2,40})\*\*(?=:| covers)/g)) brands.set(m[1], [...new Set([...(brands.get(m[1]) ?? []), labels.find((l) => l === a.label) ?? a.label])]);
  for (const a of answers) if (/Example Outdoors/.test(a.text)) brands.set("Example Outdoors", [...new Set([...(brands.get("Example Outdoors") ?? []), a.label])]);
  const said = new Map<string, Set<string>>();
  for (const a of answers) for (const s of sentencesOf(a.text.replace(/\[\[?\d+\]?\]\([^)]*\)|\(\[[^\]]*\]\([^)]*\)\)|\[\d+\]/g, "").replace(/^#+ .*$/gm, "").replace(/^- /gm, "").replace(/\*\*/g, ""))) if (/\.$/.test(s) && s.length > 25 && s.length < 150) said.set(s, (said.get(s) ?? new Set()).add(a.label));
  const shared = [...said].filter(([, who]) => who.size > 1).sort((x, y) => y[1].size - x[1].size).map(([s]) => s), single = [...said].filter(([, who]) => who.size === 1);
  return {
    intent: /\b(vs|compare|best|which)\b/i.test(question) ? "Compare options" : /\b(how)\b/i.test(question) ? "Learn how" : "Get information", intentSummary: `The user wants a clear, practical answer to “${question.slice(0, 120)}”.`,
    consensus: (shared.length ? shared : [topic.short]).slice(0, 5), divergence: single.slice(0, 4).map(([s, who]) => `Only ${[...who][0]} says: ${s}`),
    brands: [...brands].sort((a, b) => b[1].length - a[1].length).slice(0, 8).map(([name, mentionedBy]) => ({ name, sentiment: "positive", mentionedBy, note: "Suggested as a useful source" })),
    facts: [...shared, ...single.map(([s]) => s)].slice(0, 8), brainstorm: [`Answer “${topic.faq[0][0]}” on its own page`, "Compare the options in a table", `Explain ${topic.terms.slice(0, 2).join(" and ")}`, "Add a checklist people can save"], relatedTopics: topic.keywords.slice(1, 8),
  };
}

const DRIVERS = ["Buying guides", "Care advice", "Product range", "Prices", "Delivery", "Customer support"];
/**
 * A brand's full name. When no name is given, the app uses the first part of the domain ("example" or "trailreview").
 * If that's one of the made-up sites, this gives its name. Any other name stays as it was typed.
 */
export function brandName(brand: string): string {
  const typed = brand.trim(), host = ["example.com", ...COMPETITORS, ...OTHER_SITES].find((h) => h.split(".")[0] === typed.toLowerCase());
  return host ? siteName(host) : /^\p{Ll}/u.test(typed) ? capitalise(typed) : typed;
}

/** How much less positive answers were on an earlier day. They've improved over six months, with dips on the way. Today's don't change. */
const lessPositive = (brand: string, ago: number): number => (ago ? Math.round(ago / 35) + Math.round(seeded(`mood|${brand}|${Math.floor(ago / 12)}`) * 4) : 0);
export function brandMood(user: string) {
  const asked = at(user, /Brand: "([^"]+)"/), brand = asked && brandName(asked), parts = user.split("=== CHATGPT ==="), has = (s: string) => (s?.match(/^Q: /gm) ?? []).length, google = has(parts[0]), gpt = has(parts[1]);
  const r = (n: string) => seeded(`${n}|${asked}`), positive = google + gpt ? 50 + Math.round(r("positive") * 18) - lessPositive(asked, daysAgo()) : 0, negative = google + gpt ? 5 + Math.round(r("negative") * 8) : 0;
  const score = google + gpt ? Math.round(positive + (100 - positive - negative) / 2) : 50;
  return {
    sentiment: { positive, neutral: 100 - positive - negative, negative }, score,
    drivers: DRIVERS.map((name, i) => ({ name, sentiment: i < 2 ? "positive" : i === 5 ? "negative" : "neutral", frequency: Math.max(6, Math.round(72 - i * 11 + r(name) * 8)), note: ["Clear and practical", "Easy to follow", "Covers the main types", "Rarely compared", "Not mentioned often", "Little detail given"][i] })),
    strengths: ["Practical guides that explain the trade-offs", "Clear care and repair advice", "Checklists that are easy to follow"], weaknesses: ["Few independent reviews are mentioned", "Prices and delivery aren't explained", "Customer support gets little detail"],
    platformFavorable: { google: google ? Math.min(100, score + 2) : 0, chatgpt: gpt ? Math.max(0, score - 3) : 0 },
    summary: google + gpt ? `AI assistants describe ${brand} as a practical source of guides. They say less about its shop, prices and support.` : `The answers supplied don't mention ${brand}, so there isn't enough to judge it.`,
  };
}

export function rivalMood(user: string) {
  const drivers = at(user, /uses? 0 if absent\): ([^\n]+?)\. Use the driver names/) || at(user, /use 0 if absent\): (.+?)\. Use the driver names/), names = drivers ? drivers.split(", ") : DRIVERS.slice(0, 5);
  return { competitors: [...user.matchAll(/^### (.+)$/gm)].map(([, brand]) => ({ brand, sentiment: 56 + Math.round(seeded(`rival|${brand}`) * 22), drivers: names.map((name) => ({ name, frequency: Math.round(8 + seeded(`${brand}|${name}`) * 64) })) })) };
}

export function brandSteps(user: string) {
  // "Brand: Example Outdoors (example.com). Market: …". The name can have spaces and brackets, so it ends at the domain.
  const named = at(user, /^Brand: (.+) \([^()\n]*\)\. Market:/m) || at(user, /^Brand:\s*"?([^"\n]+?)"?\.?\s*$/m), brand = named ? brandName(named) : "The brand";
  return {
    opportunities: [
      { title: "Earn independent reviews", detail: "Ask customers and specialist sites to review your products. AI answers have few independent opinions to use.", urgency: "high" },
      { title: "Explain prices, delivery and returns", detail: "Put clear answers on one public page, and link to it from every product page.", urgency: "high" },
      { title: "Answer the questions competitors win", detail: "Update one existing guide for each question, with the short answer first.", urgency: "medium" },
      { title: "Show who writes and tests your guides", detail: "Add the author, the date and how you tested to each guide.", urgency: "low" },
    ],
    insight: `${brand} is best known in AI answers for its practical guides. Independent reviews and clear shop information are the biggest gaps.`,
  };
}

export { at, list, number };
