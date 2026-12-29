/**
 * Loads what this business's earlier runs know about the places around it: its latest map scans and
 * the places its nearby-business and profile runs found. Free (reads saved runs). Server-only.
 * Keyword gaps pick competitors from it; AI visibility matches the businesses an answer names against it.
 */

import { getRun, listRuns } from "../store";
import type { LocalBusiness, LocalRunSummary, Place } from "../types";
import { gridOf, latestGridRuns, placesIn, type GridView } from "./known";

export interface Known {
  grids: GridView[];
  /** Every place the runs found, one per cid, the business itself included when a run listed it. */
  places: Place[];
}

/** `runs`: the business's run summaries when the caller already has them (newest first). */
export async function knownFor(business: LocalBusiness, runs?: LocalRunSummary[]): Promise<Known> {
  const all = runs ?? (await listRuns(business.id));
  const grids: GridView[] = [];
  for (const summary of latestGridRuns(all, 10)) {
    const run = await getRun(summary.id);
    const g = run ? gridOf(run) : null;
    if (g) grids.push(g);
  }
  const byCid = new Map<string, Place>();
  for (const g of grids) for (const [cid, p] of g.places) if (!byCid.has(cid)) byCid.set(cid, p);
  const others = all.filter((r) => (r.kind === "neighbours" || r.kind === "info") && r.status === "done").slice(0, 10);
  for (const summary of others) {
    const run = await getRun(summary.id);
    for (const p of run ? placesIn(run.data) : []) if (!byCid.has(p.cid)) byCid.set(p.cid, p);
  }
  return { grids, places: [...byCid.values()] };
}

/** DataForSEO Labs and the AI scrapers answer per country: "Austin,Texas,United States" → "United States". */
export function countryOf(locationName: string | null): string {
  const last = String(locationName ?? "").split(",").map((s) => s.trim()).filter(Boolean).pop();
  return last || "United States";
}
