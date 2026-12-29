/**
 * Storage for the dashboard's AI Insights: `gsc_insights` (one row per property per data-through
 * day, 90 kept — the ticker opens from the newest one) and `gsc_seen` (when a query, page or site
 * URL was first and last seen — what makes "new" honest beyond one 28-day comparison). Both
 * tables are created by lib/db/pg.ts migrate().
 *
 * pg() can be null (the embedded database failed to start). Insights rows then live in process
 * memory so the ticker still works for the session, and first-seen history is simply not kept —
 * every pass reads as a first pass, which only ever makes "new" more cautious.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import type { EntryCounts, InspectTally, NotIndexedEntry, PartialRead, SeenRow, SeenUpsert } from "./compute";
import type { InsightCard, InsightKind, InsightsStage } from "./types";

/** partial: a recompute is still filling it in (or was cut off by a restart). */
export type InsightsRowStatus = "partial" | "ready" | "demo";

/** Bookkeeping kept with a row, never shown as is. */
export interface InsightsMeta {
  /** How far the recompute that wrote this row got; "done" when finished. */
  stage: InsightsStage | "done";
  /** URL inspections the dashboard spent today (≤ 50/day), carried from row to row. */
  inspect?: InspectTally;
  /** The not-indexed pass: where its page list came from and what it found. */
  notIndexed?: {
    source: "sitemap" | "audit";
    universe: number;
    confirmed: number;
    pending: number;
    /** Waiting URLs inspectUrls can reach (in the Indexation report): what a per-open top-up would spend on. */
    inspectable: number;
    /** New zero-impression URLs with their state, newest first (≤ 200, keepForTopUp), for the per-open top-up. */
    entries: NotIndexedEntry[];
    /** The whole list's counts by state and basis (confirmed/pending are their sums); absent on older rows. */
    counts?: EntryCounts;
    /** Set when the caps left part of the sitemaps unread. */
    partial?: PartialRead | null;
    at: string;
  } | null;
  /** Each card's quoted data line, so a top-up can rebuild the research prompt around a changed card. */
  dataLines?: Partial<Record<InsightKind, string>>;
  /** Our own report summaries offered to "research more" (strikers, cannibalization). */
  extraData?: string[];
  /** Short, plain notes about steps that were skipped or failed (no raw Google bodies). */
  warnings?: string[];
}

export interface InsightsNarrative {
  /** The AI's lines that passed the checks (kind → line); absent with no AI. */
  lines?: Partial<Record<InsightKind, string>>;
  research?: string | null;
  /** "<provider>:<model>" that wrote them, or null. */
  model?: string | null;
  meta: InsightsMeta;
}

export interface StoredInsights {
  property: string;
  dataThrough: string;
  datasetRev: string | null;
  computedAt: string;
  status: InsightsRowStatus;
  cards: InsightCard[];
  narrative: InsightsNarrative;
}

export const KEEP_ROWS = 90;

type Mem = typeof globalThis & { __rnInsightsMemory?: Map<string, StoredInsights[]> };
const mem = (): Map<string, StoredInsights[]> => ((globalThis as Mem).__rnInsightsMemory ??= new Map());

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ""));

interface Row {
  property: string;
  data_through: string;
  dataset_rev: string | null;
  computed_at: unknown;
  status: string;
  cards: unknown;
  narrative: unknown;
}

function fromRow(r: Row): StoredInsights {
  const narrative = (r.narrative && typeof r.narrative === "object" ? r.narrative : {}) as InsightsNarrative;
  return {
    property: r.property,
    dataThrough: r.data_through,
    datasetRev: r.dataset_rev,
    computedAt: iso(r.computed_at),
    status: r.status === "ready" || r.status === "demo" ? r.status : "partial",
    cards: Array.isArray(r.cards) ? (r.cards as InsightCard[]) : [],
    narrative: { ...narrative, meta: narrative.meta ?? { stage: "done" } },
  };
}

const SELECT = `SELECT property, to_char(data_through, 'YYYY-MM-DD') AS data_through, dataset_rev, computed_at, status, cards, narrative
  FROM gsc_insights`;

/** The newest row for a property (by data-through day), or null. */
export async function readLatestInsights(property: string): Promise<StoredInsights | null> {
  const db = await pg();
  if (!db) return mem().get(property)?.[0] ?? null;
  try {
    const { rows } = await db.query<Row>(`${SELECT} WHERE property = $1 ORDER BY data_through DESC LIMIT 1`, [property]);
    return rows[0] ? fromRow(rows[0]) : null;
  } catch {
    return mem().get(property)?.[0] ?? null;
  }
}

