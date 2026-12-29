/**
 * LLM prompts for the Site Audit: one per issue type (Issues tab, each row), an all-issues
 * developer brief (Issues tab header), and alt text for images (Images tab).
 *
 * The affected URLs always come from `AuditPage.issueIds`, the complete per-page record — never
 * from `AuditHint.sample`, which is cut to 60 URLs for display. Only a saved
 * report from before issueIds existed falls back to the sample, and the file says so.
 *
 * A rule's prompt is shaped by its FAMILY — titles, descriptions, headings, dead pages, broken
 * links, redirects, indexability, thin content, internal linking, speed, security, page markup,
 * GEO content, site-wide files — because "rewrite these titles" and "fix these redirects" need
 * different columns, a different reader, a different answer and different steps. The rule's own
 * why/how text rides along in the context.
 *
 * Pure; safe on client and server (the Audit screen builds them in the browser).
 */

import { leftOutLine, leftOutPages, NO_PAGE_READ, unreadLine, unreadPages } from "@/lib/audit/outcome";
import type { AuditHint, AuditPage, AuditReport, Severity } from "@/lib/audit/types";
import {
  composePrompt,
  mdCell,
  mdQuote,
  mdTable,
  mdText,
  mdUrl,
  num,
  oneLine,
  promptDoc,
  siteHost,
  utcStamp,
  withParts,
  absoluteUrl,
  type LlmPromptDoc,
  type PromptParts,
} from "./md";

type Ctx = PromptParts["context"];
type Column = [header: string, cell: (p: AuditPage) => string];

/** Rows per part when a long URL list is split so each part fits a chat. */
export const ROWS_PER_PART = 500;

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, notice: 2 };
const yn = (v: boolean) => (v ? "yes" : "no");
const ms = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${num(v)} ms`);

/** The audited site, for titles and file names. */
export function auditSite(report: Pick<AuditReport, "target" | "siteUrl">): string {
  return siteHost(report.target) || siteHost(report.siteUrl) || mdText(report.target, 80);
}

function auditContext(report: AuditReport, extra: Ctx = []): Ctx {
  const crawl = report.crawl;
  const unread = unreadLine(unreadPages(report), report.pagesCrawled);
  const left = leftOutLine(leftOutPages(report));
  const how = crawl ? `${crawl.source === "crawl4ai" ? "rendered crawl (JavaScript run)" : crawl.source === "builtin" ? "plain HTML crawl (JavaScript not run)" : crawl.source}` : "crawl";
  return [
    { label: "Site", value: auditSite(report) },
    ...(report.siteUrl ? [{ label: "Search Console property", value: report.siteUrl }] : []),
    { label: "Data collected", value: utcStamp(report.generatedAt), raw: true },
    { label: "Produced by", value: `RanknestAI Site Audit: ${how} of ${num(report.pagesCrawled)} pages; ${report.siteHealth === null ? `${NO_PAGE_READ.toLowerCase()}, so it has no score` : `Site Health ${num(report.siteHealth)}/100, GEO score ${num(report.geoScore)}/100${unread ? `; ${unread}` : ""}${left ? `; ${left}` : ""}`}` },
    ...extra,
  ];
}

/**
 * Every page that failed a rule, from the complete per-page record. `partial` when the saved
 * report predates issueIds and only the 60-URL display sample is left.
 */
export function affectedPages(report: AuditReport, hint: AuditHint): { pages: AuditPage[]; partial: boolean } {
  const pages = report.pages.filter((p) => (p.issueIds ?? []).includes(hint.id));
  if (pages.length || !hint.count || hint.siteLevel) return { pages, partial: false };
  const byUrl = new Map(report.pages.map((p) => [p.url, p]));
  const fromSample = hint.sample.map((u) => byUrl.get(u)).filter((p): p is AuditPage => !!p);
  return { pages: fromSample, partial: fromSample.length < hint.count };
}

/** Most important first: indexable pages, then the most linked-to, then by URL. */
const byImportance = (a: AuditPage, b: AuditPage) =>
  Number(b.indexable) - Number(a.indexable) || b.inbound - a.inbound || a.url.localeCompare(b.url);

/* ───────────────────────────── shared columns ───────────────────────────── */

const C = {
  url: ["URL", (p) => mdUrl(p.url)] as Column,
  status: ["Status", (p) => String(p.statusCode)] as Column,
  title: ["Current title", (p) => mdQuote(p.title, 160)] as Column,
  titleLen: ["Title length", (p) => String(p.titleLen)] as Column,
  desc: ["Current meta description", (p) => mdQuote(p.metaDescription, 220)] as Column,
  words: ["Words", (p) => num(p.wordCount)] as Column,
  h1: ["H1 tags", (p) => String(p.h1Count)] as Column,
  depth: ["Clicks from home", (p) => String(p.depth)] as Column,
  inbound: ["Internal links in", (p) => num(p.inbound)] as Column,
  outbound: ["Internal links out", (p) => num(p.outbound)] as Column,
  linkScore: ["Link score", (p) => num(p.linkScore)] as Column,
  indexable: ["Indexable", (p) => yn(p.indexable)] as Column,
  sitemap: ["In sitemap", (p) => yn(p.inSitemap)] as Column,
  canonical: ["Canonical", (p) => (p.canonical ? mdUrl(p.canonical) : "none")] as Column,
  load: ["HTML load", (p) => ms(p.loadMs)] as Column,
  lcp: ["LCP", (p) => ms(p.lcp)] as Column,
  cls: ["CLS", (p) => (p.cls === null || p.cls === undefined ? "—" : String(Math.round(p.cls * 1000) / 1000))] as Column,
  schema: ["Schema types", (p) => mdCell(p.schemaTypes.join(", "))] as Column,
  geo: ["GEO score", (p) => num(p.geoScore)] as Column,
};

/* ───────────────────────────── families ───────────────────────────── */

interface Family {
  /** H1: what the reader is asked to do, given the count. */
  heading: (n: number, hint: AuditHint) => string;
  role: string;
  columns: Column[];
  order?: (a: AuditPage, b: AuditPage) => number;
  task: (hint: AuditHint) => string[];
  rules: string[];
  output: string[];
  steps: string[] | ((hint: AuditHint) => string[]);
  /** More data blocks after the URL table (duplicate groups, the broken targets…). */
  extra?: (report: AuditReport, pages: AuditPage[], hint: AuditHint) => string[];
}

/** Pages that share one value (a title, a description), largest group first — what "duplicate" means. */
function duplicateGroups(pages: AuditPage[], value: (p: AuditPage) => string, label: string): string[] {
  const groups = new Map<string, AuditPage[]>();
  for (const p of pages) {
    const key = value(p).trim().toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const list = [...groups.values()].filter((g) => g.length > 1).sort((a, b) => b.length - a.length || value(a[0]).localeCompare(value(b[0])));
  if (!list.length) return [];
  return [
    `#### Duplicate groups (${num(list.length)}) — every URL in a group shares the same ${label}`,
    list.map((g, i) => `${i + 1}. ${mdQuote(value(g[0]), 200)} — ${num(g.length)} pages: ${g.map((p) => mdUrl(p.url)).join(", ")}`).join("\n"),
  ];
}

/** lib/audit/report keeps this many anchor/target pairs (the most-used); rarer ones are not stored. */
const ANCHOR_ROWS_CAP = 2000;

/** The sentence that says the anchor table is incomplete, when the saved audit hit its cap. */
function anchorCapNote(report: AuditReport): string {
  return (report.anchors?.rows?.length ?? 0) >= ANCHOR_ROWS_CAP
    ? ` The audit keeps only the ${num(ANCHOR_ROWS_CAP)} most-used anchor/target pairs, so links with rarer anchors are missing here: search the site for each dead URL to find them all.`
    : "";
}

