/**
 * LLM prompt for Query Fan-Out → Grounding's fix list: "make these pages citable". Every keyword ×
 * platform where the AI found pages and the user's either lost the citation (Retrieved, not
 * cited: a content problem) or was not found (Not retrieved: a ranking problem for the AI's own
 * searches), with the pages cited instead and the user's page to work on.
 *
 * Built from the rows the Grounding API returns (no AI call). One record per keyword, its
 * platforms gathered; content problems first (the page is already being read), then by Search
 * Console impressions. Pure; safe on client and server.
 */

import { composePrompt, mdCell, mdQuote, mdTable, mdText, mdUrl, num, promptDoc, siteHost, utcStamp, withParts, type LlmPromptDoc, type PartInfo } from "./md";

export interface GroundingFixInput {
  key: string;
  keyword: string;
  /** Platform label ("ChatGPT"). */
  platform: string;
  state: "retrieved" | "not_retrieved";
  yourUrl: string | null;
  impressions: number | null;
  citedInstead: { d: string; p: number; u: string }[];
}

export interface GroundingFixPromptInput {
  target: string;
  property?: string | null;
  builtAt: string;
  fixes: GroundingFixInput[];
  /** key → the user's best matching page when no page of theirs was read (Knowledge Base / Search Console / Labs). */
  bestPages?: Record<string, string | null>;
}

interface Grouped {
  keyword: string;
  impressions: number | null;
  read: string[];
  notFound: string[];
  page: string | null;
  competitors: { d: string; p: number; u: string; on: string[] }[];
}

export function groupFixes(fixes: GroundingFixInput[], best: Record<string, string | null> = {}): Grouped[] {
  const by = new Map<string, Grouped & { pages: Map<string, { d: string; p: number; u: string; on: string[] }> }>();
  for (const f of fixes) {
    const e = by.get(f.key) ?? { keyword: f.keyword, impressions: f.impressions, read: [] as string[], notFound: [] as string[], page: null as string | null, competitors: [], pages: new Map() };
    const list = f.state === "retrieved" ? e.read : e.notFound;
    if (!list.includes(f.platform)) list.push(f.platform);
    if (f.yourUrl && !e.page) e.page = f.yourUrl;
    for (const c of f.citedInstead) {
      const id = c.u || c.d;
      const page = e.pages.get(id) ?? { d: c.d, p: c.p, u: c.u, on: [] };
      page.p = Math.min(page.p, c.p);
      if (!page.on.includes(f.platform)) page.on.push(f.platform);
      e.pages.set(id, page);
    }
    by.set(f.key, e);
  }
  return [...by.entries()]
    .map(([key, { pages, ...e }]) => ({ ...e, page: e.page ?? best[key] ?? null, competitors: [...pages.values()].sort((a, b) => b.on.length - a.on.length || a.p - b.p).slice(0, 6) }))
    .sort((a, b) => Number(b.read.length > 0) - Number(a.read.length > 0) || (b.impressions ?? -1) - (a.impressions ?? -1) || a.keyword.localeCompare(b.keyword));
}

const KEYWORDS_PER_PART = 100;

export function buildGroundingFixPrompt(input: GroundingFixPromptInput): LlmPromptDoc {
  const site = siteHost(input.target) || mdText(input.target, 80);
  const groups = groupFixes(input.fixes, input.bestPages ?? {});
  return withParts(groups.length, KEYWORDS_PER_PART, (part) => render(input, site, groups, part));
}

