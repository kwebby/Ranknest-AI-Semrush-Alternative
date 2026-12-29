/**
 * LLM prompts for the Search Console reports: "get these pages indexed" (Reports → Indexation)
 * and "resolve keyword cannibalization" (Reports → Cannibalization).
 *
 * Both are built in the browser from the report already on screen, with no AI call. The
 * indexation prompt groups pages by Google's own verdict, because the fix depends on it: "crawled –
 * not indexed" is a quality/duplication call, "discovered – not indexed" a discovery problem,
 * "excluded" a directive somebody set, "error" a page that fails to load.
 *
 * Pure; safe on client and server.
 */

import type { CannibalGroup, IndexStatus, IndexationPage, IndexationReport } from "@/lib/gsc/types";
import { composePrompt, mdCell, mdQuote, mdTable, mdText, mdUrl, num, promptDoc, siteHost, utcStamp, withParts, type LlmPromptDoc } from "./md";

/** Rows per part when a long list is split so each part fits a chat. */
const ROWS_PER_PART = 500;
const KEYWORDS_PER_PART = 100;

/* ───────────────────────────── indexation ───────────────────────────── */

/** The not-indexed groups, in the order the prompt lists them, with what each verdict means. */
const GROUPS: { status: IndexStatus; label: string; meaning: string }[] = [
  {
    status: "crawled-not-indexed",
    label: "Crawled – currently not indexed",
    meaning: "Google fetched the page and chose not to index it: usually thin, duplicate or low-value content, or a page with too few internal links to look important.",
  },
  {
    status: "discovered-not-indexed",
    label: "Discovered – currently not indexed",
    meaning: "Google knows the URL but hasn't crawled it yet: weak internal linking, a large site with crawl budget limits, or a slow/overloaded server.",
  },
  {
    status: "excluded",
    label: "Excluded",
    meaning: "Something told Google to leave it out (noindex, a canonical pointing elsewhere, robots.txt) or Google picked a different URL as canonical.",
  },
  {
    status: "error",
    label: "Error",
    meaning: "The page failed when Google fetched it (4xx/5xx, redirect error, blocked resource).",
  },
];

const yn = (v: boolean | undefined) => (v ? "yes" : "no");

function ourFetch(p: IndexationPage): string {
  const c = p.crawl;
  if (!c) return "not fetched";
  const bits = [`HTTP ${num(c.statusCode)}`, c.hasNoindex ? "noindex" : "", `${num(c.wordCount)} words`].filter(Boolean).join(", ");
  // The canonical is a URL: an autolink, not escaped text (my\_page reads wrong and isn't clickable).
  return c.canonical && c.canonical !== p.url ? `${bits}, canonical → ${mdUrl(c.canonical)}` : bits;
}

function canonicalNote(p: IndexationPage): string {
  if (p.googleCanonical && p.userCanonical && p.googleCanonical !== p.userCanonical) {
    return `Google chose ${mdUrl(p.googleCanonical)}, you declared ${mdUrl(p.userCanonical)}`;
  }
  if (p.googleCanonical && p.googleCanonical !== p.url) return `Google chose ${mdUrl(p.googleCanonical)}`;
  return "—";
}

const byTraffic = (a: IndexationPage, b: IndexationPage) => b.impressions - a.impressions || b.clicks - a.clicks || a.url.localeCompare(b.url);

/**
 * Every page Google has inspected as not indexed, grouped by verdict, pages with search
 * impressions first inside each group. `demo` marks the sample report shown before Google is
 * connected. Pages not inspected yet are counted, not listed: nothing is known about them.
 */
