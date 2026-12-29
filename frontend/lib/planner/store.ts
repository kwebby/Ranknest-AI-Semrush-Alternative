/**
 * Persistence for the Planner (the `planner_items` table, lib/db/pg.ts).
 *
 * The board saves a DIFF — the items that changed and the ids that went away — never a whole
 * page. That is what lets the dock's quick note land on a day page while the same page is open
 * on the board: the board's next save neither knows about the note nor deletes it (the board
 * only ever deletes ids it loaded). Deletes are always scoped to the page being saved.
 *
 * Validation lives here, pure and exported, so the routes stay thin and the rules are testable
 * without a server. One bad item never blocks the rest of a save: it is left out and reported
 * back, because a rejected autosave that the board retries forever loses every OTHER edit too.
 *
 * Every function degrades to null when PGlite is unavailable, like the rest of the app.
 *
 * Server-only.
 */

import { randomBytes } from "node:crypto";
import { brainScopeOf } from "@/lib/brain/scope";
import { pg } from "@/lib/db/pg";
import { noteTasks } from "@/lib/planner/markdown";
import {
  addDays,
  dayKey,
  isDayKey,
  isNoteColor,
  noteTitle,
  pageFor,
  parseDay,
  parsePageId,
  templateFor,
  type NoteColor,
  type PlannerDaySummary,
  type PlannerDocData,
  type PlannerItemRecord,
  type PlannerNoteData,
  type PlannerPage,
} from "@/lib/planner/types";

/* ------------------------------------------------------------------ limits */

export const PLANNER_LIMITS = {
  /** Per PUT. A board saves every 700 ms, so real diffs are a handful of items. */
  upserts: 500,
  deletes: 500,
  /** One item's serialised node. A simplified pen stroke is a few KB; this is headroom. */
  dataBytes: 200 * 1024,
  idLength: 120,
  kindLength: 32,
  /** GET /api/planner/days — a month page with its leading and trailing weeks is ≤ 42 days. */
  rangeDays: 62,
  /** A quick note's markdown. */
  noteBytes: 100 * 1024,
} as const;

const ID_RE = /^[\w:.-]{1,120}$/;
const KIND_RE = /^[\w-]{1,32}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isItemId = (value: unknown): value is string => typeof value === "string" && ID_RE.test(value);
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_RE.test(value);
/** "HH:MM", 24-hour. */
export const isTime = (value: unknown): value is string => typeof value === "string" && TIME_RE.test(value);

type Obj = Record<string, unknown>;

const isObj = (value: unknown): value is Obj =>
  !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

/** Planner node ids look like AI Flow's (`n_x7k2p9q`), from a CSPRNG rather than Math.random. */
export const newItemId = (prefix = "n"): string =>
  `${prefix}_${BigInt(`0x${randomBytes(8).toString("hex")}`).toString(36).slice(0, 10)}`;

/**
 * The first `max` characters of a string, counted in code points. `.slice` counts UTF-16 units
 * and can cut an emoji in half; the lone surrogate left behind is invalid JSON to Postgres
 * ("invalid input syntax for type json"), which fails the whole write it rides in.
 */
export function clipText(value: string, max: number): string {
  if (value.length <= max) return value;
  let out = "";
  let n = 0;
  for (const ch of value) {
    if (n++ >= max) break;
    out += ch;
  }
  return out;
}

/**
 * A deep copy Postgres will accept as JSONB. Two things a paste can carry break the whole
 * statement (and so the whole save): a NUL character ("unsupported Unicode escape sequence")
 * and a lone UTF-16 surrogate ("invalid input syntax for type json"). Both are dropped or
 * replaced here, in keys and values. Anything cut shorter must be cut BEFORE this (clipText),
 * or the cut can make a new lone surrogate.
 */
export function jsonbSafe(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return value
      .replace(/\u0000/g, "")
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\uFFFD");
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value === null || typeof value === "boolean") return value;
  if (depth > 64) return null;
  if (Array.isArray(value)) return value.map((v) => jsonbSafe(v, depth + 1));
  if (typeof value === "object") {
    const out: Obj = {};
    for (const [k, v] of Object.entries(value as Obj)) {
      if (v === undefined) continue;
      const key = jsonbSafe(k) as string;
      // JSON.parse makes "__proto__" an ordinary key; assigning it would swap this object's
      // prototype instead of copying the value. Define it, so the copy stays a plain copy.
      const copy = jsonbSafe(v, depth + 1);
      if (key === "__proto__") {
        Object.defineProperty(out, key, { value: copy, enumerable: true, writable: true, configurable: true });
      } else out[key] = copy;
    }
    return out;
  }
  return null;
}

/* ------------------------------------------------------------------ save validation */

/** An upsert that passed validation, ready for the INSERT. */
export interface CleanRecord {
  id: string;
  kind: string;
  day: string | null;
  data: Obj;
}

export interface RejectedItem {
  id: string;
  /** bad_id | bad_kind | bad_day | bad_data | too_large | wrong_page */
  error: string;
}

export type ParsedSave =
  | { ok: true; page: PlannerPage; upserts: CleanRecord[]; deletes: string[]; rejected: RejectedItem[] }
  | { ok: false; error: string };

/**
 * Check a PUT /api/planner body. Structural problems (no such page, not arrays, too many
 * items) fail the whole call; a single bad item is left out and listed in `rejected`.
 *
 * Every item on a DAY page belongs to that day whatever the client computed, so its `day` is
 * pinned to the page's (connectors excepted: they have no day). An id both upserted and
 * deleted is an upsert — the board only sends a delete for an id that is no longer on it.
 */
