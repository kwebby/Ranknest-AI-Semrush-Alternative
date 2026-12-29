import { changeText } from "@/lib/domain/change";
import type { RowActionItem } from "@/components/actions/actionItems";
import type {
  DomainCompareRow,
  DomainCompetitorRow,
  DomainHistoryPoint,
  DomainKeywordRow,
  DomainOverview,
  DomainPageRow,
  DomainSubdomainRow,
  GapKeywordRow,
  PositionDist,
} from "@/lib/domain/types";
import { SERP_FEATURE } from "./features";
import type { PageKeywordRow } from "./useDomain";

/**
 * Position bands, best first. They are in order, so they're one scale from strong to weak. The numbers
 * are always written out beside them.
 */
export const DIST_BANDS: { key: keyof PositionDist; color: string; label: string }[] = [
  { key: "p1", color: "var(--h4)", label: "#1" },
  { key: "p2_3", color: "var(--h3)", label: "2-3" },
  { key: "p4_10", color: "var(--h2)", label: "4-10" },
  { key: "p11_20", color: "var(--h1)", label: "11-20" },
  { key: "p21_50", color: "var(--ref)", label: "21-50" },
  { key: "p51_100", color: "var(--line2)", label: "51-100" },
];

/*
 * How each row reads in a note, the clipboard and an AI question. This screen is numbers about
 * domains, pages and keywords — nobody's words — so no row here is marked third-party.
 */

export const siteOf = (domain: string) => (domain ? `https://${domain}` : null);
export const bare = (url: string) => url.replace(/^https?:\/\//, "");
const money = (n: number | null | undefined) => (n != null ? `$${n.toFixed(2)}` : null);
export const distText = (dist: PositionDist) =>
  DIST_BANDS.filter((b) => dist[b.key] > 0)
    .map((b) => `${b.label}: ${dist[b.key].toLocaleString()}`)
    .join(", ");

export function positionText(r: DomainKeywordRow): string {
  if (r.isLost) return `${r.position} (lost)`;
  const change = changeText(r);
  if (change === "new") return `${r.position} (new)`;
  return change ? `${r.position} (${change} on the whole results page)` : String(r.position);
}

export const organicItem = (r: DomainKeywordRow): RowActionItem => ({
  source: "Organic keywords",
  title: r.keyword,
  fields: [
    ["Intent", r.intent],
    ["Position", positionText(r)],
    ["Volume", r.volume],
    ["Traffic", Math.round(r.etv)],
    ["KD", r.kd],
    ["CPC", money(r.cpc)],
    ["Features", r.serpFeatures.map((t) => SERP_FEATURE[t]?.label).filter(Boolean).join(", ")],
  ],
  url: r.url,
});

export const topPageItem = (r: DomainPageRow): RowActionItem => ({
  source: "Top pages by traffic",
  title: bare(r.url),
  fields: [
    ["Traffic", Math.round(r.etv)],
    ["Keywords", r.keywords],
    ["Positions", distText(r.dist)],
    ["Traffic value", r.trafficCost != null ? `$${Math.round(r.trafficCost).toLocaleString()}` : null],
  ],
  url: r.url,
});

export const pageKeywordItem = (k: PageKeywordRow, page: string): RowActionItem => ({
  source: "Page keywords",
  title: k.keyword,
  fields: [
    ["Intent", k.intent],
    ["Position", k.position],
    ["Volume", k.volume],
    ["Traffic", Math.round(k.etv)],
  ],
  url: page,
});

export const subdomainItem = (r: DomainSubdomainRow): RowActionItem => ({
  source: "Subdomains",
  title: r.subdomain,
  fields: [
    ["Traffic", Math.round(r.etv)],
    ["Keywords", r.keywords],
  ],
  url: siteOf(r.subdomain),
});

export const competitorItem = (r: DomainCompetitorRow): RowActionItem => ({
  source: "Organic competitors",
  title: r.domain,
  fields: [
    ["Authority", r.authority],
    ["Shared keywords", r.intersections],
    ["Total traffic", Math.round(r.totalTraffic)],
    ["Total keywords", r.totalKeywords],
    ["Head-to-head", r.yourCommonTraffic >= r.commonTraffic ? "You lead" : "They lead"],
  ],
  url: siteOf(r.domain),
});

export const compareItem = (r: DomainCompareRow, you: boolean): RowActionItem => ({
  source: "Domain comparison",
  title: you ? `${r.domain} (you)` : r.domain,
  fields: [
    ["Authority", r.authority],
    ["Organic traffic", Math.round(r.organicTraffic)],
    ["Keywords", r.organicKeywords],
    ["Paid traffic", Math.round(r.paidTraffic)],
    ["Backlinks", r.backlinks],
    ["Ref. domains", r.referringDomains],
  ],
  url: siteOf(r.domain),
});

export const gapItem = (r: GapKeywordRow, quadrant: string, competitors: string[]): RowActionItem => ({
  source: "Keyword gap",
  title: r.keyword,
  fields: [
    ["Gap", quadrant],
    ["Volume", r.volume],
    ["KD", r.kd],
    ["Intent", r.intent],
    ["CPC", money(r.cpc)],
    ["You", r.you ?? "not ranking"],
    ...competitors.map((c) => [c, r.positions[c] ?? "not ranking"] as const),
  ],
  url: r.youUrl || Object.values(r.urls)[0],
});

/** The Overview tab's headline numbers as one row. */
export const overviewItem = (ov: DomainOverview): RowActionItem => ({
  source: "Competitor analysis",
  title: ov.target,
  fields: [
    ["Location", `${ov.locationName} · ${ov.languageCode}`],
    ["Authority", ov.authority],
    ["Organic traffic", `${Math.round(ov.organicTraffic).toLocaleString()} visits / mo`],
    ["Organic keywords", ov.organicKeywords],
    ["Traffic cost", `$${Math.round(ov.trafficCost).toLocaleString()}`],
    ["Paid traffic", Math.round(ov.paidTraffic)],
    ["Paid keywords", ov.paidKeywords],
    ["Backlinks", ov.backlinks],
    ["Referring domains", ov.referringDomains],
    ["Positions", distText(ov.dist)],
    ["New keywords", ov.movers.neu],
    ["Improved", ov.movers.up],
    ["Declined", ov.movers.down],
    ["Lost", ov.movers.lost],
  ],
  url: siteOf(ov.target),
});

/** One month of a domain's history. */
export const monthItem = (p: DomainHistoryPoint, target: string): RowActionItem => ({
  source: "Competitor analysis",
  title: `${p.date}: ${target}`,
  fields: [
    ["Organic traffic", Math.round(p.etv)],
    ["Organic keywords", p.count],
    ["Paid traffic", Math.round(p.paidEtv)],
  ],
  url: siteOf(target),
});
