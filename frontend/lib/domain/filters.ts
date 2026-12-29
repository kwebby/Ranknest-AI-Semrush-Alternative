/**
 * Competitor Analysis' organic-keyword presets (All, Top 3, New, Improved, Declined, Lost): the
 * DataForSEO Labs filters and order each chip asks /api/domain/table for. Shared by the page
 * (components/domain/DomainResearchView.tsx) and AI chat's domain_keywords, so "keywords it lost"
 * in chat is exactly the list the Lost chip shows.
 *
 * Client-safe: plain data, no imports.
 */

export type OrganicFilterKey = "all" | "top3" | "new" | "up" | "down" | "lost";

/** One DataForSEO filter: [field, operator, value]. */
export type OrganicFilterTriple = [string, string, string | number | boolean];

export interface OrganicFilterPreset {
  key: OrganicFilterKey;
  label: string;
  params: {
    filters?: OrganicFilterTriple[];
    orderBy: string[];
    /** historical_serp_mode: "lost" lists keywords the domain no longer ranks for. */
    historicalSerpMode?: "lost" | "all";
  };
  /** What the table says when the preset matches nothing. */
  empty: string;
}

const RANK_CHANGES = "ranked_serp_element.serp_item.rank_changes";
const BY_ETV = "ranked_serp_element.serp_item.etv,desc";

export const ORGANIC_FILTERS: OrganicFilterPreset[] = [
  { key: "all", label: "All", params: { orderBy: [BY_ETV] }, empty: "No ranking keywords found." },
  {
    key: "top3",
    label: "Top 3",
    params: {
      filters: [["ranked_serp_element.serp_item.rank_group", "<=", 3]],
      orderBy: [BY_ETV],
    },
    empty: "No top-3 keywords.",
  },
  {
    key: "new",
    label: "New",
    params: { filters: [[`${RANK_CHANGES}.is_new`, "=", true]], orderBy: [BY_ETV] },
    empty: "No new keywords this period.",
  },
  {
    key: "up",
    label: "Improved",
    params: { filters: [[`${RANK_CHANGES}.is_up`, "=", true]], orderBy: [BY_ETV] },
    empty: "No improved keywords.",
  },
  {
    key: "down",
    label: "Declined",
    params: { filters: [[`${RANK_CHANGES}.is_down`, "=", true]], orderBy: [BY_ETV] },
    empty: "No declined keywords.",
  },
  {
    key: "lost",
    label: "Lost",
    params: {
      historicalSerpMode: "lost",
      orderBy: ["keyword_data.keyword_info.search_volume,desc"],
    },
    empty: "No lost keywords.",
  },
];

export const organicFilter = (key: string): OrganicFilterPreset =>
  ORGANIC_FILTERS.find((f) => f.key === key) ?? ORGANIC_FILTERS[0];