export function parseSaveBody(body: unknown): ParsedSave {
  if (!isObj(body)) return { ok: false, error: "invalid_json" };
  const page = parsePageId(typeof body.page === "string" ? body.page : null);
  if (!page) return { ok: false, error: "bad_page" };
  const rawUpserts = body.upserts ?? [];
  const rawDeletes = body.deletes ?? [];
  if (!Array.isArray(rawUpserts) || !Array.isArray(rawDeletes)) return { ok: false, error: "bad_body" };
  if (rawUpserts.length > PLANNER_LIMITS.upserts || rawDeletes.length > PLANNER_LIMITS.deletes) {
    return { ok: false, error: "too_many" };
  }

  const rejected: RejectedItem[] = [];
  const byId = new Map<string, CleanRecord>();
  for (const raw of rawUpserts) {
    const rec = isObj(raw) ? raw : {};
    const id = typeof rec.id === "string" ? rec.id : "";
    const label = id.slice(0, PLANNER_LIMITS.idLength) || "(missing)";
    if (!isItemId(id)) {
      rejected.push({ id: label, error: "bad_id" });
      continue;
    }
    if (rec.page !== undefined && rec.page !== page.id) {
      rejected.push({ id, error: "wrong_page" });
      continue;
    }
    const kind = typeof rec.kind === "string" ? rec.kind : "";
    if (!KIND_RE.test(kind)) {
      rejected.push({ id, error: "bad_kind" });
      continue;
    }
    if (rec.day !== undefined && rec.day !== null && !isDayKey(rec.day)) {
      rejected.push({ id, error: "bad_day" });
      continue;
    }
    if (!isObj(rec.data)) {
      rejected.push({ id, error: "bad_data" });
      continue;
    }
    const data = jsonbSafe(rec.data) as Obj;
    if (Buffer.byteLength(JSON.stringify(data), "utf8") > PLANNER_LIMITS.dataBytes) {
      rejected.push({ id, error: "too_large" });
      continue;
    }
    const sent = (rec.day as string | null | undefined) ?? null;
    const day = kind === "edge" ? null : page.view === "day" ? page.key : sent;
    // Later entries win: the diff is built from the board's current state, so a repeat is newer.
    byId.delete(id);
    byId.set(id, { id, kind, day, data });
  }

  const deletes = [...new Set(rawDeletes.filter(isItemId))].filter((id) => !byId.has(id));
  return { ok: true, page, upserts: [...byId.values()], deletes, rejected };
}

/* ------------------------------------------------------------------ pages */

interface ItemRow {
  id: string;
  page: string;
  kind: string;
  day: string | null;
  data: Obj | null;
  updated_at: Date | null;
}

const toRecord = (row: ItemRow): PlannerItemRecord => ({
  id: row.id,
  page: row.page,
  kind: row.kind,
  day: row.day ?? null,
  data: row.data ?? {},
  updatedAt: row.updated_at ? row.updated_at.toISOString() : undefined,
});

/**
 * Every item on one page. Rows carry no array position, so the order is the node's own
 * `zIndex` (numeric, default 0) and then creation order — layering the board wants to keep
 * must be stored in the node's zIndex, which is part of its data.
 */
export async function listPageItems(pageId: string): Promise<PlannerItemRecord[] | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<ItemRow>(
    `SELECT id, page, kind, day::text AS day, data, updated_at FROM planner_items
     WHERE page = $1
     ORDER BY COALESCE(CASE WHEN jsonb_typeof(data->'zIndex') = 'number' THEN (data->>'zIndex')::float8 END, 0),
              created_at, id`,
    [pageId],
  );
  return rows.map(toRecord);
}

/**
 * Apply a page's diff in one transaction: upsert the changed items, delete the removed ids on
 * THIS page only. An upsert of an id that lives on another page moves it here — that is how
 * "Move to date…" works (upsert on the new day's page, delete on the old one, in either order).
 *
 * `property` is stamped when a row is first inserted and never changed after: the planner is
 * one board shared by every property, and each item belongs to the Brain of the property that
 * was selected when it was made (lib/brain/activity refreshPlanner). A later save under another
 * property — or under none — does not re-file it, and a move keeps it too.
 *
 * Returns the transaction's timestamp (the updated_at of every row it wrote) and the other
 * pages rows were moved away from, or null without a database.
 */
