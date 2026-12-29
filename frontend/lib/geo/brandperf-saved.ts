/**
 * Saved Brand Performance reports, for when the answer decides whether someone pays.
 *
 * lib/history/store hides every database error, so when the database can't be read, its reads say that
 * nothing is saved, and the person would pay for a report they already have. These throw
 * SavedUnavailable instead. That means "couldn't tell", never "none": don't start anything after it.
 *
 * A report belongs to the Brain of the property it was made for. `scope` is always one Brain, and
 * reports from any other are never returned, even for the same site and brand. Only savedByJob has no
 * `scope`: a job's id belongs to one report, and its caller checks whose it is.
 *
 * Server-only. It only reads.
 */

import { brainScopeOf } from "@/lib/brain/scope";
import { bufferList } from "@/lib/history/buffer";
import { historyDb } from "@/lib/history/store";
import type { PendingHistoryRow } from "@/lib/history/types";
import type { BrandPerfReport } from "./types";

/** The saved reports couldn't be read. It doesn't mean there are none. */
export class SavedUnavailable extends Error {
  constructor(cause: unknown) {
    super("saved_unavailable", { cause });
    this.name = "SavedUnavailable";
  }
}

export interface SavedBrandReport {
  id: string;
  savedAt: string;
  /** The Brain it was saved in. "" for none. */
  scope: string;
  meta: Record<string, unknown> | null;
  report: BrandPerfReport;
}

/** More than are asked for, in case the newest are in an older format that can't be read. */
const SPARE = 5;

const parsed = (json: string | null | undefined): unknown => {
  try {
    return JSON.parse(json ?? "null");
  } catch {
    return null;
  }
};

function reportFrom(row: { id: unknown; scope: unknown; meta: unknown; data: unknown; at: unknown }): SavedBrandReport | null {
  const report = (row.data as { report?: BrandPerfReport } | null)?.report;
  if (!report || typeof report !== "object" || !Array.isArray(report.competitors) || report.demo) return null;
  return {
    id: String(row.id),
    savedAt: row.at instanceof Date ? row.at.toISOString() : String(row.at),
    scope: brainScopeOf(typeof row.scope === "string" ? row.scope : ""),
    meta: row.meta && typeof row.meta === "object" ? (row.meta as Record<string, unknown>) : null,
    report,
  };
}

/** The newest reports that match, in the database and in the rows still waiting to go there. */
async function find(where: string, params: unknown[], waits: (row: PendingHistoryRow) => boolean, limit: number): Promise<SavedBrandReport[]> {
  try {
    // The waiting rows first. Each one is in the database before it stops waiting, so a row that moves
    // between these two reads is still found. The other way round, both could miss it.
    const waiting = bufferList("brandperf").filter(waits);
    const client = await historyDb();
    if (!client) throw new Error("the database isn't open");
    const { rows } = await client.query(
      `SELECT id, scope, meta, data, created_at FROM history WHERE tool = 'brandperf' AND ${where} ORDER BY created_at DESC LIMIT ${limit + SPARE}`,
      params,
    );
    const found = new Map<string, SavedBrandReport>();
    const all = [
      ...waiting.map((row) => ({ id: row.id, scope: row.scope, meta: parsed(row.meta), data: parsed(row.data), at: row.createdAt })),
      ...rows.map((row) => ({ id: row.id, scope: row.scope, meta: row.meta, data: row.data, at: row.created_at })),
    ];
    for (const row of all) {
      const saved = reportFrom(row);
      if (saved) found.set(saved.id, saved);
    }
    return [...found.values()].sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1)).slice(0, limit);
  } catch (err) {
    throw new SavedUnavailable(err);
  }
}

/** A Brain's newest reports with this brandPerfKey, whichever competitors they used. */
export const savedReports = (query: string, scope: string, limit = 1): Promise<SavedBrandReport[]> =>
  find(
    "query = $1 AND COALESCE(scope, '') = $2",
    [query, brainScopeOf(scope)],
    (row) => row.query === query && (row.scope ?? "") === brainScopeOf(scope),
    limit,
  );

/** A Brain's newest reports of this site, whatever the brand and market. */
export const savedReportsOfSite = (domain: string, scope: string, limit = 1): Promise<SavedBrandReport[]> =>
  find(
    "left(query, length($1::text)) = $1::text AND COALESCE(scope, '') = $2",
    [`${domain}::`, brainScopeOf(scope)],
    (row) => row.query.startsWith(`${domain}::`) && (row.scope ?? "") === brainScopeOf(scope),
    limit,
  );

/**
 * Whether only other Brains have a report with this brandPerfKey. Analyze used to open one of those for
 * free. It's another property's, so it never opens now, and Analyze asks before paying instead.
 */
export const savedElsewhere = async (query: string, scope: string): Promise<boolean> =>
  (
    await find(
      "query = $1 AND COALESCE(scope, '') <> $2",
      [query, brainScopeOf(scope)],
      (row) => row.query === query && (row.scope ?? "") !== brainScopeOf(scope),
      1,
    )
  ).length > 0;

/** The report this job saved, in any Brain. Check its `scope` before showing it. */
export const savedByJob = async (jobId: string): Promise<SavedBrandReport | null> =>
  jobId
    ? ((await find("meta->>'jobId' = $1", [jobId], (row) => (parsed(row.meta) as { jobId?: unknown } | null)?.jobId === jobId, 1))[0] ?? null)
    : null;