/** URLs the crawl found dead (4xx/5xx), and every known anchor that points at one of them. */
function deadTargets(report: AuditReport): string[] {
  const dead = report.pages.filter((p) => p.statusCode >= 400).sort((a, b) => b.inbound - a.inbound || a.url.localeCompare(b.url));
  if (!dead.length) return ["#### Dead URLs found in the crawl", "None of the crawled URLs returned 4xx/5xx; the broken links point outside the crawl (check them one by one)."];
  const deadSet = new Set(dead.map((p) => p.url));
  const anchors = (report.anchors?.rows ?? []).filter((r) => deadSet.has(r.target));
  const out = [
    `#### Dead URLs found in the crawl (${num(dead.length)})`,
    mdTable(
      ["Dead URL", "Status", "Internal links in"],
      dead.map((p) => [mdUrl(p.url), String(p.statusCode), num(p.inbound)]),
    ),
  ];
  if (anchors.length) {
    out.push(
      `#### Anchor text used for links to those URLs (${num(anchors.length)})${anchorCapNote(report)}`,
      mdTable(
        ["Links to", "Anchor text", "Times used", "Where on the page"],
        anchors.map((r) => [mdUrl(r.target), mdQuote(r.anchor, 120), num(r.count), mdCell(Object.entries(r.positions).map(([k, v]) => `${k} ${v}`).join(", "))]),
      ),
    );
  }
  return out;
}

const RECRAWL = "Re-run the Site Audit in RanknestAI and confirm the issue has left the Issues tab (open its row: the URL count should be 0).";

