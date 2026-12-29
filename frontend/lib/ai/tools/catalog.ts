/**
 * The AI chat tool catalog — metadata only, no implementations.
 *
 * Imported by BOTH the chat UI (to render @-mention chips and tool result headers) and
 * the server registry, so it must stay free of server-only imports. `description` is
 * what the model actually sees, so wording here is behaviour, not documentation.
 *
 * `cost` is what a call spends: the DataForSEO-backed lookups say so, and
 * runTool asks the user before running them. X Master's tools stay out of the @ menu (`menu:
 * false`): they cost X data credits or belong to X Master chats. `companions` are
 * the free tools a tool's result sends the model to next (audit_start → job_wait, audit_report):
 * a turn narrowed to an @-mentioned tool offers them too, or the work it started never comes back.
 */

import type { ToolMeta } from "./types";
import { GOOGLE_AI_MODE_PRICE, usd } from "@/lib/dataforseo/prices";
import { PLANNER_META } from "./meta/planner";
import { DOCS_META } from "./meta/docs";
import { INSIGHT_META } from "./meta/insight";
import { JOBSX_META } from "./meta/jobsx";
import { XDRAFTS_META } from "./meta/xdrafts";
import { BRAND_META } from "./meta/brand";
import { FLOWEDIT_META } from "./meta/flowedit";
import { FLOWIMAGES_META } from "./meta/flowimages";
import { CREATIVE_META } from "./meta/creative";
import { GEOX_META } from "./meta/geox";
import { AIVIS_META } from "./meta/aivis";
import { FANOUT_META } from "./meta/fanout";
import { COMPETITIVE_META } from "./meta/competitive";
import { TRENDS_META } from "./meta/trends";
import { APP_META } from "./meta/app";
import { SCHEDULE_META } from "./meta/schedule";
import { CHATRUN_META } from "./meta/chatrun";
import { LOCAL_META } from "./meta/local";

