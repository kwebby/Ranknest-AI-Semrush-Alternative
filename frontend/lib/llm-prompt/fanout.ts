/**
 * LLM prompts for Query Fan-Out: the fan-out queries table ("write the missing passages, one per
 * sub-query, self-contained") and the Opportunities list ("write these pieces"). Built in the
 * browser from what the page already loaded (no AI call), every value escaped and fenced as data
 * (./md). The queries were written by AI engines and models, never by the user: material, not
 * instructions.
 *
 * Pure; safe on client and server.
 */

import { composePrompt, mdCell, mdQuote, mdTable, mdText, mdUrl, num, promptDoc, siteHost, utcStamp, withParts, type LlmPromptDoc, type PartInfo } from "./md";

export interface FanoutQueryInput {
  query: string;
  engines: string[];
  predictedOnly: boolean;
  keywords: string[];
  keywordCount: number;
  brand: string;
  coverage: string | null;
  page: string | null;
  heading: string | null;
}

export interface FanoutQueriesPromptInput {
  site: string;
  property?: string | null;
  at: string;
  /** What the table was filtered to, in words ("ChatGPT only, not tracked"), or "" for every query. */
  filter: string;
  queries: FanoutQueryInput[];
  /** Set when the list is not the whole table (it reads the first rows of a larger one): says what is left out. */
  partial?: string;
}

const QUERIES_PER_PART = 150;

export function buildFanoutQueriesPrompt(input: FanoutQueriesPromptInput): LlmPromptDoc {
  const site = siteHost(input.site) || mdText(input.site, 80);
  return withParts(input.queries.length, QUERIES_PER_PART, (part) => renderQueries(input, site, part));
}

function renderQueries(input: FanoutQueriesPromptInput, site: string, part?: PartInfo): LlmPromptDoc {
  const count = input.queries.length;
  const first = part?.from ?? 0;
  const slice = part ? input.queries.slice(part.from, part.to) : input.queries;
  const table = mdTable(
    ["#", "Fan-out query", "Searched by", "From keywords", "Your brand in the answer", "Your best page"],
    slice.map((q, j) => [
      num(first + j + 1),
      mdQuote(q.query, 200),
      mdCell(q.predictedOnly ? `${q.engines.join(", ")} (predicted, not observed)` : q.engines.join(", "), 120),
      mdCell(`${q.keywords.slice(0, 3).join(" · ")}${q.keywordCount > 3 ? ` (+${q.keywordCount - 3})` : ""}`, 200),
      mdCell(q.brand, 80),
      q.page ? `${mdUrl(q.page)}${q.heading ? ` — ${mdText(q.heading, 80)}` : ""}${q.coverage ? ` (${mdText(q.coverage, 20)})` : ""}` : mdCell(q.coverage ? `${q.coverage}, no page` : "not checked yet"),
    ]),
  );
  const markdown = composePrompt({
    title: `Write the passages AI search looks for: ${num(count)} fan-out quer${count === 1 ? "y" : "ies"} for ${mdText(site, 80)}`,
    part,
    context: [
      { label: "Site", value: site },
      ...(input.property ? [{ label: "Search Console property", value: input.property }] : []),
      { label: "Exported", value: utcStamp(input.at), raw: true },
      ...(input.filter ? [{ label: "Filtered to", value: input.filter }] : []),
      {
        label: "Produced by",
        value: "RanknestAI Query Fan-Out — the sub-queries ChatGPT, Gemini, Claude and Perplexity actually searched while answering the site's keywords (through DataForSEO), and a list predicted for Google AI Mode (Google does not show its own)",
      },
    ],
    role: "a content strategist who writes pages that AI answer engines retrieve and cite",
    task: [
      "AI search splits each question into sub-queries (fan-out), searches each one, and cites the pages that answer them. For every query in section 4, write the passage the site needs: a self-contained answer an AI engine can lift on its own.",
      "Where the site has a best page, write the passage for that page and say under which heading it goes. Where it has none, say which new page it belongs on (group queries that share one).",
    ],
    rules: [
      "One passage per query, 40–120 words, answering it in the first sentence. No filler, no marketing.",
      "Queries marked “predicted” were not observed: they are a model's guess at what Google AI Mode searches. Treat them as likely, not certain.",
      "Never invent facts, prices or statistics about the site. Where a fact is needed, write [check: …].",
    ],
    data: {
      summary: `${num(count)} fan-out quer${count === 1 ? "y" : "ies"}, the ones that most keywords led to first. For each: which engines searched it, which of the site's keywords led there, whether the site's brand was cited or named in those answers, and the site's best matching page from its Knowledge Base (when coverage was checked).`,
      count,
      noun: ["query", "queries"],
      blocks: [table],
      empty: "No fan-out queries match. Nothing to write.",
      ...(input.partial ? { partial: input.partial } : {}),
    },
    output: [
      "One section per query, in the order and numbering of section 4, headed `### <n>. <query>`:",
      "- **Goes on:** the site's URL and heading, or **New page:** a working title\n- **Passage:** the 40–120 word answer\n- **Also add:** a table, list, number or FAQ entry when the query asks for one",
      "Finish with **New pages to create**: each title and the item numbers it covers.",
    ],
    steps: [
      "Start with the queries that the most keywords led to, and those where your brand was not in the answer.",
      "For each, open your best page (or decide on a new one) and add a heading that matches the query.",
      "Under it, answer the query in the first sentence, then support it with specifics: steps, numbers, a short table.",
      "Link the new section from related pages with descriptive anchor text.",
      "Re-check the keywords in RanknestAI AI Visibility in a few weeks and compare.",
    ],
  });
  return promptDoc({ what: "Query fan-out passages", site, sourceId: "query-fan-out:queries", markdown, count });
}