const FAMILY: Record<string, Family> = {
  title: {
    heading: (n) => `Rewrite ${num(n)} page title${n === 1 ? "" : "s"}`,
    role: "an on-page SEO copywriter who writes title tags that earn clicks",
    columns: [C.url, C.title, C.titleLen, C.desc, C.words],
    task: (h) => [
      `Write a new title tag for every URL in section 4 (the issue: ${mdText(h.label)}).`,
      h.id === "title-eq-h1"
        ? "These titles repeat the page's H1 word for word. Keep the H1 as the on-page headline and write a title that targets how people search for the page — the two should complement each other, not match."
        : h.id === "title-duplicate"
          ? "Several pages share one title (see the duplicate groups). Give every page its own title that says what is different about it."
          : "Base each title on what the page is about — its current title, description and URL are in the data.",
    ],
    rules: [
      "30–60 characters, the main topic in the first words. Add the brand at the end (“ | Brand”) only if it still fits.",
      "Every title unique across the site, accurate to the page, no keyword stuffing, no ALL CAPS, no clickbait the page doesn't deliver.",
      "Don't change the URL or the page content — only the <title>.",
    ],
    output: [
      "One table, same order as section 4:",
      "| URL | New title | Characters |\n| --- | --- | --- |",
    ],
    steps: [
      "Open each page in your CMS and find its SEO title field (Yoast / Rank Math “SEO title”, Shopify “Search engine listing”, Webflow “Title tag”) — not the page heading.",
      "Paste the new title. Keep it under 60 characters so Google doesn't cut it off.",
      "If many pages share a title because they come from one template (tag, category or paginated pages), fix the template: give each page its own title, or noindex/canonicalise pages that shouldn't rank.",
      "Publish and view the page source: the <title> tag should show the new text.",
      RECRAWL,
    ],
    extra: (_r, pages, h) => (h.id === "title-duplicate" ? duplicateGroups(pages, (p) => p.title, "title") : []),
  },
  description: {
    heading: (n) => `Write ${num(n)} meta description${n === 1 ? "" : "s"}`,
    role: "an SEO copywriter who writes search snippets people want to click",
    columns: [C.url, C.title, C.desc, C.words],
    task: (h) => [
      `Write a meta description for every URL in section 4 (the issue: ${mdText(h.label)}).`,
      h.id === "desc-duplicate" ? "Several pages share one description (see the duplicate groups): each needs its own, saying what that page offers." : "Use the page's title and URL to work out what it offers; if that isn't enough to be accurate, say so for that row instead of inventing details.",
    ],
    rules: [
      "140–160 characters, plain sentences, the page's main topic early, one clear reason to click. No quotes or emoji.",
      "Every description unique and true to the page — never promise what the page doesn't have.",
      "Only the meta description changes; leave titles and content alone.",
    ],
    output: ["One table, same order as section 4:", "| URL | New meta description | Characters |\n| --- | --- | --- |"],
    steps: [
      "Open the page in your CMS and find the meta description field (Yoast / Rank Math “Meta description”, Shopify “Search engine listing”).",
      "Paste the new description; aim for 140–160 characters.",
      "Where a template writes the same description on many pages, change the template to use each page's own summary or excerpt.",
      "Publish and check the page source for <meta name=\"description\" content=\"…\">.",
      RECRAWL,
    ],
    extra: (_r, pages, h) => (h.id === "desc-duplicate" ? duplicateGroups(pages, (p) => p.metaDescription, "meta description") : []),
  },
  heading: {
    heading: (n, h) => (h.id === "h1-multiple" ? `Reduce ${num(n)} page${n === 1 ? "" : "s"} to one H1` : `Add an H1 to ${num(n)} page${n === 1 ? "" : "s"}`),
    role: "an on-page SEO editor who also reads HTML templates",
    columns: [C.url, C.title, C.h1, C.words],
    task: (h) => [
      h.id === "h1-multiple"
        ? "Each page in section 4 has more than one <h1>. Say which heading should stay the H1 (the page's main headline) and which should become <h2> or plain styled text. When many pages show the same count, the cause is usually the template (a logo or a sidebar title wrapped in <h1>) — say so once and give the template fix."
        : "Each page in section 4 has no <h1>. Propose one visible main headline per page, based on its title and URL.",
    ],
    rules: [
      "Exactly one <h1> per page: the visible main headline, describing the page's topic in plain words (it may differ from the title tag).",
      "Fix headings in the template when the problem repeats across pages; don't hand-edit hundreds of pages.",
      "Don't restyle the page: a demoted heading can keep its look with CSS.",
    ],
    output: ["One table, same order as section 4:", "| URL | H1 to keep or add | What to change |\n| --- | --- | --- |", "Then, if a template is the cause, a short **Template fix** section with the file/component and the exact markup change."],
    steps: [
      "Open the page and view its source (or Inspect) to see every <h1>.",
      "If the logo, site name or a widget title is an <h1>, change it to a <div>/<p> (or <h2>) in the theme template — that fixes every page at once.",
      "Make sure the page's main headline is the only <h1>, or add one where it is missing (in most editors: “Heading 1” on the first heading).",
      "Publish and re-check the source: one <h1>.",
      RECRAWL,
    ],
  },
  status: {
    heading: (n) => `Fix ${num(n)} dead URL${n === 1 ? "" : "s"}`,
    role: "a technical SEO who cleans up dead pages without losing link equity",
    columns: [C.url, C.status, C.inbound, C.sitemap, C.depth],
    order: (a, b) => b.inbound - a.inbound || a.url.localeCompare(b.url),
    task: (h) => [
      h.id === "5xx"
        ? "These URLs returned a server error (5xx) during the crawl. For each, say what to check first (application error, timeout, a plugin, an overloaded host) and whether it may have been a one-off."
        : "These URLs returned 4xx. For each, decide: restore the page (it should exist), 301-redirect it to the closest live page, or let it stay gone (410) and remove every internal link to it.",
      "Use the anchor text table — it shows what the linking pages expected to find, which tells you the best redirect target.",
    ],
    rules: [
      "Redirect to the most relevant live page, never to the homepage by default.",
      "Every internal link to a dead URL must be updated to the final live URL, even when a redirect exists.",
      "Remove dead URLs from the XML sitemap.",
    ],
    output: ["One table, same order as section 4:", "| URL | Decision (restore / 301 / 410) | Redirect to | Why |\n| --- | --- | --- | --- |", "Then the redirect rules in the format the site uses (nginx, Apache .htaccess, Vercel/Netlify config, or a CMS redirect plugin list) if you can tell; otherwise a plain `old → new` list."],
    steps: [
      "Open each URL yourself — a page can come back after a server hiccup.",
      "For a page that should exist, restore it (republish, fix the slug).",
      "For a page that moved or merged, add a 301 redirect to the closest live page (Redirection plugin, Shopify URL redirects, server config).",
      "Update every internal link that pointed at it (the Links tab and the anchor table show where), and drop it from the sitemap.",
      RECRAWL,
    ],
    extra: (report) => deadTargets(report),
  },
  redirect: {
    heading: (n, h) => (h.id === "redirect-loop" ? `Break ${num(n)} redirect loop${n === 1 ? "" : "s"}` : `Collapse ${num(n)} redirect${n === 1 ? "" : "s"} to a single hop`),
    role: "a technical SEO who owns the site's redirect rules",
    columns: [C.url, C.status, C.inbound, C.sitemap],
    order: (a, b) => b.inbound - a.inbound || a.url.localeCompare(b.url),
    task: (h) => [
      h.id === "redirect-loop"
        ? "Each URL in section 4 redirects back to itself through one or more hops. Work out where it should land and which rule creates the loop (often http↔https, www↔non-www or trailing-slash rules fighting each other)."
        : h.id === "meta-refresh"
          ? "These pages redirect with a <meta http-equiv=\"refresh\"> tag. Replace each with a server-side 301 to the same destination."
          : "Each URL in section 4 redirects more than once before reaching a page. Find the final destination and make the first URL redirect straight there.",
      "The crawl recorded the starting URL, not every hop: check each with `curl -sIL <url>` (or a redirect checker) before you write the rule.",
    ],
    rules: [
      "One 301 from the old URL to the final 200 URL. No chains, no 302 for permanent moves.",
      "Update internal links and the sitemap to the final URL so visitors and crawlers never hit the redirect.",
      "Keep query strings only where the destination needs them.",
    ],
    output: ["One table, same order as section 4:", "| URL | Final destination | Rule to add or change | Internal links to update |\n| --- | --- | --- | --- |"],
    steps: [
      "Run `curl -sIL <url>` (or use a redirect checker) on each URL to see every hop.",
      "Change the first redirect rule to point directly at the final URL; remove the rules in between.",
      "For a loop, find the two rules that undo each other (protocol, www, trailing slash) and keep one.",
      "Update internal links and the XML sitemap to the final URL.",
      RECRAWL,
    ],
  },
  indexability: {
    heading: (n, h) =>
      h.id === "noindex" ? `Review the noindex on ${num(n)} page${n === 1 ? "" : "s"}` : h.id === "no-hreflang" ? `Add hreflang to ${num(n)} page${n === 1 ? "" : "s"}` : `Fix the canonical tag on ${num(n)} page${n === 1 ? "" : "s"}`,
    role: "a technical SEO responsible for what Google indexes",
    columns: [C.url, C.status, C.indexable, C.canonical, C.title, C.inbound],
    task: (h) => [
      h.id === "noindex"
        ? "Each page in section 4 tells search engines not to index it. Sort them: pages that are meant to stay out of search (thank-you, account, internal search, thin tag pages) and pages that should rank — for the second group, the noindex must go."
        : h.id === "canonical-broken"
          ? "Each page's canonical points at a URL that redirects or errors. Give the correct canonical: normally the page's own final URL, or the live primary version for true duplicates."
          : h.id === "no-hreflang"
            ? "The site serves several languages but these pages carry no hreflang. List each page's language versions and the hreflang tags it needs (including x-default)."
            : "Each page has no canonical tag. Give the value to add — almost always the page's own clean URL.",
    ],
    rules: [
      "A canonical is an absolute URL to a live, indexable 200 page; self-referencing on unique pages.",
      "Never noindex a page that should rank; never canonicalise a page to a different topic.",
      "Fix it in the template when the pattern repeats.",
    ],
    output: ["One table, same order as section 4:", "| URL | Change (keep / remove noindex / set canonical / add hreflang) | Exact tag |\n| --- | --- | --- |"],
    steps: [
      "Open each page's source and find <meta name=\"robots\">, the X-Robots-Tag header and <link rel=\"canonical\">.",
      "In your SEO plugin or template, remove noindex from pages that should rank, and set a self-referencing canonical on each unique page.",
      "For duplicates, point the canonical at the primary page (and consider a 301 instead).",
      "Request indexing in Search Console (URL Inspection) for pages that should now be indexed.",
      RECRAWL,
    ],
  },
  content: {
    heading: (n, h) => (h.id === "duplicate-content" ? `Resolve ${num(n)} duplicate page${n === 1 ? "" : "s"}` : `Improve ${num(n)} thin page${n === 1 ? "" : "s"}`),
    role: "a content strategist who decides whether a page should be expanded, merged or removed",
    columns: [C.url, C.title, C.words, C.inbound, C.depth, C.indexable],
    order: (a, b) => a.wordCount - b.wordCount || a.url.localeCompare(b.url),
    task: (h) => [
      h.id === "duplicate-content"
        ? "These pages have the same or nearly the same content as another page. Group them (same title or URL pattern is a strong hint), pick the primary page per group, and say what to do with the rest: merge and 301, canonical, or rewrite to a different angle."
        : h.id === "low-text-ratio"
          ? "These pages are mostly markup and scripts with little readable text. Say whether each needs more content or less code (inline scripts, page-builder bloat), and what to add or strip."
          : "These pages have under 200 words. For each, decide: expand it (give a short outline of what to add), merge it into a stronger page (name it) and 301, or noindex it if it is a utility page.",
    ],
    rules: [
      "Judge from the data and the URL; open the page if you can before deciding. Don't pad pages with filler to hit a word count.",
      "Prefer merging two weak pages into one strong page over keeping both.",
      "Contact, login, cart and similar utility pages are fine short — say “keep”.",
    ],
    output: ["One table, same order as section 4:", "| URL | Decision (expand / merge / noindex / keep) | Merge into | What to add or change |\n| --- | --- | --- | --- |"],
    steps: [
      "Open each page and ask: does it answer one question well? If yes but briefly, expand it with the missing detail (examples, steps, FAQs).",
      "If another page covers the same topic better, move the useful parts there and 301 this URL to it.",
      "If it is a utility or filter page that shouldn't rank, noindex it.",
      "Update internal links to merged pages.",
      RECRAWL,
    ],
  },
  linking: {
    heading: (n, h) =>
      h.id === "internal-nofollow" ? `Remove nofollow from internal links on ${num(n)} page${n === 1 ? "" : "s"}` : h.id === "too-many-links" ? `Trim links on ${num(n)} page${n === 1 ? "" : "s"}` : `Link ${num(n)} hard-to-reach page${n === 1 ? "" : "s"} from stronger pages`,
    role: "an SEO editor who plans internal links",
    columns: [C.url, C.title, C.indexable, C.depth, C.inbound, C.outbound, C.linkScore, C.words],
    order: (a, b) => b.depth - a.depth || b.wordCount - a.wordCount || a.url.localeCompare(b.url),
    task: (h) => [
      h.id === "internal-nofollow"
        ? "These pages carry internal links with rel=\"nofollow\", which stops them passing anything. Say where the nofollow probably comes from (a plugin, a template, an editor setting) and how to remove it for internal links."
        : h.id === "too-many-links"
          ? "These pages have more than 300 links. Say which link blocks to cut or collapse (mega-menus, tag clouds, footers) so the important links stand out."
          : "These pages are hard to reach (no links in, or more than 3 clicks from the homepage). For each, pick 2–3 pages from the strongest-pages list (or any page in the data on the same topic) to link from, with a natural anchor.",
    ],
    rules: [
      "New links go in body text where they help the reader — not in footers or tag clouds.",
      "Descriptive anchors (2–6 words), varied, never “click here”.",
      "For exact sentences to link from, RanknestAI's Internal Links tool finds them — mention it when the data here isn't enough.",
    ],
    output: ["One table, same order as section 4:", "| URL | Link from | Anchor | Note |\n| --- | --- | --- | --- |"],
    steps: (h) =>
      h.id === "internal-nofollow"
        ? [
            "Open one of the pages and inspect a nofollowed internal link: note what adds rel=\"nofollow\" (an SEO plugin setting, a theme template, a link added in the editor with “nofollow” ticked).",
            "Turn that setting off for internal links, or remove the attribute in the template.",
            "Leave nofollow on links to login, cart or other pages you don't want crawled — but use noindex on those pages instead where you can.",
            RECRAWL,
          ]
        : h.id === "too-many-links"
          ? [
              "Open the page and count where the links come from: mega-menu, footer, tag cloud, related-posts lists, the body.",
              "Collapse or trim the blocks that repeat on every page and add little (long footers, tag clouds, “all categories” lists).",
              "Keep the links that help a reader of this page; aim well under 300 in total.",
              RECRAWL,
            ]
          : [
              "Start with the pages that have the most words and the fewest links in — they are your best content going unseen.",
              "Add a link to each from 2–3 related, strong pages (see the strongest-pages list), inside the body text.",
              "Keep each link in a sentence that is about the page's topic, with a descriptive anchor.",
              RECRAWL,
            ],
    extra: (report, _pages, h) => {
      if (h.id === "internal-nofollow" || h.id === "too-many-links") return [];
      // Only pages a link can usefully come from: they load and are indexable.
      const byUrl = new Map(report.pages.map((p) => [p.url, p]));
      const top = (report.internalLinks?.topPages ?? [])
        .map((t) => ({ t, p: byUrl.get(t.url) }))
        .filter(({ p }) => p && p.statusCode === 200 && p.indexable);
      return top.length
        ? [
            `#### Strongest pages on the site (${num(top.length)}) — the best places to link from (all load with status 200 and are indexable)`,
            mdTable(
              ["URL", "Title", "Indexable", "Link score", "Internal links in"],
              top.map(({ t, p }) => [mdUrl(t.url), mdQuote(p?.title, 120), yn(!!p?.indexable), num(t.linkScore), num(t.inbound)]),
            ),
          ]
        : [];
    },
  },
  speed: {
    heading: (n, h) => `Speed up ${num(n)} page${n === 1 ? "" : "s"} (${mdText(h.label)})`,
    role: "a web performance engineer",
    columns: [C.url, C.load, C.lcp, C.cls, C.words],
    order: (a, b) => b.loadMs - a.loadMs || a.url.localeCompare(b.url),
    task: (h) => [
      `Every URL in section 4 failed “${mdText(h.label)}”. Group the URLs by template (the URL pattern usually shows it), find the most likely cause per template, and give the fix.`,
      h.id === "uncompressed" || h.id === "no-cache"
        ? "This is a server/CDN setting: give the exact configuration change for the common stacks (nginx, Apache, Cloudflare, a managed host)."
        : "Name the likely culprit (hero image size, render-blocking scripts or fonts, slow server response, late-loading ads/embeds) and the concrete change.",
    ],
    rules: [
      "Fix per template, not per URL, whenever pages share one.",
      "Measure before and after (PageSpeed Insights / Lighthouse) — say what number should improve.",
      "No changes that alter the page content or design without saying so.",
    ],
    output: ["A table:", "| Template or URL pattern | URLs | Likely cause | Fix | How to verify |\n| --- | --- | --- | --- | --- |", "Then any config snippets, labelled with the server they are for."],
    steps: [
      "Run the slowest URL through PageSpeed Insights and read the top opportunities.",
      "Turn on Gzip/Brotli compression and Cache-Control headers at the server or CDN if they are missing.",
      "Compress and size the largest above-the-fold image; preload it if it is the LCP element.",
      "Reserve space for images, embeds and ads (width/height or aspect-ratio) to stop layout shift.",
      RECRAWL,
    ],
    extra: (report, pages) => {
      const set = new Set(pages.map((p) => p.url));
      const rows = (report.cwv ?? []).filter((r) => set.has(r.url));
      return rows.length
        ? [
            `#### Lighthouse results for these URLs (${num(rows.length)})`,
            mdTable(
              ["URL", "Performance", "LCP", "CLS", "TBT"],
              rows.map((r) => [mdUrl(r.url), num(r.performance), ms(r.lcp), r.cls === null ? "—" : String(r.cls), ms(r.tbt)]),
            ),
          ]
        : [];
    },
  },
  security: {
    heading: (n, h) => `Fix ${mdText(h.label).toLowerCase()} (${num(n)} page${n === 1 ? "" : "s"})`,
    role: "a web engineer hardening a site's HTTPS setup",
    columns: [C.url, C.status, C.indexable],
    task: (h) => [
      h.id === "mixed-content"
        ? "These HTTPS pages load some resources over http://. Say where such URLs usually hide (hard-coded image/script URLs in content, theme settings, old CDN URLs) and how to switch them to https:// in bulk."
        : h.id === "no-hsts"
          ? "These pages are served without a Strict-Transport-Security header. Give the header and where to set it, with a safe rollout (short max-age first)."
          : "These pages are served over plain HTTP. Give the redirect and certificate steps so every URL is HTTPS-only.",
    ],
    rules: ["Give config for the common stacks (nginx, Apache, Cloudflare, managed hosts) when you can't tell which one the site uses.", "Never suggest disabling HTTPS checks."],
    output: ["A short plan:", "1. The change, with config snippets labelled by server.\n2. Which URLs from section 4 to re-test afterwards."],
    steps: [
      "Make sure the certificate covers every hostname (www and non-www).",
      "301 every http:// URL to its https:// version at the server or CDN.",
      "Search the database/content for http:// links to your own domain and update them; fix theme and plugin settings that hard-code them.",
      "Add `Strict-Transport-Security: max-age=31536000; includeSubDomains` once everything works on HTTPS.",
      RECRAWL,
    ],
  },
  markup: {
    heading: (n, h) => `Add ${mdText(h.label.replace(/^(Missing|No)\s+/i, "")).toLowerCase()} to ${num(n)} page${n === 1 ? "" : "s"}`,
    role: "a front-end developer who owns the site's page templates",
    columns: [C.url, C.title, C.desc, C.schema],
    task: (h) => [
      `Every URL in section 4 is missing ${mdText(h.label.replace(/^(Missing|No)\s+/i, "")).toLowerCase()}. This is a template fix: group the URLs by page type (home, article, product, category, other — the URL pattern shows it), and write the markup each template should output.`,
      h.id === "no-structured-data"
        ? "For structured data, pick the right Schema.org type per page type (Organization/WebSite on home, Article/BlogPosting with author and dates on posts, Product with offers on products, BreadcrumbList everywhere) and give a JSON-LD template with placeholders."
        : "Give the exact tags, filled from each page's own title and description where the data has them.",
    ],
    rules: ["Markup must describe what is visible on the page — no invented reviews, prices or authors.", "One snippet per template, with placeholders for the per-page values.", "Validate JSON-LD with Google's Rich Results Test."],
    output: ["Per page type:", "### <Page type> — <URL pattern>\n<the markup in a code block>\nURLs: <the URLs from section 4 it covers>"],
    steps: [
      "Find the template that renders the <head> for each page type (theme header, layout component, SEO plugin settings).",
      "Add the missing tags there, filled from each page's title, description and image.",
      "Test one page per type (view source; Rich Results Test for schema; a social card debugger for Open Graph).",
      RECRAWL,
    ],
  },
  "geo-page": {
    heading: (n, h) => `Make ${num(n)} page${n === 1 ? "" : "s"} easier for AI answers to cite (${mdText(h.label)})`,
    role: "a GEO editor (generative engine optimisation) who makes pages easy for ChatGPT, Google AI Overviews and Perplexity to quote",
    columns: [C.url, C.title, C.words, C.geo, C.schema],
    order: (a, b) => b.wordCount - a.wordCount || a.url.localeCompare(b.url),
    task: (h) => [
      `Every URL in section 4 failed “${mdText(h.label)}”. Rule: ${mdText(h.how)}`,
      h.id === "geo-content-in-js"
        ? "This one is a rendering fix for a developer: say how to get the main content into the server HTML (SSR/SSG, prerendering) for the affected templates."
        : "For each page (most words first — long pages gain most), write the concrete change and a draft of the new element: a 2–3 sentence summary, question-style subheadings, a short list or table, the author/date line, or the schema — whichever the rule asks for.",
    ],
    rules: [
      "Drafts must be based on what the page is about (its title, URL); mark anything you couldn't verify with [check].",
      "Answer-first: the first sentence under a heading answers it directly.",
      "No invented statistics, quotes or credentials.",
    ],
    output: ["One section per URL, same order as section 4, headed `### <URL>`, with: **Change** (one line) and **Draft** (the text or markup to add)."],
    steps: [
      "Start with your longest, most visited pages.",
      "Add the missing element near the top of the content (summary, question headings, list/table, author and dates).",
      "Add Article (author, datePublished, dateModified) or FAQPage schema where it fits.",
      RECRAWL,
    ],
  },
  generic: {
    heading: (n, h) => `Fix “${mdText(h.label)}” on ${num(n)} page${n === 1 ? "" : "s"}`,
    role: "a technical SEO",
    columns: [C.url, C.status, C.title, C.indexable],
    task: (h) => [`Every URL in section 4 failed “${mdText(h.label)}”. Rule: ${mdText(h.how)}`, "Group the URLs by template where you can and give the fix per group."],
    rules: ["Fix templates rather than single pages when the pattern repeats."],
    output: ["| URL | Fix |\n| --- | --- |"],
    steps: ["Open a few of the URLs to confirm the problem.", "Apply the fix in the template or CMS.", RECRAWL],
  },
};