export const AI_TOOLS: ToolMeta[] = [
  {
    name: "backlinks_overview",
    label: "Backlink Analyzer",
    description:
      "Backlink profile of a domain (default: the chat's property): authority (DR out of 100, as the Backlink Analyzer shows it), spam score, backlinks, referring domains, pages and IPs, dofollow vs nofollow, broken backlinks, recently new and lost backlinks and referring domains, link types and countries, the top pages by referring domains, the top anchors and the domains sharing the most referring domains. 9 DataForSEO Backlinks calls; the user is asked first.",
    group: "seo",
    icon: "Waypoints",
    navHref: "/seo/backlinks",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "backlinks_gap",
    label: "Backlink Gap",
    description:
      "Find referring domains that link to competitors but not to you — link-building prospects, strongest first, with DR, backlinks, dofollow links, spam score, first seen and which competitors each links to. limit sets how many the answer lists (default 30, at most 100). One DataForSEO Backlinks call; the user is asked first.",
    group: "seo",
    icon: "Waypoints",
    navHref: "/seo/backlinks",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "keyword_research",
    label: "Keyword Research",
    description:
      "Expand a seed keyword into related keywords. source: ai (default, as on the Keyword Research page: the AI model suggests ~30 searches, priced by AI-assistant volume; no KD, CPC or intent), google (volume, KD, CPC, intent, questions), bing (volume, KD, CPC) or amazon. Filters: match (questions, phrase, broad, related), intent (Google), min_volume; limit (default 30, max 100); location (country) and language (code), default United States / en. Uses DataForSEO credits (and the AI model for the ai source); the user is asked first.",
    group: "seo",
    icon: "Search",
    navHref: "/seo/keyword-research",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "serp_analyzer",
    label: "SERP Analyzer",
    description:
      `Live search results for a keyword on Google, Bing, Yahoo, Baidu, YouTube, Amazon or Google AI Mode (ai_mode): every result row (position, type, title, URL, video or product details) and SERP feature present. Google AI Mode: its answer, the pages it cites, ads in it (marked as ads), shopping, follow-ups, an Open-in-Google link; device desktop or mobile; a language it doesn't support is refused before anything is spent. location (country) and language (code), default United States / en. One DataForSEO SERP call (AI Mode ${usd(GOOGLE_AI_MODE_PRICE.live)}); the user is asked first.`,
    group: "seo",
    icon: "SearchCheck",
    navHref: "/seo/serp-analyzer",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "domain_overview",
    label: "Competitor Analysis",
    description:
      "Domain analytics for any site (default: the chat's property): organic traffic and keywords, traffic value, paid traffic and paid keywords, authority, backlinks, referring domains, how its keywords spread over positions (#1, 2-3, 4-10 …), keywords new / up / down / lost, and the monthly history. location (country) and language (code), default United States / en. A few DataForSEO Labs calls; the user is asked first.",
    group: "seo",
    icon: "Globe",
    navHref: "/seo/domain",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "domain_keyword_gap",
    label: "Keyword Gap",
    description:
      "Keywords by gap quadrant against up to 4 competitors: missing (they all rank, you don't — default), untapped (some rank, you don't), weak (one outranks you), strong (you lead) or shared, with volume, KD, CPC, intent, your position and page, each competitor's position and the best competitor's page. limit (default 30, max 100); location (country) and language (code), default United States / en. One DataForSEO Labs call per competitor plus one traffic estimate; the user is asked first.",
    group: "seo",
    icon: "Globe",
    navHref: "/seo/domain",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "internal_links",
    label: "Internal Links",
    description:
      "Internal link graph for the selected site, from the latest saved Internal Links analysis (or the crawl of one internal_links_start job, with its job_id): totals, orphan pages, weakly linked pages (under 3 in-content links in), the strongest pages, and the best link opportunities (add a link on one page to another, with the anchor and the sentence it fits). limit (default 30, max 100). Read-only: it does not start a new analysis.",
    group: "seo",
    icon: "Network",
    navHref: "/seo/internal-links",
    propertyScoped: true,
  },
  {
    name: "gsc_strikers",
    label: "The Strikers",
    description:
      "Your keywords ranking #2–5 (within reach of #1): position, clicks now, potential and uplift at #1, impressions, CTR and the landing page, with the report's takeaways. limit (default 30, max 100); exclude_branded hides queries with the site's brand name; refresh re-syncs from Google first (free). Google Search Console.",
    group: "reports",
    icon: "Target",
    navHref: "/reports/strikers",
    propertyScoped: true,
  },
  {
    name: "gsc_get_more_clicks",
    label: "Get More Clicks",
    description:
      "Keywords in positions 6–10 with the biggest click opportunity: position, clicks now, potential, uplift, impressions, CTR and the landing page, with the report's takeaways. limit (default 30, max 100); exclude_branded hides queries with the site's brand name; refresh re-syncs from Google first (free). Google Search Console.",
    group: "reports",
    icon: "MousePointerClick",
    navHref: "/reports/get-more-clicks",
    propertyScoped: true,
  },
  {
    name: "gsc_search_trends",
    label: "Search Trends",
    description: "Rising and declining queries, last 28 days against the 28 before: clicks then and now, change % and the landing page, with the report's takeaways. limit (default 30 of each, max 100); exclude_branded hides queries with the site's brand name; refresh re-syncs from Google first (free). Google Search Console.",
    group: "reports",
    icon: "TrendingUp",
    navHref: "/reports/search-trends",
    propertyScoped: true,
  },
  {
    name: "gsc_cannibalization",
    label: "Cannibalization",
    description:
      "Queries where several of your pages compete and split clicks: every competing URL with its position, clicks and impressions, and which page to keep (the one with the most clicks, as the report marks it), with the report's takeaways. limit (default 30, max 100); exclude_branded hides queries with the site's brand name; refresh re-syncs from Google first (free). Google Search Console.",
    group: "reports",
    icon: "GitMerge",
    navHref: "/reports/cannibalization",
    propertyScoped: true,
  },
  {
    name: "gsc_rank_higher",
    label: "Rank Higher",
    description:
      "High-impression keywords stuck on page 2+ that could move up: position, clicks, impressions, CTR and the landing page, with the report's takeaways. limit (default 30, max 100); exclude_branded hides queries with the site's brand name; refresh re-syncs from Google first (free). Google Search Console.",
    group: "reports",
    icon: "ArrowUpNarrowWide",
    navHref: "/reports/rank-higher",
    propertyScoped: true,
  },
  {
    name: "gsc_metrics",
    label: "Search Performance",
    description:
      "Overall Search Console performance, last 28 days against the 28 before: clicks, impressions, CTR and average position with deltas, the daily series (best and worst day, last 7 days vs the 7 before), queries by position bucket, and the top queries and top pages with clicks, impressions, CTR and position. limit (default 30, max 100). Google Search Console.",
    group: "reports",
    icon: "BarChart3",
    navHref: "/reports",
    propertyScoped: true,
  },
  {
    name: "indexation",
    label: "Indexation",
    description:
      "Indexation of the property from its sitemaps, Search Console traffic and the URL Inspections saved so far: indexed vs not, coverage %, counts by status, each sitemap (submitted, errors, warnings, last read), and pages with Google's coverage state, verdict, last crawl and canonical conflicts. status filters the pages (not_indexed default, problems, crawled-not-indexed, discovered-not-indexed, excluded, error, unknown, indexed, all); limit; refresh re-reads sitemaps and traffic (free). Runs no new inspection: that is indexation_inspect.",
    group: "reports",
    icon: "ScanSearch",
    navHref: "/reports/indexation",
    propertyScoped: true,
  },
  {
    name: "ai_visibility",
    label: "AI Visibility",
    description:
      "How visible a brand/domain is in AI answers: Google AI and ChatGPT side by side (score, mentions, citations, cited pages, share of voice, rank), then for platform (combined default, google or chatgpt) the top prompts and whether they cite you, the cited pages, the keywords the brand is mentioned for and share of voice. location (country or Worldwide) and language apply to Google AI; ChatGPT data is US English only. 17 DataForSEO AI Optimization calls; the user is asked first.",
    group: "geo",
    icon: "ScanEye",
    navHref: "/geo/ai-visibility/mentions",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "prompt_research",
    label: "Prompt Research",
    description:
      "Prompts people ask AI about a topic, grouped by category, with AI search volume, intent, difficulty and trend. limit (default 30, max 100); location (country) and language (code), default United States / en. Uses DataForSEO credits and one call to the user's AI model; the user is asked first.",
    group: "geo",
    icon: "MessagesSquare",
    navHref: "/geo/prompt-research",
    propertyScoped: false,
    cost: "dataforseo",
  },
  {
    name: "search_knowledge_base",
    label: "Knowledge Base",
    description:
      "Search the selected site's OWN crawled content (its pages, docs, policies, product info). Use for questions about the user's own website.",
    group: "kb",
    icon: "BookOpen",
    navHref: "/kb",
    propertyScoped: true,
  },
  {
    name: "fetch_url",
    label: "Read URL",
    description:
      "Fetch and read the live content of a specific URL (a page the user linked, or one you need to inspect). Returns the page's clean text. Use whenever the user references a URL.",
    group: "web",
    icon: "Globe",
    navHref: "/ai/chat",
    propertyScoped: false,
  },
  {
    name: "x_search",
    label: "X search",
    description:
      "Search X for recent posts on a topic. Returns text plus likes/reposts/replies/views so you can see what is actually landing right now. Each search uses the user's X data credits; the user is asked first.",
    group: "web",
    icon: "Search",
    navHref: "/ai/x-master",
    propertyScoped: false,
    cost: "x",
    menu: false,
  },
  {
    name: "x_account_posts",
    label: "X account posts",
    description:
      "Read a specific X account's recent posts with engagement numbers. Use it to study how an account writes or what is working for them. Reposts are left out. Each read uses the user's X data credits; the user is asked first.",
    group: "web",
    icon: "Users",
    navHref: "/ai/x-master",
    propertyScoped: false,
    cost: "x",
    menu: false,
  },
  {
    name: "x_score_draft",
    label: "Score an X draft",
    description:
      "Score draft post text against the fitted X virality model. Returns separate reach and saves bands with the measured factors, their sample sizes and confidence intervals. Use before suggesting a final draft.",
    group: "web",
    icon: "Gauge",
    navHref: "/ai/x-master",
    propertyScoped: false,
    menu: false,
  },
  {
    name: "web_search",
    label: "Web Search",
    description:
      "Search the live web (Google) and read the top results. Use for current events, recent facts, prices, news, or anything time-sensitive or outside the SEO tools. Pass concise keyword-style queries.",
    group: "web",
    icon: "Globe",
    navHref: "/ai/chat",
    propertyScoped: false,
  },
];