function render(input: GroundingFixPromptInput, site: string, groups: Grouped[], part?: PartInfo): LlmPromptDoc {
  const count = groups.length;
  const first = part?.from ?? 0;
  const blocks = (part ? groups.slice(part.from, part.to) : groups).map((g, j) =>
    [
      `### ${first + j + 1}. ${mdQuote(g.keyword, 160)}`,
      "",
      ...(g.read.length ? [`- **Read your page, cited others (content problem):** ${g.read.map((p) => mdText(p, 40)).join(", ")}`] : []),
      ...(g.notFound.length ? [`- **Searched and never found your pages (ranking problem):** ${g.notFound.map((p) => mdText(p, 40)).join(", ")}`] : []),
      `- **Search Console:** ${g.impressions != null ? `${num(g.impressions)} impressions` : "no Search Console data for this keyword"}`,
      `- **Your page to work on:** ${g.page ? mdUrl(g.page) : "none found — no page of yours was read, cited or ranks for it"}`,
      "",
      g.competitors.length
        ? mdTable(
            ["Cited instead", "Best position", "Cited on"],
            g.competitors.map((c) => [c.u ? mdUrl(c.u) : mdCell(c.d), `#${num(c.p)}`, mdCell(c.on.join(", "), 120)]),
          )
        : "_No other page was cited._",
    ].join("\n"),
  );

  const markdown = composePrompt({
    title: `Make ${mdText(site, 80)} citable for ${num(count)} keyword${count === 1 ? "" : "s"} AI answered without it`,
    part,
    context: [
      { label: "Site", value: site },
      ...(input.property ? [{ label: "Search Console property", value: input.property }] : []),
      { label: "Built", value: utcStamp(input.builtAt), raw: true },
      {
        label: "Produced by",
        value: "RanknestAI Query Fan-Out → Grounding — for each AI answer, the pages the AI read (ChatGPT reports them), the pages it cited, and the site's place among them",
      },
    ],
    role: "a content strategist who gets pages read and cited by AI answer engines (ChatGPT, Gemini, Claude, Perplexity, Google AI Mode)",
    task: [
      "Two kinds of problem are listed per keyword in section 4. **Read your page, cited others**: the AI retrieved the site's page while answering and still cited the competitor pages — the page is found, but the passage the answer needed is missing, buried or not quotable. **Searched and never found your pages**: the AI's own searches for the question did not bring up any page of the site — it needs a page that ranks for those searches.",
      "For each keyword, say what to change on the site's page (or what page to create) so it becomes the page worth citing.",
    ],
    rules: [
      "Content problems first: those pages are already being read, so the fix is a rewrite of one section, not new rankings.",
      "Base every recommendation on what the competitor pages listed for that keyword give the answer (a direct answer, a definition, numbers, steps, a table, freshness); when you cannot open a page, say what to check on it.",
      "Never suggest copying a competitor's text. Suggest what to cover and how to phrase the direct answer, not what to paste.",
      "Group keywords one page should answer together, and say which item numbers a fix covers.",
    ],
    data: {
      summary: `${num(count)} keyword${count === 1 ? "" : "s"} where an AI answer was grounded on other pages, content problems first, then most Search Console impressions. Each lists the platforms, the site's page to work on and the competitor pages cited instead.`,
      count,
      noun: ["keyword", "keywords"],
      blocks,
      empty: "Nothing to fix: wherever an AI reported which pages it read, the site was cited (or there was no pool to judge by).",
    },
    output: [
      "One section per keyword, in the order and numbering of section 4, headed `### <n>. <keyword>`:",
      "- **Problem:** content (read, not cited) or ranking (never found), in one line\n- **Page to work on:** the site's URL, or **New page:** a working title and URL slug\n- **The passage to write:** the direct answer (2–3 sentences, quotable on its own) and where it goes\n- **Other changes:** 2–5 concrete edits (a section, a table, data, FAQ, schema, internal links)",
      "Finish with **Pages that answer several keywords**: each page and the item numbers it covers.",
    ],
    steps: [
      "Start with the keywords marked “Read your page, cited others” — the page is already found; one section rewrite can win the citation.",
      "Open the competitor pages cited for the keyword and note the sentence the answer leans on: a definition, a number, a step list, a comparison.",
      "On your page, put a direct answer to the keyword in the first two sentences of the matching section, then the specifics, with your own data and examples.",
      "For “never found” keywords, make sure a page targets the question in its title and headings, is indexed (Search Console URL Inspection), and is linked from related pages.",
      "Re-check those keywords on ChatGPT in AI Visibility in a few weeks and compare the Grounding tab.",
    ],
  });
  return promptDoc({ what: "Make these pages citable", site, sourceId: "query-fan-out:grounding", markdown, count });
}

/* ───────────────────────────── one keyword: our page vs the cited pages ───────────────────────────── */

export interface ComparePromptInput {
  target: string;
  property?: string | null;
  keyword: string;
  fanOut: string[];
  pages: {
    url: string;
    ours: boolean;
    platforms: string[];
    position: number | null;
    ok: boolean;
    error: string | null;
    title: string;
    facts: {
      words: number;
      headings: { level: number; text: string }[];
      answerAt: number | null;
      lists: number;
      tables: number;
      questions: number;
      schema: string[] | null;
      published: string | null;
      modified: string | null;
      author: string | null;
      passage: { heading: string; text: string; score: number } | null;
      coverage: number[];
    } | null;
  }[];
  report: { summary: string; why: string[]; lacks: string[]; fixes: { title: string; priority: string; where: string; passage: string; why: string }[]; dontCopy: string[] } | null;
  createdAt: string;
}

/**
 * The comparison of one keyword's cited pages with the user's page, as a prompt: the facts read
 * from each page (no AI), the best-matching passages, the fan-out coverage, and — when it was
 * written — the AI report's fixes, for a writer or another model to carry out.
 */
