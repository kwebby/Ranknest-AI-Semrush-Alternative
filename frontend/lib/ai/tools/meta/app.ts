/**
 * Catalog entries for the "app" tool family — App status and app guide.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../app.ts.
 *
 * Both are free and read-only, and both exist so the model stops guessing: app_status answers
 * "why isn't X working / what's set up" from the app's own checks, and app_guide answers "where is
 * X" from the sidebar and Settings index (lib/nav.ts) instead of an invented "Settings → X" path.
 */

import type { ToolMeta } from "../types";

export const APP_META: ToolMeta[] = [
  {
    name: "app_status",
    label: "App status",
    description:
      "What is set up and working in RanknestAI right now, read-only: database, advanced crawler, AI source and model (and plan sign-in), which provider keys are set (set or not set only, never values), Google Search Console and Analytics access, this property's last sync, backups, storage, knowledge base, Brand Voice, app version. Every problem names the exact page that fixes it. Use it for \"why isn't X working\" or \"what's connected\" instead of guessing. area narrows it: ai, data, google, crawler, backups, storage, kb, brand. Free.",
    group: "plan",
    icon: "Gauge",
    navHref: "/settings/system",
    propertyScoped: false,
  },
  {
    name: "app_guide",
    label: "App guide",
    description:
      "Where things live in RanknestAI: every sidebar page and Settings section with its path and what it is for, what AI chat can do (its tools) and what it never does (keys, deleting data, switching property, installs, publishing). Pass question (e.g. \"where do I add my OpenAI key\") for the best matches only. Use it before telling the user where something is: never invent a page or a Settings path. Free.",
    group: "plan",
    icon: "ListTree",
    navHref: "/dashboard",
    propertyScoped: false,
  },
];