/**
 * The chat's memory: the user's Brain for the property the chat is about (lib/ai/tools/brain.ts).
 * Always scoped by the server — none of these take a property or a scope.
 */
AI_TOOLS.push(
  {
    name: "brain_overview",
    label: "Brain overview",
    description:
      "Overview of the user's Brain for the property this chat is about — everything they have done in RanknestAI for it (tool runs, chats, searches, X drafts, reports, notes): counts by type, the most-connected topics and sites, and the latest activity, with node ids. Start here when the user asks what they have done, what you know about their work, or to pick up where they left off.",
    group: "brain",
    icon: "BrainCircuit",
    navHref: "/brain",
    propertyScoped: false,
  },
  {
    name: "brain_search",
    label: "Search Brain",
    description:
      "Search the user's Brain — their own past activity in RanknestAI for this property: keyword research, SERP checks, audits, backlink and competitor runs, chats, X drafts, reports, notes. Use whenever the user refers to earlier work ('what did I find about…', 'use my research on…', 'like last time') or when their history would materially improve the answer. Returns node ids for brain_open.",
    group: "brain",
    icon: "BrainCircuit",
    navHref: "/brain",
    propertyScoped: false,
  },
  {
    name: "brain_open",
    label: "Open Brain node",
    description:
      "Open one node of the user's Brain by the id brain_search, brain_recent or brain_overview returned: its recorded summary, details and everything it is connected to.",
    group: "brain",
    icon: "BrainCircuit",
    navHref: "/brain",
    propertyScoped: false,
  },
  {
    name: "brain_recent",
    label: "Recent activity",
    description:
      "The user's most recent activity in this property's Brain, newest first, optionally filtered by type and time window. Use for 'what have I been working on', 'continue', or recent context.",
    group: "brain",
    icon: "BrainCircuit",
    navHref: "/brain",
    propertyScoped: false,
  },
  {
    name: "brain_remember",
    label: "Remember",
    description:
      "Save a note to this property's Brain so it is remembered in future chats. Use ONLY when the user explicitly asks you to remember or save something, or states a lasting preference or fact about their site or work. Never save your own conclusions uninvited. Not for dated notes, reminders or to-dos — use planner_add.",
    group: "brain",
    icon: "BrainCircuit",
    navHref: "/brain",
    propertyScoped: false,
  },
  {
    name: "brain_forget",
    label: "Forget",
    description:
      "Forget ONE item of this property's Brain by the id brain_search, brain_recent or brain_open gave (a note, a past run, a chat): the user approves a card naming it first. Only the Brain's memory goes; the saved audit, doc or file stays on its page. Use only when the user asks you to forget something. Forgetting everything or pausing the Brain stays on the Brain page.",
    group: "brain",
    icon: "BrainCircuit",
    navHref: "/brain",
    propertyScoped: false,
  },
);

