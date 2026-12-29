import type { RowActionItem } from "@/components/actions/actionItems";
import type { HistoryItem } from "@/components/history/HistoryModal";
import type { ExportRow } from "@/lib/export";
import { brainScopeOf } from "@/lib/brain/scope";
import { compact } from "@/lib/geo/aivis-demo";
import type { BrandPerfChoices } from "@/lib/geo/brandperf-jobs";
import { BRANDPERF_AI_CALLS, brandPerfCalls } from "@/lib/geo/brandperf-price";
import type { BrandPerfCompetitor, BrandPerfHeatmapRow, BrandPerfReport } from "@/lib/geo/types";

/** Brand Performance's data: what each part says when it's kept, copied or asked about, and the saved reports. No React and no requests. */

/** What's picked, for the details panel. */
export type BrandPick =
  | { kind: "summary" }
  | { kind: "brand"; brand: string }
  | { kind: "driver"; name: string }
  | { kind: "opportunity"; index: number }
  | { kind: "strengths" }
  | { kind: "weaknesses" }
  | { kind: "drivers" }
  | { kind: "domains" };

export const samePick = (a: BrandPick | null, b: BrandPick): boolean => !!a && JSON.stringify(a) === JSON.stringify(b);

/** Where a note, a copy or a question came from. The built-in sample always says so: its numbers are made up. */
export const sourceOf = (report: Pick<BrandPerfReport, "demo">): string => (report.demo ? "Brand performance (sample report, made-up numbers)" : "Brand performance");

/** A name for the exported file. The sample's says so. */
export const exportName = (report: Pick<BrandPerfReport, "demo" | "domain">): string => `${report.demo ? "sample-" : ""}brand-performance-${report.domain}`;

export const competitorRows = (report: BrandPerfReport): { headers: string[]; rows: ExportRow[] } => ({
  headers: ["Brand", "Share of Voice %", "Sentiment", "Mentions", "You"],
  rows: report.competitors.map((c) => [c.brand, c.sov, c.sentiment, c.mentions, c.isYou ? "yes" : ""]),
});

/** The brands that can go on the chart: the ones with a sentiment score, and always yours. */
export const plottable = (report: BrandPerfReport): BrandPerfCompetitor[] => report.competitors.filter((c) => c.isYou || c.sentiment > 0);

/** The brand that leads on a driver, when anyone does. */
export const leaderOf = (row: BrandPerfHeatmapRow): string | null => (row.values.some((c) => c.brand === row.leader && c.frequency > 0) ? row.leader : null);

export const CAPITAL = { positive: "Positive", neutral: "Neutral", negative: "Negative", high: "High", medium: "Medium", low: "Low" } as const;

export function itemFor(report: BrandPerfReport, pick: BrandPick): RowActionItem | null {
  const source = sourceOf(report);
  switch (pick.kind) {
    case "summary":
      return {
        source,
        title: `${report.brand} (${report.domain})`,
        fields: [
          ["Share of Voice", `${report.sov}%`],
          ["Share of Voice rank", `#${report.sovRank} of ${report.competitors.length}`],
          ["Sentiment Score", report.sentiment.score],
          ["Mentions", compact(report.mentions)],
          ["Citations", compact(report.citations)],
          ["Overall Sentiment", `${report.sentiment.split.positive}% positive, ${report.sentiment.split.neutral}% neutral, ${report.sentiment.split.negative}% negative`],
          ["Sentiment by platform", report.platformSentiment.map((p) => `${p.platform} ${p.favorable}% favorable`).join(", ")],
          ["Location", report.locationName],
        ],
        text: report.insight,
      };
    case "brand": {
      const c = report.competitors.find((x) => x.brand === pick.brand);
      return c
        ? {
            source,
            title: c.brand,
            fields: [
              ["Share of Voice", `${c.sov}%`],
              ["Sentiment", c.sentiment > 0 ? c.sentiment : null],
              ["Mentions", compact(c.mentions)],
              ["You", c.isYou || null],
            ],
          }
        : null;
    }
    case "driver": {
      const row = report.heatmap.rows.find((r) => r.driver === pick.name);
      if (row) {
        return {
          source,
          title: `Business driver: ${row.driver}`,
          fields: [...row.values.map((cell) => [cell.brand, cell.frequency] as const), ["Category leader", leaderOf(row)]],
        };
      }
      const driver = report.drivers.find((d) => d.name === pick.name);
      return driver ? { source, title: `Business driver: ${driver.name}`, fields: [["Sentiment", driver.sentiment], ["Frequency", driver.frequency]], text: driver.note } : null;
    }
    case "opportunity": {
      const opp = report.opportunities[pick.index];
      return opp ? { source, title: opp.title, fields: [["Urgency", opp.urgency], ["Brand", report.brand]], text: opp.detail } : null;
    }
    case "strengths":
      return report.strengths.length ? { source, title: `${report.brand}: brand strength factors`, text: report.strengths.join("; ") } : null;
    case "weaknesses":
      return report.weaknesses.length ? { source, title: `${report.brand}: areas for improvement`, text: report.weaknesses.join("; ") } : null;
    case "drivers":
      return report.drivers.length
        ? {
            source,
            title: `${report.brand}: sentiment by driver`,
            fields: report.drivers.map((d) => [d.name, `${d.sentiment} · ${d.frequency}${d.note ? ` — ${d.note}` : ""}`] as const),
          }
        : null;
    case "domains":
      return report.topDomains.length ? { source, title: `${report.brand}: top cited domains`, fields: report.topDomains.map((d) => [d.domain, d.count] as const) } : null;
  }
}

/* ---------------------------------------------------------- choices and competitors */

/** What a run is of, as the server uses it. */
export type Choices = BrandPerfChoices;

