/**
 * Run history for the internal-link tool (table `il_runs`).
 *
 * The whole map is stored as JSONB rather than normalised into pages/edges tables —
 * it is only ever read back whole, and keeping it in one row makes "open a past run"
 * a single SELECT. We keep the 10 most recent runs per property and prune on write,
 * because a map for a large site is megabytes.
 *
 * The schema is created lazily on first use (guarded by a module flag) instead of in
 * the lib/db/pg bootstrap, so a user who never opens this tool never gets the table.
 *
 * Every function degrades to null/[] when pg() returns null — PGlite can fail to open
 * and the tool must still run analyses, just without history.
 *
 * Server-only.
 */

import { pg, type Pg } from "@/lib/db/pg";
import type { IlBuiltMap } from "./build";

/** One row of the run history — the map itself is fetched separately, it's large. */
export interface IlRunSummary {
  id: string;
  property: string;
  source: string;
  pages: number;
  orphans: number;
  opportunities: number;
  createdAt: string;
}

interface RunRow {
  id: string;
  property: string;
  source: string;
  pages: number;
  orphans: number;
  opportunities: number;
  created_at: string;
}

let schemaReady = false;

async function ensureSchema(db: Pg): Promise<void> {
  if (schemaReady) return;
  await ensureIlSchema(db);
  schemaReady = true;
}

/**
 * The il_runs table and its index, unconditionally (idempotent). Exported so a restore can
 * create the table in the database it rebuilds — the module flag above only speaks for the
 * app's own database.
 */
export async function ensureIlSchema(db: Pg): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS il_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    property TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'gsc',
    pages INT NOT NULL DEFAULT 0,
    orphans INT NOT NULL DEFAULT 0,
    opportunities INT NOT NULL DEFAULT 0,
    map JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`);
  await db.query("CREATE INDEX IF NOT EXISTS idx_il_runs_prop ON il_runs (property, created_at DESC);");
}

/** Persist a finished map and prune old runs. Returns the new run id, or null with no db. */
export async function saveRun(property: string, source: string, map: IlBuiltMap): Promise<string | null> {
  const db = await pg();
  if (!db) return null;
  await ensureSchema(db);

  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO il_runs (property, source, pages, orphans, opportunities, map)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb) RETURNING id`,
    [property, source, map.stats.pages, map.stats.orphans, map.stats.opportunities, JSON.stringify(map)],
  );
  await db
    .query(
      `DELETE FROM il_runs WHERE property=$1 AND id NOT IN
        (SELECT id FROM il_runs WHERE property=$1 ORDER BY created_at DESC LIMIT 10)`,
      [property],
    )
    .catch(() => {});
  return rows[0]?.id ?? null;
}

/**
 * Run history. With a property: its last 30 runs. Without: the newest run of EVERY
 * property, which is what the "recent runs" list on a fresh page load shows.
 */
export async function listRuns(property?: string): Promise<IlRunSummary[]> {
  const db = await pg();
  if (!db) return [];
  await ensureSchema(db);

  const { rows } = property
    ? await db.query<RunRow>(
        `SELECT id, property, source, pages, orphans, opportunities, created_at
           FROM il_runs WHERE property=$1 ORDER BY created_at DESC LIMIT 30`,
        [property],
      )
    : await db.query<RunRow>(`SELECT DISTINCT ON (property) id, property, source, pages, orphans, opportunities, created_at
           FROM il_runs ORDER BY property, created_at DESC`);

  return rows.map((row) => ({
    id: String(row.id),
    property: String(row.property),
    source: String(row.source),
    pages: Number(row.pages) || 0,
    orphans: Number(row.orphans) || 0,
    opportunities: Number(row.opportunities) || 0,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

export async function getAnalysis(id: string): Promise<IlBuiltMap | null> {
  const db = await pg();
  if (!db) return null;
  await ensureSchema(db);
  const { rows } = await db.query<{ map: IlBuiltMap }>("SELECT map FROM il_runs WHERE id=$1", [id]);
  return rows[0]?.map ?? null;
}

/** The most recent map for a property — what the page restores on load. */
export async function getLatestAnalysis(property: string): Promise<IlBuiltMap | null> {
  const db = await pg();
  if (!db) return null;
  await ensureSchema(db);
  const { rows } = await db.query<{ map: IlBuiltMap }>(
    "SELECT map FROM il_runs WHERE property=$1 ORDER BY created_at DESC LIMIT 1",
    [property],
  );
  return rows[0]?.map ?? null;
}
