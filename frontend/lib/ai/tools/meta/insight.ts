/**
 * Catalog entries for the "insight" tool family — GA4 traffic, indexation diagnosis, Search Console refresh and hourly.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../insight.ts.
 */

import type { ToolMeta } from "../types";

export const INSIGHT_META: ToolMeta[] = [
  {
    name: "ga_traffic",
    label: "Google Analytics traffic",
    description:
      "Google Analytics 4 traffic for the selected property over a date range (7d, 28d, 90d, 180d, 365d, 480d; default 28d) against the period before. view: overview (sessions, users, engagement, key events, channels, Search Console clicks), ai (visits from AI assistants such as ChatGPT, Perplexity, Gemini, Copilot and Claude: sessions, engaged sessions, key events, landing pages, how each was detected), social, referral, channels, or pages (landing pages of AI, social and referral visits). Free, read-only.",
    group: "reports",
    icon: "BarChart3",
    navHref: "/reports/ai-traffic",
    propertyScoped: true,
  },
  {
    name: "indexation_diagnose",
    label: "Why not indexed?",
    description:
      "Why isn't this page indexed? Crawls one page of the selected property and gives the likely reasons and prioritised fixes, from what Google last reported for it (coverage, canonical, robots) and what the page shows (status, noindex, canonical, word count). Uses no URL Inspection quota. With an AI model set up the diagnosis uses the user's AI model, so the user is asked first; without one it uses the built-in checks, free. Pages of this chat's property only.",
    group: "reports",
    icon: "ScanSearch",
    navHref: "/reports/indexation",
    propertyScoped: true,
    // Free in the catalog: the indexed, saved-diagnosis and no-AI-model paths spend nothing. The AI
    // diagnosis asks on its own card (askToSpend), and an approved one counts toward the answer's
    // paid calls like any spend a free tool asks for (lib/ai/agent/loop.ts).
  },
  {
    name: "gsc_refresh",
    label: "Refresh Search Console",
    description:
      "Sync the selected property's Search Console data from Google now instead of waiting for the daily sync, and rebuild what is read from it (Performance, The Strikers, Get More Clicks, Search Trends, Cannibalization, Rank Higher). Says how far the data reaches before and after. Free: Google's API, no credits. Use only when the user asks for fresh Search Console data.",
    group: "reports",
    icon: "RefreshCw",
    navHref: "/dashboard/performance",
    propertyScoped: true,
  },
  {
    name: "gsc_hourly",
    label: "Hourly search traffic",
    description:
      "Search clicks and impressions hour by hour for the selected property over the last 24h, 48h, 7d or 10d (default 24h). Google publishes hourly data a few hours late: hours it is still collecting are marked partial and are not a drop in traffic. Google Search Console, free.",
    group: "reports",
    icon: "Clock",
    navHref: "/dashboard/performance",
    propertyScoped: true,
  },
];
