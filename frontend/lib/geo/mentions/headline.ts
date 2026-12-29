/**
 * The headline mention numbers of a site, wherever they came from: the newest saved report, what "Get
 * every mention" fetched, and what the keyword checks found on top. The Overview's top line and AI chat's
 * report read this. Server-only; free, it only reads.
 */

import { mentionSummary, type MentionCounts } from "@/lib/geo/visibility/findings";
import { lookUp } from "@/lib/geo/visibility/store";
import { defaultReport, listReports } from "./reports";
import { storedStats, type StoredStats } from "./store";
import type { SavedReportInfo } from "./types";

export interface MentionHeadline {
  report: SavedReportInfo | null;
  stored: StoredStats;
  own: MentionCounts | null;
}

export async function mentionHeadline(scope: string, target: string): Promise<MentionHeadline> {
  const [reports, stored] = await Promise.all([lookUp(() => listReports(target, scope)), storedStats(scope, target)]);
  return { report: defaultReport(reports), stored, own: await mentionSummary(scope, target).catch(() => null) };
}
