/**
 * DataForSEO "LLM mentions" endpoints — the raw feed behind AI Visibility and Brand
 * Performance.
 *
 * Every endpoint takes the same `target` + `platform` (+ optional locale) envelope, so
 * one builder covers them all; an empty locationName/languageCode is omitted entirely,
 * which is how "Worldwide / All languages" is expressed to the API.
 *
 * The `total` block of a response reports counters per facet (location, platform,
 * domain, …). We collapse each facet to `{mentions, volume}` here so the services never
 * touch DataForSEO's shape — and `mentionsOf` prefers the location facet, falling back
 * to the platform facet, because a Worldwide query returns nothing under `location`.
 *
 * Server-only.
 */

import { dfsPost, type DfsPayload } from "@/lib/dataforseo/client";
import type {
  MentionAggregates,
  MentionCrossGroup,
  MentionRow,
  MentionSearchItem,
  MentionTopList,
} from "./types";

/** Locale as the LLM-mentions endpoints want it — empty string means "unscoped". */
export type MentionLocale = {
  locationName: string;
  languageCode: string;
};

/** One target of a mentions query — a keyword, or a domain with a search scope. */
export type MentionTarget = {
  keyword?: string;
  domain?: string;
  search_scope?: string[];
};

/** `links_scope` — which links of an answer are counted for top domains/pages. */
export type LinksScope = "sources" | "search_results";

type RawCounterRow = {
  key?: string;
  mentions?: number;
  ai_search_volume?: number;
};

type RawFacets = {
  location?: RawCounterRow[];
  platform?: RawCounterRow[];
  sources_domain?: RawCounterRow[];
  search_results_domain?: RawCounterRow[];
  brand_entities_title?: RawCounterRow[];
  brand_entities_category?: RawCounterRow[];
};

type RawTopItem = {
  key?: string;
  location?: RawCounterRow[];
  platform?: RawCounterRow[];
};

type RawCrossItem = RawTopItem & {
  sources_domain?: RawCounterRow[];
};

/** Sum a facet's rows into one {mentions, volume} pair. */
export function sumMentions(rows: RawCounterRow[] | undefined): { mentions: number; volume: number } {
  return (rows ?? []).reduce<{ mentions: number; volume: number }>(
    (acc, row) => ({
      mentions: acc.mentions + (Number(row.mentions) || 0),
      volume: acc.volume + (Number(row.ai_search_volume) || 0),
    }),
    { mentions: 0, volume: 0 },
  );
}

/** Counters of one item — location facet when present, platform facet otherwise. */
function mentionsOf(item: RawTopItem): { mentions: number; volume: number } {
  return sumMentions(item.location?.length ? item.location : item.platform);
}

const toRows = (rows: RawCounterRow[] | undefined): MentionRow[] =>
  (rows ?? []).map((row) => ({
    key: String(row.key ?? ""),
    mentions: Number(row.mentions) || 0,
    ai_search_volume: Number(row.ai_search_volume) || 0,
  }));

/** The shared request envelope. An empty locale field is dropped, not sent blank. */
const payload = (targets: MentionTarget[], platform: string, locale: MentionLocale): DfsPayload => ({
  target: targets,
  platform,
  ...(locale.locationName ? { location_name: locale.locationName } : {}),
  ...(locale.languageCode ? { language_code: locale.languageCode } : {}),
});

/** Every counter facet for a target: who is mentioned, where, and alongside whom. */
export async function aggregatedMetrics(
  targets: MentionTarget[],
  platform: string,
  locale: MentionLocale,
): Promise<MentionAggregates> {
  const result = await dfsPost<{ total?: RawFacets }>(
    "/ai_optimization/llm_mentions/aggregated_metrics/live",
    payload(targets, platform, locale),
  );
  const total = result.total ?? {};
  return {
    location: toRows(total.location),
    platform: toRows(total.platform),
    sources_domain: toRows(total.sources_domain),
    search_results_domain: toRows(total.search_results_domain),
    brand_entities_title: toRows(total.brand_entities_title),
    brand_entities_category: toRows(total.brand_entities_category),
  };
}

/** The actual prompts + answers that mention the target, highest AI volume first. */
export async function mentionsSearch(
  targets: MentionTarget[],
  platform: string,
  locale: MentionLocale,
  limit = 100,
): Promise<MentionSearchItem[]> {
  const result = await dfsPost<{ items?: MentionSearchItem[] }>("/ai_optimization/llm_mentions/search/live", {
    ...payload(targets, platform, locale),
    limit,
    order_by: ["ai_search_volume,desc"],
  });
  return result.items ?? [];
}

/** top_domains and top_pages return the same envelope, so they share one reader. */
async function topList(
  path: string,
  targets: MentionTarget[],
  platform: string,
  locale: MentionLocale,
  linksScope: LinksScope,
): Promise<MentionTopList> {
  const result = await dfsPost<{ total?: RawFacets; items?: RawTopItem[] }>(path, {
    ...payload(targets, platform, locale),
    links_scope: linksScope,
    items_list_limit: 10,
    internal_list_limit: 3,
  });
  const total = sumMentions(result.total?.location);
  const rows: MentionRow[] = (result.items ?? []).map((item) => {
    const counters = mentionsOf(item);
    return {
      key: String(item.key ?? ""),
      mentions: counters.mentions,
      ai_search_volume: counters.volume,
    };
  });
  return { total: { mentions: total.mentions, audience: total.volume }, rows };
}

/** Domains AI assistants cite when answering about the target. */
export const topDomains = (
  targets: MentionTarget[],
  platform: string,
  locale: MentionLocale,
  linksScope: LinksScope = "sources",
): Promise<MentionTopList> =>
  topList("/ai_optimization/llm_mentions/top_domains/live", targets, platform, locale, linksScope);

/** Individual pages AI assistants cite when answering about the target. */
export const topPages = (
  targets: MentionTarget[],
  platform: string,
  locale: MentionLocale,
  linksScope: LinksScope = "sources",
): Promise<MentionTopList> =>
  topList("/ai_optimization/llm_mentions/top_pages/live", targets, platform, locale, linksScope);

/** One aggregation group of a cross-target request. */
export type CrossTarget = {
  aggregation_key: string;
  target: MentionTarget[];
};

/** Several brands measured in a single request — the Compare / competitor tables. */
export async function crossAggregatedMetrics(
  targets: CrossTarget[],
  platform: string,
  locale: MentionLocale,
): Promise<{ groups: MentionCrossGroup[] }> {
  const result = await dfsPost<{ items?: RawCrossItem[] }>(
    "/ai_optimization/llm_mentions/cross_aggregated_metrics/live",
    {
      targets,
      platform,
      ...(locale.locationName ? { location_name: locale.locationName } : {}),
      ...(locale.languageCode ? { language_code: locale.languageCode } : {}),
      internal_list_limit: 10,
    },
  );
  return {
    groups: (result.items ?? []).map((item) => {
      const counters = mentionsOf(item);
      return {
        key: String(item.key ?? ""),
        mentions: counters.mentions,
        volume: counters.volume,
        sourcesDomain: toRows(item.sources_domain),
      };
    }),
  };
}
