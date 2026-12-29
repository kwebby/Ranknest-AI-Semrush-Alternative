import type { LlmsPage, LlmsResult, LlmsSource, PageMeta } from "./types";

/**
 * Turning a crawl into a spec-compliant llms.txt.
 *
 * Sections come from the first path segment: known segments map to the canonical
 * llms.txt headings, anything else becomes a Title Case section of its own.
 * "optional" rules (legal, blog, changelog, archive) are collected under
 * "## Optional", which is what the spec reserves for skippable material.
 */

interface SectionRule {
  match: RegExp;
  name: string;
  optional?: boolean;
}

const SECTION_RULES: SectionRule[] = [
  { match: /^(docs?|documentation|reference|manual)$/, name: "Docs" },
  { match: /^(guides?|tutorials?|learn|getting-started|how-to)$/, name: "Guides" },
  { match: /^(api|apis|developers?|dev)$/, name: "API" },
  { match: /^(examples?|samples?|demos?|templates?)$/, name: "Examples" },
  { match: /^(products?|features?|solutions?|platform)$/, name: "Products" },
  { match: /^(pricing|plans?)$/, name: "Pricing" },
  { match: /^(use-?cases?|customers?|case-?stud(y|ies)|success)$/, name: "Use Cases" },
  { match: /^(faqs?|help|support)$/, name: "Support" },
  { match: /^(about|company|team|careers?|jobs|story|contact|contact-us)$/, name: "Company" },
  {
    match: /(privacy|terms|refund|legal|cookies?|gdpr|dmca|disclaimer|compliance)/,
    name: "Legal & Trust",
    optional: true,
  },
  { match: /^(blog|news|articles?|posts?|insights?|resources?)$/, name: "Blog", optional: true },
  { match: /^(changelog|releases?|updates?|whats-?new)$/, name: "Changelog", optional: true },
  { match: /^(tags?|categor(y|ies)|author|page|archive)$/, name: "Archive", optional: true },
];

const SECTION_ORDER = [
  "Overview",
  "Docs",
  "Guides",
  "API",
  "Examples",
  "Products",
  "Pricing",
  "Use Cases",
  "Support",
  "Company",
  "Blog",
  "Changelog",
  "Legal & Trust",
  "Archive",
];

const sectionRank = (name: string) => {
  const i = SECTION_ORDER.indexOf(name);
  return i === -1 ? SECTION_ORDER.length : i;
};

/** "Quickstart — Acme Docs" → "Quickstart" (drops the trailing brand suffix). */
export const cleanTitle = (title: string, fallback: string) =>
  title.replace(/\s*[|\-–—:·»]\s*[^|\-–—:·»]*$/, "").trim() || title.trim() || fallback;

/** First real sentence, or a 160-char slice when there isn't one. */
export const firstSentence = (text: string) => {
  const match = text
    .replace(/\s+/g, " ")
    .trim()
    .match(/^.{20,180}?[.!?](\s|$)/);
  return (match ? match[0] : text.slice(0, 160)).trim();
};

function pathSegments(url: string): string[] {
  try {
    return new URL(url).pathname.split("/").filter(Boolean);
  } catch {
    return [];
  }
}

