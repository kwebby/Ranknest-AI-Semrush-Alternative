/**
 * Where Bing data is kept, in the same gsc_store table (with the same JSON-file fallback) as Search
 * Console's (lib/gsc/store):
 *
 *   reports/<siteKey>-bing-<hash of the Bing site>-snapshot.json   the daily snapshot (a cache that
 *                                                                   Storage cleanup may delete)
 *   bing-ai/<siteKey>-<kind>.json                                   AI Performance imports (kept)
 *
 * The snapshot's key includes the Bing site, so a property that's matched to another Bing site later
 * never reads the old one's numbers. Server-only.
 */

import { fnv1a } from "@/lib/gsc/core";
import { deleteBingImport, isStale, readBing, readBingImport, saveBing, saveBingImport } from "@/lib/gsc/store";
import { buildAiPerformance } from "./aiPerformance";
import type { AiImport, AiKind, AiOverviewImport, AiPagesImport, AiPerformance, AiQueriesImport, BingSnapshot } from "./types";

/** The store key of a property's snapshot of one Bing site (lower-case letters, digits, hyphens). */
export const snapshotKey = (bingSite: string): string => `${fnv1a(bingSite.trim().toLowerCase()).toString(36)}-snapshot`;

export async function readSnapshot(siteUrl: string, bingSite: string): Promise<BingSnapshot | null> {
  const s = await readBing<BingSnapshot>(siteUrl, snapshotKey(bingSite));
  // Another version, property or site under the same key is not this one's.
  return s && s.version === 1 && s.siteUrl === siteUrl && s.bingSite === bingSite ? s : null;
}

export async function saveSnapshot(snapshot: BingSnapshot): Promise<void> {
  await saveBing(snapshot.siteUrl, snapshotKey(snapshot.bingSite), snapshot);
}

/** Older than a day: fetched again on the next visit. */
export const snapshotStale = (s: BingSnapshot, now = Date.now()): boolean => isStale(s, now);

/* ── AI Performance imports ──────────────────────────────────────────────── */

export async function readAiImports(siteUrl: string): Promise<{ overview: AiOverviewImport | null; pages: AiPagesImport | null; queries: AiQueriesImport | null }> {
  const [overview, pages, queries] = await Promise.all([
    readBingImport<AiOverviewImport>(siteUrl, "overview"),
    readBingImport<AiPagesImport>(siteUrl, "pages"),
    readBingImport<AiQueriesImport>(siteUrl, "queries"),
  ]);
  return {
    overview: overview?.kind === "overview" ? overview : null,
    pages: pages?.kind === "pages" ? pages : null,
    queries: queries?.kind === "queries" ? queries : null,
  };
}

export async function readAiPerformance(siteUrl: string): Promise<AiPerformance | null> {
  const { overview, pages, queries } = await readAiImports(siteUrl);
  return buildAiPerformance(siteUrl, overview, pages, queries);
}

/** Replaces that kind's import. */
export async function saveAiImport(siteUrl: string, imported: AiImport): Promise<void> {
  await saveBingImport(siteUrl, imported.kind, imported);
}

/** Removes one kind, and checks it's gone. */
export async function removeAiImport(siteUrl: string, kind: AiKind): Promise<void> {
  await deleteBingImport(siteUrl, kind);
  if (await readBingImport(siteUrl, kind)) throw new Error("The import couldn't be removed. Try again.");
}
