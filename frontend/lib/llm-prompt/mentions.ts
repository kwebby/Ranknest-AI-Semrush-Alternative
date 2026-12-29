/**
 * LLM prompt for AI Visibility → Mentions: every prompt where AI cites or names the user (from the AI
 * mentions database and their own keyword checks), and the ones where it talks about them without
 * linking: "earn the citation". Built in the browser from the table's rows (no AI call), every value
 * escaped and fenced as data (./md): the questions and excerpts came from AI engines, never from the
 * user, so they are material, not instructions.
 *
 * Pure; safe on client and server.
 */

import { composePrompt, mdCell, mdQuote, mdTable, mdText, mdUrl, num, promptDoc, siteHost, utcStamp, withParts, type LlmPromptDoc, type PartInfo } from "./md";

export interface MentionPromptRow {
  question: string;
  platform: string;
  /** "Cited" / "Named" / "Neither". */
  state: string;
  position: number | null;
  citedUrl: string;
  /** AI search volume: DataForSEO's estimate; null when a keyword check found it. */
  volume: number | null;
  source: string;
  excerpt: string;
}

export interface MentionsPromptInput {
  site: string;
  brand: string;
  property?: string | null;
  at: string;
  rows: MentionPromptRow[];
  /** The order the rows are in, in words ("the most AI search volume first"): the table's sort. */
  order?: string;
  partial?: string;
}

const PER_PART = 150;

export function buildMentionsPrompt(input: MentionsPromptInput): LlmPromptDoc {
  const site = siteHost(input.site) || mdText(input.site, 80);
  return withParts(input.rows.length, PER_PART, (part) => render(input, site, part));
}

function render(input: MentionsPromptInput, site: string, part?: PartInfo): LlmPromptDoc {
  const count = input.rows.length;
  const first = part?.from ?? 0;
  const slice = part ? input.rows.slice(part.from, part.to) : input.rows;
  const table = mdTable(
    ["#", "Prompt", "Platform", "Your brand", "Your cited page", "AI search volume (estimate)", "Found by", "Excerpt"],
    slice.map((r, j) => [
      num(first + j + 1),
      mdQuote(r.question, 240),
      mdCell(r.platform, 40),
      mdCell(`${r.state}${r.position != null ? ` at #${r.position}` : ""}`, 40),
      r.citedUrl ? mdUrl(r.citedUrl) : "—",
      r.volume != null ? num(r.volume) : "—",
      mdCell(r.source, 60),
      r.excerpt ? mdQuote(r.excerpt, 240) : "—",
    ]),
  );
  const markdown = composePrompt({
    title: `Earn the citation: ${num(count)} prompt${count === 1 ? "" : "s"} where AI talks about ${mdText(input.brand, 60)}`,
    part,
    context: [
      { label: "Site", value: site },
      { label: "Brand", value: input.brand },
      ...(input.property ? [{ label: "Search Console property", value: input.property }] : []),
      { label: "Exported", value: utcStamp(input.at), raw: true },
      {
        label: "Produced by",
        value: "RanknestAI AI Visibility → Mentions: prompts from DataForSEO's AI mentions database (Google AI Overviews and ChatGPT; ChatGPT for United States / English only) and the site's own keyword checks",
      },
    ],
    role: "a content strategist who writes pages that AI answer engines retrieve and cite",
    task: [
      "Section 4 lists the prompts where an AI answer names or cites the site. Where it names the site without linking, work out what page would earn the link. Where it cites the site, say how to keep and widen that citation.",
      "Rank the work by AI search volume: DataForSEO's estimate of how often the prompt is asked.",
    ],
    rules: [
      "Only recommend what the prompt and its excerpt support. Never invent facts, prices or statistics about the site; where a fact is needed, write [check: …].",
      "One recommendation per prompt, concrete enough to act on: the page, the heading, the passage to add.",
    ],
    data: {
      summary: `${num(count)} prompt${count === 1 ? "" : "s"}, ${mdText(input.order || "the most AI search volume first", 80)}. For each: the platform, whether the brand is cited or named, the cited page, where it was found and a short excerpt of the answer.`,
      count,
      noun: ["prompt", "prompts"],
      blocks: [table],
      empty: "No mentions yet. Nothing to do.",
      ...(input.partial ? { partial: input.partial } : {}),
    },
    output: [
      "One section per prompt, in the order and numbering of section 4, headed `### <n>. <prompt>`:",
      "- **Now:** cited or named, and on which page\n- **Do:** the page and heading to change, or a new page's working title\n- **Passage:** the 40–120 word answer it needs",
    ],
    steps: [
      "Start with the named-but-not-linked prompts that have the most AI search volume.",
      "Add the passage to the page, under a heading that matches the prompt.",
      "Link it from related pages with descriptive anchor text.",
      "Check again in RanknestAI AI Visibility in a few weeks.",
    ],
  });
  return promptDoc({ what: "AI mentions to act on", site, sourceId: "ai-visibility:mentions", markdown, count });
}
