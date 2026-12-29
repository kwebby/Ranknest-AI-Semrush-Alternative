/**
 * Catalog entry for the "fanout" tool family — Query Fan-Out: the searches AI engines run to
 * answer the property's keywords. Client-safe (the chat UI imports the catalog): metadata only.
 * Spread into AI_TOOLS by ../catalog.ts; the implementation lives in ../fanout.ts.
 *
 * Listing is free. action=get spends DataForSEO credits (ChatGPT, Gemini, Claude, Perplexity) and/or
 * one call to the user's AI model (Google, predicted), each asked first on its own card — so the
 * catalog lists it as free and the spend counts when approved, as web_search's paid fallback does.
 */

import type { ToolMeta } from "../types";

export const FANOUT_META: ToolMeta[] = [
  {
    name: "query_fanout",
    label: "Query fan-out",
    description:
      "The searches AI engines ran (fan-out) to answer the property's keywords, read free: each query, the engines, the keywords that led there, whether the brand was cited or named in those answers, whether AI Visibility tracks it, and Knowledge Base coverage. keyword narrows to one keyword's, with its dated saved lookups. action=get fetches it for one keyword: ChatGPT, Gemini, Claude, Perplexity (DataForSEO) and google_predicted (the user's AI model); the user is asked first with the price. engines; limit.",
    group: "geo",
    icon: "Split",
    navHref: "/geo/query-fan-out",
    propertyScoped: true,
  },
];
