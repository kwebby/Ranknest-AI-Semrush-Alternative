/**
 * Catalog entries for the "aivis" tool family — AI Visibility tracking: the property's keywords
 * checked on Google AI Mode, AI Overviews, ChatGPT and Gemini (Claude and Perplexity optional).
 * Client-safe (the chat UI imports the catalog): metadata only. Spread into AI_TOOLS by ../catalog.ts;
 * the implementations live in ../aivis.ts.
 *
 * What spends: ai_visibility_check (DataForSEO, queued; the user picks the top N or all keywords on
 * one card showing both prices, and approves it). Reading the saved report and searching the local
 * mentions database are free.
 */

import type { ToolMeta } from "../types";

export const AIVIS_META: ToolMeta[] = [
  {
    name: "ai_visibility_check",
    label: "Check AI visibility of keywords",
    description:
      "Check the property's Search Console keywords on Google AI Mode, AI Overviews, ChatGPT and Gemini (claude, perplexity optional): cited, named or absent, position, competitors cited. One card prices the top N by impressions (top, default 100) next to all of them; the user picks and is asked first. Skips keywords already checked unless recheck=checked (recheck=changed: impressions moved). queue standard (default) or priority; branded; min_impressions; location/language. Refused when the DataForSEO balance is short. Long: returns a jobId for job_wait (kind aivis); ai_visibility_report reads it.",

    group: "geo",
    icon: "ScanEye",
    navHref: "/geo/ai-visibility",
    propertyScoped: true,
    cost: "dataforseo",
    long: true,
    companions: ["job_wait", "ai_visibility_report"],
  },
  {
    name: "ai_visibility_report",
    label: "AI visibility report",
    description:
      "Read the property's latest AI Visibility tracking run, free: per platform how many keywords cite the site (named, absent, no answer, average position, share of citations), the domains AI cites most, the gap list (competitor cited, the site not), the site's cited pages, keywords it ranks top 10 for but no AI cites, ChatGPT's fan-out queries as content ideas, the trend, the mentions on file (AI Visibility → Mentions), and progress when a run is still going. limit (default 10, max 50) per list. When nothing was checked yet, ai_visibility_check runs one (asked first).",
    group: "geo",
    icon: "BarChart3",
    navHref: "/geo/ai-visibility",
    propertyScoped: true,
  },
  {
    name: "mentions_search",
    label: "Search your mentions",
    description:
      "Answer \"where am I mentioned for X?\" from the property's local mentions database, free: every prompt where an AI answer cited or named the site, as its keyword checks, Get fan-out, AI Responses and the SERP AI Mode view found them, and rows fetched from the AI mentions database. query (plain words over the prompt, cited page, excerpt, platform and source; empty lists the most recent), limit (default 15, max 50). Says how many match and when each was last seen. Read-only; spends nothing.",
    group: "geo",
    icon: "AtSign",
    navHref: "/geo/ai-visibility/mentions",
    propertyScoped: true,
  },
];
