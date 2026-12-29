/**
 * Backlinks service — everything /api/backlinks/* calls.
 *
 * Four entry points: the profile overview (one required summary call plus eight
 * enrichment calls that are allowed to fail), the paged tables, the link gap
 * (which prospects link to competitors but not to you), and a bulk compare.
 *
 * Without DataForSEO credentials every one of them returns the demo dataset.
 *
 * Server-only.
 */

import { hasDataForSeoCredentials, type DfsFilter } from "@/lib/dataforseo/client";
import {
  anchors,
  backlinkCompetitors,
  backlinks,
  backlinksSummary,
  bulkBacklinks,
  bulkNewLostBacklinks,
  bulkNewLostReferringDomains,
  bulkRanks,
  bulkReferringDomains,
  bulkSpamScore,
  domainIntersection,
  domainPages,
  pageIntersection,
  referringDomains,
  referringNetworks,
  timeseriesNewLostSummary,
  timeseriesSummary,
} from "./api";
import {
  normalizeTarget,
  num,
  numOrNull,
  str,
  toBacklinkOverview,
  toBacklinkRow,
  toNetworkRow,
  toReferringDomainRow,
  topLabel,
  topLabels,
} from "./mappers";
import { demoBacklinkCompare, demoBacklinkGap, demoBacklinkOverview } from "./demo";
import type {
  AnchorTableRow,
  BacklinkCompetitorRow,
  BacklinkGapLevel,
  BacklinkGapResult,
  BacklinkMode,
  BacklinkOverview,
  BacklinkTableResult,
  BacklinkTableView,
  DomainPageTableRow,
  GapDomainRow,
  GapPageRow,
} from "./types";

export { normalizeTarget } from "./mappers";

/** Enrichment must never sink the whole report. */
const settle = <T>(promise: Promise<T>, fallback: T): Promise<T> => promise.catch(() => fallback);

/* ------------------------------------------------------------------ */
/* Overview                                                            */
/* ------------------------------------------------------------------ */

export type BacklinksOverviewOpts = {
  target: string;
  mode?: BacklinkMode;
  includeSubdomains?: boolean;
  excludeInternal?: boolean;
};

/**
 * The DataForSEO calls one overview makes: the summary, then the eight below it. AI chat's card
 * quotes it; lib/ai/tools/__tests__/calls.test.ts counts the real calls against it.
 */
export const BACKLINKS_OVERVIEW_CALLS = 9;

export async function backlinksOverview(opts: BacklinksOverviewOpts): Promise<BacklinkOverview> {
  const mode = opts.mode ?? "domain";
  const target = normalizeTarget(opts.target, mode);
  if (!target) throw new Error("empty_target");

  const generatedAt = new Date().toISOString();
  const scope = { includeSubdomains: opts.includeSubdomains ?? true, excludeInternal: opts.excludeInternal };

  if (!(await hasDataForSeoCredentials())) return demoBacklinkOverview(target, mode, generatedAt);

  // summary is the only hard dependency — everything below is enrichment
  const summary = await backlinksSummary(target, scope);
  const [timeseries, newLost, newLostBacklinks, newLostRefDomains, refDomainsSample, competitors, topPages, anchorItems] =
    await Promise.all([
      settle(timeseriesSummary(target, scope), []),
      settle(timeseriesNewLostSummary(target, scope), []),
      settle(bulkNewLostBacklinks([target]), []),
      settle(bulkNewLostReferringDomains([target]), []),
      // 1000 referring domains is enough to build a representative authority histogram
      settle(referringDomains(target, { ...scope, limit: 1000 }), []),
      settle(backlinkCompetitors(target, { limit: 10 }), []),
      settle(domainPages(target, { ...scope, limit: 5 }), []),
      settle(anchors(target, { ...scope, limit: 13 }), []),
    ]);

  const backlinkTotals = newLostBacklinks[0] ?? {};
  const domainTotals = newLostRefDomains[0] ?? {};

  return toBacklinkOverview({
    target,
    mode,
    generatedAt,
    summary,
    timeseries,
    newLost,
    newLostTotals: {
      newBacklinks: num(backlinkTotals.new_backlinks),
      lostBacklinks: num(backlinkTotals.lost_backlinks),
      newReferringDomains: num(domainTotals.new_referring_domains),
      lostReferringDomains: num(domainTotals.lost_referring_domains),
    },
    refDomainsSample,
    competitors,
    topPages,
    anchors: anchorItems,
  });
}

/* ------------------------------------------------------------------ */
/* Tables                                                              */
/* ------------------------------------------------------------------ */

