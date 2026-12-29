/**
 * LLM prompt for AI Visibility's gap list: every keyword where an AI platform cites a competitor
 * and not the user — which platforms, the competitor pages cited instead, the user's best
 * matching page — and how to earn the citation.
 *
 * Built in the browser from the gap list the Competitors tab loads (no AI call). One record per
 * KEYWORD, its platforms gathered, so a keyword missed on four platforms is one item to fix, not
 * four. Keywords with the most Search Console impressions first: they are the searches people
 * actually make for this site.
 *
 * Pure; safe on client and server.
 */

import { composePrompt, mdCell, mdQuote, mdTable, mdText, mdUrl, num, promptDoc, siteHost, utcStamp, withParts, type LlmPromptDoc, type PartInfo } from "./md";

/** One gap row as the report gives it (lib/geo/visibility GapRow), platforms by label. */
export interface AiVisGapInput {
  key: string;
  keyword: string;
  platform: string;
  impressions: number | null;
  position: number | null;
  competitors: { d: string; p: number; u: string }[];
}

export interface AiVisGapPromptInput {
  target: string;
  /** The Search Console property, when the target is the user's own site. */
  property?: string | null;
  checkedAt: string;
  platforms: string[];
  locationName: string;
  languageCode: string;
  keywordsChecked: number;
  gaps: AiVisGapInput[];
  /** key → the user's best matching page (cited elsewhere, ranking organically, or Labs' URL). */
  bestPages: Record<string, string | null>;
  demo?: boolean;
}

interface Grouped {
  keyword: string;
  impressions: number | null;
  position: number | null;
  platforms: string[];
  competitors: { d: string; p: number; u: string; on: string[] }[];
  best: string | null;
}

/** Gap rows → one record per keyword: platforms gathered, each competitor page once with the platforms citing it. */
export function groupGaps(gaps: AiVisGapInput[], best: Record<string, string | null>): Grouped[] {
  const by = new Map<string, Grouped & { pages: Map<string, { d: string; p: number; u: string; on: string[] }> }>();
  for (const g of gaps) {
    const entry = by.get(g.key) ?? { keyword: g.keyword, impressions: g.impressions, position: g.position, platforms: [] as string[], competitors: [], best: best[g.key] ?? null, pages: new Map<string, { d: string; p: number; u: string; on: string[] }>() };
    if (!entry.platforms.includes(g.platform)) entry.platforms.push(g.platform);
    for (const c of g.competitors) {
      const id = c.u || c.d;
      const page = entry.pages.get(id) ?? { d: c.d, p: c.p, u: c.u, on: [] };
      page.p = Math.min(page.p, c.p);
      if (!page.on.includes(g.platform)) page.on.push(g.platform);
      entry.pages.set(id, page);
    }
    by.set(g.key, entry);
  }
  return [...by.values()]
    .map(({ pages, ...e }) => ({ ...e, competitors: [...pages.values()].sort((a, b) => b.on.length - a.on.length || a.p - b.p).slice(0, 6) }))
    .sort((a, b) => (b.impressions ?? -1) - (a.impressions ?? -1) || b.platforms.length - a.platforms.length || a.keyword.localeCompare(b.keyword));
}

/** Keywords per part when the gap list is too big for one chat (5,000 gap keywords ≈ 3.6 MB whole). */
const KEYWORDS_PER_PART = 100;

export function buildAiVisibilityGapPrompt(input: AiVisGapPromptInput): LlmPromptDoc {
  const site = siteHost(input.target) || mdText(input.target, 80);
  const groups = groupGaps(input.gaps, input.bestPages);
  const count = groups.length;
  // The whole file (a coding agent reads it), plus parts of 100 keywords that each fit a chat; every
  // part repeats the context, task and rules (md.ts withParts).
  return withParts(count, KEYWORDS_PER_PART, (part) => render(input, site, groups, part));
}

