/**
 * Brand Performance colour scales and the sample report shown before a live run.
 *
 * Split from lib/geo/brandperf.ts (server-only) so the view can render a complete,
 * plausible analysis on first paint; `demo: true` drives the "Sample report" banner.
 */

import type {
  BrandPerfCompetitor,
  BrandPerfDriver,
  BrandPerfHeatmap,
  BrandPerfReport,
  DriverSentiment,
  Urgency,
} from "./types";

export function urgencyColor(urgency: Urgency): string {
  return urgency === "high" ? "#ef4444" : urgency === "medium" ? "#f59e0b" : "#10b981";
}

export function sentimentColor(sentiment: DriverSentiment): string {
  return sentiment === "positive" ? "#10b981" : sentiment === "negative" ? "#ef4444" : "#94a3b8";
}

/** Trailing 12 months as `YYYY-MM`, oldest first. */
function lastTwelveMonths(generatedAt: string): string[] {
  const out: string[] = [];
  const now = new Date(generatedAt);
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

/** Driver × brand grid, densest drivers first, capped at 8 rows. */
export function buildHeatmap(
  perBrand: { brand: string; drivers: { name: string; frequency: number }[] }[],
): BrandPerfHeatmap {
  const brands = perBrand.map((b) => b.brand);
  const rows = [...new Set(perBrand.flatMap((b) => b.drivers.map((d) => d.name)))]
    .map((driver) => {
      const values = perBrand.map((b) => ({
        brand: b.brand,
        frequency: b.drivers.find((d) => d.name.toLowerCase() === driver.toLowerCase())?.frequency ?? 0,
      }));
      const leader = values.reduce(
        (best, cell) => (cell.frequency > (values.find((v) => v.brand === best)?.frequency ?? -1) ? cell.brand : best),
        values[0]?.brand ?? "",
      );
      return { driver, values, leader };
    })
    .sort(
      (a, b) =>
        b.values.reduce((sum, v) => sum + v.frequency, 0) - a.values.reduce((sum, v) => sum + v.frequency, 0),
    );
  return { brands, rows: rows.slice(0, 8) };
}

/** The sample report rendered on first paint. */
export function demoBrandPerfReport(
  domainInput: string,
  brandInput: string,
  locationName: string,
  languageCode: string,
  generatedAt: string,
): BrandPerfReport {
  const domain = (domainInput || "example.com").toLowerCase();
  const brand = brandInput || "your brand";

  const competitorSeed: [string, number, number, number, boolean][] = [
    [brand, 29, 88, 2143, true],
    ["BrightSpecs", 18, 74, 1330, false],
    ["Lumeno Optical", 16, 81, 1180, false],
    ["ClearFrames", 12, 69, 890, false],
    ["Lensmark", 9, 72, 660, false],
  ];
  const competitors: BrandPerfCompetitor[] = competitorSeed.map((row) => ({
    brand: row[0],
    sov: row[1],
    sentiment: row[2],
    mentions: row[3],
    isYou: row[4],
  }));

  const drivers: BrandPerfDriver[] = [
    { name: "Home try-on", sentiment: "positive", frequency: 82, note: "Frequently praised as a differentiator" },
    { name: "Affordability", sentiment: "positive", frequency: 74, note: "$80 base price cited as good value" },
    { name: "Style selection", sentiment: "positive", frequency: 61 },
    {
      name: "Lens quality",
      sentiment: "neutral",
      frequency: 48,
      note: "Mixed — fine for most, premium lenses limited",
    },
    { name: "Customer support", sentiment: "neutral", frequency: 39 },
    {
      name: "Prescription range",
      sentiment: "negative",
      frequency: 31,
      note: "Strong prescriptions/progressives a recurring complaint",
    },
  ];

  const heatmap = buildHeatmap(
    competitorSeed.map((row, brandIndex) => ({
      brand: row[0],
      drivers: drivers.map((d, driverIndex) => ({
        name: d.name,
        frequency: Math.max(
          0,
          d.frequency - 9 * brandIndex - (driverIndex % 2) * 6 + 4 * (brandIndex !== 0 ? 1 : 0),
        ),
      })),
    })),
  );

  const months = lastTwelveMonths(generatedAt);
  const favorableWave = [70, 72, 75, 73, 78, 80, 79, 82, 84, 83, 86, 88];

  return {
    domain,
    brand,
    locationName,
    languageCode,
    generatedAt,
    demo: true,
    note: "Sample report — add DataForSEO + AI credentials in Settings → API Keys to run a live Brand Performance analysis.",
    tier: "demo",
    sov: 29,
    sovRank: 1,
    mentions: 2143,
    citations: 7916,
    audience: 13263630,
    sentiment: {
      split: { positive: 64, neutral: 24, negative: 12 },
      score: 88,
      summary: `AI assistants describe ${brand} favorably — celebrated for the home try-on program and affordable base pricing, with measured caution about lens options for strong prescriptions.`,
    },
    webSentiment: {
      total: 283616,
      split: { positive: 34, neutral: 33, negative: 33 },
      favorable: 51,
      emotions: { anger: 16, happiness: 12464, love: 2384, sadness: 16, share: 4136, fun: 72 },
    },
    competitors,
    drivers,
    heatmap,
    strengths: [
      "Home try-on program is a signature, repeatedly highlighted advantage",
      "Transparent $80 base pricing positions it as accessible premium",
      "Strong brand recognition — named first in most 'where to buy glasses online' answers",
      "In-house design + retail footprint build trust",
    ],
    weaknesses: [
      "Limited options for strong / progressive prescriptions",
      "Premium lens add-ons can erode the price advantage",
      "Customer-support experiences described as inconsistent",
      "Fewer ultra-budget frames than BrightSpecs / Lumeno",
    ],
    platformSentiment: [
      { platform: "Google AI", favorable: 86, mentions: 14307 },
      { platform: "ChatGPT", favorable: 90, mentions: 2143 },
    ],
    trend: months.map((date, i) => {
      const favorable = favorableWave[i % favorableWave.length];
      return {
        date,
        favorable,
        positive: favorable - 12,
        neutral: 24,
        negative: 100 - favorable - 12,
      };
    }),
    topDomains: [
      { domain: "reddit.com", count: 238 },
      { domain: "youtube.com", count: 211 },
      { domain: "weeklyreview.example", count: 88 },
      { domain: "dailyledger.example", count: 61 },
      { domain: "gearnotes.example", count: 54 },
    ],
    opportunities: [
      {
        title: "Close the strong-prescription narrative gap",
        detail:
          "AI answers repeatedly caveat high-index / progressive lenses. Publish authoritative content + earn third-party reviews on prescription range to flip this from a weakness to neutral.",
        urgency: "high",
      },
      {
        title: "Defend on price vs BrightSpecs & Lumeno",
        detail:
          "Competitors win the 'cheapest' driver. Lead with total value (try-on + adjustments + brand) in content AI is likely to cite.",
        urgency: "medium",
      },
      {
        title: "Seed customer-support proof",
        detail:
          "Support sentiment is only neutral. Surface response-time stats and positive support stories to lift the driver.",
        urgency: "medium",
      },
      {
        title: "Earn more Reddit / Gear Notes mentions",
        detail:
          "These domains dominate citations for the category — targeted PR and community presence compound AI visibility.",
        urgency: "low",
      },
    ],
    insight: `${brand} leads its category in AI Share of Voice (29%) with strong favorable sentiment (88). The biggest upside is neutralizing the 'strong prescription' criticism that recurs across answers, while defending the price narrative against budget competitors.`,
  };
}