export function buildComparePrompt(input: ComparePromptInput): LlmPromptDoc {
  const site = siteHost(input.target) || mdText(input.target, 80);
  const pages = input.pages;
  const ours = pages.find((p) => p.ours) ?? null;
  const factsTable = mdTable(
    ["Page", "Cited by", "Words", "Answers the keyword after", "Lists / tables", "Question headings", "Schema", "Dated", "Author"],
    pages.map((p) => [
      `${p.ours ? "**Ours:** " : ""}${mdUrl(p.url)}`,
      p.ours ? "—" : mdCell(`${p.platforms.join(", ")}${p.position != null ? ` #${p.position}` : ""}`, 120),
      p.facts ? num(p.facts.words) : mdCell(p.error ?? "not read", 120),
      p.facts ? (p.facts.answerAt == null ? "never directly" : `${num(p.facts.answerAt)} words`) : "—",
      p.facts ? `${num(p.facts.lists)} / ${num(p.facts.tables)}` : "—",
      p.facts ? num(p.facts.questions) : "—",
      p.facts ? (p.facts.schema == null ? "not known" : mdCell(p.facts.schema.join(", ") || "none", 160)) : "—",
      p.facts ? mdCell(p.facts.modified ?? p.facts.published ?? "no date", 20) : "—",
      p.facts ? (p.facts.author ? "yes" : "no") : "—",
    ]),
  );
  const coverage = input.fanOut.length
    ? mdTable(
        ["Search AI ran", ...pages.map((p, i) => (p.ours ? "Ours" : `Page ${i + 1}`))],
        input.fanOut.map((q, k) => [mdCell(q, 160), ...pages.map((p) => (p.facts ? `${Math.round((p.facts.coverage[k] ?? 0) * 100)}%` : "—"))]),
      )
    : "_No fan-out searches are known for this keyword._";
  const passages = pages
    .filter((p) => p.facts?.passage)
    .map((p) => `- ${p.ours ? "**Ours**" : mdUrl(p.url)} — under ${mdQuote(p.facts!.passage!.heading || "(no heading)", 120)}: ${mdQuote(p.facts!.passage!.text, 600)}`);
  const report = input.report;
  const blocks = [
    "### Pages",
    "",
    factsTable,
    "",
    "### Which page answers which search (best passage match)",
    "",
    coverage,
    "",
    "### Each page's passage that best matches the keyword",
    "",
    passages.length ? passages.join("\n") : "_No passage matched._",
    ...(report
      ? [
          "",
          "### The AI report (RanknestAI, from the pages above)",
          "",
          `- **Summary:** ${mdText(report.summary, 800)}`,
          ...report.why.map((w) => `- **Why they are cited:** ${mdText(w, 400)}`),
          ...report.lacks.map((w) => `- **What our page lacks:** ${mdText(w, 400)}`),
          ...report.fixes.map((f, i) => `- **Fix ${i + 1} (${mdText(f.priority, 10)}):** ${mdText(f.title, 200)} — at ${mdQuote(f.where, 200)}. ${mdText(f.why, 400)} Draft: ${mdQuote(f.passage, 1200)}`),
          ...report.dontCopy.map((w) => `- **Don't copy:** ${mdText(w, 300)}`),
        ]
      : []),
  ];
  const markdown = composePrompt({
    title: `Make ${mdText(site, 80)} the page AI cites for ${mdQuote(input.keyword, 120)}`,
    context: [
      { label: "Site", value: site },
      ...(input.property ? [{ label: "Search Console property", value: input.property }] : []),
      { label: "Keyword", value: input.keyword },
      { label: "Our page", value: ours ? ours.url : "none — the site has no page for this yet" },
      { label: "Read", value: utcStamp(input.createdAt), raw: true },
      { label: "Produced by", value: "RanknestAI Query Fan-Out → Grounding → Compare with the cited pages: every page an AI cited for the keyword, read next to ours" },
    ],
    role: "a content strategist who gets pages cited by AI answer engines",
    task: [
      "Section 4 compares the pages AI cited for the keyword with the site's page: their facts, which of the AI's searches each page answers, and each page's passage that best matches the keyword (the one an AI most likely quoted).",
      report ? "It also holds RanknestAI's AI report with ranked fixes. Carry the fixes out: write each passage in full, ready to paste, in the site's voice." : "Work out why the cited pages are cited and what the site's page lacks, then write the passages that would make it the page worth citing.",
    ],
    rules: [
      "Never copy sentences from the cited pages; write original text with the site's own facts, and mark anything you would need the site owner to confirm.",
      "Answer the keyword in the first two sentences of the section you write, then cover the searches the cited pages answer and ours does not.",
    ],
    data: {
      summary: `${num(pages.length)} pages read for ${mdQuote(input.keyword, 120)}${ours ? ", ours first" : ""}.`,
      count: pages.length,
      noun: ["page", "pages"],
      blocks: [blocks.join("\n")],
      empty: "No page could be read.",
    },
    output: [
      "For each fix (or, without a report, each gap you find): **Where** (the heading on the site's page, or a new section), then the finished passage, then one line on why it earns the citation.",
    ],
    steps: [
      "Open the cited pages and read the passage listed for each: note what it gives the answer — a definition, a number, steps, a comparison.",
      "On your page, write a section that answers the keyword in its first two sentences, with your own data and examples.",
      "Cover the searches in the coverage table that the cited pages answer and yours does not.",
      "Add FAQ or HowTo schema where it fits, a visible date and author, and links from related pages.",
      "Re-check the keyword in AI Visibility in a few weeks and compare again.",
    ],
  });
  return promptDoc({ what: `Compare cited pages ${oneLineKeyword(input.keyword)}`, site, sourceId: "query-fan-out:grounding-compare", markdown, count: pages.length });
}

const oneLineKeyword = (k: string): string => k.replace(/\s+/g, " ").trim().slice(0, 60);