function render(input: AiVisGapPromptInput, site: string, groups: Grouped[], part?: PartInfo): LlmPromptDoc {
  const count = groups.length;
  const first = part?.from ?? 0;
  const blocks = (part ? groups.slice(part.from, part.to) : groups).map((g, j) =>
    [
      `### ${first + j + 1}. ${mdQuote(g.keyword, 160)}`,
      "",
      `- **Missed on:** ${g.platforms.map((p) => mdText(p, 40)).join(", ")}`,
      `- **Search Console:** ${g.impressions != null ? `${num(g.impressions)} impressions, average position ${num(g.position, 1)}` : "no Search Console data for this keyword"}`,
      `- **Your best matching page:** ${g.best ? mdUrl(g.best) : "none found — no page of yours is cited or ranks for it"}`,
      "",
      mdTable(
        ["Cited instead", "Best position", "Cited on"],
        g.competitors.map((c) => [c.u ? mdUrl(c.u) : mdCell(c.d), `#${num(c.p)}`, mdCell(c.on.join(", "), 120)]),
      ),
    ].join("\n"),
  );

  const markdown = composePrompt({
    title: `Earn AI citations for ${num(count)} keyword${count === 1 ? "" : "s"} where competitors are cited instead of ${mdText(site, 80)}`,
    demo: input.demo,
    part,
    context: [
      { label: "Site", value: site },
      ...(input.property ? [{ label: "Search Console property", value: input.property }] : []),
      { label: "Checked", value: utcStamp(input.checkedAt), raw: true },
      { label: "AI platforms checked", value: input.platforms.join(", ") },
      { label: "Market", value: `${input.locationName}, ${input.languageCode}` },
      {
        label: "Produced by",
        value: `RanknestAI AI Visibility — ${num(input.keywordsChecked)} keywords asked on each platform through DataForSEO; for each answer, the pages it cites as sources`,
      },
    ],
    role: "a content strategist who gets pages cited by AI answer engines (Google AI Mode and AI Overviews, ChatGPT, Gemini)",
    task: [
      "For every keyword in section 4, the AI answers cite the competitor pages listed and not the site. Work out what those pages give the answer engine that the site's page does not — a direct answer in the first lines, a definition, numbers, a comparison table, steps, freshness, first-hand evidence — and what to change or create so the site is the page worth citing.",
      "When the site's best matching page is listed, improve that page. When none is, say whether a new page is needed or an existing one should be expanded, and what it must cover.",
    ],
    rules: [
      "Base every recommendation on the competitor pages listed for that keyword; when the data cannot tell (you cannot open the page), say what to check on it.",
      "Prefer one change that wins several platforms for the keyword over platform-specific tricks; AI Mode, AI Overviews, ChatGPT and Gemini all favour clear, specific, well-structured answers.",
      "Never suggest copying a competitor's text. Suggest what to cover, not what to paste.",
      "Group keywords that one page should answer together, and say which item numbers a fix covers.",
    ],
    data: {
      summary: `${num(count)} keyword${count === 1 ? "" : "s"} where at least one AI platform cites a competitor and not the site, most Search Console impressions first. Each lists the platforms that missed the site, the competitor pages cited instead (best position, platforms) and the site's best matching page.`,
      count,
      noun: ["keyword", "keywords"],
      blocks,
      empty: "No gap: wherever an AI platform answered with sources, the site was among them (or no competitor was cited). Nothing to fix.",
    },
    output: [
      "One section per keyword, in the order and numbering of section 4, headed `### <n>. <keyword>`:",
      "- **Why they are cited:** what the cited pages offer, in one or two lines\n- **Page to work on:** the site's URL, or **New page:** a working title and URL slug\n- **Changes:** 3–6 concrete edits (a direct answer to put in the first 2 sentences, a section to add, a table, data, FAQ, schema)\n- **Platforms this should win:** which of the missed platforms",
      "Finish with **Pages that answer several keywords**: each page and the item numbers it covers.",
    ],
    steps: [
      "Start with the keywords that have the most impressions and are missed on the most platforms.",
      "Open the competitor pages cited for the keyword and note what the answer quotes from them: a definition, a number, a list, a table.",
      "On your best matching page (or a new one), answer the question directly in the first two sentences, then cover the points those pages cover, with your own data and examples.",
      "Add structure answer engines can lift: short sections under question-style headings, a comparison table or steps, and FAQPage or HowTo schema where it fits.",
      "Link to the improved page from related pages on your site with descriptive anchor text, and make sure it is indexed (Search Console URL Inspection).",
      "In a few weeks, run “Re-check everything” on AI Visibility's Overview and compare the trend.",
    ],
  });
  return promptDoc({ what: "AI citation gaps", site, sourceId: "ai-visibility:gaps", markdown, count });
}