export function buildIndexationPrompt(report: IndexationReport, opts: { demo?: boolean } = {}): LlmPromptDoc {
  const site = siteHost(report.siteUrl) || mdText(report.displayName, 80);
  const groups = GROUPS.map((g) => ({ ...g, pages: report.pages.filter((p) => p.status === g.status).sort(byTraffic) })).filter((g) => g.pages.length);
  const count = groups.reduce((n, g) => n + g.pages.length, 0);
  const unknown = report.pages.filter((p) => p.status === "unknown").length;
  const withAi = report.pages.some((p) => p.status !== "indexed" && p.ai);

  // One flat, numbered list (numbering runs across groups); a part takes a slice and regroups it.
  const flat = groups.flatMap((g) => g.pages.map((p) => ({ g, p })));
  return withParts(flat.length, ROWS_PER_PART, (part) => {
    const slice = part ? flat.slice(part.from, part.to) : flat;
    let n = part?.from ?? 0;
    const sliceGroups = groups.map((g) => ({ ...g, pages: slice.filter((x) => x.g.status === g.status).map((x) => x.p) })).filter((g) => g.pages.length);
    const blocks = sliceGroups.map((g) =>
      [
        `### ${g.label} (${num(groups.find((x) => x.status === g.status)?.pages.length ?? g.pages.length)})`,
        "",
        `What this verdict usually means: ${g.meaning}`,
        "",
        mdTable(
          ["#", "URL", "Google says", "In sitemap", "Impressions (28 days)", "Last crawled", "Canonical", "Our fetch", "Title", ...(withAi ? ["Earlier AI note"] : [])],
          g.pages.map((p) => {
            n++;
            return [
              String(n),
              mdUrl(p.url),
              mdQuote(p.coverageState, 120),
              yn(p.inSitemap),
              num(p.impressions),
              p.lastCrawlTime ? utcStamp(p.lastCrawlTime) : "never",
              canonicalNote(p),
              ourFetch(p),
              mdQuote(p.crawl?.title, 140),
              ...(withAi ? [p.ai ? mdQuote(p.ai.whyNotIndexed, 300) : "—"] : []),
            ];
          }),
        ),
      ].join("\n"),
    );

    const markdown = composePrompt({
      title: `Get ${num(count)} page${count === 1 ? "" : "s"} indexed on ${mdText(site, 80)}`,
      demo: opts.demo,
      part,
      context: [
        { label: "Site", value: site },
        { label: "Search Console property", value: report.siteUrl },
        { label: "Data collected", value: utcStamp(report.generatedAt), raw: true },
        { label: "Produced by", value: "RanknestAI Indexation report — Google's URL Inspection verdict per page, plus RanknestAI's own fetch of each page as a second opinion" },
        {
          label: "Totals",
          value: `${num(report.totals.universe)} known URLs (${num(report.totals.submitted)} in sitemaps): ${num(report.totals.indexed)} indexed, ${num(count)} not indexed, ${num(unknown)} not inspected yet (left out — nothing is known about them yet)`,
        },
      ],
      role: "a technical SEO who diagnoses why Google won't index pages",
      task: [
        "For every page in section 4, work out the most likely reason it isn't indexed — from Google's verdict, the canonical Google chose, our own fetch (status, noindex, word count) and whether it is in the sitemap — and the fix that would get it indexed. If the right answer is that the page should NOT be indexed (a duplicate, a thin tag page), say that and what to do with it instead.",
        "Pages with search impressions come first in each group: Google already shows them, so they are the quickest wins.",
      ],
      rules: [
        "Base every diagnosis on the data in its row; when the data can't tell (e.g. content quality), say what to check and how.",
        "Don't recommend “request indexing” alone — it only helps after the cause is fixed.",
        "Prefer fixes that help many pages at once (a template, internal linking from a hub, a sitemap fix) and say when one applies.",
      ],
      data: {
        summary: `${num(count)} not-indexed page${count === 1 ? "" : "s"}, grouped by Google's verdict; inside each group, pages with the most impressions first. Numbering runs across groups.`,
        count,
        noun: ["not-indexed page", "not-indexed pages"],
        blocks,
        empty: unknown
          ? `No inspected page is unindexed. ${num(unknown)} page${unknown === 1 ? " hasn't" : "s haven't"} been inspected yet — press "Inspect pages" in the Indexation report, then export again.`
          : "Every inspected page is indexed. Nothing to fix.",
      },
      output: [
        "One table, same order and numbering as section 4:",
        "| # | URL | Likely cause | Fix | Priority (high / medium / low) | Then request indexing? (yes / no) |\n| --- | --- | --- | --- | --- | --- |",
        "Then a short **Site-wide fixes** list for anything that fixes many rows at once, naming the row numbers it covers.",
      ],
      steps: [
        "Start with “Error” and “Excluded” pages that should rank: fix the status code, remove a stray noindex, or point the canonical at the page itself.",
        "For “Crawled – not indexed”: make the page clearly useful and different from its neighbours — expand it, merge it into a stronger page (301), or noindex it if it shouldn't rank.",
        "For “Discovered – not indexed”: add links to the page from strong, related pages (RanknestAI Internal Links finds the sentences), make sure it is in the XML sitemap, and check the server responds quickly.",
        "Where Google chose a different canonical, decide which URL should rank and make every signal agree (canonical tag, internal links, sitemap, redirects).",
        "After fixing a page, open URL Inspection in Search Console and click Request indexing.",
        "Back in RanknestAI, run Inspect pages again in a few days to see the verdicts change.",
      ],
    });
    return promptDoc({ what: "Pages not indexed", site, sourceId: "reports:indexation", markdown, count });
  });
}

