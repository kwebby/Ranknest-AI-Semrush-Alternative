/**
 * The Backlink Analyzer's link-table presets (All, Dofollow, Toxic, New, Lost, Broken, Editorial):
 * the DataForSEO filters and order each chip asks /api/backlinks/table for. Shared by the page
 * (components/backlinks/BacklinkAnalyzerView.tsx) and AI chat's backlinks_list, so "toxic links"
 * in chat is exactly the rows the Toxic chip shows.
 *
 * Client-safe: plain data, no imports.
 */

/** Spam score from which a backlink counts as toxic (the Toxic chip's threshold). */
export const TOXIC_SPAM_SCORE = 30;

export type BacklinkFilterKey = "all" | "dofollow" | "toxic" | "new" | "lost" | "broken" | "editorial";

/** One DataForSEO filter: [field, operator, value]. */
export type BacklinkFilterTriple = [string, string, string | number | boolean];

export interface BacklinkFilterPreset {
  key: BacklinkFilterKey;
  label: string;
  params: {
    filters?: BacklinkFilterTriple[];
    orderBy: string[];
    /** backlinks_status_type: "lost" lists links that are gone, which no filter can select. */
    statusType?: "lost" | "new" | "live";
  };
  /** What the table says when the preset matches nothing. */
  empty: string;
}

export const BACKLINK_FILTERS: BacklinkFilterPreset[] = [
  { key: "all", label: "All", params: { orderBy: ["rank,desc"] }, empty: "No backlinks found." },
  {
    key: "dofollow",
    label: "Dofollow",
    params: { filters: [["dofollow", "=", true]], orderBy: ["rank,desc"] },
    empty: "No dofollow backlinks found.",
  },
  {
    key: "toxic",
    label: "Toxic",
    params: {
      filters: [["backlink_spam_score", ">=", TOXIC_SPAM_SCORE]],
      orderBy: ["backlink_spam_score,desc"],
    },
    empty: `No toxic (spam ≥ ${TOXIC_SPAM_SCORE}) backlinks — a clean profile.`,
  },
  {
    key: "new",
    label: "New",
    params: { filters: [["is_new", "=", true]], orderBy: ["first_seen,desc"] },
    empty: "No new backlinks in the latest crawl.",
  },
  {
    key: "lost",
    label: "Lost",
    params: { statusType: "lost", orderBy: ["rank,desc"] },
    empty: "No lost backlinks recorded.",
  },
  {
    key: "broken",
    label: "Broken",
    params: { filters: [["is_broken", "=", true]], orderBy: ["rank,desc"] },
    empty: "No broken backlinks — nothing to reclaim.",
  },
  {
    key: "editorial",
    label: "Editorial",
    params: { filters: [["semantic_location", "=", "article"]], orderBy: ["rank,desc"] },
    empty: "No in-article (editorial) backlinks found.",
  },
];

export const backlinkFilter = (key: string): BacklinkFilterPreset =>
  BACKLINK_FILTERS.find((f) => f.key === key) ?? BACKLINK_FILTERS[0];