const FAMILY_OF: Record<string, keyof typeof FAMILY> = {
  "title-missing": "title",
  "title-duplicate": "title",
  "title-long": "title",
  "title-short": "title",
  "title-eq-h1": "title",
  "desc-missing": "description",
  "desc-duplicate": "description",
  "h1-missing": "heading",
  "h1-multiple": "heading",
  "4xx": "status",
  "5xx": "status",
  "broken-internal-link": "broken-links",
  "redirect-chain": "redirect",
  "redirect-loop": "redirect",
  "meta-refresh": "redirect",
  "canonical-missing": "indexability",
  "canonical-broken": "indexability",
  noindex: "indexability",
  "no-hreflang": "indexability",
  "thin-content": "content",
  "duplicate-content": "content",
  "low-text-ratio": "content",
  "deep-crawl-depth": "linking",
  "orphan-page": "linking",
  "internal-nofollow": "linking",
  "too-many-links": "linking",
  "slow-load": "speed",
  "large-html": "speed",
  uncompressed: "speed",
  "poor-lcp": "speed",
  "poor-cls": "speed",
  "no-cache": "speed",
  "no-https": "security",
  "mixed-content": "security",
  "no-hsts": "security",
  "no-structured-data": "markup",
  "no-open-graph": "markup",
  "no-twitter-card": "markup",
  "no-viewport": "markup",
  "no-lang": "markup",
  "no-doctype": "markup",
  "no-charset": "markup",
  "geo-page-no-schema": "geo-page",
  "geo-content-in-js": "geo-page",
  "geo-no-semantic-main": "geo-page",
  "geo-no-question-headings": "geo-page",
  "geo-no-lists-tables": "geo-page",
  "geo-no-summary": "geo-page",
  "geo-no-stats": "geo-page",
  "geo-no-author": "geo-page",
  "geo-no-dates": "geo-page",
};