/* ───────────────────────────── cannibalization ───────────────────────────── */

/**
 * Every keyword where several of the site's pages compete in Google, most combined clicks first;
 * inside each, the pages by clicks (the likely keeper first). `groups` are the ones on screen —
 * when the user hid branded keywords, `brandedHidden` says how many were left out.
 */
export function buildCannibalizationPrompt(input: {
  groups: CannibalGroup[];
  siteUrl: string;
  displayName?: string;
  generatedAt: string;
  brandedHidden?: number;
  demo?: boolean;
}): LlmPromptDoc {
  const site = siteHost(input.siteUrl) || mdText(input.displayName ?? "", 80);
  const groups = [...input.groups].sort((a, b) => b.totalClicks - a.totalClicks || a.keyword.localeCompare(b.keyword));
  const pagesTotal = groups.reduce((n, g) => n + g.pages.length, 0);

  return withParts(groups.length, KEYWORDS_PER_PART, (part) => {
    const first = part?.from ?? 0;
    const blocks = (part ? groups.slice(part.from, part.to) : groups).map((g, j) => {
      const i = first + j;
      const pages = [...g.pages].sort((a, b) => b.clicks - a.clicks || a.position - b.position || a.url.localeCompare(b.url));
      const impressions = pages.reduce((n, p) => n + p.impressions, 0);
      return [
        `### Keyword ${i + 1} of ${groups.length}`,
        "",
        `- **Keyword:** ${mdQuote(g.keyword, 160)}`,
        `- **Competing:** ${num(pages.length)} pages · ${num(g.totalClicks)} clicks · ${num(impressions)} impressions in total (28 days)`,
        "",
        mdTable(
          ["Page", "Avg position", "Clicks", "Impressions", "Click share"],
          pages.map((p) => [mdUrl(p.url), num(p.position, 1), num(p.clicks), num(p.impressions), g.totalClicks ? `${Math.round((p.clicks / g.totalClicks) * 100)}%` : "—"]),
        ),
      ].join("\n");
    });

    const markdown = composePrompt({
      title: `Resolve keyword cannibalization for ${num(groups.length)} keyword${groups.length === 1 ? "" : "s"} on ${mdText(site, 80)}`,
      demo: input.demo,
      part,
      context: [
        { label: "Site", value: site },
        { label: "Search Console property", value: input.siteUrl },
        { label: "Data collected", value: utcStamp(input.generatedAt), raw: true },
        {
          label: "Produced by",
          value: "RanknestAI Keyword Cannibalization report — Search Console queries (last 28 days) where two or more of the site's pages each got at least 50 impressions",
        },
        ...(input.brandedHidden ? [{ label: "Left out", value: `${num(input.brandedHidden)} branded keywords (hidden on the report when this was exported)` }] : []),
      ],
      role: "an SEO strategist who resolves keyword cannibalization",
      task: [
        "For every keyword in section 4, decide which ONE page should rank for it (the keeper) and what to do with each other page: merge it into the keeper and 301-redirect, re-focus it on a different intent or keyword (say which), canonicalise it to the keeper, or leave it (when the pages genuinely serve different intents and both deserve to rank).",
        "Then say which internal links to change so the keeper gets the anchors for that keyword.",
      ],
      rules: [
        "Default keeper: the page with the most clicks and best position, unless its URL or the click split clearly says otherwise — explain any exception.",
        "Never merge pages that answer different intents (e.g. a product page and a how-to guide); differentiate them instead.",
        "One page can be the keeper for several keywords; flag it when the same pair of pages competes on many keywords — that usually means the two pages should become one.",
      ],
      data: {
        summary: `${num(groups.length)} keyword${groups.length === 1 ? "" : "s"} with ${num(pagesTotal)} competing page entries, most combined clicks first; inside each, pages by clicks.`,
        count: groups.length,
        noun: ["keyword", "keywords"],
        blocks,
        empty: "No keyword has more than one page competing for it. Nothing to fix.",
      },
      output: [
        "One section per keyword, in the order of section 4, headed `### <keyword>`:",
        "- **Keeper:** <URL> — why\n- one line per other page: **<URL>** → merge + 301 / re-focus on “…” / canonical / leave — why\n- **Internal links:** which anchors to point at the keeper",
        "Finish with **Page pairs that should become one**, if any pair competes on several keywords.",
      ],
      steps: [
        "Pick the keeper for each keyword: usually the page with the most clicks and the best position.",
        "If another page covers the same intent, move its unique content into the keeper and 301-redirect it.",
        "If it serves a different intent, rewrite its title, H1 and intro around that intent so it stops competing.",
        "Point internal links that use the keyword as anchor text at the keeper, and drop the keyword from the other page's title.",
        "Give Google a few weeks, then press Run report now on the Cannibalization report and check the keyword has one page left.",
      ],
    });
    return promptDoc({ what: "Keyword cannibalization", site, sourceId: "reports:cannibalization", markdown, count: groups.length });
  });
}

