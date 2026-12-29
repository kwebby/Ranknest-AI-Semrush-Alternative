/**
 * Catalog entries for the "jobsx" tool family — Start the jobs job_wait follows: internal links, knowledge base sync, llms.txt saved files.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../jobsx.ts.
 *
 * A knowledge-base sync is the one bulk embedding spend (`embeddings`: every new or changed page is
 * embedded on the user's OpenAI/OpenRouter key), so it asks first; searching the knowledge base
 * and Brain recall embed one query and stay free.
 */

import type { ToolMeta } from "../types";

export const JOBSX_META: ToolMeta[] = [
  {
    name: "kb_sync",
    label: "Sync knowledge base",
    description:
      "Sync this property's Knowledge Base (what search_knowledge_base answers from): reads the site's pages from its sitemaps and Search Console, plus any add_urls / add_sitemaps (only_these_urls: just those, nothing removed), and embeds each new or changed page with the user's OpenAI/OpenRouter key — asked first, with a page estimate. force re-embeds unchanged pages; max_pages caps it (default 500). Joins a sync already running. Returns a jobId for job_wait; kb_status reads the result.",
    group: "kb",
    icon: "BookOpen",
    navHref: "/kb",
    propertyScoped: true,
    cost: "embeddings",
    long: true,
    companions: ["job_wait", "kb_status"],
  },
  {
    name: "kb_status",
    label: "Knowledge base status",
    description:
      "This property's Knowledge Base at a glance: pages, passages and tokens indexed, when a page was last indexed, whether an embeddings key is set, and the newest sync since the app started (running with its progress, finished with pages added, updated, skipped and removed, or failed). Free, read-only.",
    group: "kb",
    icon: "BookOpen",
    navHref: "/kb",
    propertyScoped: true,
  },
  {
    name: "internal_links_start",
    label: "Run Internal Links",
    description:
      "Start a new Internal Links analysis of this property: crawls its pages from source gsc (Search Console's indexed pages, the default), sitemap, or kb (the Knowledge Base's pages) and builds the link graph, orphan and weak pages and link suggestions. Free (it crawls the user's own site), no card; joins an analysis already running. Takes minutes: returns a jobId for job_wait, then internal_links reads the result.",
    group: "seo",
    icon: "Network",
    navHref: "/seo/internal-links",
    propertyScoped: true,
    long: true,
    companions: ["job_wait", "internal_links"],
  },
  {
    name: "llms_list",
    label: "Saved llms.txt files",
    description:
      "List this property's saved llms.txt files, its own site first: domain, site name, pages listed, URLs found, source, whether AI summaries were written, the daily refresh (on or off, last run), when it was saved, and the id llms_read, llms_refresh and llms_schedule take. Free, read-only.",
    group: "create",
    icon: "FileCode",
    navHref: "/ai/llms-txt",
    propertyScoped: false,
    companions: ["llms_read"],
  },
  {
    name: "llms_refresh",
    label: "Re-sync llms.txt",
    description:
      "Re-sync one saved llms.txt of this property (by domain or id) with the settings it was saved with, like the llms.txt page's Sync button: reads the site's pages again and saves a new run. Uses the user's AI model only when those settings write AI summaries — then it is asked first; otherwise free. Can take minutes; call job_wait if it is still running.",
    group: "create",
    icon: "RefreshCw",
    navHref: "/ai/llms-txt",
    propertyScoped: false,
    cost: "ai",
    long: true,
    creates: true,
    companions: ["job_wait", "llms_read"],
  },
  {
    name: "llms_schedule",
    label: "llms.txt daily refresh",
    description:
      "Turn the daily refresh of one saved llms.txt of this property (by domain or id) on or off with daily true or false. A standing setting: the user approves it on a card first. The refresh runs only while the app is open. A file whose saved settings write AI summaries is not scheduled from chat, since every refresh would spend with nobody asked.",
    group: "create",
    icon: "Clock",
    navHref: "/ai/llms-txt",
    propertyScoped: false,
    companions: ["llms_list"],
  },
];