export async function savePageDiff(
  pageId: string,
  upserts: CleanRecord[],
  deletes: string[],
  property: string | null,
): Promise<{ updatedAt: string; upserted: number; deleted: number; movedFrom: string[] } | null> {
  const db = await pg();
  if (!db) return null;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    let upserted = 0;
    let deleted = 0;
    let movedFrom: string[] = [];
    if (upserts.length) {
      const moved = await client.query<{ page: string }>(
        "SELECT DISTINCT page FROM planner_items WHERE id = ANY($1::text[]) AND page <> $2",
        [upserts.map((u) => u.id), pageId],
      );
      movedFrom = moved.rows.map((r) => r.page);
      // created_at steps a microsecond per row: one save can add many items, and the board's
      // array order (what is drawn on top) is the order the page is read back in.
      const res = await client.query(
        `INSERT INTO planner_items (id, page, kind, day, data, property, created_at)
         SELECT r.id, $1::text, r.kind, r.day::date, r.data, $3::text, now() + r.ord * interval '1 microsecond'
         FROM ROWS FROM (jsonb_to_recordset($2::jsonb) AS (id text, kind text, day text, data jsonb))
              WITH ORDINALITY AS r(id, kind, day, data, ord)
         ON CONFLICT (id) DO UPDATE SET
           page = EXCLUDED.page, kind = EXCLUDED.kind, day = EXCLUDED.day, data = EXCLUDED.data, updated_at = now()`,
        [pageId, JSON.stringify(upserts), property],
      );
      upserted = res.rowCount;
    }
    if (deletes.length) {
      const res = await client.query("DELETE FROM planner_items WHERE page = $1 AND id = ANY($2::text[])", [
        pageId,
        deletes,
      ]);
      deleted = res.rowCount;
    }
    const { rows } = await client.query<{ at: Date }>("SELECT now() AS at");
    await client.query("COMMIT");
    return { updatedAt: new Date(rows[0]?.at ?? Date.now()).toISOString(), upserted, deleted, movedFrom };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ days (month and week previews) */

/** Inclusive list of "YYYY-MM-DD" from `from` to `to`, or null when the range is invalid or too long. */
export function dayRange(from: unknown, to: unknown): string[] | null {
  const a = parseDay(typeof from === "string" ? from : null);
  const b = parseDay(typeof to === "string" ? to : null);
  if (!a || !b || a > b) return null;
  const out: string[] = [];
  for (let d = a; d <= b; d = addDays(d, 1)) {
    out.push(dayKey(d));
    if (out.length > PLANNER_LIMITS.rangeDays) return null;
  }
  return out;
}

interface DayRow {
  id: string;
  page: string;
  kind: string;
  day: string | null;
  markdown: string | null;
  color: string | null;
  time: string | null;
  done: unknown;
}

/** The fallback title of a note with no text yet, in the month cell's list. */
export const EMPTY_NOTE_TITLE = "Empty note";

/**
 * What each day in `days` holds, for the month cells and week columns: how many items are
 * dated that day on any page (connectors excluded), how many are document cards, and the DAY
 * page's notes as one-line titles — timed notes first by time, then the rest in the order they
 * were made. Days with nothing on them are left out.
 *
 * An item on a day page counts for that day even if its stored `day` were somehow missing.
 */
export async function plannerDays(days: string[]): Promise<Record<string, PlannerDaySummary> | null> {
  const db = await pg();
  if (!db) return null;
  if (!days.length) return {};
  const inRange = new Set(days);
  const dayPages = days.map((d) => `day:${d}`);
  const { rows } = await db.query<DayRow>(
    `SELECT id, page, kind, day::text AS day,
       CASE WHEN kind = 'note' THEN left(data->'data'->>'markdown', 2000) END AS markdown,
       CASE WHEN kind = 'note' THEN data->'data'->>'color' END AS color,
       CASE WHEN kind = 'note' THEN data->'data'->>'time' END AS time,
       CASE WHEN kind = 'note' THEN data->'data'->'done' END AS done
     FROM planner_items
     WHERE kind <> 'edge' AND ((day BETWEEN $1::date AND $2::date) OR page = ANY($3::text[]))
     ORDER BY created_at, id`,
    [days[0], days[days.length - 1], dayPages],
  );

  const out: Record<string, PlannerDaySummary> = {};
  for (const row of rows) {
    const onDayPage = row.page.startsWith("day:");
    const day = onDayPage ? row.page.slice(4) : row.day;
    if (!day || !inRange.has(day)) continue;
    const summary = (out[day] ??= { day, count: 0, notes: [], docs: 0 });
    summary.count += 1;
    if (row.kind === "doc") summary.docs += 1;
    if (row.kind === "note" && onDayPage) {
      summary.notes.push({
        id: row.id,
        page: row.page,
        title: noteTitle(row.markdown) || EMPTY_NOTE_TITLE,
        ...(isNoteColor(row.color) ? { color: row.color } : {}),
        time: isTime(row.time) ? row.time : null,
        done: row.done === true,
      });
    }
  }
  for (const summary of Object.values(out)) {
    // Stable sort: untimed notes keep their creation order after the timed ones.
    summary.notes.sort((a, b) => (a.time && b.time ? a.time.localeCompare(b.time) : a.time ? -1 : b.time ? 1 : 0));
  }
  return out;
}

/* ------------------------------------------------------------------ quick notes */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const QUICK_NOTE = { w: 300, h: 200, gap: 24, cols: 4 } as const;

const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** Default footprint of a node the server cannot measure, by kind (the board's defaults). */
const DEFAULT_SIZE: Record<string, { w: number; h: number }> = {
  note: { w: 280, h: 200 },
  sticker: { w: 88, h: 88 },
  logo: { w: 72, h: 72 },
  doc: { w: 320, h: 220 },
  image: { w: 240, h: 180 },
  sticky: { w: 200, h: 200 },
  text: { w: 240, h: 60 },
};

/**
 * How tall a note will render, without a browser: its lines wrapped at the note's width,
 * clamped to what the card shows before it scrolls. Good enough to keep a new note off an
 * existing one; the stored node never carries its measured size.
 */
export function estimateNoteHeight(markdown: string, width: number): number {
  const perLine = Math.max(12, Math.floor((width - 32) / 7.5));
  const lines = String(markdown ?? "")
    .split("\n")
    .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return Math.min(520, Math.max(120, 56 + lines * 22));
}

/**
 * The box an existing item occupies, or null when it should not block placement: connectors,
 * pen and highlighter strokes (a note on top of a scribble is fine) and anything unpositioned.
 */
export function itemRect(kind: string, node: unknown): Rect | null {
  if (kind === "edge" || kind === "draw" || !isObj(node)) return null;
  const pos = isObj(node.position) ? node.position : null;
  if (!pos || typeof pos.x !== "number" || typeof pos.y !== "number") return null;
  const data = isObj(node.data) ? node.data : {};
  const style = isObj(node.style) ? node.style : {};
  const def = DEFAULT_SIZE[kind] ?? { w: 120, h: 120 };
  const w = num(node.width) || num(style.width) || num(data.w) || def.w;
  const h =
    num(node.height) ||
    num(style.height) ||
    num(data.h) ||
    (kind === "note" ? estimateNoteHeight(String(data.markdown ?? ""), w) : def.h);
  return { x: pos.x, y: pos.y, w, h };
}

const overlaps = (a: Rect, b: Rect, margin = 8): boolean =>
  a.x < b.x + b.w + margin && a.x + a.w + margin > b.x && a.y < b.y + b.h + margin && a.y + a.h + margin > b.y;

/**
 * The first free slot for a quick note in a day page's notes area: a grid of 300×200 slots,
 * four across with 24 px gaps, filled left to right and top to bottom, skipping any slot an
 * existing item overlaps. The grid keeps going below the printed area when it is full (the
 * board is infinite); past 200 rows it simply goes under everything.
 */
export function freeNoteSlot(area: Rect, taken: Rect[]): { x: number; y: number } {
  const { w, h, gap, cols } = QUICK_NOTE;
  for (let row = 0; row < 200; row++) {
    for (let col = 0; col < cols; col++) {
      const slot = { x: area.x + gap + col * (w + gap), y: area.y + gap + row * (h + gap), w, h };
      if (!taken.some((t) => overlaps(slot, t))) return { x: slot.x, y: slot.y };
    }
  }
  const bottom = taken.reduce((max, t) => Math.max(max, t.y + t.h), area.y);
  return { x: area.x + gap, y: bottom + gap };
}

export interface QuickNoteInput {
  day: string;
  time: string | null;
  markdown: string;
  color: NoteColor;
}

export type ParsedQuickNote = { ok: true; value: QuickNoteInput } | { ok: false; error: string };

/** Check a POST /api/planner/note body: a real day, some text, an optional "HH:MM". */
export function parseQuickNote(body: unknown): ParsedQuickNote {
  if (!isObj(body)) return { ok: false, error: "invalid_json" };
  if (!isDayKey(body.day)) return { ok: false, error: "bad_day" };
  const markdown = typeof body.markdown === "string" ? (jsonbSafe(body.markdown) as string) : "";
  if (!markdown.trim()) return { ok: false, error: "empty_note" };
  if (Buffer.byteLength(markdown, "utf8") > PLANNER_LIMITS.noteBytes) return { ok: false, error: "too_large" };
  const rawTime = body.time;
  if (rawTime !== undefined && rawTime !== null && rawTime !== "" && !isTime(rawTime)) {
    return { ok: false, error: "bad_time" };
  }
  return {
    ok: true,
    value: {
      day: body.day,
      time: isTime(rawTime) ? rawTime : null,
      // Trailing blank lines are BlockNote's, not the user's.
      markdown: markdown.replace(/\s+$/, ""),
      color: isNoteColor(body.color) ? body.color : "yellow",
    },
  };
}

/** Where new notes go on a day page: its notes area (beside the schedule column). */
function notesArea(page: PlannerPage): Rect {
  const layout = templateFor(page);
  return layout.notes ?? { x: 0, y: layout.headerHeight, w: layout.width, h: layout.height - layout.headerHeight };
}

/** A new item for a day page's notes area: a note, or an AI Flow document's card. */
interface DayItemInput {
  day: string;
  kind: "note" | "doc";
  /** The node's own data (PlannerNoteData / PlannerDocData). */
  data: Obj;
  /**
   * A note only: the same markdown put on the same day by the same property within this many
   * seconds IS that note — a retried call (a model that sends planner_add twice) returns it
   * instead of a second copy.
   */
  dedupeSeconds?: number;
}

/**
 * Put items on their days' pages, each in the first free slot of the notes area, in one
 * transaction: the read of what is already on a page and the inserts share it, so two writes at
 * once cannot pick the same slot, and a batch either lands whole or not at all. Items of one batch
 * on the same day take consecutive slots and keep their order (created_at steps a microsecond).
 */
async function placeOnDays(
  inputs: DayItemInput[],
  property: string | null,
): Promise<{ item: PlannerItemRecord; existed: boolean }[] | null> {
  const pages = inputs.map((input) => {
    const date = parseDay(input.day);
    return date ? pageFor("day", date) : null;
  });
  if (pages.some((p) => !p)) return null;

  const db = await pg();
  if (!db) return null;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const taken = new Map<string, Rect[]>();
    const out: { item: PlannerItemRecord; existed: boolean }[] = [];
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i];
      const page = pages[i]!;
      if (input.kind === "note" && input.dedupeSeconds && typeof input.data.markdown === "string") {
        const same = await client.query<ItemRow>(
          `SELECT id, page, kind, day::text AS day, data, updated_at FROM planner_items
           WHERE page = $1 AND kind = 'note' AND data->'data'->>'markdown' = $2
             AND property IS NOT DISTINCT FROM $3 AND created_at > now() - make_interval(secs => $4)
           ORDER BY created_at DESC LIMIT 1`,
          [page.id, input.data.markdown, property, input.dedupeSeconds],
        );
        if (same.rows[0]) {
          out.push({ item: toRecord(same.rows[0]), existed: true });
          continue;
        }
      }
      let rects = taken.get(page.id);
      if (!rects) {
        const { rows } = await client.query<{ kind: string; data: Obj | null }>(
          "SELECT kind, data FROM planner_items WHERE page = $1 AND kind NOT IN ('edge', 'draw')",
          [page.id],
        );
        rects = rows.map((r) => itemRect(r.kind, r.data)).filter((r): r is Rect => !!r);
        taken.set(page.id, rects);
      }
      const position = freeNoteSlot(notesArea(page), rects);
      const id = newItemId("n");
      const node = { id, type: input.kind, position, data: input.data };
      const rect = itemRect(input.kind, node);
      if (rect) rects.push(rect);
      const inserted = await client.query<ItemRow>(
        `INSERT INTO planner_items (id, page, kind, day, data, property, created_at)
         VALUES ($1, $2, $3, $4::date, $5::jsonb, $6, now() + $7::int * interval '1 microsecond')
         RETURNING id, page, kind, day::text AS day, data, updated_at`,
        [id, page.id, input.kind, page.key, JSON.stringify(node), property, i],
      );
      out.push({ item: toRecord(inserted.rows[0]), existed: false });
    }
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const noteData = (input: QuickNoteInput): PlannerNoteData => ({
  kind: "note",
  markdown: input.markdown,
  color: input.color,
  time: input.time,
  w: QUICK_NOTE.w,
});

/**
 * Put a quick note on its day's page, in the first free slot of the notes area. The read of
 * what is already there and the insert share one transaction, so two notes saved at once
 * cannot pick the same slot. Null without a database.
 */
export async function addQuickNote(input: QuickNoteInput, property: string | null): Promise<PlannerItemRecord | null> {
  const placed = await placeOnDays([{ day: input.day, kind: "note", data: noteData(input) }], property);
  return placed?.[0]?.item ?? null;
}

/**
 * AI chat's planner_add: several notes at once (a week planned in one go), placed like quick
 * notes, all or none. `dedupeSeconds` makes a retried call return the notes it already made
 * (`existed`) rather than a second copy. Null without a database or with a day that is not one.
 */
export async function addNotes(
  inputs: QuickNoteInput[],
  property: string | null,
  { dedupeSeconds = 0 }: { dedupeSeconds?: number } = {},
): Promise<{ item: PlannerItemRecord; existed: boolean }[] | null> {
  if (!inputs.length) return [];
  return placeOnDays(
    inputs.map((input) => ({ day: input.day, kind: "note", data: noteData(input), ...(dedupeSeconds ? { dedupeSeconds } : {}) })),
    property,
  );
}

/** A card for an AI Flow document on a day page (the size the board gives one on a day page). */
export async function addDocCard(
  day: string,
  doc: { flowId: string; seq: number; nodeId: string; title: string },
  property: string | null,
): Promise<PlannerItemRecord | null> {
  const data: PlannerDocData = { kind: "doc", flowId: doc.flowId, seq: doc.seq, nodeId: doc.nodeId, title: doc.title, w: 320, h: 220 };
  const placed = await placeOnDays([{ day, kind: "doc", data }], property);
  return placed?.[0]?.item ?? null;
}

/* ------------------------------------------------------------------ AI chat: read, change, move, remove */

/** One stored item with the property it was made under (which Brain it belongs to). */
export interface PlannerItemRow extends PlannerItemRecord {
  property: string | null;
}

export async function getPlannerItem(id: string): Promise<PlannerItemRow | null> {
  if (!isItemId(id)) return null;
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<ItemRow & { property: string | null }>(
    "SELECT id, page, kind, day::text AS day, data, property, updated_at FROM planner_items WHERE id = $1",
    [id],
  );
  return rows[0] ? { ...toRecord(rows[0]), property: rows[0].property ?? null } : null;
}

/** An item as AI chat's planner_list reads it: the user's words and marks, no positions or pictures. */
export interface PlannerListItem {
  id: string;
  page: string;
  /** "note" | "doc" | "sticky" | "text" */
  kind: string;
  day: string;
  /** The note's markdown, a sticky's or text box's text; "" for a document card. */
  text: string;
  /** First line of the note (or the card's last-seen title). */
  title: string;
  color: string | null;
  time: string | null;
  done: boolean;
  locked: boolean;
  /** A note's checklist: how many items, how many ticked. */
  tasks: { done: number; total: number };
  doc?: { flowId: string; seq: number; title: string };
  /** When it was made (ISO), so a retried call can tell its own card from an older one. */
  createdAt: string | null;
}

/** The kinds planner_list reads: the ones that carry the user's words. */
export const LISTED_KINDS = ["note", "doc", "sticky", "text"] as const;

/** A note body planner_list reads, at most (a note can hold 100 KB). */
const LIST_TEXT_MAX = 4000;

/**
 * The items on each day of `days` that belong to `scope`'s Brain (brainScopeOf of the property
 * they were made under) — notes, document cards, stickies and text boxes, dated that day on any
 * page. Timed items first by time, then the rest in the order they were made. Days with nothing
 * of this Brain's are left out. Null without a database.
 */
export async function itemsByDays(days: string[], scope: string): Promise<Record<string, PlannerListItem[]> | null> {
  const db = await pg();
  if (!db) return null;
  if (!days.length) return {};
  const inRange = new Set(days);
  const { rows } = await db.query<{ id: string; page: string; kind: string; day: string | null; property: string | null; d: Obj | null; created_at: Date | null }>(
    `SELECT id, page, kind, day::text AS day, property, data->'data' AS d, created_at
     FROM planner_items
     WHERE kind = ANY($4::text[]) AND ((day BETWEEN $1::date AND $2::date) OR page = ANY($3::text[]))
     ORDER BY created_at, id`,
    [days[0], days[days.length - 1], days.map((d) => `day:${d}`), [...LISTED_KINDS]],
  );
  const out: Record<string, PlannerListItem[]> = {};
  for (const row of rows) {
    if (brainScopeOf(row.property) !== scope) continue;
    const day = row.page.startsWith("day:") ? row.page.slice(4) : row.day;
    if (!day || !inRange.has(day)) continue;
    const d = isObj(row.d) ? row.d : {};
    const raw = row.kind === "note" ? d.markdown : row.kind === "doc" ? "" : d.text;
    const text = clipText(typeof raw === "string" ? raw : "", LIST_TEXT_MAX);
    const tasks = row.kind === "note" ? noteTasks(text) : [];
    const cardTitle = typeof d.title === "string" && d.title.trim() ? d.title.trim() : UNTITLED_DOCUMENT;
    (out[day] ??= []).push({
      id: row.id,
      page: row.page,
      kind: row.kind,
      day,
      text,
      title: row.kind === "doc" ? cardTitle : noteTitle(text) || (row.kind === "note" ? EMPTY_NOTE_TITLE : "(empty)"),
      color: isNoteColor(d.color) ? d.color : null,
      time: isTime(d.time) ? d.time : null,
      done: d.done === true,
      locked: d.locked === true,
      tasks: { done: tasks.filter((t) => t.checked).length, total: tasks.length },
      ...(row.kind === "doc" && isUuid(d.flowId) ? { doc: { flowId: d.flowId, seq: Number(d.seq) || 0, title: cardTitle } } : {}),
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    });
  }
  for (const list of Object.values(out)) {
    list.sort((a, b) => (a.time && b.time ? a.time.localeCompare(b.time) : a.time ? -1 : b.time ? 1 : 0));
  }
  return out;
}

/** True when a stored node is locked on the board: nothing may change or delete it from outside. */
const LOCKED_SQL = "COALESCE(data->'data'->'locked', 'false'::jsonb) = 'true'::jsonb";

export type PatchOutcome =
  | { ok: true; item: PlannerItemRecord }
  | { ok: false; reason: "not_found" | "locked" | "changed" };

/**
 * Merge `patch` into one item's node data (its `data.data`) in a single statement — never a
 * read-modify-write of the whole row, so a board saving the same page at the same moment keeps
 * everything this did not name. A locked item is refused in the same statement.
 *
 * `markdownWas` makes it a compare-and-set for edits worked out from the note's text (a tick):
 * when the markdown is no longer what the caller read, nothing is written and the reason is
 * `changed`, so the caller reads it again rather than overwrite a newer edit.
 */
export async function patchPlannerItem(
  id: string,
  patch: Obj,
  { markdownWas }: { markdownWas?: string } = {},
): Promise<PatchOutcome | null> {
  const db = await pg();
  if (!db) return null;
  const clean = jsonbSafe(patch) as Obj;
  const { rows } = await db.query<ItemRow>(
    `UPDATE planner_items
     SET data = jsonb_set(data, '{data}', COALESCE(data->'data', '{}'::jsonb) || $2::jsonb), updated_at = now()
     WHERE id = $1 AND kind <> 'edge' AND NOT ${LOCKED_SQL}
       AND ($3::text IS NULL OR data->'data'->>'markdown' IS NOT DISTINCT FROM $3::text)
     RETURNING id, page, kind, day::text AS day, data, updated_at`,
    [id, JSON.stringify(clean), markdownWas ?? null],
  );
  if (rows[0]) return { ok: true, item: toRecord(rows[0]) };
  const now = await getPlannerItem(id);
  if (!now || now.kind === "edge") return { ok: false, reason: "not_found" };
  const d = isObj(now.data.data) ? now.data.data : {};
  return { ok: false, reason: d.locked === true ? "locked" : "changed" };
}

export type MoveOutcome =
  | { ok: true; item: PlannerItemRecord; from: string }
  | { ok: false; reason: "not_found" | "locked" | "same_day" | "bad_day" };

/**
 * Move an item to another day's page, into the first free slot of its notes area, as the board's
 * own "Move to date…" does. Connectors from it to items left behind would point at nothing, so
 * they are deleted, as the board deletes them. Null without a database.
 *
 * One statement does it: the row's page, day and position change together, on the row as it is
 * when the statement runs, with the lock and "already on that day" checked in it. It used to read
 * the item, then write the copy it had read back through savePageDiff — an edit (a tick, new text)
 * or a lock that landed in the milliseconds between was overwritten or ignored. Only the free slot
 * is worked out from a read first: at worst a note lands overlapping another, never on lost text.
 */
export async function movePlannerItem(id: string, day: string): Promise<MoveOutcome | null> {
  const date = parseDay(day);
  if (!date) return { ok: false, reason: "bad_day" };
  const db = await pg();
  if (!db) return null;
  const target = pageFor("day", date);

  const { rows: taken } = await db.query<{ kind: string; data: Obj | null }>(
    "SELECT kind, data FROM planner_items WHERE page = $1 AND kind NOT IN ('edge', 'draw') AND id <> $2",
    [target.id, id],
  );
  const position = freeNoteSlot(notesArea(target), taken.map((r) => itemRect(r.kind, r.data)).filter((r): r is Rect => !!r));

  // `was` is the row before this statement changed it (a self-join reads the old values), so the
  // connectors are cleaned up on the page it left, in the same statement.
  const { rows } = await db.query<ItemRow & { from_page: string }>(
    `WITH moved AS (
       UPDATE planner_items AS p
       SET page = $2, day = $3::date, data = jsonb_set(p.data, '{position}', $4::jsonb), updated_at = now()
       FROM planner_items AS was
       WHERE p.id = $1 AND was.id = p.id AND p.kind <> 'edge' AND p.page <> $2
         AND NOT COALESCE(p.data->'data'->'locked', 'false'::jsonb) = 'true'::jsonb
       RETURNING p.id, p.page, p.kind, p.day::text AS day, p.data, p.updated_at, was.page AS from_page
     ), unlinked AS (
       DELETE FROM planner_items AS e USING moved
       WHERE e.page = moved.from_page AND e.kind = 'edge' AND (e.data->>'source' = $1 OR e.data->>'target' = $1)
     )
     SELECT * FROM moved`,
    [id, target.id, target.key, JSON.stringify(position)],
  );
  if (rows[0]) return { ok: true, item: toRecord(rows[0]), from: rows[0].from_page };
  // Nothing moved: say why, from the row as it is now.
  const now = await getPlannerItem(id);
  if (!now || now.kind === "edge") return { ok: false, reason: "not_found" };
  if (isObj(now.data.data) && now.data.data.locked === true) return { ok: false, reason: "locked" };
  return { ok: false, reason: "same_day" };
}

/**
 * Delete items (never connectors on their own, never a locked item — refused in the statement)
 * and the connectors to them on their pages, in one transaction. Returns what went, with the page
 * each was on. Null without a database.
 */
export async function deletePlannerItems(ids: string[]): Promise<{ id: string; page: string }[] | null> {
  const wanted = [...new Set(ids.filter(isItemId))];
  const db = await pg();
  if (!db) return null;
  if (!wanted.length) return [];
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: string; page: string }>(
      `DELETE FROM planner_items WHERE id = ANY($1::text[]) AND kind <> 'edge' AND NOT ${LOCKED_SQL} RETURNING id, page`,
      [wanted],
    );
    if (rows.length) {
      await client.query(
        `DELETE FROM planner_items WHERE kind = 'edge' AND page = ANY($1::text[])
           AND (data->>'source' = ANY($2::text[]) OR data->>'target' = ANY($2::text[]))`,
        [[...new Set(rows.map((r) => r.page))], rows.map((r) => r.id)],
      );
    }
    await client.query("COMMIT");
    return rows;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ the Brain's view of a page */

/** One planner item as the Brain reads it (plannerBrainItems). */
export interface PlannerBrainItem {
  id: string;
  kind: string;
  day: string | null;
  property: string | null;
  data: Obj;
}

/**
 * A page's items reduced to what the Brain may read (lib/brain/activity plannerEvent): kinds,
 * days, and only the user's own words and marks — note markdown, sticky and text-box text,
 * times, done flags, stamp labels, highlighter vs pen. Never a document card's content (that
 * is AI Flow's to record) and never picture addresses. Shaped like PlannerItemRecord, with the
 * node's `data` trimmed, so the event builder reads full records the same way.
 *
 * `property` is the one selected when the item was made: the page is filed as one node per
 * Brain, each holding only the items made in that Brain.
 */
export async function plannerBrainItems(pageId: string): Promise<PlannerBrainItem[] | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Omit<PlannerBrainItem, "data"> & { data: Obj | null }>(
    `SELECT id, kind, day::text AS day, property,
       jsonb_build_object('data', jsonb_strip_nulls(jsonb_build_object(
         'kind', data->'data'->'kind',
         'markdown', CASE WHEN kind = 'note' THEN to_jsonb(left(data->'data'->>'markdown', 4000)) END,
         'text', CASE WHEN kind IN ('sticky', 'text') THEN to_jsonb(left(data->'data'->>'text', 1000)) END,
         'time', data->'data'->'time',
         'done', data->'data'->'done',
         'stamp', CASE WHEN kind = 'sticker' THEN data->'data'->'stamp' END,
         'fill', CASE WHEN kind = 'draw' THEN data->'data'->'fill' END
       ))) AS data
     FROM planner_items WHERE page = $1
     ORDER BY created_at, id`,
    [pageId],
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    day: r.day ?? null,
    property: r.property ?? null,
    data: r.data ?? {},
  }));
}

