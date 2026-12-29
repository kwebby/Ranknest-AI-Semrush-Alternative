/**
 * Local businesses and their runs (tables `local_businesses`, `local_runs`). Server-only.
 *
 * Reads degrade to null or [] when the database didn't start, as elsewhere in the app. A business's
 * fields live in `data` (JSONB) so a later field needs no migration; `cid` and `property` are columns
 * because they're looked up and must be unique together.
 */

import { randomUUID } from "node:crypto";
import { pg } from "@/lib/db/pg";
import type { BusinessPatch, LocalBusiness, LocalRun, LocalRunKind, LocalRunStatus, LocalRunSummary, Place } from "./types";

type Row = Record<string, unknown>;

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : "");
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);

function toBusiness(r: Row): LocalBusiness {
  const d = (r.data ?? {}) as Partial<LocalBusiness>;
  return {
    cid: String(r.cid),
    placeId: d.placeId ?? null,
    name: d.name ?? "",
    category: d.category ?? null,
    categories: strings(d.categories),
    address: d.address ?? null,
    city: d.city ?? null,
    region: d.region ?? null,
    countryCode: d.countryCode ?? null,
    lat: typeof d.lat === "number" ? d.lat : null,
    lng: typeof d.lng === "number" ? d.lng : null,
    rating: typeof d.rating === "number" ? d.rating : null,
    reviews: typeof d.reviews === "number" ? d.reviews : null,
    phone: d.phone ?? null,
    url: d.url ?? null,
    domain: d.domain ?? null,
    claimed: typeof d.claimed === "boolean" ? d.claimed : null,
    photos: typeof d.photos === "number" ? d.photos : null,
    priceLevel: d.priceLevel ?? null,
    openNow: d.openNow ?? null,
    id: String(r.id),
    property: String(r.property),
    locationName: d.locationName ?? null,
    keywords: strings(d.keywords),
    watched: strings(d.watched),
    prompts: strings(d.prompts),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

const dataOf = (b: LocalBusiness): Record<string, unknown> => {
  const { id: _id, property: _p, cid: _c, createdAt: _a, updatedAt: _u, ...rest } = b;
  return rest;
};

/** Every business of a property, oldest first (or of every property when none is given). */
export async function listBusinesses(property?: string): Promise<LocalBusiness[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = property
    ? await db.query<Row>("SELECT * FROM local_businesses WHERE property=$1 ORDER BY seq", [property])
    : await db.query<Row>("SELECT * FROM local_businesses ORDER BY seq");
  return rows.map(toBusiness);
}

export async function getBusiness(id: string): Promise<LocalBusiness | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>("SELECT * FROM local_businesses WHERE id=$1", [id]);
  return rows[0] ? toBusiness(rows[0]) : null;
}

/**
 * Adds a place as a business of this property. Adding the same place again (same cid) refreshes what
 * Google showed and keeps the user's keywords and watched competitors.
 */
export async function addBusiness(property: string, place: Place, extra: { locationName?: string | null; keywords?: string[] } = {}): Promise<LocalBusiness | null> {
  const db = await pg();
  if (!db) return null;
  const { rows: was } = await db.query<Row>("SELECT * FROM local_businesses WHERE property=$1 AND cid=$2", [property, place.cid]);
  if (was[0]) {
    const old = toBusiness(was[0]);
    const next: LocalBusiness = { ...old, ...place, locationName: extra.locationName ?? old.locationName, keywords: old.keywords.length ? old.keywords : (extra.keywords ?? []) };
    const { rows } = await db.query<Row>("UPDATE local_businesses SET data=$2, updated_at=now() WHERE id=$1 RETURNING *", [old.id, JSON.stringify(dataOf(next))]);
    return rows[0] ? toBusiness(rows[0]) : null;
  }
  const id = randomUUID();
  const now = new Date().toISOString();
  const fresh: LocalBusiness = { ...place, id, property, locationName: extra.locationName ?? null, keywords: extra.keywords ?? [], watched: [], prompts: [], createdAt: now, updatedAt: now };
  // ON CONFLICT: two quick clicks on the same place make one business, and the second gets it too.
  const { rows } = await db.query<Row>(
    "INSERT INTO local_businesses (id, seq, property, cid, data) VALUES ($1, (SELECT COALESCE(MAX(seq), 0) + 1 FROM local_businesses), $2, $3, $4) ON CONFLICT (property, cid) DO NOTHING RETURNING *",
    [id, property, place.cid, JSON.stringify(dataOf(fresh))],
  );
  if (rows[0]) return toBusiness(rows[0]);
  const { rows: joined } = await db.query<Row>("SELECT * FROM local_businesses WHERE property=$1 AND cid=$2", [property, place.cid]);
  return joined[0] ? toBusiness(joined[0]) : null;
}

/** Changes only the fields given. */
export async function updateBusiness(id: string, patch: BusinessPatch): Promise<LocalBusiness | null> {
  const db = await pg();
  if (!db) return null;
  const old = await getBusiness(id);
  if (!old) return null;
  const next: LocalBusiness = { ...old, ...patch };
  const { rows } = await db.query<Row>("UPDATE local_businesses SET data=$2, updated_at=now() WHERE id=$1 RETURNING *", [id, JSON.stringify(dataOf(next))]);
  return rows[0] ? toBusiness(rows[0]) : null;
}

/** Replaces what Google shows about the business itself (from a newer search or profile check). */
export async function refreshPlace(id: string, place: Place): Promise<LocalBusiness | null> {
  const db = await pg();
  const old = await getBusiness(id);
  if (!db || !old || old.cid !== place.cid) return old;
  const next: LocalBusiness = { ...old, ...place, name: old.name || place.name };
  const { rows } = await db.query<Row>("UPDATE local_businesses SET data=$2, updated_at=now() WHERE id=$1 RETURNING *", [id, JSON.stringify(dataOf(next))]);
  return rows[0] ? toBusiness(rows[0]) : null;
}

/** Removes the business and everything bought for it. */
export async function deleteBusiness(id: string): Promise<{ runs: number } | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>("DELETE FROM local_runs WHERE business_id=$1 RETURNING id", [id]);
  await db.query("DELETE FROM local_businesses WHERE id=$1", [id]);
  return { runs: rows.length };
}