/** Which family a rule's prompt uses ("generic" for a rule this file doesn't know yet). */
export function issueFamily(id: string): string {
  return FAMILY_OF[id] ?? "generic";
}

/* ───────────────────────────── one issue ───────────────────────────── */

/** The prompt for one issue type from the Issues tab. */
export function buildAuditIssuePrompt(report: AuditReport, hintId: string): LlmPromptDoc | null {
  const hint = report.hints.find((h) => h.id === hintId);
  if (!hint) return null;
  if (hint.id === "img-alt-missing") return buildAltTextPrompt(report);
  if (hint.siteLevel) return siteIssuePrompt(report, hint);
  if (hint.id === "broken-internal-link") return brokenLinksPrompt(report, hint);

  const fam = FAMILY[issueFamily(hint.id)];
  const { pages: found, partial } = affectedPages(report, hint);
  const pages = [...found].sort(fam.order ?? byImportance);
  const site = auditSite(report);
  const extra = pages.length ? (fam.extra?.(report, pages, hint) ?? []) : [];

  return withParts(pages.length, ROWS_PER_PART, (part) => {
    const rows = part ? pages.slice(part.from, part.to) : pages;
    const first = part?.from ?? 0;
    const markdown = composePrompt({
      title: `${fam.heading(pages.length, hint)} on ${mdText(site, 80)}`,
      demo: report.demo,
      part,
      context: auditContext(report, [
        { label: "Issue", value: `${hint.label} (${hint.severity}, ${hint.group === "geo" ? "GEO" : "SEO"} · ${hint.category})` },
        { label: "Pages affected", value: `${num(hint.count)} — ${num(hint.coverage, 1)}% of the pages this check applies to; ${num(hint.indexable)} indexable, ${num(hint.nonIndexable)} not` },
        { label: "Why it matters", value: hint.why },
        { label: "The audit's fix", value: hint.how },
      ]),
      role: fam.role,
      task: fam.task(hint),
      rules: fam.rules,
      data: {
        summary: partial
          ? `${num(pages.length)} of the ${num(hint.count)} affected URLs. This audit was saved before RanknestAI kept every URL per issue, so only these are on record — re-run the audit for the full list.`
          : `${pages.length === 1 ? "The one affected URL" : `All ${num(pages.length)} affected URLs${fam.order ? "" : ", indexable and most-linked first"}`}.${extra.length ? " Supporting tables follow the list." : ""}`,
        count: pages.length,
        noun: ["affected URL", "affected URLs"],
        partial: partial
          ? `The data is NOT complete: this audit was saved before RanknestAI kept every URL per issue, so only ${num(pages.length)} of the ${num(hint.count)} affected URLs are on record (re-run the audit for the rest).`
          : undefined,
        blocks: [
          mdTable(["#", ...fam.columns.map(([h]) => h)], rows.map((p, i) => [String(first + i + 1), ...fam.columns.map(([, cell]) => cell(p))])),
          // Supporting tables (duplicate groups, dead targets, strongest pages) go in every part:
          // each part is worked on its own, in a fresh chat.
          ...extra,
        ],
        empty: "No URL fails this check in this audit. Nothing to fix.",
      },
      output: fam.output,
      steps: typeof fam.steps === "function" ? fam.steps(hint) : fam.steps,
    });
    return promptDoc({ what: hint.label, site, sourceId: `audit:issue:${hint.id}`, markdown, count: pages.length });
  });
}