/** Insert or replace the row for (property, data-through day). False when nothing could store it. */
export async function saveInsights(row: StoredInsights): Promise<boolean> {
  const db = await pg();
  if (db) {
    try {
      await db.query(
        `INSERT INTO gsc_insights (property, data_through, dataset_rev, computed_at, status, cards, narrative)
         VALUES ($1, $2::date, $3, $4::timestamptz, $5, $6::jsonb, $7::jsonb)
         ON CONFLICT (property, data_through) DO UPDATE SET
           dataset_rev = EXCLUDED.dataset_rev, computed_at = EXCLUDED.computed_at, status = EXCLUDED.status,
           cards = EXCLUDED.cards, narrative = EXCLUDED.narrative`,
        [
          row.property,
          row.dataThrough,
          row.datasetRev,
          row.computedAt,
          row.status,
          JSON.stringify(row.cards),
          JSON.stringify(row.narrative),
        ],
      );
      return true;
    } catch (err) {
      console.error("[insights] could not save the insights row:", String((err as Error)?.message ?? err).slice(0, 200));
    }
  }
  const list = (mem().get(row.property) ?? []).filter((r) => r.dataThrough !== row.dataThrough);
  list.push(row);
  list.sort((a, b) => (a.dataThrough < b.dataThrough ? 1 : -1));
  mem().set(row.property, list.slice(0, KEEP_ROWS));
  return false;
}

/** Keep the newest `keep` rows of a property. */
export async function pruneInsights(property: string, keep: number = KEEP_ROWS): Promise<void> {
  const db = await pg();
  if (!db) return;
  try {
    await db.query(
      `DELETE FROM gsc_insights WHERE property = $1 AND data_through NOT IN (
         SELECT data_through FROM gsc_insights WHERE property = $1 ORDER BY data_through DESC LIMIT $2)`,
      [property, keep],
    );
  } catch {
    // An extra old row is harmless.
  }
}

/** Earlier runs' count of new pages not indexed, oldest first, one per data-through day (≤ `limit`). */
export async function notIndexedHistory(property: string, limit = 56): Promise<{ day: string; count: number }[]> {
  const db = await pg();
  const fromList = (list: StoredInsights[]) =>
    list
      .filter((r) => r.narrative.meta.notIndexed)
      .slice(0, limit)
      .map((r) => ({ day: r.dataThrough, count: r.narrative.meta.notIndexed?.confirmed ?? 0 }))
      .reverse();
  if (!db) return fromList(mem().get(property) ?? []);
  try {
    const { rows } = await db.query<{ day: string; count: string | null }>(
      `SELECT to_char(data_through, 'YYYY-MM-DD') AS day, narrative->'meta'->'notIndexed'->>'confirmed' AS count
         FROM gsc_insights
        WHERE property = $1 AND narrative->'meta'->'notIndexed' IS NOT NULL
          AND jsonb_typeof(narrative->'meta'->'notIndexed') = 'object'
        ORDER BY data_through DESC LIMIT $2`,
      [property, limit],
    );
    return rows.map((r) => ({ day: r.day, count: Number(r.count) || 0 })).reverse();
  } catch {
    return [];
  }
}

/* ───────────────────────────── gsc_seen ───────────────────────────── */

export type SeenKind = "query" | "page" | "url";

/**
 * Rows per gsc_seen statement. PGlite runs a statement synchronously on the server's only thread,
 * and a 25,000-row property sends thousands of keys a pass (its pages and sitemap URLs, and the
 * queries seenKeys keeps): in 1,000-row statements each one holds the thread for ~20 ms, and the
 * server answers polls and pages in between (see breathe).
 */
const SEEN_CHUNK = 1000;

/**
 * last_seen is only kept to prune keys Search Console no longer has (pruneSeen, 480 days), so a
 * key already seen within this many days is not rewritten just to move it forward a day. Without
 * this every pass rewrote every key it sent — thousands of row versions a day on a big property,
 * each one write-ahead log and a dead row that only a VACUUM gives back.
 */
const LAST_SEEN_SLACK_DAYS = 30;

/**
 * Let the event loop run between statements. PGlite settles its promises as microtasks, so a loop
 * of awaited statements never yields on its own: measured on a 25,000-row property, a first pass
 * of 42,650 sightings held the server for 560 ms in one stretch (the same reason lib/cleanup
 * breathes).
 */
const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Whether this property has any first-seen rows of a kind (optionally from one source family). */
export async function hasSeen(property: string, kind: SeenKind, sourcePrefix?: string): Promise<boolean> {
  const db = await pg();
  if (!db) return false;
  try {
    const { rows } = sourcePrefix
      ? await db.query("SELECT 1 FROM gsc_seen WHERE property = $1 AND kind = $2 AND source LIKE $3 LIMIT 1", [
          property,
          kind,
          `${sourcePrefix}%`,
        ])
      : await db.query("SELECT 1 FROM gsc_seen WHERE property = $1 AND kind = $2 LIMIT 1", [property, kind]);
    return rows.length > 0;
  } catch {
    return false;
  }
}

