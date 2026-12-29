/**
 * Turn fetched page metadata into an llms.txt document.
 *
 * The whole job is grouping: llms.txt wants a handful of named sections with the most
 * useful pages first, so we bucket by the FIRST path segment against a rule table,
 * order the buckets by a fixed editorial priority (Docs before Blog, Legal last), and
 * push archive-ish buckets into the "Optional" half of the spec.
 *
 * Pure/synchronous — no network, no AI. lib/llms/ai.ts optionally rewrites the summary
 * afterwards.
 */

import type { LlmsDoc, LlmsPage, LlmsSource, PageMeta } from "./types";

interface SectionRule {
  match: RegExp;
  name: string;
  /** Listed under llms.txt "## Optional" — useful, but not what an LLM should read first. */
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
    // Unanchored on purpose: legal pages hide at /legal/privacy, /en/terms, /p/gdpr…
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

/** Unknown sections sort last (index === length), then alphabetically. */
const sectionRank = (name: string): number => {
  const i = SECTION_ORDER.indexOf(name);
  return i === -1 ? SECTION_ORDER.length : i;
};

/** Strip the site-name suffix sites append to every <title> ("Pricing | Acme" → "Pricing"). */
const cleanTitle = (title: string, fallback: string): string =>
  title.replace(/\s*[|\-–—:·»]\s*[^|\-–—:·»]*$/, "").trim() || title.trim() || fallback;

/** First complete sentence of reasonable length, else a hard 160-char clip. */
const firstSentence = (text: string): string => {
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

  const head = segments[0].toLowerCase();
  for (const rule of SECTION_RULES) {
    if (rule.match.test(head)) return { name: rule.name, optional: !!rule.optional };
  }
  // No rule matched — title-case the segment and use it as its own section.
  return {
    name:
      segments[0]
        .replace(/[-_]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .trim() || "Pages",
    optional: false,
  };
}

export interface BuildLlmsInput {
  domain: string;
  source: LlmsSource;
  metas: PageMeta[];
  totalUrls: number;
}

export function buildLlmsDoc(input: BuildLlmsInput): LlmsDoc {
  const { domain, source, metas, totalUrls } = input;

  const ok = metas.filter((m) => m.status >= 200 && m.status < 300 && m.title);
  // Shortest URL ≈ the homepage — the best source for the site name and summary.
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

  // Homepage first, then the meatiest pages — word count is the best proxy for depth.
  pages.sort(
    (a, b) =>
      (a.url === home?.url ? -1 : Number(b.url === home?.url)) || b.wordCount - a.wordCount,
  );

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