/**
 * Broken internal links. The crawl records which pages hold a broken link and which URLs are
 * dead, but not which link on which page points where — so the work list is the dead URLs, and
 * the reader finds every link to each one by searching the site (or grepping, for a coding
 * agent). The pages known to hold broken links say where to look first.
 */
function brokenLinksPrompt(report: AuditReport, hint: AuditHint): LlmPromptDoc {
  const site = auditSite(report);
  const { pages: holders, partial } = affectedPages(report, hint);
  const sortedHolders = [...holders].sort(byImportance);
  const dead = report.pages.filter((p) => p.statusCode >= 400).sort((a, b) => b.inbound - a.inbound || a.url.localeCompare(b.url));
  const deadSet = new Set(dead.map((p) => p.url));
  const anchorsTo = new Map<string, string[]>();
  for (const r of report.anchors?.rows ?? []) {
    if (!deadSet.has(r.target)) continue;
    anchorsTo.set(r.target, [...(anchorsTo.get(r.target) ?? []), r.anchor]);
  }
  const count = dead.length || sortedHolders.length;

  const blocks: string[] = [];
  if (dead.length) {
    blocks.push(
      `#### The work list: dead URLs found in the crawl (${num(dead.length)}), most linked-to first`,
      mdTable(
        ["#", "Dead URL", "Status", "Internal links in", "Anchor text seen"],
        dead.map((p, i) => [String(i + 1), mdUrl(p.url), String(p.statusCode), num(p.inbound), mdCell((anchorsTo.get(p.url) ?? []).map((a) => `“${a}”`).join(", "), 300)]),
      ),
    );
    const cap = anchorCapNote(report);
    if (cap) blocks.push(cap.trim());
  }
  if (sortedHolders.length) {
    blocks.push(
      `#### Pages that hold at least one broken link (${num(sortedHolders.length)}) — where to look first`,
      mdTable(["URL", "Title", "Internal links out"], sortedHolders.map((p) => [mdUrl(p.url), mdQuote(p.title, 160), num(p.outbound)])),
    );
  }

  const markdown = composePrompt({
    title: `Fix broken internal links on ${mdText(site, 80)}${dead.length ? ` (${num(dead.length)} dead URL${dead.length === 1 ? "" : "s"})` : ""}`,
    demo: report.demo,
    context: auditContext(report, [
      { label: "Issue", value: `${hint.label} (${hint.severity}) — ${num(hint.count)} pages hold at least one link to a URL that returns 4xx/5xx` },
      { label: "What the crawl recorded", value: "which URLs are dead and which pages hold a broken link — not which link on which page points where. That is why the work starts from the dead URLs" },
      { label: "The audit's fix", value: hint.how },
    ]),
    role: "a technical SEO editor fixing broken internal links",
    task: [
      dead.length
        ? "Work through the dead URLs in section 4, one at a time. For each, find every link to it on the site: search the CMS or the site (site search, a crawler, a browser extension) for the URL and its path. A coding agent with the site's files: search the repository or content export for the path, e.g. `grep -rn \"/old-page\" content/ templates/`."
        : "The dead URLs these pages link to were not part of the crawl (they are outside it), so open each page in section 4 and find the link that fails.",
      "For each link you find, give the replacement: the live page that matches the anchor's intent, or “remove the link”. Then say whether the dead URL itself should get a 301 redirect (when it was linked from many pages or from other sites).",
    ],
    rules: [
      "Replace with a live, indexable URL on the same site that serves the same intent; remove the link only when nothing fits.",
      "Keep the anchor text unless it no longer describes the new destination.",
      "Only report links you actually found; never guess which page holds which link.",
      "Don't touch links that work.",
    ],
    data: {
      summary: dead.length
        ? `${num(dead.length)} dead URL${dead.length === 1 ? "" : "s"} (the work list) and the ${num(sortedHolders.length)} page${sortedHolders.length === 1 ? "" : "s"} known to hold a broken link.`
        : `${num(sortedHolders.length)} page${sortedHolders.length === 1 ? "" : "s"} known to hold a broken link; the dead URLs themselves were outside the crawl.`,
      count,
      noun: dead.length ? ["dead URL", "dead URLs"] : ["page with a broken link", "pages with a broken link"],
      countText: dead.length ? `${num(dead.length)} dead URL${dead.length === 1 ? "" : "s"} and ${num(sortedHolders.length)} page${sortedHolders.length === 1 ? "" : "s"} that hold broken links` : undefined,
      partial: partial ? `The page list is NOT complete: this audit was saved before RanknestAI kept every URL per issue (${num(sortedHolders.length)} of ${num(hint.count)} pages are on record).` : undefined,
      blocks,
      empty: "No broken internal links in this audit. Nothing to fix.",
    },
    output: [
      "One table, in the order of the dead URLs, one row per link you found:",
      "| Dead URL | Page with the link | Anchor | Replace with (or “remove”) |\n| --- | --- | --- | --- |",
      "Then **Redirects to add**: `old → new` for the dead URLs that deserve one.",
    ],
    steps: [
      "Take the first dead URL and search your site for it (CMS search, a crawler such as Screaming Frog's “Inlinks”, or a browser extension like Check My Links on the pages listed).",
      "Point each link at the live page that matches its anchor, or remove it.",
      "If a dead URL was linked from many pages or from other sites, also add a 301 redirect from it to the best live page.",
      "Publish and click each changed link to check it lands on a 200 page.",
      RECRAWL,
    ],
  });
  return promptDoc({ what: hint.label, site, sourceId: `audit:issue:${hint.id}`, markdown, count });
}

/** Rules about a crawler that only gathers training data: the audit says "decide intentionally", not "fix". */
const TRAINING_CRAWLER_RULES = new Set(["geo-block-gptbot"]);