/** First-seen rows for the given keys (missing keys are simply absent from the map). */
export async function readSeen(property: string, kind: SeenKind, keys: string[]): Promise<Map<string, SeenRow>> {
  const out = new Map<string, SeenRow>();
  const db = await pg();
  if (!db || !keys.length) return out;
  const unique = [...new Set(keys)];
  try {
    for (let i = 0; i < unique.length; i += SEEN_CHUNK) {
      if (i) await breathe();
      const { rows } = await db.query<{ key: string; first_seen: string; source: string | null }>(
        `SELECT key, to_char(first_seen, 'YYYY-MM-DD') AS first_seen, source FROM gsc_seen
          WHERE property = $1 AND kind = $2 AND key = ANY($3::text[])`,
        [property, kind, unique.slice(i, i + SEEN_CHUNK)],
      );
      for (const r of rows) out.set(r.key, { firstSeen: r.first_seen, source: r.source ?? "" });
    }
  } catch {
    // Unknown history reads as "not seen before": "new" stays cautious through the -baseline rule.
  }
  return out;
}

/**
 * Upsert first/last sightings. A first sighting only ever moves earlier and a last sighting only
 * later; the source follows whichever sighting is kept. A key whose first sighting stands and
 * whose last one is within LAST_SEEN_SLACK_DAYS is left untouched. Returns how many rows were sent.
 */
export async function upsertSeen(property: string, kind: SeenKind, rows: SeenUpsert[]): Promise<number> {
  const db = await pg();
  if (!db || !rows.length) return 0;
  // One statement cannot touch a key twice (ON CONFLICT … cannot affect row a second time).
  const unique = [...new Map(rows.map((r) => [r.key, r])).values()];
  let written = 0;
  try {
    for (let i = 0; i < unique.length; i += SEEN_CHUNK) {
      if (i) await breathe();
      const chunk = unique.slice(i, i + SEEN_CHUNK);
      await db.query(
        `INSERT INTO gsc_seen (property, kind, key, first_seen, last_seen, source)
         SELECT $1, $2, t.k, t.f::date, t.l::date, t.s
           FROM unnest($3::text[], $4::text[], $5::text[], $6::text[]) AS t(k, f, l, s)
         ON CONFLICT (property, kind, key) DO UPDATE SET
           source = CASE WHEN EXCLUDED.first_seen < gsc_seen.first_seen THEN EXCLUDED.source ELSE gsc_seen.source END,
           first_seen = LEAST(gsc_seen.first_seen, EXCLUDED.first_seen),
           last_seen = GREATEST(gsc_seen.last_seen, EXCLUDED.last_seen)
         WHERE EXCLUDED.first_seen < gsc_seen.first_seen OR EXCLUDED.last_seen > gsc_seen.last_seen + $7::int`,
        [
          property,
          kind,
          chunk.map((r) => r.key),
          chunk.map((r) => r.firstSeen),
          chunk.map((r) => r.lastSeen),
          chunk.map((r) => r.source),
          LAST_SEEN_SLACK_DAYS,
        ],
      );
      written += chunk.length;
    }
  } catch (err) {
    console.error("[insights] could not record first-seen dates:", String((err as Error)?.message ?? err).slice(0, 200));
  }
  return written;
}

/**
 * Pin a first sighting to the exact day a daily series shows (the first day with impressions).
 * Replaces a first pass's "on or before" date, or any later date; never a real earlier one.
 */
export async function refineFirstSeen(property: string, kind: SeenKind, day: Map<string, string>): Promise<void> {
  const db = await pg();
  if (!db || !day.size) return;
  try {
    const keys = [...day.keys()];
    await db.query(
      `UPDATE gsc_seen AS s SET first_seen = t.f::date, source = 'series'
         FROM unnest($3::text[], $4::text[]) AS t(k, f)
        WHERE s.property = $1 AND s.kind = $2 AND s.key = t.k
          AND (s.source LIKE '%-baseline' OR s.first_seen > t.f::date)`,
      [property, kind, keys, keys.map((k) => day.get(k) as string)],
    );
  } catch {
    // The approximate date stays; the card still shows the series' own day.
  }
}

/**
 * Forget queries and pages not seen since `beforeDay` (the caller passes Search Console's 16
 * months). A stored last_seen can trail the real one by LAST_SEEN_SLACK_DAYS, so the cut-off moves
 * back by as much: a key is never forgotten while Search Console may still hold it.
 */
export async function pruneSeen(property: string, beforeDay: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  try {
    await db.query(
      "DELETE FROM gsc_seen WHERE property = $1 AND kind IN ('query', 'page') AND last_seen < $2::date - $3::int",
      [property, beforeDay, LAST_SEEN_SLACK_DAYS],
    );
  } catch {
    // Old rows only cost a little space.
  }
}