/**
 * Tools that start work, wait on it and make things the user keeps.
 * The property and the Brain come from the chat, never from an argument, and
 * anything metered asks the user first — the descriptions say so, so the model can tell them.
 */
AI_TOOLS.push(
  {
    name: "job_wait",
    label: "Wait for a job",
    description:
      "Wait for a job another tool started — a site audit, an llms.txt build, a carousel script, a knowledge-base sync, an internal-links crawl, a Brand Voice build or a Brand Performance analysis — and get its result when it finishes. Pass the jobId and kind the starting tool returned. Waits up to max_wait_sec (at most 600) per call; if it is still running, call it again.",
    group: "seo",
    icon: "Hourglass",
    navHref: "/ai/chat",
    propertyScoped: false,
    long: true,
    menu: false,
  },
  {
    name: "audit_start",
    label: "Run site audit",
    description:
      "Start a technical SEO + GEO site audit of the selected property or a domain the user names (or join the one running). Uses the site's saved audit settings; like_run_id repeats a past run's settings; other parameters change depth, JS rendering, robots, subdomains, URL patterns, user agent, rule categories and data sources for this run. Custom JavaScript (snippets, or snippet_prompt to have it written) runs only after the user approves the code. Returns a jobId for job_wait. Lighthouse and AI visibility spend DataForSEO credits, snippet_prompt the AI model: the user is asked first.",
    group: "seo",
    icon: "ClipboardCheck",
    navHref: "/seo/audit",
    propertyScoped: false,
    cost: "dataforseo",
    long: true,
    companions: ["job_wait", "audit_report"],
  },
  {
    name: "audit_runs",
    label: "Audit history",
    description:
      "List the saved site audits for this property (or for one domain): when each ran, Site Health and GEO scores with the change since the previous run, pages and errors, and the run ids that audit_report, audit_analyze, audit_report_pdf and audit_export_csv take.",
    group: "seo",
    icon: "History",
    navHref: "/seo/audit",
    propertyScoped: false,
  },
  {
    name: "audit_report",
    label: "Read audit",
    description:
      "Read one section of a saved site audit, with real rows: summary, issues (issue_id = one rule in full), pages (filter by url_contains, status, issue_id, sort; url = one page in full: title, meta, H1, canonical, schema, load time, issues), geo, cwv, links, anchors, images, security, sitemap, coverage (Search Console: high impressions but no clicks, no impressions, orphans), js (raw vs rendered HTML), ai (AI answers citing the site) or custom_js (snippet results). Defaults to the newest audit of the selected property.",
    group: "seo",
    icon: "FileSearch",
    navHref: "/seo/audit",
    propertyScoped: false,
  },
  {
    name: "audit_analyze",
    label: "Analyze audit",
    description:
      "Write (or read back) the AI verdict on a saved site audit: an SEO verdict with prioritised fixes and a GEO verdict with AI-search actions, saved with the run. Uses the user's AI model when no analysis is saved yet, so the user is asked first.",
    group: "seo",
    icon: "Sparkles",
    navHref: "/seo/audit",
    propertyScoped: false,
    cost: "ai",
  },
  {
    name: "audit_report_pdf",
    label: "Audit PDF report",
    description:
      "Make a branded client PDF report from a saved site audit and file it in the Library: the AI writes the narrative from the audit's own numbers. Options: audience, depth, tone, language, client name, focus areas, branding (brand_source kit, site or plain), page size, comparison with the previous run, appendix. Uses the user's AI model, so the user is asked first. Printing needs Chrome, Edge, Brave or Chromium on the user's computer; without one the result is a link to the report as a web page to save as PDF from the browser.",
    group: "create",
    icon: "FileText",
    navHref: "/library/pdfs",
    propertyScoped: false,
    cost: "ai",
    long: true,
    creates: true,
  },
  {
    name: "audit_export_csv",
    label: "Audit CSV pack",
    description:
      "Export a saved site audit as a zip of CSVs (issues, the issue-by-URL to-do list, pages and every other section) and file it in the Library.",
    group: "create",
    icon: "FileArchive",
    navHref: "/library/spreadsheets",
    propertyScoped: false,
    creates: true,
  },
  {
    name: "write_content",
    label: "Write content",
    description:
      "Write a piece (blog post, article, guide, landing page, or a social post) in the property's Brand Voice, saved as an AI Flow document. Long-form: it does its own research (top 20 Google results read with crawl4ai, plus AI engines), asks the user to approve the outline and then the draft, adds internal links from the knowledge base and delivers. Never run keyword_research, serp_analyzer, web_search or content_brief first for a writing request, and never call it twice for one request. Spends the user's AI model (and DataForSEO when connected), so it asks first.",
    group: "create",
    icon: "PenLine",
    navHref: "/flow",
    propertyScoped: false,
    cost: "ai",
    long: true,
    creates: true,
  },
  {
    name: "content_brief",
    label: "Content brief",
    description:
      "Research a topic (the top 20 Google results read with crawl4ai, what AI engines say) and save a content brief as an AI Flow document: target length, outline, terms to use, questions to answer, angles competitors miss. Only when the user wants a brief; to write the piece itself use write_content, which researches on its own. Uses the user's AI model and DataForSEO, so the user is asked first.",
    group: "create",
    icon: "ListTree",
    navHref: "/flow",
    propertyScoped: false,
    cost: "ai",
    long: true,
    creates: true,
  },
  {
    name: "create_carousel",
    label: "Create carousel",
    description:
      "Make a social-media carousel (Instagram, LinkedIn) from a topic, a web page, a YouTube video or a PDF in this property's Library (pdf: its #). The tool asks the user to pick template, brand, colours, size, slide count and credit line, writes the slide script and shows it for approval (edit or revise), paints the approved slides, and saves the carousel plus a LinkedIn PDF. Call it straight from the user's words: no keyword, prompt or SERP research unless asked, and don't ask about these options in text. Uses AI and image generation, so the user is asked first.",
    group: "create",
    icon: "GalleryHorizontalEnd",
    navHref: "/ai/carousels",
    propertyScoped: false,
    cost: "image",
    long: true,
    creates: true,
    // A script that outlasts the tool's own wait is picked up with job_wait.
    companions: ["job_wait"],
  },
  {
    name: "create_thumbnail",
    label: "Create thumbnail",
    description:
      "Make a YouTube (or Shorts / square social) thumbnail with Thumb AI from a headline and a topic. The tool asks the user to pick template, brand, colours, headline wording (and words to highlight), subtitle and how many variations, then the look (style, quality, text position, effect, case, size), and renders the variations one at a time into Thumb AI. Call it straight from the user's words: no keyword, prompt or SERP research unless asked, and don't ask about these options in text. Uses image generation, so the user is asked first.",
    group: "create",
    icon: "MonitorPlay",
    navHref: "/ai/thumbnails",
    propertyScoped: false,
    cost: "image",
    long: true,
    creates: true,
  },
  {
    name: "llms_txt_generate",
    label: "Generate llms.txt",
    description:
      "Build an llms.txt for the selected property (or a domain the user names): reads the site's pages from Search Console, a sitemap or a crawl, groups them into sections and, with use_ai, writes the summaries with the user's AI model (asked first). Saved in llms.txt; can take minutes.",
    group: "create",
    icon: "FileCode",
    navHref: "/ai/llms-txt",
    propertyScoped: false,
    cost: "ai",
    long: true,
    creates: true,
    companions: ["job_wait"],
  },
  {
    name: "export_table",
    label: "Save table",
    description:
      "Save a table to the Library as a CSV: either the full table behind the latest result of a tool used earlier in this chat (from_tool = that tool's name, e.g. keyword_research — all rows, not just the ones shown; for audit_report, section picks which section read in this chat) or a table you write yourself as CSV text (csv, with a header line). Sample (demo) results cannot be saved.",
    group: "create",
    icon: "FileSpreadsheet",
    navHref: "/library/spreadsheets",
    propertyScoped: false,
    creates: true,
  },
  {
    name: "library_search",
    label: "Search Library",
    description:
      "Find things the user made earlier for this property: PDFs, CSVs and zips in the Library, AI Flow documents, carousels, thumbnails, X images. Filter by words in the title and by kind; returns links to open them, and for each the call that reads what is inside (library_read, flow_read or carousel_read).",
    group: "create",
    icon: "Library",
    navHref: "/library",
    propertyScoped: false,
    // Its lines end with the call that opens each item: a turn narrowed to library_search offers those too.
    companions: ["library_read", "flow_read", "carousel_read"],
  },
  {
    name: "gsc_analytics",
    label: "Search analytics",
    description:
      "Search Console totals and deltas for a range (7d, 28d, 90d, 180d, 365d, 480d), broken down by dimension: queries (default; view all, topTraffic, topRanking 1-10, emerging = many impressions under 10 clicks, zeroClick), countries, devices, search_appearance or daily. page_contains / query_contains narrow it all to matching pages or queries (\"how is /blog/x doing\"). limit (default 30, max 100). Google Search Console.",
    group: "reports",
    icon: "LineChart",
    navHref: "/reports",
    propertyScoped: true,
  },
  {
    name: "indexation_inspect",
    label: "Inspect URLs",
    description:
      "Run Google's URL Inspection on up to 20 of the property's pages (the ones named, or the likeliest problems) and report each page's coverage state. Spends the property's daily URL Inspection quota (2,000 a day), so the user is asked first.",
    group: "reports",
    icon: "ScanSearch",
    navHref: "/reports/indexation",
    propertyScoped: true,
    cost: "quota",
  },
  {
    name: "insights_read",
    label: "Dashboard insights",
    description:
      "Today's dashboard insight cards for the selected property: the query that lost and the one that gained the most clicks, new keywords, new pages, new pages Google has not indexed, and a suggested next investigation — last 28 days against the 28 before. Google Search Console.",
    group: "reports",
    icon: "Lightbulb",
    navHref: "/dashboard",
    propertyScoped: true,
  },
);

// Tool families (one file each, so families can be built side by side).
AI_TOOLS.push(
  ...PLANNER_META,
  ...DOCS_META,
  ...INSIGHT_META,
  ...JOBSX_META,
  ...XDRAFTS_META,
  ...BRAND_META,
  ...FLOWEDIT_META,
  ...FLOWIMAGES_META,
  ...CREATIVE_META,
  ...GEOX_META,
  ...AIVIS_META,
  ...FANOUT_META,
  ...COMPETITIVE_META,
  ...TRENDS_META,
  ...APP_META,
  ...SCHEDULE_META,
  ...CHATRUN_META,
  // Local business (Google Maps rankings, competitors, gaps, local AI, reviews)
  ...LOCAL_META,
);

/** Lookup by tool name — used for chip icons client-side and result labels server-side. */
export const TOOL_META: Record<string, ToolMeta> = Object.fromEntries(
  AI_TOOLS.map((tool) => [tool.name, tool]),
);
