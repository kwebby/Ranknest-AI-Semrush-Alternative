/**
 * Postgres persistence for carousels (the `carousels` table).
 *
 * Every function degrades to null/[] when `pg()` returns null — the embedded
 * PGlite database can fail to open, and the carousel screens must keep rendering instead
 * of throwing a 500.
 *
 * Column ↔ field naming is deliberately asymmetric: the table is snake_case, the
 * CarouselDoc the UI consumes is camelCase, so every read goes through mapRow().
 *
 * Server-only.
 */

import { forgetPaidImages } from "@/lib/ai/paid-images";
import { pg } from "@/lib/db/pg";
import {
  RATIO_DIMS,
  type BrandConfig,
  type CarouselDoc,
  type CarouselRatio,
  type CarouselSlide,
  type CarouselSource,
  type CreditConfig,
  type GenQuality,
} from "./types";

/** Raw `carousels` row — jsonb columns come back already parsed. */
interface CarouselRow {
  id: string;
  seq: number;
  property: string | null;
  title: string;
  preset_id: string;
  ratio: CarouselRatio | null;
  quality: GenQuality | null;
  model_id: string | null;
  provider: string | null;
  source: CarouselSource | null;
  brand: BrandConfig | null;
  credit: CreditConfig | null;
  slides: CarouselSlide[] | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type CreateCarouselInput = {
  property: string | null;
  title: string;
  presetId: string;
  ratio: CarouselRatio;
  quality: GenQuality;
  source: CarouselSource;
  brand: BrandConfig;
  credit: CreditConfig;
  slides: CarouselSlide[];
  modelId?: string;
  provider?: "openai" | "openrouter";
};

/** Patch accepted by updateCarousel — only the keys present are written. */
export type UpdateCarouselInput = Partial<{
  title: string;
  presetId: string;
  ratio: CarouselRatio;
  quality: GenQuality;
  source: CarouselSource;
  brand: BrandConfig;
  credit: CreditConfig;
  slides: CarouselSlide[];
}>;

/** One row of the carousel list/history view. */
export type CarouselSummary = {
  id: string;
  seq: number;
  title: string;
  property: string | null;
  presetId: string;
  ratio: CarouselRatio;
  slideCount: number;
  cover: string | null;
  updatedAt: string | null;
};

/**
 * Every slide with an id of its own. A slide is always found by its id, because it can move. Every
 * carousel the app writes has them, but a saved one can hold anything.
 *
 * A slide with no id gets one. When slides share an id, **each** of them gets a new one: the shared id
 * then finds none of them, so a request that uses it is refused and never reaches the wrong slide. The
 * new ids come from the slides' places, so every read gives the same ones until a save keeps them.
 */
export function withOwnIds(slides: CarouselSlide[]): CarouselSlide[] {
  const ids = slides.map((s) => (s && typeof s.id === "string" ? s.id : ""));
  const count = new Map<string, number>();
  for (const id of ids) count.set(id, (count.get(id) ?? 0) + 1);
  if (ids.every((id) => id && count.get(id) === 1)) return slides;
  const taken = new Set(ids);
  return slides.map((s, i) => {
    if (!s || typeof s !== "object" || (ids[i] && count.get(ids[i]) === 1)) return s;
    let id = `${ids[i] || "slide"}-${i + 1}`;
    while (taken.has(id)) id += "x";
    taken.add(id);
    return { ...s, id };
  });
}

function mapRow(row: CarouselRow): CarouselDoc {
  return {
    id: row.id,
    seq: row.seq,
    property: row.property,
    title: row.title,
    presetId: row.preset_id,
    ratio: row.ratio ?? "4:5",
    slideCount: row.slides?.length ?? 0,
    quality: row.quality ?? "medium",
    modelId: row.model_id ?? undefined,
    provider: (row.provider as "openai" | "openrouter" | null) ?? undefined,
    source: row.source ?? { kind: "topic", topic: "" },
    brand: row.brand ?? { source: "none", colors: [] },
    credit: row.credit ?? { handle: "", website: "", showOnAll: true },
    slides: Array.isArray(row.slides) ? withOwnIds(row.slides) : (row.slides ?? []),
    createdAt: row.created_at ? row.created_at.toISOString() : undefined,
    updatedAt: row.updated_at ? row.updated_at.toISOString() : undefined,
  };
}

export async function createCarousel(input: CreateCarouselInput): Promise<CarouselDoc | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<CarouselRow>(
    `INSERT INTO carousels (property, title, preset_id, ratio, quality, source, brand, credit, slides, model_id, provider)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11)
     RETURNING *`,
    [
      input.property,
      input.title,
      input.presetId,
      input.ratio,
      input.quality,
      JSON.stringify(input.source),
      JSON.stringify(input.brand),
      JSON.stringify(input.credit),
      JSON.stringify(input.slides),
      input.modelId ?? null,
      input.provider ?? null,
    ],
  );
  const row = rows[0];
  return row ? mapRow(row) : null;
}