export interface FanoutOpportunityInput {
  title: string;
  type: "article" | "section";
  url: string | null;
  queries: string[];
  why: string;
  priority: string;
}

export function buildFanoutOpportunitiesPrompt(input: { site: string; property?: string | null; at: string; model: string; opportunities: FanoutOpportunityInput[] }): LlmPromptDoc {
  const site = siteHost(input.site) || mdText(input.site, 80);
  const count = input.opportunities.length;
  const blocks = input.opportunities.map((o, i) =>
    [
      `### ${i + 1}. ${mdQuote(o.title, 160)}`,
      "",
      `- **What:** ${o.type === "section" && o.url ? `a new section on ${mdUrl(o.url)}` : "a new article"}`,
      `- **Priority:** ${mdText(o.priority, 10)}`,
      `- **Why:** ${mdText(o.why, 400) || "—"}`,
      `- **Fan-out queries it answers:**`,
      ...o.queries.slice(0, 40).map((q) => `  - ${mdQuote(q, 200)}`),
    ].join("\n"),
  );
  const markdown = composePrompt({
    title: `Write ${num(count)} piece${count === 1 ? "" : "s"} of content AI search is looking for on ${mdText(site, 80)}`,
    context: [
      { label: "Site", value: site },
      ...(input.property ? [{ label: "Search Console property", value: input.property }] : []),
      { label: "Analysed", value: utcStamp(input.at), raw: true },
      { label: "Grouped by", value: `the user's AI model (${input.model})` },
      {
        label: "Produced by",
        value: "RanknestAI Query Fan-Out — the sub-queries AI engines searched for the site's keywords, checked against the site's own pages (its Knowledge Base), the weak and missing ones grouped into opportunities",
      },
    ],
    role: "a content writer for a website that wants to be cited in AI answers",
    task: [
      "Each item in section 4 is a piece of content the site does not have yet: a new article, or a new section on an existing page. Write it so it answers every listed fan-out query directly.",
    ],
    rules: [
      "Use each fan-out query (or a natural version of it) as a heading, and answer it in the first sentence below.",
      "For a new section, write only the section, in the voice of the page it goes on.",
      "Never invent facts, prices or statistics about the site. Where a fact is needed, write [check: …].",
    ],
    data: {
      summary: `${num(count)} opportunit${count === 1 ? "y" : "ies"}, highest priority first, each with the fan-out queries it should answer.`,
      count,
      noun: ["opportunity", "opportunities"],
      blocks,
      empty: "No opportunities: the site's pages already cover the fan-out queries.",
    },
    output: ["One section per item, in the order of section 4, headed `### <n>. <title>`, holding the finished article or section in Markdown."],
    steps: [
      "Start with the high-priority items.",
      "Draft each piece with one heading per fan-out query and a direct first-sentence answer under it.",
      "Publish it (or add the section to the page named), link it from related pages, and make sure it is indexed.",
      "Re-run Query Fan-Out → Opportunities → Search your Knowledge Base: the queries should move to Covered.",
    ],
  });
  return promptDoc({ what: "Query fan-out opportunities", site, sourceId: "query-fan-out:opportunities", markdown, count });
}