/** Site-wide checks (robots.txt, llms.txt, AI crawler access, entity signals): one fix, no URL list. */
function siteIssuePrompt(report: AuditReport, hint: AuditHint): LlmPromptDoc {
  const site = auditSite(report);
  const blocks: string[] = [
    mdTable(["Finding", "Severity", "Why it matters", "The audit's fix"], [[mdCell(hint.label), hint.severity, mdCell(hint.why, 400), mdCell(hint.how, 400)]]),
  ];
  if (/^geo-block|robots/.test(hint.id) && report.aiBots?.length) {
    blocks.push(
      "#### AI crawlers and what robots.txt lets them do",
      mdTable(
        ["Crawler", "Company", "Used for", "Critical", "Allowed now"],
        report.aiBots.map((b) => [mdCell(b.bot), mdCell(b.vendor), b.kind === "search" ? "AI search answers" : b.kind === "user" ? "fetches for a user's question" : "model training", yn(b.critical), yn(b.allowed)]),
      ),
    );
  }
  if (/llms/.test(hint.id) && report.llmsTxt) {
    blocks.push(`#### llms.txt today\n\n- /llms.txt found: ${yn(report.llmsTxt.found)}\n- Valid format: ${yn(report.llmsTxt.valid)}\n- /llms-full.txt found: ${yn(report.llmsTxt.fullFound)}`);
  }
  const training = TRAINING_CRAWLER_RULES.has(hint.id);
  const fileHint = training
    ? "the robots.txt lines for BOTH choices — allowing it, or keeping it blocked on purpose (with a comment saying so) — and the trade-off in two lines. This crawler only gathers model-training data; blocking it does not remove the site from AI search answers, so it is a business decision, not an error. Don't touch the rules for AI search crawlers"
    : /^geo-block|robots/.test(hint.id)
    ? "the exact robots.txt lines to add or change (keep any existing rules for other crawlers)"
    : /llms/.test(hint.id)
      ? "a complete llms.txt draft in the llmstxt.org format (H1 site name, a one-line summary in a blockquote, then sections of links with one-line descriptions) built from the site's main pages — or the corrections to the existing file. RanknestAI's llms.txt generator can also build it from a crawl"
      : /org-schema|sameas|entity/.test(hint.id)
        ? "an Organization JSON-LD block for the homepage with name, url, logo and sameAs links to the brand's official profiles (placeholders where you don't know them)"
        : "the exact pages or files to add, with draft content";

  const markdown = composePrompt({
    title: `${training ? "Decide on" : "Fix"} “${mdText(hint.label)}” on ${mdText(site, 80)}`,
    demo: report.demo,
    context: auditContext(report, [{ label: "Issue", value: `${hint.label} (${hint.severity}, site-wide)` }]),
    role: "a technical SEO who also handles AI-search (GEO) readiness",
    task: [`This is a site-wide finding, ${training ? "decided" : "fixed"} once for the whole site. Write ${fileHint}.`, "Then list how to check the change is live."],
    rules: [
      "Use placeholders like {BRAND_TWITTER_URL} for facts you don't have; never invent profiles, addresses or claims.",
      "Keep anything that already works; change only what the finding needs.",
    ],
    data: { summary: "The finding and the site facts the audit recorded.", count: 1, noun: ["site-wide finding", "site-wide findings"], blocks, empty: "" },
    output: ["1. The file or markup, in a code block, ready to paste.\n2. Where it goes (path or template).\n3. A one-line check for each change."],
    steps: [
      "Open the file the finding is about (https://your-site/robots.txt, /llms.txt) or the homepage template.",
      "Apply the change from the AI's answer (or the audit's fix above), keeping existing rules.",
      "Deploy, then load the file or view the page source to check it is live.",
      RECRAWL,
    ],
  });
  return promptDoc({ what: hint.label, site, sourceId: `audit:issue:${hint.id}`, markdown, count: 1 });
}

/* ───────────────────────────── all issues: the developer brief ───────────────────────────── */

/**
 * Every issue in one developer brief: a reference table of the issue codes, the site-wide
 * findings, then every page with at least one issue and its codes. Page-centric on purpose —
 * a 5,000-page site with 40 issue types stays one line per page instead of 40 URL lists.
 * `hintIds` limits it to the issue types the user filtered to on the Issues tab.
 */
export function buildAuditBriefPrompt(report: AuditReport, opts: { hintIds?: string[]; filterLabel?: string } = {}): LlmPromptDoc {
  const site = auditSite(report);
  const keep = opts.hintIds ? new Set(opts.hintIds) : null;
  const hints = report.hints
    .filter((h) => !keep || keep.has(h.id))
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.count - a.count || a.id.localeCompare(b.id));
  const pageHints = hints.filter((h) => !h.siteLevel);
  const siteHints = hints.filter((h) => h.siteLevel);
  const sevOf = new Map(hints.map((h) => [h.id, h.severity]));
  const codeOrder = new Map(hints.map((h, i) => [h.id, i]));

  const rows = report.pages
    .map((p) => {
      const ids = (p.issueIds ?? []).filter((id) => sevOf.has(id)).sort((a, b) => (codeOrder.get(a) ?? 0) - (codeOrder.get(b) ?? 0));
      const n = (s: Severity) => ids.filter((id) => sevOf.get(id) === s).length;
      return { p, ids, errors: n("error"), warnings: n("warning"), notices: n("notice") };
    })
    .filter((r) => r.ids.length)
    .sort((a, b) => b.errors - a.errors || b.warnings - a.warnings || b.notices - a.notices || a.p.url.localeCompare(b.p.url));
  const partial = pageHints.some((h) => h.count > 0 && !report.pages.some((p) => (p.issueIds ?? []).includes(h.id)));

  const blocks: string[] = [];
  if (hints.length) {
    blocks.push(
      `#### Issue reference (${num(hints.length)} issue types, most severe first)`,
      mdTable(
        ["Code", "Issue", "Severity", "Area", "Pages", "How to fix"],
        hints.map((h) => [`\`${h.id}\``, mdCell(h.label), h.severity, `${h.group === "geo" ? "GEO" : "SEO"} · ${h.category}`, h.siteLevel ? "site-wide" : num(h.count), mdCell(h.how, 300)]),
      ),
    );
  }
  if (siteHints.length) {
    blocks.push(`#### Site-wide findings (${num(siteHints.length)}) — fixed once, in config or a site file`, siteHints.map((h) => `- \`${h.id}\` ${mdText(h.label)} — ${mdText(h.how, 300)}`).join("\n"));
  }
  if (rows.length) {
    blocks.push(
      `#### Every page with an issue (${num(rows.length)}), most errors first`,
      mdTable(
        ["#", "URL", "Status", "Indexable", "Errors", "Warnings", "Notices", "Issue codes"],
        rows.map((r, i) => [String(i + 1), mdUrl(r.p.url), String(r.p.statusCode), yn(r.p.indexable), String(r.errors), String(r.warnings), String(r.notices), r.ids.map((id) => `\`${id}\``).join(" ")]),
      ),
    );
  }
  const count = rows.length + siteHints.length;

  const markdown = composePrompt({
    title: `Developer brief: fix ${num(hints.length)} issue type${hints.length === 1 ? "" : "s"} on ${mdText(site, 80)}`,
    demo: report.demo,
    context: auditContext(report, [
      { label: "Scope", value: opts.filterLabel ? `the issues shown with the filter “${opts.filterLabel}”` : "every issue the audit found" },
      { label: "Totals", value: `${num(report.counts.errors)} errors, ${num(report.counts.warnings)} warnings, ${num(report.counts.notices)} notices; ${num(rows.length)} pages with at least one issue in scope` },
    ]),
    role: "a technical SEO lead writing a work plan for a web developer and a content editor",
    task: [
      "Turn this audit into a prioritised work plan. Group the fixes by where they are made — server/CDN configuration, site-wide templates, and individual page content — because one template change can clear an issue on hundreds of pages.",
      "Order the tickets by impact: errors on indexable pages first, then anything affecting many pages, then the rest. Use the issue codes to refer to issues.",
    ],
    rules: [
      "Every issue code in the reference table ends up in exactly one ticket — nothing dropped, nothing double-counted.",
      "Prefer one template or config fix over many page edits whenever the URL pattern shows a shared cause.",
      "Be concrete: file, setting or page, and the exact change. No generic SEO advice.",
    ],
    data: {
      summary: partial
        ? "Some issues in this saved audit only kept a sample of their URLs (it predates complete per-page records) — re-run the audit for the full page list."
        : `The issue reference, the site-wide findings, then all ${num(rows.length)} pages with an issue and the codes each one has.`,
      count,
      noun: ["page or site-wide finding", "pages and site-wide findings"],
      countText: `${num(rows.length)} page${rows.length === 1 ? "" : "s"} with an issue and ${num(siteHints.length)} site-wide finding${siteHints.length === 1 ? "" : "s"}`,
      partial: partial
        ? `The page table is NOT complete: some issues in this saved audit only kept a sample of their URLs (it predates complete per-page records). The ${num(rows.length)} pages listed are the ones on record; re-run the audit for the rest.`
        : undefined,
      blocks,
      empty: "No issues in scope — this audit found nothing to fix here.",
    },
    output: [
      "1. A numbered list of tickets. For each: **Title**, **Severity**, **Where** (config / template / content), **Issue codes**, **Pages** (count, plus the URL pattern or the list), **Change** (exact), **Check** (how to confirm it is fixed).",
      "2. A table mapping every issue code to its ticket number:",
      "| Issue code | Ticket |\n| --- | --- |",
    ],
    steps: [
      "Fix the site-wide findings first (robots.txt, llms.txt, HTTPS/HSTS, compression) — each is one change.",
      "Sort the page table by issue code: when many URLs share a code and a URL pattern, it's a template fix — change the template once.",
      "Then work through errors on indexable pages one by one (the top of the page table).",
      "Leave notices for last; some are deliberate (a noindexed utility page).",
      "Re-run the Site Audit in RanknestAI and compare Site Health and the error count with this report.",
    ],
  });
  // A filtered brief gets its own name, so it doesn't sit in Downloads and the Library as a twin of the full one.
  const what = opts.hintIds ? `Site audit developer brief (${oneLine(opts.filterLabel) || "filtered"})` : "Site audit developer brief";
  return promptDoc({ what, site, sourceId: opts.hintIds ? "audit:brief:filtered" : "audit:brief", markdown, count });
}

