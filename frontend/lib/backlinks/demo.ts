/**
 * Demo dataset for the Backlinks tool — served whenever DataForSEO credentials
 * are missing so every chart, table and gap view is explorable without a key.
 */

import type {
  BacklinkCompetitorRow,
  BacklinkGapResult,
  BacklinkMode,
  BacklinkOverview,
  LabelCount,
} from "./types";

export const DEMO_NOTE =
  "Demo data — add your Keyword & SERP Data credentials in Settings → API Keys to run live backlink analysis.";

const pairs = (rows: [string, number][]): LabelCount[] => rows.map(([label, count]) => ({ label, count }));

export function demoBacklinkOverview(target: string, mode: BacklinkMode, generatedAt: string): BacklinkOverview {
  const host = target.trim() || "example.com";

  const history = Array.from({ length: 18 }, (_, i) => {
    const referringDomains = 40_000 + Math.round(60_000 * Math.sin(i / 5)) + 1_500 * i;
    return {
      date: `2025-${String((i % 12) + 1).padStart(2, "0")}-01`,
      rank: 60 + (i % 8),
      backlinks: 18 * referringDomains,
      backlinksNofollow: Math.round(18 * referringDomains * 0.15),
      referringDomains,
      referringMainDomains: Math.round(0.92 * referringDomains),
    };
  });

  const newLost = Array.from({ length: 12 }, (_, i) => ({
    date: `2025-${String(i + 1).padStart(2, "0")}-01`,
    newBacklinks: 40_000 + ((9_173 * i) % 50_000),
    lostBacklinks: 30_000 + ((6_131 * i) % 60_000),
    newReferringDomains: 600 + ((137 * i) % 900),
    lostReferringDomains: 400 + ((211 * i) % 700),
  }));

  return {
    target: host,
    mode,
    generatedAt,
    demo: true,
    note: DEMO_NOTE,
    rank: 72,
    spamScore: 8,
    backlinks: 2_140_000,
    referringDomains: 78_200,
    referringMainDomains: 71_400,
    referringIps: 55_700,
    referringSubnets: 20_900,
    referringPages: 2_090_000,
    brokenBacklinks: 18_400,
    brokenPages: 2_100,
    externalLinks: 2_500,
    dofollow: 1_797_600,
    nofollow: 342_400,
    firstSeen: "2009-04-12",
    info: { server: "cloudflare", ip: "104.16.0.1", country: "US" },
    newBacklinks: 120_400,
    lostBacklinks: 98_300,
    newReferringDomains: 3_276,
    lostReferringDomains: 947,
    linkTypes: pairs([
      ["Text", 1_605_000],
      ["Image", 507_000],
      ["Form", 6_600],
      ["Redirect", 21_400],
    ]),
    linkAttributes: pairs([
      ["Follow", 1_797_600],
      ["Nofollow", 342_400],
      ["Sponsored", 502],
      ["UGC", 4_300],
    ]),
    tld: pairs([
      ["com", 46_651],
      ["org", 7_883],
      ["net", 2_395],
      ["edu", 410],
      ["gov", 79],
      ["io", 612],
      ["co", 480],
      ["de", 333],
    ]),
    countries: pairs([
      ["United States", 39_956],
      ["United Kingdom", 2_808],
      ["Germany", 2_277],
      ["Canada", 2_023],
      ["France", 1_629],
      ["Netherlands", 962],
    ]),
    platformTypes: pairs([
      ["Mass Media", 2_300],
      ["Education", 1_500],
      ["Online Services", 581],
      ["Travel Tourism", 448],
      ["Nonprofit", 431],
    ]),
    semanticLocations: pairs([
      ["Article", 126_895],
      ["Nav", 90_000],
      ["Section", 51_151],
      ["Footer", 40_000],
      ["Main", 30_000],
    ]),
    history,
    newLost,
    authorityBuckets: [
      { range: "91 - 100", count: 90 },
      { range: "81 - 90", count: 193 },
      { range: "71 - 80", count: 472 },
      { range: "61 - 70", count: 824 },
      { range: "51 - 60", count: 1_800 },
      { range: "41 - 50", count: 4_100 },
      { range: "31 - 40", count: 7_700 },
      { range: "21 - 30", count: 11_200 },
      { range: "11 - 20", count: 10_000 },
      { range: "0 - 10", count: 41_900 },
    ],
    competitors: [
      { domain: "harborlane.example", rank: 68, intersections: 8_400, competition: 1, backlinks: 1_200_000, referringDomains: 52_000, spamScore: 6 },
      { domain: "trailnotes.example", rank: 64, intersections: 7_900, competition: 0.94, backlinks: 980_000, referringDomains: 41_000, spamScore: 9 },
      { domain: "oakfield.example", rank: 61, intersections: 6_700, competition: 0.8, backlinks: 540_000, referringDomains: 33_000, spamScore: 7 },
      { domain: "northpier.example", rank: 70, intersections: 6_100, competition: 0.73, backlinks: 1_500_000, referringDomains: 61_000, spamScore: 5 },
      { domain: "millstone.example", rank: 66, intersections: 5_900, competition: 0.7, backlinks: 1_100_000, referringDomains: 58_000, spamScore: 8 },
    ],
    topPages: [
      { url: `https://www.${host}/`, referringDomains: 22_248, backlinks: 540_000, rank: 70, spamScore: 7, title: host, wordsCount: 1_200 },
      { url: `https://www.${host}/about`, referringDomains: 5_317, backlinks: 60_000, rank: 58, spamScore: 5, title: "About", wordsCount: 900 },
      { url: `https://${host}/guides/getting-started`, referringDomains: 1_466, backlinks: 12_000, rank: 52, spamScore: 4, title: "Getting started", wordsCount: 2_400 },
      { url: `https://${host}/stories`, referringDomains: 1_109, backlinks: 9_300, rank: 49, spamScore: 6, title: "Stories", wordsCount: 1_800 },
    ],
    topAnchors: [
      { anchor: host, backlinks: 320_000, referringDomains: 28_000, spamScore: 4, dofollowDomains: 24_000 },
      { anchor: "click here", backlinks: 42_000, referringDomains: 3_100, spamScore: 11, dofollowDomains: 2_600 },
      { anchor: "the guide", backlinks: 18_000, referringDomains: 1_900, spamScore: 8, dofollowDomains: 1_700 },
      { anchor: "read more", backlinks: 9_400, referringDomains: 1_200, spamScore: 6, dofollowDomains: 1_050 },
    ],
    health: { score: 78, grade: "Strong", editorialPct: 47 },
    radar: { linkPower: 51, trust: 92, dofollow: 84, editorial: 47, diversity: 73 },
    networkNodes: Array.from({ length: 28 }, (_, i) => ({
      domain: `ref-${i + 1}.com`,
      rank: 80 - (i % 9) * 7,
      spam: (7 * i) % 40,
    })),
  };
}