function sectionFor(url: string): { name: string; optional: boolean } {
  const segments = pathSegments(url);
  if (segments.length === 0) return { name: "Overview", optional: false };
  const first = segments[0].toLowerCase();
  for (const rule of SECTION_RULES) if (rule.match.test(first)) return { name: rule.name, optional: !!rule.optional };
  return {
    name:
      segments[0]
        .replace(/[-_]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .trim() || "Pages",
    optional: false,
  };
}

export function buildResult({
  domain,
  source,
  metas,
  totalUrls,
}: {
  domain: string;
  source: LlmsSource;
  metas: PageMeta[];
  totalUrls: number;
}): LlmsResult {
  const ok = metas.filter((m) => m.status >= 200 && m.status < 300 && m.title);
  // The shortest URL is almost always the home page — used for the H1 and blockquote.
  const home = [...ok].sort((a, b) => a.url.length - b.url.length)[0];
  const siteName = home ? cleanTitle(home.title, domain) : domain;
  const summary = home?.description
    ? firstSentence(home.description)
    : `${siteName} — see the sections below for key pages.`;

  const seen = new Set<string>();
  const pages: LlmsPage[] = [];
  for (const meta of ok) {
    const key = meta.url.replace(/\/$/, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const { name, optional } = sectionFor(meta.url);
    const description = (meta.description || firstSentence(meta.excerpt) || "").trim();
    pages.push({
      url: meta.url,
      title: cleanTitle(meta.title, domain),
      description: description.slice(0, 200),
      section: name,
      include: true,
      optional,
      excerpt: meta.excerpt,
      wordCount: meta.wordCount,
    });
  }

  pages.sort((a, b) => (a.url === home?.url ? -1 : +(b.url === home?.url)) || b.wordCount - a.wordCount);

  const sectionOrder = [...new Set(pages.filter((p) => !p.optional).map((p) => p.section))].sort(
    (a, b) => sectionRank(a) - sectionRank(b) || a.localeCompare(b),
  );

  return {
    domain,
    source,
    generatedAt: new Date().toISOString(),
    totalUrls,
    fetched: metas.length,
    aiEnhanced: false,
    siteName,
    summary,
    intro: "",
    sectionOrder,
    pages,
  };
}

/**
 * The links file and the full-text file are built in lib/llms/text, which AI chat's llms_read uses
 * too, so chat reads exactly the file the page downloads.
 */
export { buildLlmsFullTxt, buildLlmsTxt } from "@/lib/llms/text";

/** Sample output so the screen is never empty before the first real crawl. */
export function demoResult(input: string): LlmsResult {
  const domain =
    (input || "acme.com")
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "")
      .replace(/^www\./, "") || "acme.com";
  const base = `https://${domain}`;
  const page = (path: string, title: string, description: string, wordCount = 600): PageMeta => ({
    url: base + path,
    status: 200,
    title,
    description,
    excerpt: description + " " + "Lorem ipsum dolor sit amet, ".repeat(8),
    wordCount,
  });

  const metas: PageMeta[] = [
    page(
      "/",
      "Acme — Project Management for Teams",
      "Acme is a project management platform that helps teams plan sprints, track work, and ship faster.",
      1200,
    ),
    page(
      "/docs/quickstart",
      "Quickstart — Acme Docs",
      "Get up and running with Acme in five minutes: create a project, invite your team, and run your first sprint.",
    ),
    page("/docs/projects", "Projects — Acme Docs", "How projects, boards, and workspaces are structured in Acme."),
    page(
      "/docs/automations",
      "Automations — Acme Docs",
      "Automate repetitive workflows with rules, triggers, and actions.",
    ),
    page(
      "/guides/sprint-planning",
      "Sprint Planning Guide",
      "A step-by-step guide to planning an effective sprint with your team.",
    ),
    page("/guides/retrospectives", "Running Retrospectives", "Facilitate retrospectives that surface real improvements."),
    page(
      "/api/reference",
      "API Reference",
      "Complete REST API reference for the Acme platform, including auth and rate limits.",
    ),
    page("/api/webhooks", "Webhooks", "Subscribe to events and receive real-time updates via webhooks."),
    page("/products/boards", "Boards", "Visual kanban boards to manage work in progress."),
    page("/products/timeline", "Timeline", "Plan and visualize project timelines and dependencies."),
    page("/pricing", "Pricing", "Simple per-seat pricing for teams of every size."),
    page("/use-cases/agile", "Agile Teams", "How agile software teams use Acme to ship on cadence."),
    page("/about", "About Acme", "Our mission, team, and story."),
    page("/blog/2026-product-updates", "2026 Product Updates", "Everything we shipped this year.", 800),
    page("/blog/remote-work", "The State of Remote Work", "Survey data on distributed team productivity.", 900),
    page("/changelog", "Changelog", "Release notes and product changes."),
  ];

  const result = buildResult({ domain, source: "crawl", metas, totalUrls: metas.length });
  result.intro =
    "Acme is built for product and engineering teams. The pages below cover getting started, core concepts, the API, and product capabilities.";
  return result;
}

/** "sc-domain:example.com" / "https://www.example.com/" → "example.com" */
export const normalizeDomain = (value: string) =>
  value
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/^www\./, "")
    .trim()
    .toLowerCase();