export type BacklinksTableOpts = {
  view: BacklinkTableView;
  target: string;
  mode?: BacklinkMode;
  includeSubdomains?: boolean;
  excludeInternal?: boolean;
  limit?: number;
  offset?: number;
  filters?: DfsFilter;
  orderBy?: string[];
  backlinksStatusType?: string;
};

export async function backlinksTable(opts: BacklinksTableOpts): Promise<BacklinkTableResult> {
  const mode = opts.mode ?? "domain";
  const target = normalizeTarget(opts.target, mode);
  const query = {
    includeSubdomains: opts.includeSubdomains ?? true,
    excludeInternal: opts.excludeInternal,
    limit: opts.limit ?? 100,
    offset: opts.offset,
    filters: opts.filters,
    orderBy: opts.orderBy,
    backlinksStatusType: opts.backlinksStatusType,
  };

  switch (opts.view) {
    case "backlinks": {
      const { items, total } = await backlinks(target, query);
      return { view: "backlinks", rows: items.map(toBacklinkRow), total };
    }

    case "referring-domains":
      return { view: "referring-domains", rows: (await referringDomains(target, query)).map(toReferringDomainRow) };

    case "networks":
      return {
        view: "networks",
        rows: (await referringNetworks(target, { ...query, networkAddressType: "subnet" })).map(toNetworkRow),
      };

    case "anchors": {
      const items = await anchors(target, query);
      // DFS returns one anchor-less aggregate row holding the profile totals; we
      // use it as the denominator for "what share of my links use this anchor".
      const totals = items.find((a) => !a.anchor) ?? {};
      const totalDofollowDomains = Math.max(
        1,
        num(totals.referring_domains) - num(totals.referring_domains_nofollow),
      );

      const rows: AnchorTableRow[] = items
        .filter((a) => a.anchor)
        .map((a) => {
          const referring = num(a.referring_domains);
          const dofollowDomains = Math.max(0, referring - num(a.referring_domains_nofollow));
          // brand/navigational anchors are allowed to dominate; keyword anchors aren't
          const branded = /^[a-z0-9.\s-]{1,30}$/i.test(str(a.anchor)) && str(a.anchor).split(/\s+/).length <= 3;
          return {
            anchor: str(a.anchor),
            backlinks: num(a.backlinks),
            referringDomains: referring,
            spamScore: numOrNull(a.backlinks_spam_score),
            dofollowDomains,
            overOptimized: (totalDofollowDomains ? dofollowDomains / totalDofollowDomains : 0) > 0.15 && !branded,
            spammy: num(a.backlinks) > 500 && referring <= 3,
          };
        });
      return { view: "anchors", rows };
    }

    case "pages": {
      const rows: DomainPageTableRow[] = (await domainPages(target, query)).map((item) => {
        const summary = item.page_summary ?? {};
        const meta = item.meta ?? {};
        return {
          url: String(item.page ?? item.url ?? ""),
          referringDomains: num(summary.referring_domains),
          backlinks: num(summary.backlinks),
          rank: num(summary.rank),
          spamScore: typeof summary.backlinks_spam_score === "number" ? summary.backlinks_spam_score : null,
          title: String(meta.title ?? ""),
          wordsCount: typeof meta.words_count === "number" ? meta.words_count : null,
          internalLinks: typeof meta.internal_links_count === "number" ? meta.internal_links_count : null,
          externalLinks: typeof meta.external_links_count === "number" ? meta.external_links_count : null,
        };
      });
      return { view: "pages", rows };
    }
  }
}

/* ------------------------------------------------------------------ */
/* Link gap                                                            */
/* ------------------------------------------------------------------ */

export type BacklinksGapOpts = {
  target: string;
  competitors: string[];
  mode?: BacklinkMode;
  level?: BacklinkGapLevel;
  limit?: number;
};

/**
 * Prospects that link to the competitors but NOT to you. DFS wants the competitor
 * list as a 1-based map ("1" → domain) and echoes those keys back on each item, so
 * we keep the map around to translate keys → domains for the `linksTo` column.
 */