/** A carousel id as the `id UUID` column stores it; anything else Postgres refuses with an error. */
const CAROUSEL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Accepts either the uuid or the short human-facing `seq` number from the URL. */
export async function getCarousel(idOrSeq: string): Promise<CarouselDoc | null> {
  const bySeq = /^\d{1,9}$/.test(idOrSeq);
  // Anything else Postgres would refuse as a uuid (or an int out of range): there is no such carousel.
  if (!bySeq && !CAROUSEL_ID_RE.test(idOrSeq)) return null;
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<CarouselRow>(`SELECT * FROM carousels WHERE ${bySeq ? "seq" : "id"} = $1`, [
    bySeq ? Number(idOrSeq) : idOrSeq,
  ]);
  const row = rows[0];
  return row ? mapRow(row) : null;
}

/** A carousel save made onto an older copy than the stored one (`ifUpdatedAt` did not match). */
export class StaleCarouselError extends Error {
  constructor(readonly current: CarouselDoc) {
    super("stale");
  }
}

/**
 * Partial update by uuid (NOT seq — unlike getCarousel). An empty patch is a no-op
 * read, so callers can pass a computed diff without special-casing "nothing changed".
 *
 * `ifUpdatedAt` (the `updatedAt` the caller's copy was read at) writes only onto that version and
 * throws StaleCarouselError with the stored carousel otherwise: the editor's autosave must not put
 * an older copy back over what AI chat (or a slide painted meanwhile) just saved. Every write moves
 * `updated_at` on by at least a millisecond, so two writes never share the millisecond the
 * comparison sees (an ISO time in JSON has no microseconds).
 *
 * Without it, slides may come from an older copy, so they keep any image saved since (keepImages).
 */
export async function updateCarousel(
  id: string,
  patch: UpdateCarouselInput,
  opts: { ifUpdatedAt?: string | null } = {},
): Promise<CarouselDoc | null> {
  if (!CAROUSEL_ID_RE.test(id)) return null;
  const ifAt = typeof opts.ifUpdatedAt === "string" && !Number.isNaN(Date.parse(opts.ifUpdatedAt)) ? new Date(opts.ifUpdatedAt).toISOString() : null;
  if (ifAt || !Array.isArray(patch.slides)) return write(id, patch, ifAt);

  for (let tries = 0; tries < SAVE_TRIES; tries++) {
    const now = await getCarousel(id);
    if (!now) return null;
    try {
      return await write(id, { ...patch, slides: keepImages(patch.slides, now.slides) }, now.updatedAt ?? null);
    } catch (err) {
      // Saved again in between: keep that copy's images too.
      if (!(err instanceof StaleCarouselError)) throw err;
    }
  }
  throw new Error("The carousel kept changing, so this wasn't saved.");
}

/** How often a save that must not undo another one is tried. Each try loses only to a save that landed. */
export const SAVE_TRIES = 10;

/**
 * Slides from what may be an older copy, with the images saved since. An image has been paid for, and
 * a slide that lost its own would be painted, and paid for, again. Nothing removes one on purpose:
 * only a new slide, which has a new id, starts without one. Slides are matched by id, never by place,
 * and one whose id another slide here shares is left as it is.
 */
function keepImages(slides: CarouselSlide[], saved: CarouselSlide[]): CarouselSlide[] {
  const painted = new Map(saved.filter((s) => s?.id && s.imageUrl).map((s) => [s.id, s]));
  return slides.map((s) => {
    const had = s && !s.imageUrl && slides.filter((other) => other?.id === s.id).length === 1 ? painted.get(s.id) : undefined;
    return had ? { ...s, imageUrl: had.imageUrl, madeFrom: had.madeFrom, status: had.status, error: had.error } : s;
  });
}

