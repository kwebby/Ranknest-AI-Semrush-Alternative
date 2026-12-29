import type { RowActionItem } from "@/components/actions/actionItems";
import type {
  AnchorTableRow,
  BacklinkCompetitorRow,
  BacklinkNetworkNode,
  BacklinkOverview,
  BacklinkPageRow,
  BacklinkRow,
  GapDomainRow,
  GapPageRow,
  ReferringDomainRow,
  ReferringNetworkRow,
} from "@/lib/backlinks/types";
import type { Month } from "./months";
import { MODES, pct, type BacklinkAnalysis, type BacklinkCompareRow } from "./useBacklinks";

/*
 * How each row reads in a note, the clipboard and an AI question. Rows about the sites that link
 * (backlinks, anchors, referring domains and networks, link-gap prospects) are other people's
 * pages and words, so they are marked third-party; the profile's own numbers, its best pages and
 * the AI verdict are the user's report.
 */

export const drOf = (rank: number | null | undefined) => (rank != null ? Math.round(rank / 10) : null);
export const siteOf = (domain: string) => (domain ? `https://${domain}` : null);
export const bare = (url: string) => url.replace(/^https?:\/\//, "");

export const backlinkItem = (r: BacklinkRow): RowActionItem => ({
  source: "Backlinks",
  title: r.domainFrom,
  fields: [
    ["Anchor", r.anchor || "(no anchor)"],
    ["Target", r.urlTo],
    [
      "Type",
      [
        r.itemType,
        r.isNew && "new",
        r.isLost && "lost",
        (r.isBroken || (r.urlToStatus != null && r.urlToStatus >= 400)) && "broken",
      ]
        .filter(Boolean)
        .join(", "),
    ],
    ["Follow", r.dofollow ? "follow" : "nofollow"],
    ["DR", drOf(r.domainFromRank)],
    ["Spam", r.spamScore],
    ["First seen", r.firstSeen],
    ["Last seen", r.lastSeen],
    ["Placement", r.semanticLocation],
    ["Source country", r.country],
  ],
  url: r.urlFrom,
  text: r.textPre || r.textPost ? `…${r.textPre} ${r.anchor || "[link]"} ${r.textPost}…` : null,
  thirdParty: true,
});

export const referringDomainItem = (r: ReferringDomainRow): RowActionItem => ({
  source: "Referring domains",
  title: r.domain,
  fields: [
    ["DR", drOf(r.rank)],
    ["Backlinks", r.backlinks],
    ["Dofollow", `${r.backlinks ? Math.round((r.dofollow / r.backlinks) * 100) : 0}%`],
    ["Spam", r.spamScore],
    ["Country", r.country],
    ["First seen", r.firstSeen],
  ],
  url: siteOf(r.domain),
  thirdParty: true,
});

export const networkItem = (r: ReferringNetworkRow): RowActionItem => ({
  source: "Referring networks",
  title: r.network,
  fields: [
    ["Ref. domains", r.referringDomains],
    ["Backlinks", r.backlinks],
    ["Top TLD", r.topTld ? `.${r.topTld}` : null],
    ["Top platform", r.topPlatform],
    ["PBN risk", `${r.risk}/100`],
  ],
  thirdParty: true,
});

export const anchorItem = (r: AnchorTableRow): RowActionItem => ({
  source: "Anchor text",
  title: r.anchor || "(empty anchor)",
  fields: [
    ["Backlinks", r.backlinks],
    ["Ref. domains", r.referringDomains],
    ["Dofollow domains", r.dofollowDomains],
    ["Spam", r.spamScore],
    ["Over-optimized", r.overOptimized || null],
    ["Spam pattern", r.spammy || null],
  ],
  thirdParty: true,
});

export const bestPageItem = (r: BacklinkPageRow): RowActionItem => ({
  source: "Best pages by links",
  title: bare(r.url),
  fields: [
    ["Title", r.title],
    ["Ref. domains", r.referringDomains],
    ["Backlinks", r.backlinks],
    ["Rank", drOf(r.rank)],
    ["Spam", r.spamScore],
    ["Words", r.wordsCount],
  ],
  url: r.url,
});

export const similarProfileItem = (c: BacklinkCompetitorRow): RowActionItem => ({
  source: "Similar link profiles",
  title: c.domain,
  fields: [
    ["Shared referring domains", c.intersections],
    ["Competition", `${Math.round(100 * c.competition)}%`],
  ],
  url: siteOf(c.domain),
});

export const gapDomainItem = (r: GapDomainRow): RowActionItem => ({
  source: "Link gap",
  title: r.domain,
  fields: [
    ["DR", drOf(r.rank)],
    ["Backlinks", r.backlinks],
    ["Spam", r.spamScore],
    ["Links to", r.linksTo.join(", ")],
    ["First seen", r.firstSeen],
  ],
  url: siteOf(r.domain),
  thirdParty: true,
});

export const gapPageItem = (r: GapPageRow): RowActionItem => ({
  source: "Link gap",
  title: bare(r.url),
  fields: [
    ["Anchor", r.anchor],
    ["Type", r.dofollow ? r.itemType : `${r.itemType}, nofollow`],
    ["DR", drOf(r.domainRank)],
    ["Spam", r.spamScore],
    ["Links to", r.linksTo.join(", ")],
    ["First seen", r.firstSeen],
  ],
  url: r.url,
  thirdParty: true,
});

export const compareItem = (row: BacklinkCompareRow, you: boolean): RowActionItem => ({
  source: "Backlink comparison",
  title: you ? `${row.domain} (you)` : row.domain,
  fields: [
    ["DR", drOf(row.rank)],
    ["Backlinks", row.backlinks],
    ["Ref. domains", row.referringDomains],
    ["Spam", row.spamScore],
  ],
  url: siteOf(row.domain),
});

/** The profile's headline numbers — the Overview tab as one row. */
export function profileItem(ov: BacklinkOverview): RowActionItem {
  const follow = ov.dofollow + ov.nofollow;
  return {
    source: "Backlinks",
    title: ov.target,
    fields: [
      ["Mode", MODES.find((m) => m.key === ov.mode)?.label],
      ["Authority", ov.rank != null ? `${Math.round(ov.rank / 10)}/100` : null],
      ["Referring domains", ov.referringDomains],
      ["Backlinks", ov.backlinks],
      ["Referring pages", ov.referringPages],
      ["Referring IPs", ov.referringIps],
      ["Referring subnets", ov.referringSubnets],
      ["Spam score", ov.spamScore],
      ["Dofollow", follow ? `${pct(ov.dofollow, follow)}%` : null],
      ["Editorial links", ov.health ? `${ov.health.editorialPct}%` : null],
      ["Broken backlinks", ov.brokenBacklinks],
      ["Profile health", ov.health ? `${ov.health.score} (${ov.health.grade})` : null],
      ["New referring domains", ov.newReferringDomains],
      ["Lost referring domains", ov.lostReferringDomains],
      ["First seen", ov.firstSeen],
    ],
    url: /^https?:\/\//i.test(ov.target) ? ov.target : siteOf(ov.target),
  };
}

export function analysisItem(a: BacklinkAnalysis): RowActionItem {
  return {
    source: "Backlink analysis",
    title: a.target,
    fields: [
      ...a.strengths.map((x) => ["Strength", x] as const),
      ...a.risks.map((x) => ["Risk", x] as const),
      ...a.opportunities.map((x, i) => [`Opportunity ${i + 1}`, x] as const),
    ],
    text: a.verdict,
  };
}

/** A site on the network graph. */
export const networkNodeItem = (n: BacklinkNetworkNode): RowActionItem => ({
  source: "Referring domains",
  title: n.domain,
  fields: [
    ["DR", n.rank],
    ["Spam", n.spam],
  ],
  url: siteOf(n.domain),
  thirdParty: true,
});

/** One month of the profile's growth. */
export const monthItem = (m: Month, target: string): RowActionItem => ({
  source: "Backlink growth",
  title: `${m.label}: ${target}`,
  fields: [
    ["New domains", m.newDomains],
    ["Lost domains", m.lostDomains],
    ["Referring domains", m.domains],
    ["New backlinks", m.newBacklinks],
    ["Lost backlinks", m.lostBacklinks],
    ["Backlinks", m.backlinks],
    ["Authority", m.authority],
  ],
});