export async function backlinksGap(opts: BacklinksGapOpts): Promise<BacklinkGapResult> {
  const level = opts.level ?? "domain";
  const target = normalizeTarget(opts.target, "domain");
  const competitors = opts.competitors
    .map((c) => normalizeTarget(c, "domain"))
    .filter(Boolean)
    .slice(0, 19); // slot "1"…"19", DFS caps the intersection at 20 targets

  if (!competitors.length) return { level, rows: [], pageRows: [], competitors: [] };

  const targets: Record<string, string> = {};
  competitors.forEach((domain, i) => {
    targets[String(i + 1)] = domain;
  });
  const domainOf = (key: string): string => targets[key] ?? "";

  if (!(await hasDataForSeoCredentials())) return demoBacklinkGap(competitors, level);

  if (level === "page") {
    const pageRows: GapPageRow[] = (
      await pageIntersection({
        targets,
        excludeTargets: [target],
        limit: opts.limit ?? 100,
        orderBy: ["1.rank,desc"],
      })
    )
      .map((item) => {
        const intersection = item.page_intersection ?? {};
        const keys = Object.keys(intersection);
        // take the first actual backlink as the representative row
        const first = keys.flatMap((k) => (Array.isArray(intersection[k]) ? intersection[k]! : []))[0] ?? {};
        const linking = keys.filter((k) => (intersection[k]?.length ?? 0) > 0).map(domainOf).filter(Boolean);
        return {
          url: str(item.url_from) || str(first.url_from),
          domain: str(first.domain_from),
          anchor: str(first.anchor),
          itemType: str(first.item_type) || "anchor",
          dofollow: !!first.dofollow,
          domainRank: num(first.domain_from_rank),
          pageRank: num(first.page_from_rank),
          spamScore: numOrNull(first.backlink_spam_score),
          firstSeen: str(first.first_seen).slice(0, 10) || null,
          linksTo: linking.length ? linking : keys.map(domainOf).filter(Boolean),
        };
      })
      .filter((row) => row.domain && row.domain.toLowerCase() !== target.toLowerCase());

    return { level, rows: [], pageRows, competitors };
  }

  const rows: GapDomainRow[] = (
    await domainIntersection({
      targets,
      excludeTargets: [target],
      limit: opts.limit ?? 100,
      orderBy: ["1.rank,desc"],
    })
  )
    .map((item) => {
      const intersection = item.domain_intersection ?? {};
      const keys = Object.keys(intersection);
      const first = intersection[keys[0]] ?? {};
      const attributes = first.referring_links_attributes;
      return {
        domain: str(first.target),
        rank: num(first.rank),
        backlinks: num(first.backlinks),
        spamScore: numOrNull(first.backlinks_spam_score),
        firstSeen: str(first.first_seen).slice(0, 10) || null,
        dofollow: Math.max(0, num(first.backlinks) - num(attributes?.nofollow)),
        country: topLabel(first.referring_links_countries),
        platformTypes: topLabels(first.referring_links_platform_types, 2),
        linksTo: keys.map(domainOf).filter(Boolean),
      };
    })
    .filter((row) => row.domain && row.domain.toLowerCase() !== target.toLowerCase());

  return { level, rows, pageRows: [], competitors };
}

/* ------------------------------------------------------------------ */
/* Compare                                                             */
/* ------------------------------------------------------------------ */

export type BacklinksCompareOpts = {
  target: string;
  competitors: string[];
};

/** You + your competitors side by side. intersections/competition stay 0 here —
 *  they only mean something inside a single profile's competitor list. */
export async function backlinksCompare(opts: BacklinksCompareOpts): Promise<BacklinkCompetitorRow[]> {
  const domains = [
    normalizeTarget(opts.target, "domain"),
    ...opts.competitors.map((c) => normalizeTarget(c, "domain")).filter(Boolean),
  ]
    .filter((d, i, all) => all.indexOf(d) === i)
    .slice(0, 20);
  if (!domains.length) return [];

  if (!(await hasDataForSeoCredentials())) return demoBacklinkCompare(domains);

  const [ranks, spam, backlinkCounts, referring] = await Promise.all([
    settle(bulkRanks(domains), []),
    settle(bulkSpamScore(domains), []),
    settle(bulkBacklinks(domains), []),
    settle(bulkReferringDomains(domains), []),
  ]);
  const index = <T extends { target?: string }>(items: T[]) => new Map(items.map((i) => [String(i.target), i]));
  const ranksBy = index(ranks);
  const spamBy = index(spam);
  const backlinksBy = index(backlinkCounts);
  const referringBy = index(referring);

  return domains.map((domain) => ({
    domain,
    rank: num(ranksBy.get(domain)?.rank),
    intersections: 0,
    competition: 0,
    backlinks: num(backlinksBy.get(domain)?.backlinks),
    referringDomains: num(referringBy.get(domain)?.referring_domains),
    spamScore: typeof spamBy.get(domain)?.spam_score === "number" ? spamBy.get(domain)!.spam_score! : null,
  }));
}
