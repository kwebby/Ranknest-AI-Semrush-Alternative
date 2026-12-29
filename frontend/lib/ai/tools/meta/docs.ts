/**
 * Catalog entries for the "docs" tool family — Read what was made: AI Flow documents, Library items, past chats.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../docs.ts.
 *
 * All five are free and read-only, and open only what belongs to the chat's own property (its
 * Brain): an item of another property reads as not found.
 */

import type { ToolMeta } from "../types";

export const DOCS_META: ToolMeta[] = [
  {
    name: "flow_read",
    label: "Open AI Flow document",
    description:
      "Open an AI Flow document this property already has (an article, brief, outline or social post written earlier, in chat or on the AI Flow page) and read it: status, format, word count, headings, links, research summary and the first ~4,000 characters. Find it by seq (its AI Flow #), id, or words from its title (query). Read further with offset; another part of the same canvas with node. Free, read-only. Use it before improving, continuing or repurposing earlier work.",
    group: "create",
    icon: "FileText",
    navHref: "/flow",
    propertyScoped: false,
  },
  {
    name: "library_read",
    label: "Open Library item",
    description:
      "Open one item of this property's Library and read what is in it: a CSV's header and rows (paged with offset), a PDF's or document's text, a zip's file list, an image's details (no vision), a thumbnail project's variants, an X Master file. Pass the #number library_search showed as seq (or the id); for a flow, carousel, thumbnail or X file also pass its source. Free, read-only.",
    group: "create",
    icon: "Library",
    navHref: "/library",
    propertyScoped: false,
  },
  {
    name: "carousel_read",
    label: "Open carousel",
    description:
      "Open a carousel this property already has and read every slide: role, headline, body, visual direction and whether its image is painted, plus its template, brand, colours, ratio and image model. By seq (its carousel #) or id; a long one pages with offset (slides to skip). Free, read-only. Use it before discussing, rewriting or repurposing a carousel.",
    group: "create",
    icon: "GalleryHorizontalEnd",
    navHref: "/ai/carousels",
    propertyScoped: false,
  },
  {
    name: "chat_read",
    label: "Open past chat",
    description:
      "Read an earlier AI chat conversation of this property: its last few turns (the user's messages, the answers, and the steps each answer took), newest last. By id, or words from its title (query); offset skips the newest turns to read earlier ones. Never the current chat, which you already have. Free, read-only.",
    group: "brain",
    icon: "MessagesSquare",
    navHref: "/ai/chat",
    propertyScoped: false,
  },
  {
    name: "llms_read",
    label: "Open saved llms.txt",
    description:
      "Read a saved llms.txt of this property as the llms.txt page downloads it (or llms-full.txt with full: true), with its domain, page count, source, AI summary and daily-refresh setting. By domain (default: this property's own) or the saved run's id; a long file pages with offset. Free, read-only.",
    group: "create",
    icon: "FileCode",
    navHref: "/ai/llms-txt",
    propertyScoped: false,
  },
];
