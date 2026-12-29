/**
 * Demo dataset for Domain Research.
 *
 * Every domain endpoint answers with this when the user has no DataForSEO
 * credentials, so the whole UI (charts, tables, gap quadrants) is explorable
 * before anyone pays for an API key. The numbers are deliberately plausible —
 * they are the shape of a real wwf.org-sized profile.
 */

import { changeFrom } from "./change";
import type {
  DomainCompetitorRow,
  DomainKeywordRow,
  DomainOverview,
  DomainPageRow,
  DomainSubdomainRow,
  GapFootprint,
  GapKeywordRow,
  GapQuadrant,
} from "./types";

export const DEMO_NOTE =
  "Demo data — add your Keyword & SERP Data credentials in Settings → API Keys to run live domain research.";

const DEMO_KEYWORDS = [
  "trail map",
  "hiking for beginners",
  "day hikes",
  "national park tips",
  "packing list",
  "best hiking boots",
  "how to read a map",
  "weekend camping",
  "rain jacket",
  "trail snacks",
];

export function demoKeywordRows(): DomainKeywordRow[] {
  return DEMO_KEYWORDS.map((keyword, i) => ({
    keyword,
    position: 1 + (i % 9),
    // In turn: new, up, down, unchanged.
    ...changeFrom(i % 4 === 0, [0, 1 + (i % 3), -1 - (i % 3), 0][i % 4]),
    prevPosition: null,
    volume: 90_000 - 7_000 * i,
    etv: 40_000 - 3_000 * i,
    trafficCost: 12_000 - 900 * i,
    kd: 30 + ((7 * i) % 50),
    cpc: Math.round((0.5 + 0.3 * i) * 100) / 100,
    intent: ["informational", "commercial", "transactional", "navigational"][i % 4],
    serpFeatures: [
      "organic",
      ...(i % 2 ? ["featured_snippet"] : []),
      ...(i % 3 ? ["people_also_ask"] : []),
    ],
    url: `https://example.com/${keyword.replace(/\s+/g, "-")}`,
    isFeaturedSnippet: i % 2 === 0,
    isLost: false,
    isNew: i % 4 === 0,
    trendPct: (i % 5) * 8 - 10,
    history: Array.from({ length: 12 }, (_, m) => 50_000 - 3_000 * i + Math.round(8_000 * Math.sin(m))),
  }));
}

export function demoDomainOverview(target: string, locationName: string, languageCode: string, generatedAt: string): DomainOverview {
  return {
    target: target.trim() || "example.com",
    locationName,
    languageCode,
    generatedAt,
    demo: true,
    note: DEMO_NOTE,
    authority: 50,
    organicTraffic: 3_553_761,
    organicKeywords: 73_520,
    paidTraffic: 5_140,
    paidKeywords: 5,
    trafficCost: 16_666_894,
    backlinks: 1_298_583,
    referringDomains: 60_692,
    dist: { p1: 4_063, p2_3: 8_015, p4_10: 15_516, p11_20: 12_427, p21_50: 23_506, p51_100: 9_993 },
    movers: { neu: 30_050, up: 18_334, down: 19_588, lost: 78_825 },
    history: Array.from({ length: 12 }, (_, i) => ({
      date: `2025-${String(i + 1).padStart(2, "0")}`,
      etv: 1_800_000 + Math.round(400_000 * Math.sin(i / 2)) + 30_000 * i,
      count: 120_000 - 1_500 * i,
      paidEtv: 4_000 + 100 * i,
    })),
  };
}

export function demoPageRows(target: string): DomainPageRow[] {
  return demoKeywordRows()
    .slice(0, 6)
    .map((row, i) => ({
      url: `https://${target}/${row.keyword.replace(/\s+/g, "-")}`,
      etv: 200_000 - 25_000 * i,
      keywords: 2_000 - 250 * i,
      trafficCost: 500_000 - 60_000 * i,
      dist: { p1: 80 - 8 * i, p2_3: 300, p4_10: 500, p11_20: 250, p21_50: 400, p51_100: 200 },
      movers: { neu: 50, up: 120, down: 40, lost: 10 },
    }));
}

export function demoSubdomainRows(target: string): DomainSubdomainRow[] {
  return [
    { subdomain: `www.${target}`, etv: 3_500_000, keywords: 70_000 },
    { subdomain: `blog.${target}`, etv: 120_000, keywords: 5_000 },
    { subdomain: `shop.${target}`, etv: 60_000, keywords: 2_500 },
  ];
}

export function demoCompetitorRows(): DomainCompetitorRow[] {
  return ["competitor-a.com", "competitor-b.org", "competitor-c.net", "competitor-d.io"].map((domain, i) => ({
    domain,
    intersections: 9_000 - 1_500 * i,
    commonTraffic: 800_000 - 120_000 * i,
    yourCommonTraffic: 600_000 - 90_000 * i,
    totalTraffic: 2_000_000 - 300_000 * i,
    totalKeywords: 90_000 - 12_000 * i,
    avgPosition: 12 + 3 * i,
    authority: 60 - 6 * i,
  }));
}

export function demoGapRows(you: string, competitors: string[], quadrant: GapQuadrant): GapKeywordRow[] {
  return Array.from({ length: 12 }, (_, i) => ({
    keyword: `keyword opportunity ${i + 1}`,
    volume: 40_000 - 2_500 * i,
    kd: 25 + ((5 * i) % 50),
    intent: ["informational", "commercial", "transactional"][i % 3],
    cpc: Math.round((1 + 0.4 * i) * 100) / 100,
    trendPct: (i % 4) * 7 - 7,
    // the "you don't rank" quadrants must not show a position for you
    you: quadrant === "missing" || quadrant === "untapped" ? null : 5 + (i % 8),
    youUrl: `https://${you}/p${i}`,
    positions: Object.fromEntries(competitors.map((domain, c) => [domain, 2 + ((i + c) % 9)])),
    urls: Object.fromEntries(competitors.map((domain) => [domain, `https://${domain}/p${i}`])),
  }));
}

export function demoGapFootprint(you: string, competitors: string[]): GapFootprint[] {
  return [you, ...competitors].map((domain, i) => ({
    domain,
    keywords: 80_000 - 12_000 * i,
    you: domain === you,
  }));
}