/* ───────────────────────────── images: alt text ───────────────────────────── */

/** "/img/team-photo_2024.jpg" → "team photo 2024" — a hint for the writer, never the alt text itself. */
function fileHint(src: string): string {
  if (/^data:/i.test(src)) return "";
  try {
    const last = decodeURIComponent(new URL(src).pathname.split("/").pop() ?? "");
    return last.replace(/\.[a-z0-9]+$/i, "").replace(/[-_.]+/g, " ").trim();
  } catch {
    return "";
  }
}

/**
 * Alt text for every image the audit saw without it (alt missing or empty). Images are listed by
 * how many pages use them — fixing a logo or a shared banner fixes it everywhere. The audit keeps
 * the 2,000 most-used images; when the site had more, the file says how many are not listed,
 * and the page list (complete) shows where they are.
 */
export function buildAltTextPrompt(report: AuditReport): LlmPromptDoc {
  const site = auditSite(report);
  const images = report.images ?? { total: 0, missingAlt: 0, emptyAlt: 0, rows: [] };
  // Relative srcs ("/hero.png", "//cdn…") are resolved against the page they were found on.
  const rows = images.rows
    .filter((r) => r.missingAlt)
    .map((r) => ({ ...r, src: absoluteUrl(r.src, r.firstSeenOn) }))
    .sort((a, b) => b.uses - a.uses || a.src.localeCompare(b.src));
  const notStored = Math.max(0, images.missingAlt - rows.length);
  const pages = report.pages.filter((p) => (p.issueIds ?? []).includes("img-alt-missing")).sort(byImportance);
  const count = rows.length || pages.length;

  return withParts(rows.length, ROWS_PER_PART, (part) => {
    const slice = part ? rows.slice(part.from, part.to) : rows;
    const first = part?.from ?? 0;
    const blocks: string[] = [];
    if (slice.length) {
      blocks.push(
        `#### Images without alt text (${num(rows.length)}), most-used first`,
        mdTable(
          ["#", "Image", "Alt now", "Used on", "First seen on", "File name says"],
          slice.map((r, i) => [String(first + i + 1), mdUrl(r.src), r.alt === null ? "missing" : "empty (alt=\"\")", `${num(r.uses)} page${r.uses === 1 ? "" : "s"}`, mdUrl(r.firstSeenOn), mdCell(fileHint(r.src), 80)]),
        ),
      );
    }
    if (pages.length && (!part || part.index === part.total)) {
      blocks.push(
        `#### Pages with at least one image missing alt text (${num(pages.length)})`,
        mdTable(["URL", "Title"], pages.map((p) => [mdUrl(p.url), mdQuote(p.title, 160)])),
      );
    }
    const markdown = composePrompt({
      title: `Write alt text for ${num(rows.length)} image${rows.length === 1 ? "" : "s"} on ${mdText(site, 80)}`,
      demo: report.demo,
      part,
      context: auditContext(report, [
        { label: "Images seen", value: `${num(images.total)} unique images; ${num(images.missingAlt)} without alt text (${num(images.emptyAlt)} of them with an empty alt="")` },
        ...(notStored ? [{ label: "Not listed", value: `${num(notStored)} more images without alt text — the audit keeps the 2,000 most-used images. The page list at the end is complete, so those images are on the listed pages` }] : []),
      ]),
      role: "an accessibility-minded content editor who writes alt text",
      task: [
        "Write alt text for every image in section 4. Alt text tells a screen-reader user — and a search engine — what the image shows and why it is on the page.",
        "If you can open the image URL, look at it before writing. If you can't, write a draft from the file name and the page it appears on, and mark it **[check]**: a guess must never pass as a description.",
        "Decorative images (spacers, background flourishes, icons next to a text label) should keep an empty alt=\"\" — mark them “decorative”.",
      ],
      rules: [
        "Under 125 characters. Describe the content, not “image of…”. Include text that appears in the image.",
        "Logos: the company name (“Acme logo” only if the word logo matters in context). Product photos: product name and the visible variant.",
        "No keyword stuffing. One honest description per image.",
      ],
      data: {
        summary: rows.length
          ? `${num(rows.length)} images without alt text, most-used first (one fix covers every page that uses the image), then every page that has such an image.`
          : `No stored image rows are missing alt text${pages.length ? `, but ${num(pages.length)} pages have one — re-run the audit to list the images` : ""}.`,
        count,
        noun: rows.length ? ["image", "images"] : ["page", "pages"],
        partial: notStored
          ? `The image list is NOT complete: the audit keeps the 2,000 most-used images, so ${num(rows.length)} of the ${num(images.missingAlt)} images without alt text are listed and ${num(notStored)} are not. The page list at the end is complete — the unlisted images are on those pages.`
          : undefined,
        blocks,
        empty: "Every image the audit saw has alt text. Nothing to fix.",
      },
      output: [
        "One table, same order as section 4:",
        "| # | Image | Alt text | Decorative? | Seen or guessed |\n| --- | --- | --- | --- | --- |",
        'Write the alt text exactly as it should go in the attribute, without quotes; for decorative images write `""`.',
      ],
      steps: [
        "Start with the images used on the most pages — a shared logo or banner fixes many pages at once (usually in the theme or header settings).",
        "In your CMS media library (WordPress Media → Alt Text, Shopify Files/product media → Alt text, Webflow asset settings), paste the alt text for each image.",
        "Images hard-coded in templates need the alt attribute added in the template HTML.",
        "Leave alt=\"\" on purely decorative images.",
        RECRAWL,
      ],
    });
    return promptDoc({ what: "Image alt text", site, sourceId: "audit:images:alt", markdown, count });
  });
}