function toRun<T>(r: Row): LocalRun<T> {
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    kind: r.kind as LocalRunKind,
    label: String(r.label ?? ""),
    status: r.status as LocalRunStatus,
    cost: typeof r.cost === "number" ? r.cost : null,
    data: (r.data ?? {}) as T,
    note: (r.note as string) ?? null,
    createdAt: iso(r.created_at),
    finishedAt: r.finished_at ? iso(r.finished_at) : null,
  };
}

/** Starts a run. It's written before anything is sent, so a stop part-way leaves a record of it. */
export async function startRun<T>(businessId: string, kind: LocalRunKind, label: string, data: T): Promise<LocalRun<T> | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>(
    "INSERT INTO local_runs (id, business_id, kind, label, data) VALUES ($1, $2, $3, $4, $5) RETURNING *",
    [randomUUID(), businessId, kind, label, JSON.stringify(data)],
  );
  return rows[0] ? toRun<T>(rows[0]) : null;
}

/** Saves part of a run: new data, the cost so far, its status. `summary` is the small part lists show. */
export async function updateRun<T>(id: string, patch: { data?: T; cost?: number | null; status?: LocalRunStatus; note?: string | null; summary?: Record<string, unknown> | null }): Promise<LocalRun<T> | null> {
  const db = await pg();
  if (!db) return null;
  const sets: string[] = [];
  const values: unknown[] = [id];
  const put = (sql: string, value: unknown) => {
    values.push(value);
    sets.push(`${sql}=$${values.length}`);
  };
  if (patch.data !== undefined) put("data", JSON.stringify(patch.data));
  if (patch.cost !== undefined) put("cost", patch.cost);
  if (patch.note !== undefined) put("note", patch.note);
  if (patch.summary !== undefined) put("summary", patch.summary === null ? null : JSON.stringify(patch.summary));
  if (patch.status !== undefined) {
    put("status", patch.status);
    if (patch.status !== "running") sets.push("finished_at=COALESCE(finished_at, now())");
  }
  if (!sets.length) return getRun<T>(id);
  const { rows } = await db.query<Row>(`UPDATE local_runs SET ${sets.join(", ")} WHERE id=$1 RETURNING *`, values);
  return rows[0] ? toRun<T>(rows[0]) : null;
}

export async function getRun<T = unknown>(id: string): Promise<LocalRun<T> | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Row>("SELECT * FROM local_runs WHERE id=$1", [id]);
  return rows[0] ? toRun<T>(rows[0]) : null;
}

/** A business's runs, newest first, without their data. */
export async function listRuns(businessId: string, kind?: LocalRunKind, limit = 200): Promise<LocalRunSummary[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = kind
    ? await db.query<Row>("SELECT id, business_id, kind, label, status, cost, summary, note, created_at, finished_at FROM local_runs WHERE business_id=$1 AND kind=$2 ORDER BY created_at DESC LIMIT $3", [businessId, kind, limit])
    : await db.query<Row>("SELECT id, business_id, kind, label, status, cost, summary, note, created_at, finished_at FROM local_runs WHERE business_id=$1 ORDER BY created_at DESC LIMIT $2", [businessId, limit]);
  return rows.map((r) => {
    const { data: _d, ...run } = toRun(r);
    return { ...run, summary: (r.summary as Record<string, unknown>) ?? null };
  });
}

/** The newest finished run of a kind (and label, when given), with its data. */
export async function latestRun<T = unknown>(businessId: string, kind: LocalRunKind, label?: string): Promise<LocalRun<T> | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = label === undefined
    ? await db.query<Row>("SELECT * FROM local_runs WHERE business_id=$1 AND kind=$2 AND status='done' ORDER BY created_at DESC LIMIT 1", [businessId, kind])
    : await db.query<Row>("SELECT * FROM local_runs WHERE business_id=$1 AND kind=$2 AND label=$3 AND status='done' ORDER BY created_at DESC LIMIT 1", [businessId, kind, label]);
  return rows[0] ? toRun<T>(rows[0]) : null;
}

/** Runs still marked running, of every business (for a runner to resume or mark interrupted). */
export async function runningRuns<T = unknown>(kind: LocalRunKind): Promise<LocalRun<T>[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<Row>("SELECT * FROM local_runs WHERE kind=$1 AND status='running' ORDER BY created_at", [kind]);
  return rows.map((r) => toRun<T>(r));
}

/** Deletes one run by its exact id. */
export async function deleteRun(id: string): Promise<boolean> {
  const db = await pg();
  if (!db) return false;
  const { rows } = await db.query<Row>("DELETE FROM local_runs WHERE id=$1 RETURNING id", [id]);
  return rows.length > 0;
}