/** The analysis uses at most this many (lib/geo/brandperf.ts), so the form takes no more. */
export const MAX_RIVALS = 4;

export const sameChoices = (a: Choices, b: Choices): boolean =>
  a.domain === b.domain && a.brand === b.brand && a.locationName === b.locationName && a.languageCode === b.languageCode && JSON.stringify(a.competitors) === JSON.stringify(b.competitors);

/**
 * The competitors a report was asked for, from its line in History. Empty means it found its own. Null
 * means nobody knows: it was saved before the app kept them. Never guess them from the report's rows:
 * it leaves some out, such as a competitor nobody mentions.
 */
export function usedCompetitors(meta: unknown): string[] | null {
  const list = (meta as { competitors?: unknown } | null | undefined)?.competitors;
  return Array.isArray(list) && list.every((name) => typeof name === "string") ? (list as string[]) : null;
}

/**
 * Whether two lists name the same competitors, for what the page says about a saved report. Order and
 * case don't count here, so nobody is asked to pay again just for those. (A running analysis is only
 * joined when they're exactly the same.)
 */
export function sameCompetitors(a: readonly string[], b: readonly string[]): boolean {
  const names = (list: readonly string[]) => JSON.stringify([...new Set(list.map((name) => name.trim().toLowerCase()))].sort());
  return names(a) === names(b);
}

/** The competitors a report used, in words. */
export const usedText = (used: readonly string[] | null): string => (!used ? "not known (saved before the app kept them)" : used.length ? used.join(", ") : "found automatically");

/** What a run is of, in words. */
export const describeRun = (c: Choices): string =>
  `${c.brand} (${c.domain}), ${c.locationName}, ${c.competitors.length ? `against ${c.competitors.join(", ")}` : "finding its own competitors"}`;

/** Whether a report is of what's in the form, apart from its competitors. Analyze finds a saved report this way. */
export const sameSubject = (report: Pick<BrandPerfReport, "domain" | "brand" | "locationName" | "languageCode">, form: Choices): boolean =>
  [report.domain, report.brand, report.locationName, report.languageCode].join("::").toLowerCase() === [form.domain, form.brand, form.locationName, form.languageCode].join("::").toLowerCase();

/** What a new report uses, as AI chat's cards say. The page doesn't know whether an AI model is set up. */
export function priceOf({ competitors }: Choices): string {
  const { low } = brandPerfCalls(competitors.length, false);
  const { high } = brandPerfCalls(competitors.length, true);
  return `${low}–${high} DataForSEO calls, and ${BRANDPERF_AI_CALLS} calls to your AI model if one is set up`;
}

/**
 * Whether a saved report may be opened while this Brain's property is selected ("" for no property).
 * It must be this property's. One that isn't filed under any property may be opened too, or nobody
 * could ever reach it, but only when someone picks it: Analyze and the banner never open one.
 */
export const opensHere = (reportBrain: string, selectedBrain: string): boolean => !selectedBrain || !reportBrain || reportBrain === selectedBrain;

/** A paid report that isn't saved yet. */
export interface Unsaved {
  /** Its job's id. */
  id: string;
  choices: Choices;
  /** It's kept on disk, so it's still there if RanknestAI closes. */
  onDisk: boolean;
}

/* ---------------------------------------------------------- saved reports */

/**
 * A saved report in the list, with the numbers its line in History holds ("SoV 39.2% · sentiment 75 ·
 * 127 mentions"). They're null when the line reads differently. The whole report is only read when it's opened.
 */
export interface SavedReport {
  id: string;
  title: string;
  line: string;
  brand: string;
  domain: string;
  location: string;
  at: string;
  sov: number | null;
  sentiment: number | null;
  /** As the line writes it: "127" or "2.1k". */
  mentionsText: string | null;
  mentions: number | null;
  byChat: boolean;
  /** The competitors it was asked for (usedCompetitors). */
  used: string[] | null;
  /** The Brain of the property it was saved for. "" for none. */
  scope: string;
  /** Reports with the same one can be compared: the same site, brand, country and language. */
  query: string;
}

const UNIT: Record<string, number> = { k: 1e3, M: 1e6, B: 1e9 };

export function readSaved(item: HistoryItem): SavedReport {
  const line = item.subtitle ?? "";
  const found = /SoV (\d+(?:\.\d+)?)% · sentiment (\d+) · ((\d+(?:\.\d+)?)([kMB])?) mentions/.exec(line);
  const title = item.title ?? "Report";
  return {
    id: item.id,
    title,
    line,
    brand: title.replace(/ — Brand Performance$/, ""),
    domain: item.query.split("::")[0] ?? "",
    location: item.location ?? "",
    at: item.createdAt,
    sov: found ? Number(found[1]) : null,
    sentiment: found ? Number(found[2]) : null,
    mentionsText: found ? found[3] : null,
    mentions: found ? Math.round(Number(found[4]) * (found[5] ? UNIT[found[5]] : 1)) : null,
    byChat: / · AI chat$/.test(line),
    used: usedCompetitors((item as { meta?: unknown }).meta),
    scope: brainScopeOf((item as { scope?: unknown }).scope),
    query: item.query,
  };
}

/**
 * The reports to chart, oldest first: the newest report's brand, in its country and its property. Empty
 * with fewer than two, because a different brand name, country or property is a different search and
 * can't be compared.
 */
export function comparable(saved: readonly SavedReport[]): (SavedReport & { sov: number; sentiment: number; mentions: number })[] {
  const newest = saved[0];
  if (!newest) return [];
  const same = saved.filter((r): r is SavedReport & { sov: number; sentiment: number; mentions: number } => r.query === newest.query && r.scope === newest.scope && r.sov !== null && r.sentiment !== null && r.mentions !== null);
  return same.length > 1 ? [...same].reverse() : [];
}
