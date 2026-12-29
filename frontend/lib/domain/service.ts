/**
 * Domain Research service — everything /api/domain/* calls.
 *
 * Five entry points: an overview (headline metrics + history), a paged table
 * (organic keywords / pages / subdomains / competitors), the keywords a single
 * URL ranks for, a side-by-side compare, and the keyword gap quadrants.
 *
 * Every one of them degrades to the demo dataset when DataForSEO credentials are
 * missing — the tool must be explorable before the user pays for an API key.
 * Secondary enrichment calls (authority, backlink counts, history) go through
 * settle() so a partial outage still returns a usable report.
 *
 * Server-only.
 */

import { hasDataForSeoCredentials, type DfsFilter } from "@/lib/dataforseo/client";
import { backlinksSummary, bulkBacklinks, bulkRanks, bulkReferringDomains } from "@/lib/backlinks/api";
import {
  bulkTrafficEstimation,
  competitorsDomain,
  domainIntersection,
  domainRankOverview,
  historicalRankOverview,
  rankedKeywords,
  relevantPages,
  subdomains,
} from "./api";
import {
  authorityFromRank,
  byDomain,
  normalizeDomain,
  num,
  rankOf,
  toCompareRow,
  toCompetitorRow,
  toDomainOverview,
  toGapKeyword,
  toKeywordRow,
  toPageRow,
  toSubdomainRow,
  urlOf,
} from "./mappers";
import {
  demoCompetitorRows,
  demoDomainOverview,
  demoGapFootprint,
  demoGapRows,
  demoKeywordRows,
  demoPageRows,
  demoSubdomainRows,
} from "./demo";
import type {
  DomainCompareRow,
  DomainKeywordRow,
  DomainOverview,
  DomainTableResult,
  DomainTableView,
  GapKeywordRow,
  GapQuadrant,
  KeywordGapResult,
} from "./types";

export { normalizeDomain } from "./mappers";

const DEFAULT_LOCATION = "United States";
const DEFAULT_LANGUAGE = "en";

/** Enrichment must never sink the whole report — fall back to an empty value. */
const settle = <T>(promise: Promise<T>, fallback: T): Promise<T> => promise.catch(() => fallback);

/** Gap analysis on <10/mo keywords is noise, so ask DFS to drop them upstream. */
const GAP_FILTERS: DfsFilter = [["keyword_data.keyword_info.search_volume", ">", 10]];

function localeOf(opts: { locationName?: string; languageCode?: string }) {
  return {
    locationName: opts.locationName || DEFAULT_LOCATION,
    languageCode: opts.languageCode || DEFAULT_LANGUAGE,
  };
}

/* ------------------------------------------------------------------ */
/* Overview                                                            */
/* ------------------------------------------------------------------ */

export type DomainOverviewOpts = {
  target: string;
  locationName?: string;
  languageCode?: string;
};

export async function domainOverview(opts: DomainOverviewOpts): Promise<DomainOverview> {
  const target = normalizeDomain(opts.target);
  if (!target) throw new Error("empty_target");

  const locale = localeOf(opts);
  const generatedAt = new Date().toISOString();

  if (!(await hasDataForSeoCredentials())) {
    return demoDomainOverview(target, locale.locationName, locale.languageCode, generatedAt);
  }

  // The rank overview is the only hard dependency; the rest is enrichment.
  const rankOverview = await domainRankOverview(target, locale);
  const [history, ranks, backlinks] = await Promise.all([
    settle(historicalRankOverview(target, locale), []),
    settle(bulkRanks([target]), []),
    settle(backlinksSummary(target), {}),
  ]);

  return toDomainOverview({
    target,
    locationName: locale.locationName,
    languageCode: locale.languageCode,
    generatedAt,
    rankOverview,
    history,
    authority: authorityFromRank(ranks[0]?.rank),
    backlinks: num(backlinks.backlinks),
    referringDomains: num(backlinks.referring_domains),
  });
}

/* ------------------------------------------------------------------ */
/* Tables                                                              */
/* ------------------------------------------------------------------ */

export type DomainTableOpts = {
  view: DomainTableView;
  target: string;
  locationName?: string;
  languageCode?: string;
  limit?: number;
  offset?: number;
  filters?: DfsFilter;
  orderBy?: string[];
  /** "lost" | "all" — surfaces keywords the domain no longer ranks for. */
  historicalSerpMode?: string;
};

