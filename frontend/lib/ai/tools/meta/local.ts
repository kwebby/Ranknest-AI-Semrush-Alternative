/**
 * Catalog entries for the "local" tool family: the Local section (Google Maps rankings, competitors
 * on the map, keyword gaps, local AI visibility, reviews) in AI chat. Client-safe (the chat UI imports
 * the catalog): metadata only. Spread into AI_TOOLS by ../catalog.ts; the implementations live in
 * ../local.ts.
 *
 * What spends: local_run (DataForSEO: a map grid scan, a spot check, "update all", a review pull, the
 * tracked AI questions asked again), each priced by the same route the page uses and asked first on
 * one card; local_review_reply (one call to the user's AI model, asked first). Reading what the
 * Local pages already bought is free.
 */

import type { ToolMeta } from "../types";

export const LOCAL_META: ToolMeta[] = [
  {
    name: "local_business",
    label: "Local business",
    description:
      "The property's local businesses (Local section), read free from work already bought. view: summary (default: the Google listing, tracked keywords, each keyword's latest map grid scan with ARP, ATRP, SoLV, points in the top 3 and at #1, and the change since the scan before), list (every business), competitors (who ranks on Google Maps for a keyword, best ATRP first), gaps (top keyword opportunities of the latest gap check), ai (local AI visibility: share, position, who AI names). business (name or id), keyword, limit.",
    group: "seo",
    icon: "Store",
    navHref: "/local",
    propertyScoped: true,
  },
  {
    name: "local_reviews",
    label: "Local reviews",
    description:
      "A local business's Google reviews as pulled, free: rating, count, new reviews a month, response rate, 5-star reviews needed for 4.5–4.9, topics, competitors pulled, and the unhappy (1–2★) reviews not answered, numbered, without their words. number quotes one review (the reviewer's words, third-party text). business (name or id), limit. Pulling new reviews is local_run (asked first).",
    group: "seo",
    icon: "MessageSquareQuote",
    navHref: "/local/reviews",
    propertyScoped: true,
  },
  {
    name: "local_run",
    label: "Local scan or pull",
    description:
      "Buy fresh Local data, at the page's price; the user is asked first on a card. action: map_scan (keyword on a map grid; size 3–13, radius_km; default the keyword's last settings or 7×7, 3 km), spot_check (tracked keywords from one place: lat and lng, or km and direction from the business), update_all (every tracked keyword at its last settings), pull_reviews (the newest reviews; only new ones once pulled), ai_check (the tracked AI questions again). speed standard (default) or fast. business. Starts the work and returns; read it later with local_business or local_reviews.",
    group: "seo",
    icon: "Radar",
    navHref: "/local",
    propertyScoped: true,
    cost: "dataforseo",
    companions: ["local_business", "local_reviews"],
  },
  {
    name: "local_review_reply",
    label: "Draft review reply",
    description:
      "Draft the owner's reply to one of a local business's own Google reviews with the user's AI model, in the property's Brand Voice; the user is asked first. number: the review's number from local_reviews; or stars: the newest unanswered review with that many stars (default: the newest unanswered 1–2★ one). Saved as a draft on the Reviews page and never posted: returns the draft and the review's link on Google, to paste it there.",
    group: "seo",
    icon: "Reply",
    navHref: "/local/reviews",
    propertyScoped: true,
    cost: "ai",
  },
];
