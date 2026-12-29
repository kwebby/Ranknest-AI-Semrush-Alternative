/**
 * Catalog entries for the "brand" tool family — Brand Voice: read, edit, lint, build, formats.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../brand.ts.
 *
 * Every one works on the Brand Voice of the property this chat is about (ctx.siteUrl), never one
 * the model names. Colours and fonts are read-only here, as on the page: a rebuild re-scrapes them.
 */

import type { ToolMeta } from "../types";

export const BRAND_META: ToolMeta[] = [
  {
    name: "brand_voice_read",
    label: "Read Brand Voice",
    description:
      "Read this property's Brand Voice: the voice summary, tone, person, casing, sentence shape, emoji policy, do and don't rules, sample headlines, the blocked and allowed words, the content formats by name, a colour and font summary, and whether AI writing uses it. Use before editing it, or when the user asks how their brand sounds. Free.",
    group: "create",
    icon: "BookOpen",
    navHref: "/brand-voice",
    propertyScoped: true,
  },
  {
    name: "brand_voice_update",
    label: "Edit Brand Voice",
    description:
      "Change this property's Brand Voice: its name, voice fields (summary, tone, person, casing, sentence shape, emoji, do, don't, headlines; lists replace the old list), blocked words (block_add, block_remove, allowed_remove) and whether AI writing uses the voice and the blocked words. The user approves a before/after card first. Colours and fonts cannot be edited (a rebuild re-scrapes them).",
    group: "create",
    icon: "PenLine",
    navHref: "/brand-voice",
    propertyScoped: true,
  },
  {
    name: "brand_formats",
    label: "Content formats",
    description:
      "The content formats AI Flow writes into for this property (section skeletons: kind, heading, guidance, minimum words). list shows them (free). upsert adds a format or replaces one with the same id or name, after the user approves it on a card.",
    group: "create",
    icon: "ListTree",
    navHref: "/brand-voice",
    propertyScoped: true,
  },
  {
    name: "brand_lint",
    label: "Check robotic words",
    description:
      "Check text (or an AI Flow doc by its #number) for robotic, AI-sounding words and structural tells, against this property's blocked words when its Brand Voice has a list, else the built-in list. Returns each hit with its count and the density per 1,000 words. Free.",
    group: "create",
    icon: "SearchCheck",
    navHref: "/brand-voice",
    propertyScoped: false,
  },
  {
    name: "brand_voice_build",
    label: "Build Brand Voice",
    description:
      "Build or rebuild this property's Brand Voice from its live site: captures colours, fonts and tokens, reads the homepage copy and writes the voice rules with the user's AI model (asked first). A rebuild replaces the voice rules, colours and fonts but keeps the user's own words, formats and switches. Takes a minute or two; call job_wait if it is still running.",
    group: "create",
    icon: "Sparkles",
    navHref: "/brand-voice",
    propertyScoped: true,
    cost: "ai",
    long: true,
    companions: ["job_wait", "brand_voice_read"],
  },
];
