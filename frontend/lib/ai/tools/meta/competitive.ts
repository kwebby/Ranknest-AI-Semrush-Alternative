/**
 * Catalog entries for the "competitive" tool family — Backlink and competitor tables, keyword filters, SERP AI read, auto-link, Sheets export.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../competitive.ts.
 */

import type { ToolMeta } from "../types";

export const COMPETITIVE_META: ToolMeta[] = [
  {
    name: "backlinks_list",
    label: "Backlink tables",
    description:
      "The Backlink Analyzer's tables for a domain (default: the chat's property), subdomain or exact URL (mode): view backlinks (each link: source page, target, anchor, dofollow, DR, spam, first/last seen; filter all, dofollow, toxic = spam ≥ 30, new, lost, broken, editorial), referring_domains, networks (subnets, PBN risk), anchors (over-optimised flags) or pages (most-linked pages). order; limit = rows listed (default 30, max 100), export_table saves the whole table. One DataForSEO Backlinks call; the user is asked first.",
    group: "seo",
    icon: "Waypoints",
    navHref: "/seo/backlinks",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "backlinks_gap_pages",
    label: "Backlink Gap (pages)",
    description:
      "Page-level backlink gap: the exact pages that link to competitors but not to you (default: the chat's property), strongest first — the linking URL, its domain, anchor, dofollow, domain and page rank, spam, first seen and which competitors it links to (backlinks_gap lists whole domains). compare: true adds you and the competitors side by side (DR, backlinks, referring domains, spam) for 4 more bulk calls. limit (default 30, max 100). One DataForSEO Backlinks call (+4 with compare); the user is asked first.",
    group: "seo",
    icon: "Waypoints",
    navHref: "/seo/backlinks",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "domain_keywords",
    label: "Competitor keywords",
    description:
      "Competitor Analysis' tables for any domain (default: the chat's property): view keywords (organic keywords with position, change, volume, KD, intent, SERP features, ranking URL, traffic; filter all, top3, new, improved, declined, lost), pages (top pages by traffic), subdomains or competitors (domains sharing its keywords). page_url lists the keywords one page ranks for. limit = rows listed (default 30, max 100); location (country) and language (code), default United States / en. DataForSEO Labs calls; the user is asked first.",
    group: "seo",
    icon: "Globe",
    navHref: "/seo/domain",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "domain_compare",
    label: "Compare domains",
    description:
      "Compare 2-5 domains side by side, as Competitor Analysis' Compare tab: organic traffic and keywords, paid traffic and keywords, authority, backlinks and referring domains, and who leads each. With one domain it is compared with the chat's property. location (country) and language (code), default United States / en. Four DataForSEO calls (traffic estimation, ranks, backlinks, referring domains); the user is asked first.",
    group: "seo",
    icon: "BarChart3",
    navHref: "/seo/domain",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "serp_analyze_ai",
    label: "SERP AI analysis",
    description:
      "The SERP Analyzer's AI read of a results page: the dominant intent, what it takes to compete, facts the results mention, related searches, 20 topic ideas and social post ideas. A SERP saved in the page's History in the last day is read free (refresh pays for a new one), else one is run (one DataForSEO SERP call); then three calls to the user's AI model. A saved AI read answers free. engine (default google; ai_mode = Google AI Mode, device desktop or mobile), location (country) and language (code), default United States / en. Each spend is asked first.",
    group: "seo",
    icon: "SearchCheck",
    navHref: "/seo/serp-analyzer",
    propertyScoped: false,
    cost: "ai",
  },
  {
    name: "internal_links_autolink",
    label: "AI auto-link",
    description:
      "Suggest internal links for an article, as the Internal Links page's AI auto-link: url (a public article, read like fetch_url) or flow (an AI Flow document of this property, #seq or id). Per paragraph, candidate pages come from the property's knowledge base and the user's AI model picks up to max_per_paragraph (1-2, default 2) anchors; only words already in the paragraph and knowledge-base URLs are kept. Returns the suggestions; nothing is changed (flow_add_links puts links in a Flow draft). The AI model is asked first.",
    group: "seo",
    icon: "Network",
    navHref: "/seo/internal-links",
    propertyScoped: true,
    cost: "ai",
  },
  {
    name: "export_sheet",
    label: "Export to Google Sheets",
    description:
      "Export a table to a new Google Sheet in the user's connected Google account: the full table behind the latest result of a tool used earlier in this chat (from_tool, as export_table takes it; section for audit_report) or a table you write as CSV (csv). It creates a file in the user's Google Drive, so the user approves it first on a card naming the sheet and the account. Needs Google connected with Sheets access (Properties). Returns the sheet's link. Sample (demo) results cannot be exported.",
    group: "create",
    icon: "FileSpreadsheet",
    navHref: "/properties",
    propertyScoped: false,
    creates: true,
  },
];