/* ───────────────────────────── strikers / get more clicks / rank higher ───────────────────────────── */

export type SearchOpportunityType = "strikers" | "get-more-clicks" | "rank-higher";

/** A keyword row from any of the three reports (rank-higher rows carry no projection). */
export interface SearchOpportunityRow {
  keyword: string;
  page: string;
  position: number;
  impressions: number;
  clicks?: number;
  currentClicks?: number;
  potentialClicks?: number;
  uplift?: number;
}

const PAGES_PER_PART = 100;

/** What each report asks for. Different readers, different answers: this is not one template. */
const OPPORTUNITY: Record<
  SearchOpportunityType,
  {
    what: string;
    heading: (keywords: number, pages: number) => string;
    criteria: string;
    role: string;
    task: string[];
    rules: string[];
    output: string[];
    steps: string[];
  }
> = {
  strikers: {
    what: "Strikers — push to #1",
    heading: (k, p) => `Push ${num(k)} keyword${k === 1 ? "" : "s"} from #2–5 to #1 on ${num(p)} page${p === 1 ? "" : "s"}`,
    criteria: "keywords where a page already ranks #2–5 (position #1 earns roughly twice the clicks of #2)",
    role: "an on-page SEO editor who improves pages that already rank well, carefully",
    task: [
      "Each page in section 4 already ranks #2–5 for the keywords under it. For each page, list the specific changes most likely to move those keywords to #1: the title and H1 aligned with the main keyword, the query answered directly in the first paragraph, sub-topics the page is missing for these searches, an FAQ or table where it helps, and 2–3 new internal links to the page from strong related pages with varied, descriptive anchors.",
      "These pages already work. Change as little as needed — say what to keep.",
    ],
    rules: [
      "Never rewrite a page wholesale or change its URL; small, targeted edits only.",
      "One page usually serves several keywords: plan one edit per page, not one per keyword.",
      "Mark any claim about what competitors rank with [check] — you can't see the live results from here unless you can browse.",
    ],
    output: [
      "One section per page, in the order of section 4, headed `### <page URL>`:",
      "| Change | Where on the page | Keywords it helps |\n| --- | --- | --- |",
      "Then **Internal links to add**: link-from URL (or the kind of page) → anchor text.",
    ],
    steps: [
      "Start with the page with the biggest projected gain (top of section 4).",
      "Make the title and H1 lead with the main keyword; answer the search in the first two sentences.",
      "Add what the page is missing for these searches — a section, an FAQ, a comparison table — without cutting what already ranks.",
      "Link to the page from 2–3 strong, related pages with descriptive anchors.",
      "Publish, request indexing in Search Console, and check this report again in 2–4 weeks.",
    ],
  },
  "get-more-clicks": {
    what: "Get more clicks — titles and descriptions",
    heading: (k, p) => `Win more clicks for ${num(k)} keyword${k === 1 ? "" : "s"} on ${num(p)} page${p === 1 ? "" : "s"}`,
    criteria: "keywords where a page ranks #6–10; better titles and descriptions lift clicks, and small content gains move them into the top 5",
    role: "an SEO copywriter who writes search snippets that earn clicks",
    task: [
      "Each page in section 4 ranks #6–10 for the keywords under it. Rewrite each page's title tag and meta description so the snippet matches what those searches want and stands out on the results page — then add one or two small content changes that would help it climb into the top 5.",
    ],
    rules: [
      "Title ≤ 60 characters, main keyword first, a concrete benefit or detail (a number, the year only if the page is truly current, the format).",
      "Meta description 140–160 characters, plain sentences, one clear reason to click; true to the page.",
      "One title and one description per page, covering its keywords together — never one per keyword.",
    ],
    output: [
      "One table, in the order of section 4:",
      "| Page | New title | Characters | New meta description | Characters | Content tweak |\n| --- | --- | --- | --- | --- | --- |",
    ],
    steps: [
      "Open each page's SEO title and meta description fields in your CMS (Yoast / Rank Math, Shopify “Search engine listing”).",
      "Paste the new title and description; keep within the character limits.",
      "Make the small content tweak (answer the query higher up, add the missing detail).",
      "Publish and request indexing in Search Console; check this report in 2–4 weeks for the click change.",
    ],
  },
  "rank-higher": {
    what: "Rank higher — content upgrades",
    heading: (k, p) => `Move ${num(k)} keyword${k === 1 ? "" : "s"} from page 2+ to page 1 on ${num(p)} page${p === 1 ? "" : "s"}`,
    criteria: "keywords with a lot of impressions where the page ranks #11 or lower — on page 2+, where almost nobody clicks",
    role: "a content strategist who plans content upgrades",
    task: [
      "Each page in section 4 shows up for the keywords under it but ranks on page 2 or lower. For each page decide: upgrade it (give an outline of the sections to add or rewrite, and how to answer these searches better than now), or — when a keyword's intent doesn't match the page — create a dedicated new page for that keyword and link to it from this one.",
    ],
    rules: [
      "Judge intent from the keyword wording and the URL; open the page if you can before planning.",
      "Prefer improving the existing page over creating a new one; a new page only for a clearly different intent.",
      "No padding to hit a word count: every section you add must answer something these searches ask.",
    ],
    output: [
      "One section per page, in the order of section 4, headed `### <page URL>`:",
      "- **Decision:** upgrade / new page for “keyword”\n- **Outline:** the H2/H3 sections to add or rewrite, with one line each\n- **Internal links:** pages that should link here, with anchors",
    ],
    steps: [
      "Start with the page with the most impressions.",
      "Compare it with the pages ranking on page 1 for its main keyword: what do they cover that it doesn't?",
      "Add those sections (or create the dedicated page), with a clear answer near the top.",
      "Link to it from strong related pages with descriptive anchors.",
      "Publish, request indexing, and check this report again in 4–8 weeks.",
    ],
  },
};