/* ------------------------------------------------------------------ documents (AI Flow nodes) */

/** The default name of a document made from the board — the same words AI Flow uses. */
export const UNTITLED_DOCUMENT = "Untitled document";

const strOrNull = (v: unknown): boolean => v === null || typeof v === "string";
const objOrNull = (v: unknown): boolean => v === null || isObj(v);

/**
 * What the planner may write into an AI Flow document node, and the JSON shape of each: exactly
 * what AI Flow's FullScreenEditor changes (title, body, format) plus what its research and
 * fact-check jobs attach. Structural and job-state fields (kind, status, jobId, w/h) stay AI
 * Flow's alone.
 *
 * Read only through docPatchCheck: a plain lookup would also find what every object inherits
 * (`constructor`, `toString`, `__proto__`…).
 */
const DOC_PATCH_KEYS: Record<string, (v: unknown) => boolean> = {
  title: (v) => typeof v === "string",
  markdown: (v) => typeof v === "string",
  formatId: strOrNull,
  formatName: strOrNull,
  platform: strOrNull,
  contentType: strOrNull,
  digest: objOrNull,
  factReport: objOrNull,
  score: objOrNull,
  links: (v) => v === null || Array.isArray(v),
  rev: (v) => typeof v === "number" && Number.isFinite(v),
};

