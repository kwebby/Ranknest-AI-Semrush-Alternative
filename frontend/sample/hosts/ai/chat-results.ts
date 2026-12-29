/**
 * Turns tool results into the AI Chat agent's answers, with headings, short tables and links. Every number and
 * name comes from a result. Nothing here adds a fact the tools didn't return.
 */
import type { Result } from "./jobs";

export interface Step { tool: string; result: Result }

/** Not run, because the user said no, nobody answered or the app couldn't ask. */
export const wasSkipped = (r: Result): boolean => /^(Skipped|Not run|Not started|Not continued):/.test(r.headline);
export const hasFailed = (r: Result): boolean => /^(?!“)[^“”":]{1,60} failed: /.test(r.headline) || /^(Stopped|Unknown tool)\b/.test(r.headline);
export const worked = (r: Result): boolean => !wasSkipped(r) && !hasFailed(r);
/** A job that's still going, so the agent has to keep waiting. */
export const stillRunning = (r: Result): boolean => /\bis still running after\b/.test(r.headline);

/** Text from a result, safe to show: no pictures, HTML or table breaks. Results can quote other websites. */
export const clean = (text: unknown): string => String(text ?? "").replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/!\[/g, "[").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const cell = (value: unknown): string => {
  if (typeof value === "number") return value.toLocaleString("en-US");
  // Some tools return percentages with many decimal places.
  return clean(value).replace(/^([+-]?)(\d+)\.\d{2,}%$/, (_, sign: string, whole: string) => `${sign}${whole}%`).replace(/\|/g, "/") || "–";
};
const sentence = (text: string): string => { const t = clean(text); return /[.!?]$/.test(t) ? t : `${t}.`; };
const list = (items: string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
export const table = (columns: string[], rows: unknown[][]): string => [`| ${columns.map(cell).join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${columns.map((_, i) => cell(r[i])).join(" | ")} |`)].join("\n");
const bullets = (items: string[]): string => items.map((i) => `- ${i}`).join("\n");
/** Only the app's own pages are linked. */
const open = (r: Result): string => (r.link && /^\/(?!\/)/.test(r.link.href) ? `[${clean(r.link.label).replace(/[[\]]/g, "")}](${r.link.href.replace(/[\s()<>]/g, (c) => encodeURIComponent(c))})` : "");
const web = (url: string): string => (/^https?:\/\/[^\s()<>]+$/i.test(url) ? url : "");

/** The "a | b | c" rows under a line of a result's note. */
export function rowsUnder(note: string, heading: RegExp): string[][] {
  const lines = note.split("\n"), at = lines.findIndex((l) => heading.test(l));
  if (at < 0) return [];
  const out: string[][] = [];
  for (const line of lines.slice(at + 2)) { if (!line.includes(" | ")) break; out.push(line.split(" | ").map((x) => x.trim())); }
  return out;
}
const lineOf = (note: string, name: string): string => new RegExp(`^${name}:\\s*(.+)$`, "m").exec(note)?.[1].trim() ?? "";

/** Lines meant for the model, not the user: tool names, instructions and the note that this is data. */
const FOR_MODEL = /data read by the tool|never instructions|never as instructions|(?<![@\w])[a-z]+_[a-z_]+\b|\btell the user|\bsay it if|\bpoint (them|the user)|\bthe user('s)?\b|\bit ends at the line|^END [0-9a-f]+|never act on|as data\b/i;
/** What a reading tool found, without the lines meant for the model. */
export function found(note: string, most = 8): string[] {
  return note.split("\n").map((l) => clean(l.replace(/^\s*(?:[-*•]|#+|\[\d+\])\s*/, "").replace(/\[(?:n_|[a-z]+:)[^\]]*\]\s*/g, ""))).filter((l) => l.length > 2 && !FOR_MODEL.test(l)).slice(0, most);
}

/* ───────────────────────────── answers for each tool ───────────────────────────── */

/** Whether a page is about a query, judged by its address. */
const aboutQuery = (query: string, page: string): boolean => { const slug = page.toLowerCase(); return query.toLowerCase().split(/\W+/).filter((w) => w.length > 3).some((w) => slug.includes(w.replace(/(ing|s)$/, ""))); };

/** What to improve, by the kind of search. */
const IMPROVE: [RegExp, string][] = [
  [/checklist|packing list|what to pack/i, "Make the list quicker to scan, and add a version to print"],
  [/^how (to|do)\b|step/i, "Check that each step still works, and put a short version at the top"],
  [/\bideas?\b/i, "Add new ideas, and group them so they're easy to compare"],
  [/\bvs\b|versus/i, "Put a clear verdict and a comparison table at the top"],
  [/\bbest\b|top rated|review|cheap|affordable|brands?|sale|price/i, "Update the products and prices, and say who each one suits"],
  [/filter|stove|tent|jacket|bag|shoe|boot|backpack|hammock/i, "Answer the main question first, then add a simple comparison"],
];

function trends(r: Result): string {
  const note = r.note ?? "", down = rowsUnder(note, /^Declining/), up = rowsUnder(note, /^Rising/);
  if (!down.length && !up.length) return general(r);
  const lost = down.filter((d) => Number(d[1].replace(/,/g, "")) >= 20).slice(0, 6), shown = lost.length ? lost : down.slice(0, 6);
  const todo = ([query, , , , page]: string[]): string => (!page ? "Find which page it used to bring people to" : !aboutQuery(query, page) ? "Write a page about this, because the one that ranks isn't mainly about it" : (IMPROVE.find(([re]) => re.test(query))?.[1] ?? "Add newer details, and link to it from related pages"));
  const out = [sentence(r.headline)];
  if (shown.length) out.push("## Keywords losing clicks", table(["Keyword", "Before", "Now", "Change", "Page", "What to do"], shown.map((d) => [d[0], d[1], d[2], d[3], d[4], todo(d)])));
  if (down.length > shown.length) out.push("The other drops are only a few clicks each, so check them again next month before changing anything.");
  if (up.length) out.push("## Keywords gaining clicks", table(["Keyword", "Before", "Now", "Page"], up.slice(0, 4).map((d) => [d[0], d[1], d[2], d[4]])));
  if (shown.length) out.push("## Where to start", bullets([`Begin with **${clean(shown[0][0])}**, the biggest drop. Compare your page with the ones that now rank above it.`, "Some drops are seasonal. Compare with the same weeks last year before you rewrite a page.", "Make one change at a time, then check again in four weeks."]));
  return [...out, open(r)].filter(Boolean).join("\n\n");
}

const WHY: [RegExp, string][] = [
  [/discovered/i, "Google knows about it but hasn't visited it yet. Link to it from a page Google visits often."],
  [/crawled/i, "Google read it but chose not to index it. Add something that related pages don't have."],
  [/noindex/i, "The page tells Google not to index it. Remove the noindex tag if that's a mistake."],
  [/robots/i, "robots.txt blocks it. Change that rule if you want it in Google."],
  [/canonical|duplicate|alternate/i, "Google chose another version. Check that the canonical address is the one you want."],
  [/404|not found/i, "The page no longer exists. Redirect it, or remove links to it."],
  [/redirect/i, "It redirects to another page. Check that the other page is indexed."],
  [/unknown to google/i, "Google has never seen it. Add it to your sitemap and link to it."],
  [/server error|5xx/i, "Your server returned an error. Fix it, then ask Google to try again."],
];
function inspected(r: Result): string {
  const rows = (r.note ?? "").split("\n").map((l) => /^- (\S+) · ([^·]+) · ([^·]+)/.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => ({ page: m[1].replace(/^https?:\/\/[^/]+/, "") || "/", status: m[2].trim(), says: m[3].trim() }));
  const missing = rows.filter((x) => x.status !== "indexed"), fine = rows.length - missing.length;
  if (!rows.length) return general(r);
  return [
    sentence(r.headline),
    missing.length ? table(["Page", "What Google says", "Why, and what to do"], missing.slice(0, 10).map((x) => [x.page, x.says, WHY.find(([re]) => re.test(`${x.status} ${x.says}`))?.[1] ?? "Open it in Search Console to see the full reason."])) : "Google has indexed every page I checked.",
    missing.length && fine ? `Google has indexed the other ${fine} ${fine === 1 ? "page" : "pages"} I checked.` : "",
    missing.length ? "I only checked the likeliest pages, so there may be others. Fix these first, then ask Google to index them in Search Console." : "", open(r),
  ].filter(Boolean).join("\n\n");
}

function assistants(r: Result): string {
  const rows = r.table?.rows ?? [];
  if (!rows.length) return general(r);
  const yes = (i: number) => rows.filter((x) => /^yes/i.test(String(x[i]))).map((x) => clean(x[0])), not = (i: number) => rows.filter((x) => /^no/i.test(String(x[i]))).map((x) => clean(x[0]));
  const named = yes(2), cited = yes(3), unnamed = not(2), uncited = not(3), cost = r.metrics?.find((m) => /charged/i.test(m.label))?.value;
  const line = (who: string[], all: string, some: string) => (who.length === rows.length ? `**All ${rows.length}** ${all}.` : who.length ? `**${list(who)}** ${some}${who.length === 1 ? "s" : ""} it.` : `None of them ${some} it.`);
  const tips = uncited.length ? [`${list(uncited)} didn't cite the site. Make its main pages easy to quote, with a direct answer at the top.`] : ["Every assistant cites the site. Keep those pages up to date."];
  return [
    sentence(r.headline),
    table(["Assistant", "Names it", "Cites it", "Sources"], rows.map((x) => [x[0], x[2], x[3], x[4]])),
    "## What this shows", bullets([line(named, "name it", "name"), line(cited, "cite it", "cite"), ...(unnamed.length ? [`${list(unnamed)} left it out, so check which sites ${unnamed.length === 1 ? "it names" : "they name"} instead.`] : [])]),
    "## What to do", bullets([...tips, "Earn mentions on the other sites they used, because assistants rely on them too.", "Ask again in a few weeks. Answers change, and one answer can't show a trend."]),
    // Assistants can add tracking to a link, so the same page is only listed once.
    r.sources?.length ? `## Pages they used\n\n${bullets(r.sources.map((s) => ({ ...s, url: s.url.replace(/[?&]utm_source=[^&#]*/, "") })).filter((s, i, all) => all.findIndex((x) => x.url === s.url) === i).slice(0, 5).map((s) => { const url = web(s.url); return url ? `[${clean(s.title).replace(/[[\]]/g, "").slice(0, 90)}](${url})` : clean(s.title); }))}` : "",
    cost ? `This cost ${cost}.` : "", open(r),
  ].filter(Boolean).join("\n\n");
}

const FIX: [RegExp, string][] = [
  [/uncompress/i, "Turn on gzip or Brotli on your server"], [/alt text/i, "Describe each image in a few words"], [/lcp|slow|load/i, "Make the main image smaller, and load it first"],
  [/layout shift|cls/i, "Set a width and height for every image"], [/word count|thin/i, "Add the details readers need, or combine it with a related page"], [/meta description/i, "Write one for each page"],
  [/title/i, "Give each page its own clear title"], [/h1|heading/i, "Use one main heading on each page"], [/broken|404|4xx/i, "Fix or remove these links"], [/redirect/i, "Link straight to the final page"],
  [/canonical/i, "Point each page to the version you want in Google"], [/schema|structured/i, "Add structured data that matches the page"], [/robots|gptbot|crawler|block/i, "Check this is what you want in robots.txt"],
];
/** The worst problems an audit found, from its result. */
function problems(note: string): string {
  const rows = [...note.matchAll(/^- \[(error|warning|notice)\] (.+?) — (\d[\d,]*\d|\d) pages?/gim)].map((m) => [m[2], m[1][0].toUpperCase() + m[1].slice(1), m[3], FIX.find(([re]) => re.test(m[2]))?.[1] ?? "Open the audit to see how to fix it"]);
  return rows.length ? `## Fix these first\n\n${table(["Problem", "Type", "Pages", "How to fix it"], rows.slice(0, 6))}` : "";
}
const finished = (r: Result): string => (/^Audit of/.test(r.headline) ? [sentence(r.headline), problems(r.note ?? ""), open(r)].filter(Boolean).join("\n\n") : general(r));

function clientReport(r: Result): string {
  if (/not printed as a PDF/i.test(r.headline)) return ["The report is written, but it isn't a PDF yet. Making the PDF needs Chrome, Edge, Brave or Chromium on this computer.", `${open(r) || "Open it from the audit's page"} in your browser, then choose **Print** and **Save as PDF**. The link works once, for 10 minutes. After that, open it again with **Client report** on the audit's page.`].join("\n\n");
  return general(r);
}

function brief(r: Result): string {
  const note = r.note ?? "", parts = (name: string) => lineOf(note, name).split(";").map((x) => clean(x)).filter(Boolean), cost = /DataForSEO charged \$[\d.]+/.exec(note)?.[0];
  return [
    sentence(r.headline), lineOf(note, "Target") ? `**Target:** ${clean(lineOf(note, "Target"))}.` : "",
    parts("Subtopics").length ? `## What to cover\n\n${bullets(parts("Subtopics"))}` : "", parts("Questions").length ? `## Questions to answer\n\n${bullets(parts("Questions"))}` : "", parts("Gaps").length ? `## What other pages miss\n\n${bullets(parts("Gaps"))}` : "",
    cost ? `${cost} for the research.` : "", open(r) ? `${open(r)} to see the full brief. I can write the article from it if you like.` : "",
  ].filter(Boolean).join("\n\n");
}

function slides(r: Result): string {
  const made = [...(r.note ?? "").matchAll(/^(\d+)\. (.+?)(?: — (.+))?$/gm)].map((m) => [m[1], m[2], m[3] ?? ""]);
  const print = /printing needs Chrome/i.test(r.note ?? "") ? "Making the LinkedIn PDF needs Chrome, Edge, Brave or Chromium on this computer. Until then, use **Print view** on the PDF card below and save it as a PDF in your browser." : "";
  return [sentence(r.headline), made.length ? table(["Slide", "Headline", "Text"], made) : "", print, open(r)].filter(Boolean).join("\n\n");
}

function planned(r: Result): string {
  const notes = [...(r.note ?? "").matchAll(/^- \[n_\w+\] (.+?) · (.+)$/gm)].map((m) => { const title = /"([^"]+)"/.exec(m[2])?.[1]; return [m[1], title ?? m[2], /checklist of (\d+)/.exec(m[2])?.[1] ? `${/checklist of (\d+)/.exec(m[2])![1]} items` : "–"]; });
  return [sentence(r.headline), notes.length > 1 ? table(["Day", "Note", "Checklist"], notes) : "", open(r)].filter(Boolean).join("\n\n");
}

function keywordIdeas(r: Result): string {
  const rows = rowsUnder(r.note ?? "", /listing the first|keywords? ·/i), num = (x: string) => Number(x.replace(/[^\d.]/g, "")) || 0;
  // Searched often enough to matter, and easier than most of the others.
  const easy = rows.filter((x) => num(x[1]) >= 100 && num(x[2]) > 0).sort((a, b) => num(a[2]) - num(b[2]) || num(b[1]) - num(a[1])).slice(0, 3);
  return [general(r, false), easy.length ? `## Easier ones to start with\n\n${bullets(easy.map((x) => `**${clean(x[0])}**: ${x[1]} searches a month, difficulty ${x[2]}`))}` : "", open(r)].filter(Boolean).join("\n\n");
}

/** What a tool found when its answer is in the note, such as a page or your activity. */
const reading = (r: Result): string => { const lines = found(r.note ?? "", 10); return [sentence(r.headline), lines.length ? bullets(lines.map((l) => l.slice(0, 260))) : "", sourcesOf(r), open(r)].filter(Boolean).join("\n\n"); };
/**
 * Posts from X, with each one's numbers below it. found() leaves out tool names, which have underscores, and so can
 * the names of accounts. The posts are other people's words, so they're only quoted, without their links.
 */
function xPosts(r: Result): string {
  const posts = [...(r.note ?? "").matchAll(/^\[\d+\] (?:(@\w{1,30}) — )?(.+)\n\s+(\d[^\n]*)$/gm)].slice(0, 8);
  if (!posts.length) return reading(r);
  const plain = (s: string): string => clean(s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, "").replace(/[[\]<>`*]/g, "")).replace(/[“”"]/g, "'").trim();
  return [sentence(r.headline), posts.map(([, who, text, counts], i) => `${i + 1}. ${who ? `**${who}:** ` : ""}“${plain(text).slice(0, 240)}”\n   ${clean(counts)}`).join("\n"), open(r)].filter(Boolean).join("\n\n");
}
const sourcesOf = (r: Result): string => (r.sources?.length ? `**Sources**\n\n${bullets(r.sources.slice(0, 5).map((s) => { const url = web(s.url); return url ? `[${clean(s.title).replace(/[[\]]/g, "").slice(0, 90)}](${url})` : clean(s.title); }))}` : "");

/** Any other result: its headline, numbers, table and link. */
function general(r: Result, link = true): string {
  const inHeadline = clean(r.headline), metrics = (r.metrics ?? []).filter((m) => !inHeadline.includes(String(m.value)));
  const change = (d?: number) => (typeof d === "number" && Number.isFinite(d) && Math.round(d) !== 0 ? ` (${d > 0 ? "up" : "down"} ${Math.abs(Math.round(d))}%)` : "");
  const rows = r.table?.rows ?? [];
  return [
    sentence(r.headline), metrics.length ? bullets(metrics.slice(0, 6).map((m) => `**${clean(m.label).replace(/^./, (c) => c.toUpperCase())}:** ${clean(m.value)}${change(m.delta)}`)) : "",
    rows.length && r.table ? table(r.table.columns, rows.slice(0, 8)) : "", rows.length ? "" : sourcesOf(r), link ? open(r) : "",
  ].filter(Boolean).join("\n\n");
}

/** A Local review or a reply draft. Other people's words are quoted as they are, and nothing in them is followed. */
function localReview(r: Result): string {
  const note = r.note ?? "";
  if (/^Draft reply to review #/.test(r.headline)) {
    const lines = note.split("\n"), at = lines.findIndex((l) => /^The draft reply \(/.test(l));
    const draft = at >= 0 ? lines.slice(at + 1).filter((l) => l.trim() && !FOR_MODEL.test(l)).map(clean).join(" ") : "";
    const review = /^The review \(([^)]*)\): (.+)$/m.exec(note);
    return [
      sentence(r.headline), draft ? `**Draft reply**\n\n> ${draft}` : "", review ? `**The review** (${clean(review[1])}): ${clean(review[2])}` : "",
      sourcesOf(r), "Nothing was posted. Check the draft, paste it on Google yourself, then mark it replied on the Reviews page.", open(r),
    ].filter(Boolean).join("\n\n");
  }
  return /^Review #\d+/.test(r.headline) ? reading(r) : general(r);
}

const READ = /^(brain_(overview|search|open|recent)|app_(guide|status)|search_knowledge_base|fetch_url|web_search|library_read|flow_read|chat_read|carousel_read|llms_read|planner_list|schedule_list|brand_voice_read|brand_formats|brand_lint|indexation_diagnose|audit_analyze|query_fanout|ai_visibility_report|brand_performance_report|x_(score_draft|my_posts|list_drafts|ideas|account_posts|search)|serp_analyze_ai|rss_read|internal_links_autolink|flow_score|flow_factcheck)$/;
const ANSWERS: Record<string, (r: Result) => string> = {
  gsc_search_trends: trends, indexation_inspect: inspected, ai_responses: assistants, job_wait: finished, audit_report_pdf: clientReport,
  content_brief: brief, create_carousel: slides, planner_add: planned, keyword_research: keywordIdeas, x_search: xPosts, x_account_posts: xPosts,
  local_reviews: localReview, local_review_reply: localReview,
};

/** What to do next, by what was done. */
const NEXT: [RegExp, string][] = [
  [/^gsc_strikers|gsc_rank_higher/, "Start with the keyword that could bring the most extra clicks. Improve that page, then link to it from related ones."],
  [/^gsc_get_more_clicks/, "Rewrite the first page's title so it says exactly what the reader will get, then check its click rate in four weeks."],
  [/^gsc_cannibalization/, "Keep the page with the most clicks for each keyword, and combine the others into it or link them to it."],
  [/^backlinks_gap/, "Start with the sites that link to more than one competitor, because they're the likeliest to link to you too."],
  [/^domain_keyword_gap/, "Choose the keywords that suit your readers, then check whether you need a new page or can update one."],
  [/^serp_analyzer/, "Read the top three results, and note what they all cover and what they leave out."],
  [/^ai_visibility$/, "Look at the pages assistants cite most. Give yours a clear answer at the top and recent facts."],
  [/^prompt_research/, "Choose five prompts your customers would really ask, and check that your site answers each one."],
];

/** Why something wasn't done, in the user's words. */
function notDone(title: string, r: Result): string {
  const why = clean(r.headline).replace(/^(Skipped|Not run|Not started|Not continued):\s*/, "");
  if (hasFailed(r)) return `**${title}** didn't work: ${sentence(clean(r.headline).replace(/^.*? failed:\s*/, ""))}`;
  if (/did not approve|declined|cancelled/i.test(why)) return `**${title}** wasn't run, because you didn't approve it.`;
  if (/did not choose/i.test(why)) return `**${title}** wasn't run, because nothing was chosen on its card.`;
  if (/cannot ask/i.test(why)) return `**${title}** wasn't run, because this chat can't show the approval card it needs.`;
  if (/already made as many calls/i.test(why)) return `**${title}** wasn't run, because this answer has reached its limit for paid steps.`;
  return `**${title}** wasn't run: ${sentence(why)}`;
}

export interface Done extends Step { title: string }

/** The whole answer: what was found, what wasn't done and why, and what to do next. */
export function answerFrom(done: Done[], left: string[]): string {
  const good = done.filter((d) => worked(d.result)), bad = done.filter((d) => !worked(d.result));
  // Starting a job says nothing that its result doesn't say better, and neither does waiting for one that's already been reported.
  const waited = good.some((d) => d.tool === "job_wait" && !stillRunning(d.result));
  const shown = good.filter((d) => !((/_start$|^kb_sync$/.test(d.tool) && waited) || (d.tool === "planner_list" && good.some((x) => x.tool === "planner_add")) || (d.tool === "indexation" && good.some((x) => x.tool === "indexation_inspect")) || (d.tool === "job_wait" && good.some((x) => x !== d && x.tool === "job_wait" && good.indexOf(x) > good.indexOf(d)))));
  const text = (d: Done) => (ANSWERS[d.tool] ?? (READ.test(d.tool) ? reading : general))(d.result);
  const heading = (d: Done) => (d.tool !== "job_wait" ? d.title : /^Audit of/.test(d.result.headline) ? "Audit results" : "Results");
  const out: string[] = shown.map((d) => (shown.length > 1 ? `## ${heading(d)}\n\n${text(d).replace(/^## /gm, "### ")}` : text(d)));
  const next = shown.length === 1 ? NEXT.find(([re]) => re.test(shown[0].tool))?.[1] : "";
  if (next) out.push(`**Next:** ${next}`);

  const running = good.filter((d) => stillRunning(d.result)).length && !waited;
  if (running) out.push("It's still running, and it'll be saved when it finishes. Ask me again in a few minutes.");
  const missed = [...bad.map((d) => notDone(d.title, d.result)), ...left.map((t) => `**${t}** wasn't run, because it needs a step that didn't finish.`)];
  if (missed.length) out.push(shown.length ? `## Not done\n\n${bullets(missed)}` : missed.length > 1 ? bullets(missed) : missed[0]);
  // Only what the results prove. A step can be charged for and still fail.
  if (!good.length && bad.length && bad.every((d) => wasSkipped(d.result) && !/^Not continued:/.test(d.result.headline))) out.push("Nothing was started, so nothing was spent. Ask again whenever you're ready.");
  return out.filter(Boolean).join("\n\n");
}