/**
 * The Strikers, Get More Clicks and Rank Higher reports as improvement prompts. Rows are grouped by
 * page — one edit to a page lifts all its keywords — pages with the biggest projected gain first
 * (most impressions for Rank Higher, which has no projection), keywords the same way inside.
 */
export function buildSearchOpportunityPrompt(input: {
  type: SearchOpportunityType;
  items: SearchOpportunityRow[];
  siteUrl: string;
  displayName?: string;
  generatedAt: string;
  brandedHidden?: number;
  demo?: boolean;
}): LlmPromptDoc {
  const spec = OPPORTUNITY[input.type];
  const site = siteHost(input.siteUrl) || mdText(input.displayName ?? "", 80);
  const projected = input.type !== "rank-higher";
  const gain = (r: SearchOpportunityRow) => (projected ? (r.uplift ?? 0) : r.impressions);
  const byPage = new Map<string, SearchOpportunityRow[]>();
  for (const r of input.items) byPage.set(r.page, [...(byPage.get(r.page) ?? []), r]);
  const pages = [...byPage.entries()]
    .map(([page, rows]) => ({
      page,
      rows: rows.sort((a, b) => gain(b) - gain(a) || a.position - b.position || a.keyword.localeCompare(b.keyword)),
      total: rows.reduce((n, r) => n + gain(r), 0),
    }))
    .sort((a, b) => b.total - a.total || a.page.localeCompare(b.page));
  const keywords = input.items.length;

  return withParts(pages.length, PAGES_PER_PART, (part) => {
    const first = part?.from ?? 0;
    const blocks = (part ? pages.slice(part.from, part.to) : pages).map((g, j) =>
      [
        `### Page ${num(first + j + 1)} of ${num(pages.length)}`,
        "",
        `- **Page:** ${mdUrl(g.page)}`,
        `- **Keywords:** ${num(g.rows.length)}${projected ? ` · about +${num(g.total)} clicks a month if they reach the target position` : ` · ${num(g.total)} impressions in 28 days`}`,
        "",
        mdTable(
          projected ? ["Keyword", "Avg position", "Impressions", "Clicks now", "Clicks at target", "Gain"] : ["Keyword", "Avg position", "Impressions", "Clicks"],
          g.rows.map((r) =>
            projected
              ? [mdQuote(r.keyword, 160), num(r.position, 1), num(r.impressions), num(r.currentClicks ?? r.clicks), num(r.potentialClicks), `+${num(r.uplift)}`]
              : [mdQuote(r.keyword, 160), num(r.position, 1), num(r.impressions), num(r.clicks ?? r.currentClicks)],
          ),
        ),
      ].join("\n"),
    );

    const markdown = composePrompt({
      title: `${spec.heading(keywords, pages.length)} on ${mdText(site, 80)}`,
      demo: input.demo,
      part,
      context: [
        { label: "Site", value: site },
        { label: "Search Console property", value: input.siteUrl },
        { label: "Data collected", value: utcStamp(input.generatedAt), raw: true },
        { label: "Produced by", value: `RanknestAI ${spec.what.split(" — ")[0]} report — Search Console, last 28 days: ${spec.criteria}` },
        ...(projected ? [{ label: "Clicks at target", value: "a projection from the impressions and the usual click-through rate at the target position — a guide to what's worth doing first, not a promise" }] : []),
        ...(input.brandedHidden ? [{ label: "Left out", value: `${num(input.brandedHidden)} branded keywords (hidden on the report when this was exported)` }] : []),
      ],
      role: spec.role,
      task: spec.task,
      rules: spec.rules,
      data: {
        summary: `${num(keywords)} keyword${keywords === 1 ? "" : "s"} on ${num(pages.length)} page${pages.length === 1 ? "" : "s"}, grouped by page; ${projected ? "the biggest projected gain" : "the most impressions"} first.`,
        count: pages.length,
        noun: ["page", "pages"],
        countText: `${num(keywords)} keyword${keywords === 1 ? "" : "s"} on ${num(pages.length)} page${pages.length === 1 ? "" : "s"}`,
        blocks,
        empty: "No keyword matches this report's criteria right now. Nothing to do.",
      },
      output: spec.output,
      steps: spec.steps,
    });
    return promptDoc({ what: spec.what, site, sourceId: `reports:${input.type}`, markdown, count: pages.length });
  });
}