/** The check for an allowed patch key, or undefined for any other name (own keys only). */
const docPatchCheck = (key: string): ((v: unknown) => boolean) | undefined =>
  Object.hasOwn(DOC_PATCH_KEYS, key) ? DOC_PATCH_KEYS[key] : undefined;

/** A document title in a patch, in characters. */
const DOC_TITLE_MAX = 300;

/** A whole document body with research attached is well under this; it bounds one request. */
export const DOC_PATCH_BYTES = 5 * 1024 * 1024;

export type ParsedDocPatch =
  | { ok: true; flowId: string; nodeId: string; patch: Obj }
  | { ok: false; error: string };

/**
 * Check a PATCH /api/planner/doc body. Unknown keys and wrongly-typed values are dropped, not
 * refused — the editor sends what it has — but a patch left with nothing is `empty_patch`.
 */
export function parseDocPatch(body: unknown): ParsedDocPatch {
  if (!isObj(body)) return { ok: false, error: "invalid_json" };
  if (!isUuid(body.flowId) || !isItemId(body.nodeId)) return { ok: false, error: "bad_id" };
  if (!isObj(body.patch)) return { ok: false, error: "empty_patch" };
  const patch: Obj = {};
  for (const [key, value] of Object.entries(body.patch)) {
    const ok = docPatchCheck(key);
    if (!ok || !ok(value)) continue;
    // Cut before sanitising: cutting after could split an emoji into a lone surrogate that
    // fails the whole PATCH — and the editor resends a failed title with every later edit.
    patch[key] = jsonbSafe(key === "title" ? clipText(value as string, DOC_TITLE_MAX) : value);
  }
  if (!Object.keys(patch).length) return { ok: false, error: "empty_patch" };
  if (Buffer.byteLength(JSON.stringify(patch), "utf8") > DOC_PATCH_BYTES) return { ok: false, error: "too_large" };
  return { ok: true, flowId: body.flowId, nodeId: body.nodeId, patch };
}