export function demoBacklinkGap(competitors: string[], level: "domain" | "page"): BacklinkGapResult {
  if (level === "page") {
    return {
      level,
      rows: [],
      pageRows: Array.from({ length: 15 }, (_, i) => ({
        url: `https://prospect-${i + 1}.com/blog/best-seo-tools`,
        domain: `prospect-${i + 1}.com`,
        anchor: ["best SEO tools", "this guide", "research", "(image)"][i % 4],
        itemType: i % 4 === 3 ? "image" : "anchor",
        dofollow: i % 5 !== 0,
        domainRank: 520 - 12 * i,
        pageRank: 480 - 11 * i,
        spamScore: (3 * i) % 20,
        firstSeen: "2024-0" + ((i % 9) + 1) + "-01",
        linksTo: competitors.slice(0, (i % competitors.length) + 1),
      })),
      competitors,
    };
  }
  return {
    level,
    rows: Array.from({ length: 15 }, (_, i) => ({
      domain: `prospect-${i + 1}.com`,
      rank: 520 - 12 * i,
      backlinks: 200 - 8 * i,
      spamScore: (3 * i) % 20,
      firstSeen: "2024-0" + ((i % 9) + 1) + "-01",
      dofollow: 180 - 7 * i,
      country: ["US", "GB", "DE", "CA"][i % 4],
      platformTypes: ["Blogs", "News"],
      linksTo: competitors.slice(0, (i % competitors.length) + 1),
    })),
    pageRows: [],
    competitors,
  };
}

export function demoBacklinkCompare(domains: string[]): BacklinkCompetitorRow[] {
  return domains.map((domain, i) => ({
    domain,
    rank: 70 - 4 * i,
    intersections: 0,
    competition: 0,
    backlinks: 2_000_000 - 300_000 * i,
    referringDomains: 78_000 - 9_000 * i,
    spamScore: 6 + 4 * i,
  }));
}