export async function domainTable(opts: DomainTableOpts): Promise<DomainTableResult> {
  const target = normalizeDomain(opts.target);
  const locale = localeOf(opts);
  const demo = !(await hasDataForSeoCredentials());

  switch (opts.view) {
    case "organic": {
      if (demo) {
        const rows = demoKeywordRows();
        return { view: "organic", rows, total: rows.length, offset: 0 };
      }
      const offset = opts.offset ?? 0;
      const { items, total } = await rankedKeywords(target, {
        ...locale,
        limit: opts.limit ?? 1000,
        offset,
        filters: opts.filters,
        orderBy: opts.orderBy,
        historicalSerpMode: opts.historicalSerpMode,
      });
      return { view: "organic", rows: items.map(toKeywordRow), total, offset };
    }

    case "pages": {
      if (demo) return { view: "pages", rows: demoPageRows(target) };
      const items = await relevantPages(target, {
        ...locale,
        limit: opts.limit ?? 100,
        filters: opts.filters,
        orderBy: opts.orderBy,
      });
      return { view: "pages", rows: items.map(toPageRow) };
    }

    case "subdomains": {
      if (demo) return { view: "subdomains", rows: demoSubdomainRows(target) };
      const items = await subdomains(target, { ...locale, limit: opts.limit ?? 20 });
      return { view: "subdomains", rows: items.map(toSubdomainRow) };
    }

    case "competitors": {
      if (demo) return { view: "competitors", rows: demoCompetitorRows() };
      const rows = (await competitorsDomain(target, { ...locale, limit: opts.limit ?? 20 }))
        .map(toCompetitorRow)
        .filter((row) => row.domain && normalizeDomain(row.domain) !== target);
      // competitors_domain has no authority; a second bulk_ranks call fills it in
      const ranks = byDomain(await settle(bulkRanks(rows.map((r) => r.domain).slice(0, 100)), []));
      for (const row of rows) row.authority = authorityFromRank(ranks.get(normalizeDomain(row.domain))?.rank);
      return { view: "competitors", rows };
    }
  }
}

/* ------------------------------------------------------------------ */
/* Page keywords                                                       */
/* ------------------------------------------------------------------ */

export type PageKeywordsOpts = {
  url: string;
  locationName?: string;
  languageCode?: string;
  limit?: number;
};

export async function pageKeywords(opts: PageKeywordsOpts): Promise<DomainKeywordRow[]> {
  const locale = localeOf(opts);
  if (!(await hasDataForSeoCredentials())) return demoKeywordRows().slice(0, 8);

  // ranked_keywords keys off an absolute URL when you want page-level results
  const url = /^https?:\/\//i.test(opts.url) ? opts.url : `https://${opts.url}`;
  const { items } = await rankedKeywords(url, {
    ...locale,
    limit: opts.limit ?? 50,
    orderBy: ["ranked_serp_element.serp_item.etv,desc"],
  });
  return items.map(toKeywordRow);
}

/* ------------------------------------------------------------------ */
/* Compare                                                             */
/* ------------------------------------------------------------------ */

export type CompareDomainsOpts = {
  targets: string[];
  locationName?: string;
  languageCode?: string;
};

export async function compareDomains(opts: CompareDomainsOpts): Promise<DomainCompareRow[]> {
  const locale = localeOf(opts);
  const targets = opts.targets
    .map(normalizeDomain)
    .filter(Boolean)
    .filter((t, i, all) => all.indexOf(t) === i)
    .slice(0, 20);
  if (!targets.length) return [];

  if (!(await hasDataForSeoCredentials())) {
    return targets.map((domain, i) =>
      toCompareRow(domain, undefined, 60 - 5 * i, 1_000_000 - 150_000 * i, 50_000 - 8_000 * i),
    );
  }

  const [traffic, ranks, backlinks, referring] = await Promise.all([
    settle(bulkTrafficEstimation(targets, { ...locale, itemTypes: ["organic", "paid"] }), []),
    settle(bulkRanks(targets), []),
    settle(bulkBacklinks(targets), []),
    settle(bulkReferringDomains(targets), []),
  ]);
  const trafficBy = byDomain(traffic);
  const ranksBy = byDomain(ranks);
  const backlinksBy = byDomain(backlinks);
  const referringBy = byDomain(referring);

  return targets.map((domain) =>
    toCompareRow(
      domain,
      trafficBy.get(domain),
      authorityFromRank(ranksBy.get(domain)?.rank),
      num(backlinksBy.get(domain)?.backlinks) || null,
      num(referringBy.get(domain)?.referring_domains) || null,
    ),
  );
}

/* ------------------------------------------------------------------ */
/* Keyword gap                                                         */
/* ------------------------------------------------------------------ */

export type KeywordGapOpts = {
  you: string;
  competitors: string[];
  quadrant: GapQuadrant;
  locationName?: string;
  languageCode?: string;
  limit?: number;
};