/**
 * The single document node a new planner document starts with — the node AI Flow's own
 * right-click "Document" adds (FlowApp onAddDoc), with the user's title as its heading when
 * they gave one.
 */
export function newDocumentNode(title: string): {
  id: string;
  type: "content";
  position: { x: number; y: number };
  data: Obj;
} {
  const named = title && title !== UNTITLED_DOCUMENT;
  return {
    id: newItemId("n"),
    type: "content",
    position: { x: 0, y: 0 },
    data: { kind: "content", title, markdown: named ? `# ${title}\n\n` : "# \n\n" },
  };
}

/** A title as a canvas's name (patchFlowNode cuts it there). */
const nameOf = (title: unknown): string => (typeof title === "string" ? title.replace(/\s+/g, " ").trim().slice(0, 200).replace(/[\ud800-\udbff]$/, "") : "");

/** The names a canvas has before anyone gives it one. */
const DEFAULT_NAMES = new Set(["", UNTITLED_DOCUMENT, "Untitled flow"]);

/**
 * Whether a document's new title is also its canvas's new name. It is while the canvas has no name of
 * its own: it still has a default one, or the title the document had. A document that isn't the
 * canvas's first one never names it. AI chat's edits follow the same rule (lib/ai/tools/flowedit.ts).
 *
 * `titleWas` is what to save in the document's data along with an empty title, so the next title still
 * knows whether the canvas was following this one.
 */
export function titleNamesCanvas(flow: { name: string; nodes: readonly unknown[] }, nodeId: string, title: string): { names: boolean; titleWas?: string } {
  const first = flow.nodes.find((n): n is Obj => isObj(n) && (n.type === "content" || (isObj(n.data) && n.data.kind === "content")));
  const data = first && isObj(first.data) ? first.data : {};
  const was = nameOf(data.title) || nameOf(data.titleWas);
  // A name cut through an emoji before this was fixed ends in "�".
  const name = nameOf(flow.name).replace(/\ufffd$/, "");
  const names = !!first && first.id === nodeId && (DEFAULT_NAMES.has(name) || name === was);
  return nameOf(title) ? { names } : { names, titleWas: names ? name : "" };
}

/** A document title from a create body: trimmed, one line, at most 200 characters (cut before sanitising: clipText). */
export const docTitle = (body: unknown): string => {
  const raw = isObj(body) && typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim() : "";
  return (jsonbSafe(clipText(raw, 200)) as string).trim() || UNTITLED_DOCUMENT;
};
