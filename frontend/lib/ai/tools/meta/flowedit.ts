/**
 * Catalog entries for the "flowedit" tool family — Edit, repurpose, score, fact-check, link and export AI Flow documents.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../flowedit.ts.
 *
 * Every one works on a document of the chat's own property only (its Brain, as flow_read finds
 * them): a document of another property reads as not found. Anything that spends asks first;
 * anything that changes the document's text is approved on a card that shows the result.
 */

import type { ToolMeta } from "../types";

export const FLOWEDIT_META: ToolMeta[] = [
  {
    name: "flow_edit",
    label: "Edit AI Flow document",
    description:
      "Change an AI Flow document this property already has (by seq or id; node for another part of its canvas): rewrite, expand, shorten, continue or fix it. With instruction the user's AI model writes the new text in the Brand Voice (asked first); with markdown you pass the whole new text yourself. Either way the user approves the result on a card before it is saved. Existing links are kept and no URL is invented. Read it with flow_read first.",
    group: "create",
    icon: "PenLine",
    navHref: "/flow",
    propertyScoped: false,
    // Free in the catalog: an edit with the model's own markdown spends nothing. With an instruction
    // the AI edit asks on its own card (askToSpend) and each revision on the approval card, and the
    // approved ones count toward the answer's paid calls (lib/ai/agent/loop.ts).
    long: true,
    creates: true,
    companions: ["flow_read"],
  },
  {
    name: "flow_repurpose",
    label: "Repurpose to socials",
    description:
      "Turn an AI Flow document of this property (by seq or id) into social posts — X post, X thread, LinkedIn post, Instagram carousel, Instagram Reel script, YouTube Shorts script, Pinterest pin ideas, Bluesky post, Threads post — or all of them (formats: \"all\"). Each post is written by the user's AI model in the Brand Voice (asked first, one completion per format) and added to the same canvas, wired to the source, as AI Flow's own repurpose does. Images for the posts: flow_images.",
    group: "create",
    icon: "Waypoints",
    navHref: "/flow",
    propertyScoped: false,
    cost: "ai",
    long: true,
    creates: true,
    companions: ["flow_read"],
  },
  {
    name: "flow_score",
    label: "Score content",
    description:
      "Score an AI Flow document of this property (by seq or id) or a pasted text on SEO, GEO (how quotable it is to AI answer engines) and readability, 0–100 each with an overall score and up to six fixes — the same instant score as AI Flow's badge, saved onto the document as the badge. keyword: the target keyword (default: the document's research topic). Free.",
    group: "create",
    icon: "Gauge",
    navHref: "/flow",
    propertyScoped: false,
  },
  {
    name: "flow_factcheck",
    label: "Fact-check document",
    description:
      "Fact-check an AI Flow document of this property (by seq or id): the user's AI model pulls out up to 8 checkable claims and judges each against free web search results (never DataForSEO) as supported, contradicted or unverified, with evidence and a source. Asked first (about 9 AI completions). The report is saved onto the document, as AI Flow's own fact-check saves it.",
    group: "create",
    icon: "ClipboardCheck",
    navHref: "/flow",
    propertyScoped: false,
    cost: "ai",
    long: true,
  },
  {
    name: "flow_add_links",
    label: "Add internal links",
    description:
      "Add internal links from this property's knowledge base to an existing AI Flow draft (by seq or id), as write_content's link step does: only new links are placed on phrases already in the text, the wording stays exactly as it was, nothing goes in headings or code, and links it already has are kept. The user's AI model picks the phrases (asked first); the user approves the linked text on a card before it is saved.",
    group: "create",
    icon: "Network",
    navHref: "/flow",
    propertyScoped: false,
    cost: "ai",
    long: true,
  },
  {
    name: "flow_export",
    label: "Export AI Flow document",
    description:
      "Save an AI Flow document of this property (by seq or id) as a file in the Library: md (Markdown), html (a standalone page), docx (the Word document AI Flow's Word download makes — a .doc that Word, Pages and Google Docs open; there is no .docx writer) or pdf (printed with Chrome, Edge, Brave or Chromium on the user's computer; without one the card offers a print view to save as PDF from the browser). Free.",
    group: "create",
    icon: "FileText",
    navHref: "/library",
    propertyScoped: false,
    creates: true,
  },
  {
    name: "flow_research",
    label: "Research for AI Flow",
    description:
      "Research a topic into an AI Flow research node — the top Google results (DataForSEO when connected, else free web search) read with crawl4ai, what AI engines say (DataForSEO only) and the user's AI model distilling headings, terms, questions and gaps — saved in a new document or added to one of this property's (seq or id). depth full (20 results) or quick (5). DataForSEO and the AI model are each asked first; free: true and distil: false spend nothing.",
    group: "create",
    icon: "FileSearch",
    navHref: "/flow",
    propertyScoped: false,
    cost: "dataforseo",
    long: true,
    creates: true,
    companions: ["flow_read"],
  },
];