/** Does the row belong in the quadrant the user picked? */
function inQuadrant(row: GapKeywordRow, quadrant: GapQuadrant, competitors: string[]): boolean {
  const matched = competitors.filter((c) => row.positions[c] != null).length;
  switch (quadrant) {
    case "shared":
      return row.you != null && matched >= 1;
    case "weak":
      // at least one competitor outranks you
      return row.you != null && competitors.some((c) => row.positions[c] != null && row.positions[c]! < row.you!);
    case "strong":
      return row.you != null && matched >= 1 && competitors.every((c) => row.positions[c] == null || row.you! < row.positions[c]!);
    case "missing":
      // every competitor ranks, you don't
      return row.you == null && matched === competitors.length;
    case "untapped":
      // some (not all) competitors rank, you don't
      return row.you == null && matched >= 1 && matched < competitors.length;
    default:
      return true;
  }
}

/** The most competitors one keyword gap compares (the page's limit). */
export const GAP_MAX_COMPETITORS = 4;

/**
 * The competitors a keyword gap actually runs against: normalised, without you or repeats, the first
 * four. Exported so AI chat's card counts the calls (one intersection per competitor, plus one
 * traffic estimate) from the same list the service then uses.
 */
export function gapCompetitors(you: string, competitors: string[]): string[] {
  const own = normalizeDomain(you);
  return competitors
    .map(normalizeDomain)
    .filter((c) => c && c !== own)
    .filter((c, i, all) => all.indexOf(c) === i)
    .slice(0, GAP_MAX_COMPETITORS);
}

export async function keywordGap(opts: KeywordGapOpts): Promise<KeywordGapResult> {
  const locale = localeOf(opts);
  const you = normalizeDomain(opts.you);
  const competitors = gapCompetitors(you, opts.competitors);
  const quadrant = opts.quadrant;

  if (!you || !competitors.length) return { quadrant, rows: [], competitors, footprint: [] };

  if (!(await hasDataForSeoCredentials())) {
    return {
      quadrant,
      rows: demoGapRows(you, competitors, quadrant),
      competitors,
      footprint: demoGapFootprint(you, competitors),
    };
  }

  // kick the footprint call off now, it is independent of the intersections
  const footprintPromise = settle(bulkTrafficEstimation([you, ...competitors], { ...locale, itemTypes: ["organic"] }), []);

  // "missing"/"untapped" need keywords you DON'T have, which is the competitor-first
  // non-intersection query; every other quadrant needs the shared set.
  const mode: "intersect" | "missing" = quadrant === "missing" || quadrant === "untapped" ? "missing" : "intersect";
  const limit = opts.limit ?? 400;
  const merged = new Map<string, GapKeywordRow>();

  await Promise.all(
    competitors.map(async (competitor) => {
      const items =
        mode === "intersect"
          ? await domainIntersection({
              target1: you,
              target2: competitor,
              intersections: true,
              ...locale,
              limit,
              filters: GAP_FILTERS,
            })
          : await domainIntersection({
              target1: competitor,
              target2: you,
              intersections: false,
              ...locale,
              limit,
              filters: GAP_FILTERS,
            });

      for (const item of items) {
        const facts = toGapKeyword(item);
        if (!facts.keyword) continue;

        let row = merged.get(facts.keyword);
        if (!row) {
          row = { ...facts, you: null, youUrl: "", positions: {}, urls: {} };
          merged.set(facts.keyword, row);
        }
        if (mode === "intersect") {
          row.you = rankOf(item.first_domain_serp_element);
          row.youUrl = urlOf(item.first_domain_serp_element);
          row.positions[competitor] = rankOf(item.second_domain_serp_element);
          row.urls[competitor] = urlOf(item.second_domain_serp_element);
        } else {
          // target1 is the competitor here, so their result is the FIRST element
          row.positions[competitor] = rankOf(item.first_domain_serp_element);
          row.urls[competitor] = urlOf(item.first_domain_serp_element);
        }
      }
    }),
  );

  const rows = [...merged.values()]
    .filter((row) => inQuadrant(row, quadrant, competitors))
    // Ties go by keyword, so the order, and which 300 are kept, don't depend on which answer came first.
    .sort((a, b) => b.volume - a.volume || (a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0))
    .slice(0, 300);

  const trafficBy = byDomain(await footprintPromise);
  const footprint = [you, ...competitors].map((domain) => ({
    domain,
    keywords: num(((trafficBy.get(domain)?.metrics ?? {}).organic ?? {}).count),
    you: domain === you,
  }));

  return { quadrant, rows, competitors, footprint };
}
