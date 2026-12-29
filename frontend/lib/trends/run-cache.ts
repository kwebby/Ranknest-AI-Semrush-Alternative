/**
 * The last run of each Trends tab, so reopening the dashboard costs nothing.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every tab of this dashboard is wired to a PAID upstream — DataForSEO for trends and
 * news, an X data provider for X, the YouTube Data API for video search. Before this, each
 * panel refetched on mount, so simply switching tabs back and forth billed real requests
 * to redraw a screen the user had already looked at.
 *
 * The product rule is deliberately "one last run per tab, a new search replaces it" —
 * hence `tab` as the primary key and no history at all. Multi-run history is a different
 * feature and lib/history/store.ts already owns it; mixing them here would either grow
 * unbounded or fight that module's dedupe rules.
 *
 * pg() resolves to null when the embedded Postgres could not start, so every read
 * degrades to "no cache" and every write to a no-op — a cache must never be the reason
 * the dashboard fails to load.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import type { TrendItem } from "./types";

/** What is saved. `trends` is the last keyword explored: today's list is free and always read again. `x-topics` is X's list of topics. */
export type CacheTab = "trends" | "news" | "x" | "x-topics" | "youtube" | "rss";

export interface CachedRun {
  tab: CacheTab;
  query: string;
  params: Record<string, unknown>;
  items: TrendItem[];
  meta: Record<string, unknown>;
  createdAt: string;
}

interface RunRow {
  tab: string;
  query: string;
  params: Record<string, unknown> | null;
  items: TrendItem[] | null;
  meta: Record<string, unknown> | null;
  created_at: Date | string | null;
}

function toRun(row: RunRow): CachedRun {
  const created = row.created_at;
  return {
    tab: row.tab as CacheTab,
    query: row.query ?? "",
    params: row.params ?? {},
    items: Array.isArray(row.items) ? row.items : [],
    meta: row.meta ?? {},
    createdAt:
      created instanceof Date ? created.toISOString() : typeof created === "string" ? created : "",
  };
}

export async function readRun(tab: CacheTab): Promise<CachedRun | null> {
  const db = await pg();
  if (!db) return null;
  try {
    const { rows } = await db.query<RunRow>("SELECT * FROM trend_runs WHERE tab=$1", [tab]);
    return rows[0] ? toRun(rows[0]) : null;
  } catch {
    return null;
  }
}

/**
 * Replace this tab's cached run. Called after a SUCCESSFUL live fetch only — caching an
 * error would mean the user reopens the tab to the same failure with no way to retry.
 */
export async function writeRun(input: {
  tab: CacheTab;
  query?: string;
  params?: Record<string, unknown>;
  items: TrendItem[];
  meta?: Record<string, unknown>;
}): Promise<void> {
  const db = await pg();
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO trend_runs (tab, query, params, items, meta, created_at)
       VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (tab) DO UPDATE
         SET query=EXCLUDED.query, params=EXCLUDED.params, items=EXCLUDED.items,
             meta=EXCLUDED.meta, created_at=now()`,
      [
        input.tab,
        input.query ?? "",
        JSON.stringify(input.params ?? {}),
        JSON.stringify(input.items ?? []),
        JSON.stringify(input.meta ?? {}),
      ],
    );
  } catch {
    /* a cache write must never break the request that produced the data */
  }
}

export async function clearRun(tab: CacheTab): Promise<void> {
  const db = await pg();
  if (!db) return;
  try {
    await db.query("DELETE FROM trend_runs WHERE tab=$1", [tab]);
  } catch {
    /* nothing to do */
  }
}