/** One UPDATE, onto the version saved at `ifAt` (any version when null). */
async function write(id: string, patch: UpdateCarouselInput, ifAt: string | null): Promise<CarouselDoc | null> {
  const db = await pg();
  if (!db) return null;

  const sets: string[] = [];
  const values: unknown[] = [id];
  const set = (column: string, value: unknown, json = false) => {
    values.push(json ? JSON.stringify(value) : value);
    sets.push(`${column}=$${values.length}${json ? "::jsonb" : ""}`);
  };

  if (patch.title !== undefined) set("title", patch.title);
  if (patch.presetId !== undefined) set("preset_id", patch.presetId);
  // Only a ratio the app knows: the PUT route takes any JSON, and a stored "constructor" or "16:9"
  // would size slides and the LinkedIn PDF from nothing. Anything else keeps the stored ratio.
  if (typeof patch.ratio === "string" && Object.hasOwn(RATIO_DIMS, patch.ratio)) set("ratio", patch.ratio);
  if (patch.quality !== undefined) set("quality", patch.quality);
  if (patch.source !== undefined) set("source", patch.source, true);
  if (patch.brand !== undefined) set("brand", patch.brand, true);
  if (patch.credit !== undefined) set("credit", patch.credit, true);
  if (patch.slides !== undefined) set("slides", patch.slides, true);
  if (!sets.length) {
    const doc = await getCarousel(id);
    if (doc && ifAt && doc.updatedAt && doc.updatedAt !== ifAt) throw new StaleCarouselError(doc);
    return doc;
  }

  let where = "id=$1";
  if (ifAt) {
    values.push(ifAt);
    where += ` AND date_trunc('milliseconds', updated_at) = $${values.length}::timestamptz`;
  }
  const { rows } = await db.query<CarouselRow>(
    `UPDATE carousels SET ${sets.join(", ")}, updated_at=GREATEST(now(), updated_at + interval '1 millisecond')
     WHERE ${where} RETURNING *`,
    values,
  );
  const row = rows[0];
  if (row) {
    const saved = mapRow(row);
    // Once it's saved without a slide, what was kept for that slide goes too.
    if (Array.isArray(patch.slides)) forgetPaidImages({ tool: "carousel", id: saved.id }, saved.slides.flatMap((s) => s?.id ?? []));
    return saved;
  }
  if (ifAt) {
    const current = await getCarousel(id);
    if (current) throw new StaleCarouselError(current);
  }
  return null;
}

export async function deleteCarousel(id: string): Promise<void> {
  if (!CAROUSEL_ID_RE.test(id)) return;
  const db = await pg();
  if (!db) return;
  await db.query("DELETE FROM carousels WHERE id=$1", [id]);
  // Every clean-up that deletes carousels does it here, so what was kept for their slides goes too.
  forgetPaidImages({ tool: "carousel", id: id.toLowerCase() });
}

/**
 * Whether the database says there's no such carousel. getCarousel's null can also mean the database isn't
 * available: then this throws, so nobody takes that for a deleted carousel.
 */
export async function carouselIsGone(id: string): Promise<boolean> {
  if (!CAROUSEL_ID_RE.test(id)) return true;
  const db = await pg();
  if (!db) throw new Error("the database isn't available");
  const { rows } = await db.query<{ id: string }>("SELECT id::text AS id FROM carousels WHERE id=$1", [id]);
  return rows.length === 0;
}

/** Newest-first list for the carousel gallery. The cover is the first slide that has an image. */
export async function listCarousels(property?: string, limit = 100): Promise<CarouselSummary[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = property
    ? await db.query<CarouselRow>("SELECT * FROM carousels WHERE property=$1 ORDER BY updated_at DESC LIMIT $2", [property, limit])
    : await db.query<CarouselRow>("SELECT * FROM carousels ORDER BY updated_at DESC LIMIT $1", [limit]);

  return rows.map((row) => {
    const slides = row.slides ?? [];
    return {
      id: row.id,
      seq: row.seq,
      title: row.title,
      property: row.property,
      presetId: row.preset_id,
      ratio: row.ratio ?? "4:5",
      slideCount: slides.length,
      cover: slides.find((s) => s.imageUrl)?.imageUrl ?? null,
      updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
    };
  });
}
