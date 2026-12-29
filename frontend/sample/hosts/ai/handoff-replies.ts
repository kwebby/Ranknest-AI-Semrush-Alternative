/** What AI chat writes for the app's Write buttons, and for "Ask AI" on a row. Nothing here is saved or published. */
import { answerAll, headingFor, isBroad, overlap, stems, subjectOf, tableOf, type Answered } from "./direct-answers";
import type { PromptFile, Row, WriteRequest } from "./handoffs";
import { replyTo } from "./questions";
import { sentencesOf, tidySubject, type Topic } from "./topics";
import { article, clearer } from "./writing";

const pathOf = (url: string): string => { try { return new URL(url).pathname.replace(/\/$/, "") || "/"; } catch { return url; } };
const linkTo = (url: string): string => `[${pathOf(url)}](${url})`;
const short = (s: string, max = 220): string => { const one = s.replace(/\s+/g, " ").trim(); return one.length > max ? `${one.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : one; };
const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
const bullets = (list: string[]): string => list.map((x) => `- ${x}`).join("\n");

/* ───────────────────────────── the page ───────────────────────────── */

interface Part { heading: string; level: number; text: string }
/** A page the app has read, as its headings and text. It's only something to quote. */
export function pageParts(markdown: string): Part[] {
  const body = markdown.replace(/^PAGE [^\n]*\n/, "");
  return body.split(/^(?=#{1,4} )/m).map((p) => ({
    heading: /^#{1,4} (.+)/.exec(p)?.[1].replace(/[*_`]/g, "").trim() ?? "", level: /^#+/.exec(p)?.[0].length ?? 0,
    text: p.replace(/^#{1,4} .+\n?/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").trim(),
  }));
}
/** The sentences in a part, without lists, tables or single words. */
const prose = (text: string): string[] => text.split(/\n{2,}/).filter((p) => p.split(/\s+/).length >= 6 && !/^\s*(?:[-*+|>]|\d+[.)])/.test(p)).flatMap(sentencesOf).filter((s) => /[.!?]$/.test(s));
const EXTRA = /^(?:read next|related|more |questions|faq|frequently asked|mistakes|sources|share|contents)/i;
/** The part of the page that's closest to some text. */
const closest = (parts: Part[], about: string): Part | undefined => parts.filter((p) => p.level > 1 && !/\?$/.test(p.heading) && !EXTRA.test(p.heading) && prose(p.text).length).map((p) => ({ p, score: overlap(about, p.heading) * 2 + overlap(about, p.text) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)[0]?.p;
function placeFor(parts: Part[], about: string): string {
  const all = parts.filter((p) => p.level > 1 && !EXTRA.test(p.heading)).map((p) => p.heading), words = stems(about), same = all.find((h) => words.length > 1 && stems(h).length === words.length && overlap(h, about) === words.length);
  if (same) return `In place of “${same}”`;
  const usable = all.filter((h) => !h.endsWith("?")), best = usable.map((h) => ({ h, score: overlap(about, h) })).sort((a, b) => b.score - a.score)[0];
  return best?.score ? `After “${best.h}”` : usable.length ? `After “${usable[usable.length - 1]}”, before any questions or related links` : "Where it fits best";
}

const changeFor = (parts: Part[], x: Answered): string => { const at = placeFor(parts, x.heading); return at.startsWith("In place of") ? `Rewrite ${at.slice("In place of ".length)}` : `Add “${x.heading}”`; };

/* ───────────────────────────── what the Write buttons ask for ───────────────────────────── */

const subjectFor = (w: WriteRequest): Topic => subjectOf(w.url, [w.keyword, ...w.questions, w.title]);
const CHECK = "Check every fact before you publish, and add what you know from your own experience.";
/** Every sentence with a number in it, because those are the facts readers are most likely to check. */
function toCheck(text: string): string {
  const facts = text.replace(/^[#|].*$/gm, "").split(/\n+/).flatMap((p) => sentencesOf(p.replace(/^\s*[-*] /, ""))).filter((s) => /\d/.test(s));
  return facts.length ? `**Check these facts before you publish:**\n\n${bullets([...new Set(facts)].slice(0, 5))}\n\nAdd what you know from your own experience, too.` : CHECK;
}
/** Each answer below its heading. The first one goes straight below a title that says the same thing. */
const under = (list: Answered[], level: string, title = ""): string => list.map((x, i) => (!i && x.heading.toLowerCase() === title.toLowerCase() ? x.text : `${level} ${x.heading}\n\n${x.text}`)).join("\n\n");
/** An opening that answers straight away, and isn't what the page says now. */
function openingFor(main: Topic, lead: string, page: string): string {
  const [text, ...rest] = lead.split("\n\n"), first = sentencesOf(text)[0] ?? text;
  if (!page.replace(/\s+/g, " ").includes(first)) return lead;
  const quick = main.options.slice(0, 2).map(([n, best]) => `${n.toLowerCase()}, best for ${best.charAt(0).toLowerCase()}${best.slice(1)}`).join("; ");
  return [`${clearer(text)} In short: ${quick}.`, ...rest].join("\n\n");
}
const leftOut = (left: string[]): string => (left.length ? `\n\n**Not covered:** ${left.length === 1 ? "I don't have a good answer for this search" : `I don't have good answers for these ${left.length} searches`}, so I left ${left.length === 1 ? "it" : "them"} out instead of guessing. ${left.slice(0, 8).map((q) => `“${short(q, 100)}”`).join(", ")}${left.length > 8 ? ` and ${left.length - 8} more` : ""}.` : "");

/** A report's passage, rewritten. A question in it becomes a heading with its answer below. */
function rewritten(passage: string): string {
  const out: string[] = [];
  for (const s of sentencesOf(passage)) { if (/\?$/.test(s)) out.push(`### ${s}`); else if (!out.length || out[out.length - 1].startsWith("### ")) out.push(s); else out[out.length - 1] += ` ${s}`; }
  return out.map((p) => (p.startsWith("### ") ? p : clearer(p))).join("\n\n");
}
/** A heading for a suggested change, such as "Add a section: pitch it in snow", or "" when it changes text that's already there. */
function headingOf(change: string, where: string, about: string): string {
  const added = /^add (?:an? )?(?:new )?section(?: (?:on|about|that explains|explaining))?:?\s+(.+)$/i.exec(change)?.[1];
  if (added) return headingFor(added);
  if (/\b(?:opening|intro\w*|paragraph|first answer|start)\b/i.test(`${change} ${/^new section/i.test(where) ? "" : where}`)) return "";
  if (/\b(?:table|compar\w+)\b/i.test(change)) return "How the options compare";
  if (/\b(?:questions?|faq)\b/i.test(change)) return "Common questions";
  return /^(?:add|answer|explain|show|put|move|include|cite|update|rewrite|shorten|use|give|list|make|state|define|name|mention|link)\b/i.test(change) ? headingFor(about) : headingFor(change);
}

/** The finished text for a Write button. `read` is the page's own text, or null when it couldn't be read. */
export function writeReply(w: WriteRequest, read: string | null): string {
  const main = subjectFor(w), parts = read ? pageParts(read) : [], pageText = read ?? "", searches = w.questions.length ? w.questions : [w.keyword || w.title].filter(Boolean), about = [w.title, w.keyword, ...w.questions].join(" ");
  const lost = w.url && !parts.length ? `I couldn't read ${linkTo(w.url)}, so check where this fits before you add it.\n\n` : "", unchanged = "I haven't changed anything on your site.";
  switch (w.writes) {
    case "section": {
      const { answered, left } = answerAll(main, searches, pageText), none = !w.passage && !answered.length, title = w.passage ? headingOf(w.title, w.where, w.keyword || main.name) : none ? main.title : headingFor(w.title || w.keyword || main.name);
      const table = /\btable\b/i.test(w.title) ? `\n\n${tableOf(main)}` : "", whole = none ? `${main.short}\n\n${bullets(main.sections[0].text.slice(0, 3))}` : under(answered, "###", title);
      const text = w.passage ? `${rewritten(w.passage)}${table}` : whole, place = w.where ? `“${w.where.replace(/[.\s]+$/, "")}”, as the report suggests` : placeFor(parts, about);
      return `${lost}Here's the ${title ? "new section" : "new text"} for ${linkTo(w.url)}, ready to paste.${none ? " None of those searches fit this page, so it answers the page's main question instead." : ""} ${unchanged}\n\n---\n\n${title ? `## ${title}\n\n` : ""}${text}\n\n---\n\n**Where to put it:** ${place}.${title ? "" : " It replaces the text that's there now."}${w.passage ? "\n\n**What I changed:** I rewrote the report's draft in plain words, and kept its facts." : ""}\n\n${toCheck(text)}${w.passage ? "" : leftOut(left)}`;
    }
    case "rewrite": {
      const was = closest(parts, w.keyword) ?? closest(parts, about), kept = was ? prose(was.text) : [], first = answerAll(main, [w.keyword || main.name]).answered[0]?.text ?? main.short, direct = sentencesOf(first.split("\n\n")[0]).slice(0, 2);
      const more = answerAll(main, w.questions.filter((q) => headingFor(q) !== headingFor(w.keyword)), pageText, [...direct, ...sentencesOf(main.short), tableOf(main)]), facts = [...new Set([...kept, ...main.sections.flatMap((s) => s.text)])].filter((s) => !direct.includes(s));
      const details = [...facts.filter((s) => kept.includes(s)).slice(0, 4), ...facts.filter((s) => !kept.includes(s) && !more.answered.some((x) => x.text.includes(s))).sort((a, b) => Number(/\d/.test(b)) - Number(/\d/.test(a))).slice(0, 2)];
      const title = headingFor(w.keyword || main.name), text = `${direct.join(" ")}\n\n${bullets(details)}\n\n${tableOf(main)}${more.answered.length ? `\n\n${under(more.answered, "###")}` : ""}`;
      return `${lost}Here's the rewritten section for ${linkTo(w.url)}, ready to paste. ${unchanged}\n\n---\n\n## ${title}\n\n${text}\n\n---\n\n**Where to put it:** ${was ? `In place of “${was.heading}”` : "Where the page should answer this question"}.\n\n**What I changed**\n\n${bullets([
        "The direct answer now comes first.", ...(was && kept.length ? [`I kept the facts from “${was.heading}”, as short points.`] : []), "A table compares the options, so it's easy to quote.", ...(more.answered.length ? [`It also answers ${many(more.answered.length, "related search", "related searches")}.`] : []),
      ])}\n\n${toCheck(text)}${leftOut(more.left)}`;
    }
    case "edits": {
      const start = w.keyword || searches[0] || main.name, { answered, left } = answerAll(main, [...new Set([start, ...searches])], pageText);
      // The button asks for a new page when this is the wrong place.
      if (!answered.length && !w.keyword) return `None of those searches fit ${linkTo(w.url)}, so I've written a new page for them instead.\n\n${writeReply({ ...w, writes: "page", url: "" }, null)}`;
      const was = parts.map((p) => prose(p.text)).find((p) => p.length)?.slice(0, 2).join(" ") ?? "";
      const [first, ...rest] = answered.length ? answered : [{ heading: headingFor(start), text: main.short }], lead = openingFor(main, first.text, pageText), text = under(rest, "####");
      const rows = [`| 1 | Start with a direct answer | The opening |`, ...rest.map((x, i) => `| ${i + 2} | ${changeFor(parts, x)} | ${placeFor(parts, x.heading)} |`)];
      return `${lost}${rows.length === 1 ? "Here's one edit" : `Here are ${rows.length} edits`} for ${linkTo(w.url)}, ready to paste. ${unchanged}\n\n| # | Change | Where |\n| --- | --- | --- |\n${rows.join("\n")}\n\n### 1. Start with a direct answer\n\n${was ? `**Now:** “${short(was)}”\n\n` : ""}**Change it to:**\n\n${lead}\n\n${rest.map((x, i) => `### ${i + 2}. ${changeFor(parts, x)}\n\n**Where:** ${placeFor(parts, x.heading)}.\n\n#### ${x.heading}\n\n${x.text}`).join("\n\n")}\n\n**What stays the same:** everything else on the page.\n\n${toCheck(`${lead}\n\n${text}`)}${leftOut(left)}`.replace(/\n{3,}/g, "\n\n");
    }
    case "plan": {
      const { answered, left } = answerAll(main, [...new Set([w.keyword, ...w.questions])]), first = answered[0] ?? { heading: headingFor(w.keyword || main.name), text: main.short }, opening = `${first.text}${sentencesOf(first.text).length < 3 ? `\n\n${main.sections[0].text.filter((s) => !first.text.includes(s)).slice(0, 3).join(" ")}` : ""}`;
      const headings = [...answered.slice(1).map((x) => x.heading), ...main.sections.map((s) => s.heading), "How the options compare"].filter((h, i, all) => all.findIndex((x) => x.toLowerCase() === h.toLowerCase()) === i).slice(0, 8);
      return `Here's the plan for a new page that answers “${w.keyword}”, with its opening section. ${unchanged}\n\n**Working title:** ${first.heading}\n\n**Headings**\n\n${headings.map((h, i) => `${i + 1}. ${h}`).join("\n")}\n\n**Opening section**\n\n---\n\n## ${first.heading}\n\n${opening}\n\n---\n\n${toCheck(opening)}${leftOut(left)}`;
    }
    case "page": case "article": {
      const { answered, left } = w.questions.length ? answerAll(main, w.questions) : { answered: [], left: [] }, body = article("", main.name, main).replace(/^# .+\n+/, ""), title = headingFor((w.writes === "article" && w.title) || w.keyword || (isBroad(main) ? (w.questions[0] ?? "") : "") || main.title), added = w.passage ? headingOf(w.title, w.where, w.keyword || main.name) : "", change = added.toLowerCase() === title.toLowerCase() ? "" : added;
      const text = `${w.passage ? `${change ? `## ${change}\n\n` : ""}${rewritten(w.passage)}\n\n` : ""}${answered.length ? `${under(answered, "##")}\n\n` : ""}${body}`;
      return `Here's the whole page, ready to paste. ${unchanged}\n\n---\n\n# ${title}\n\n${text}\n\n---\n\n${toCheck(text)}${leftOut(left)}${w.related ? `\n\n**Link to add:** ${linkTo(w.related)}, where the text first mentions it.` : ""}`;
    }
  }
}

/** What the app's own writing tool should research, such as "winter tents". */
export const articleAbout = (w: WriteRequest): string => { const main = subjectFor(w); return (isBroad(main) && tidySubject(w.title || w.questions[0] || "")) || main.name; };

/** A pasted "LLM prompt" file: the text it asks for, or the order to work in when it needs the site itself. */
export function fileReply(file: PromptFile): string {
  if (/^Write\b/.test(file.title) && file.items.length) {
    return `Here's what that prompt asks for. I haven't changed or saved anything.\n\n${file.items.map((x, i) => {
      const searches = x.searches.length ? x.searches : [x.title], main = subjectOf(x.page, searches), { answered, left } = answerAll(main, searches);
      return `### ${i + 1}. ${headingFor(x.title)}\n\n**${x.page ? `Goes on:** ${linkTo(x.page)}` : `New page:** ${isBroad(main) ? headingFor(x.title) : main.title}`}\n\n${answered.length === 1 ? answered[0].text : answered.length ? under(answered, "####") : `I don't have a good answer for this one, so check it yourself: “${short(left[0] ?? x.title, 120)}”.`}`;
    }).join("\n\n")}\n\n${CHECK}`;
  }
  return `That prompt needs details from your site, so here's the order to work in:\n\n${(file.steps.length ? file.steps : ["Start with the first item in the list.", "Make that change, then check the page.", "Move on to the next one."]).map((x, i) => `${i + 1}. ${x}`).join("\n")}\n\nAsk me about one page or keyword at a time, and I can help with each step.`;
}

/** The insight a question came with, to show first. Its words are only quoted. */
export const cardLines = (lines: string[]): string => `You asked about this, from Search Console:\n\n${lines.slice(0, 4).map((l) => `> ${short(l, 400)}`).join("\n>\n")}`;

/** An insight card's answer when there's nothing saved to look up. */
export function cardReply(lines: string[]): string {
  const first = lines[0] ?? "", next = /^Suggested next step/.test(first) ? ["It's worth doing if the page matters to your business, and you can check the result within a few weeks.", "Start with the smallest version, such as one page or one section.", "Write down today's clicks and position, so you can compare them later."]
    : /\bpage\b/i.test(first.split(":")[0]) ? ["Link to the page from two or three related pages.", "Check that its title and first paragraph match the searches it appears for.", "Compare its clicks and impressions again in four weeks."]
      : ["Open the page that appears for this search, and check that it answers it directly.", "Compare it with the pages that rank above it.", "Make one change, then compare the numbers in four weeks."];
  return `${cardLines(lines)}\n\n**What to do next**\n\n${next.map((x, i) => `${i + 1}. ${x}`).join("\n")}`;
}

/** A row's own question, such as "How could I answer this prompt on my site?", or the app's usual one. It only uses what's in the row. */
export function rowReply(row: Row): string {
  const labels = row.facts.map(([l]) => l).join(" "), shown = row.facts.slice(0, 8).map(([l, v]) => `- **${l}:** ${short(v, 160)}`).join("\n"), reply = row.someoneElses ? null : replyTo(row.title);
  const next = row.someoneElses ? ["Decide whether your readers would want this.", "Use the idea, not the words, and check the facts first.", "Add something of your own, such as what you've tried."]
    : /\b(?:volume|difficulty|cpc|competition)\b/i.test(labels) ? ["Check whether one of your pages already answers this search.", "If so, improve that page. If not, plan a new one.", "Look at the pages that rank for it before you write."]
      : /\b(?:position|clicks|impressions|ctr)\b/i.test(labels) ? ["Open the page that shows up for this search.", "Check that its title and first paragraph answer the search directly.", "Make one change, then compare the numbers in about four weeks."]
        : /\b(?:status|severity|issue|error|reason)\b/i.test(labels) ? ["Fix it on this page first.", "Look for the same problem on similar pages.", "Run the check again to see whether it worked."]
          : ["Choose one thing to improve.", "Start with a small change, so you can see what it does.", "Compare the numbers again in a few weeks."];
  return `**${short(row.title, 160)}** is from ${row.source}.${shown ? `\n\n${shown}` : ""}${row.other ? `\n\n${row.someoneElses ? "**It says:**" : "**Details:**"} “${short(row.other, 300)}”` : ""}${reply ? `\n\n**A direct answer you could use:** ${reply.lead}` : ""}\n\n**${row.someoneElses ? "How you could use it" : "What to do next"}**\n\n${next.map((x, i) => `${i + 1}. ${x}`).join("\n")}\n\nThis only uses what's in the row. I haven't looked anything up.`;
}
