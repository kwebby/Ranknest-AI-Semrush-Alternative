/**
 * Dates items the filler made through the app's own API (seed/fill.mjs), so the demo has a past. Only its
 * route (app/api/sample-history) uses this.
 *
 * It changes dates and nothing else. Every table, column and date field it may touch is listed in KINDS, and
 * never comes from a request. An item is found by its exact ID. Its own date becomes the one asked for, and
 * everything that goes with it (when it finished, its checks, its answers, its messages) moves by the same
 * amount, so it all stays in order. If anything about a request isn't right, nothing is changed.
 */
import type { PgPoolClient } from "@/lib/db/pg";

export const MOST_DAYS = 90, MOST_ITEMS = 200;
/** Saved results and Brain items can go back this far, so the Brain's timeline can show six months. Nothing else can. */
export const LONGEST_DAYS = 183;
const DAY = 86_400_000;

/** Date fields inside saved JSON, as paths. "*" is every item of a list. */
type Fields = readonly string[];
interface Linked { table: string; /** Its column that names the item, and the item's column it matches. */ key: string; from: string; dates: readonly string[]; json?: { column: string; fields: Fields } }
interface Kind {
  table: string;
  id: "uuid" | "text";
  /** The item's own date. */
  date: string;
  /** Its other dates, which move with it. */
  also: readonly string[];
  json?: { column: string; fields: Fields };
  /** This column must be set: an item that's still being made can't be moved. */
  done?: string;
  /** How many days ago it can be, when that isn't MOST_DAYS. */
  days?: number;
  /** It takes two dates: its own, and `last`, which every date in `also` becomes, even one that's empty. */
  last?: true;
  /** This column must be false: something that's switched on can't be dated. */
  off?: string;
  linked?: readonly Linked[];
  /** Only these tools' history, with the date fields each one saves. */
  tools?: Record<string, Fields>;
}

export const KINDS = {
  history: {
    table: "history", id: "text", date: "created_at", also: [], days: LONGEST_DAYS,
    tools: {
      audit: ["report.generatedAt"], keyword: ["generatedAt"], serp: ["report.generatedAt"], backlinks: ["overview.generatedAt"], domain: ["overview.generatedAt"],
      promptresearch: ["research.generatedAt"], brandperf: ["report.generatedAt"], aivis: ["bundle.generatedAt"], airesponses: ["bundle.createdAt"], llms: ["doc.generatedAt"],
      chat: ["conversation.createdAt", "conversation.updatedAt", "conversation.messages.*.createdAt"],
    },
    linked: [{ table: "chat_runs", key: "conversation_id", from: "query", dates: ["started_at", "updated_at"] }],
  },
  links: { table: "il_runs", id: "uuid", date: "created_at", also: [], json: { column: "map", fields: ["generatedAt"] } },
  flow: { table: "flows", id: "uuid", date: "created_at", also: ["updated_at"] },
  planner: { table: "planner_items", id: "text", date: "created_at", also: ["updated_at"] },
  carousel: { table: "carousels", id: "uuid", date: "created_at", also: ["updated_at"] },
  thumbnail: { table: "thumb_projects", id: "uuid", date: "created_at", also: ["updated_at"], linked: [{ table: "thumb_variants", key: "project_id", from: "id", dates: ["created_at"] }] },
  local: { table: "local_runs", id: "text", date: "created_at", also: ["finished_at"], done: "finished_at" },
  library: { table: "library_items", id: "uuid", date: "created_at", also: ["updated_at"] },
  visibility: {
    table: "aivis_runs", id: "text", date: "created_at", also: ["updated_at", "finished_at", "findings_upto"], done: "finished_at",
    linked: [{ table: "aivis_checks", key: "run_id", from: "id", dates: ["posted_at", "done_at"] }],
  },
  fanout: {
    table: "fanout_runs", id: "text", date: "created_at", also: [],
    linked: [{ table: "fanout_answers", key: "run_id", from: "id", dates: ["created_at"], json: { column: "data", fields: ["createdAt"] } }],
  },
  grounding: { table: "grounding_compares", id: "text", date: "created_at", also: ["updated_at"], json: { column: "data", fields: ["createdAt", "updatedAt"] } },
  // A published post's date moves with its draft. Its planned time is the user's own choice, so it doesn't.
  "x-draft": { table: "x_drafts", id: "uuid", date: "created_at", also: ["updated_at", "posted_at"] },
  // When a tracker was added, and when it last ran. One that's on could run at any time, so only one that's off can be dated.
  "x-tracker": { table: "x_trackers", id: "uuid", date: "created_at", also: ["updated_at", "last_run_at"], last: true, off: "enabled" },
  "x-idea": { table: "x_ideas", id: "uuid", date: "created_at", also: [] },
  // A Brain item is remembered from when it was first seen to when it was last seen, so it takes both dates.
  brain: { table: "brain_nodes", id: "text", date: "created_at", also: ["last_seen_at"], last: true, days: LONGEST_DAYS, json: { column: "meta", fields: ["generatedAt"] } },
} as const satisfies Record<string, Kind>;

export type KindName = keyof typeof KINDS;
export interface Move { kind: KindName; id: string; at: string; /** Only for kinds with `last`: when a Brain item was last seen, or a tracker last ran. */ last?: string }
export interface Moved { kind: KindName; id: string; from: string; to: string; changed: boolean }

/** A request that's turned down. Nothing has been changed. */
export class Refused extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toDate(value: unknown, what: string, now: number, days: number): number {
  const at = typeof value === "string" && ISO.test(value) ? Date.parse(value) : NaN;
  // Parsing turns an impossible date like 30 February into another day, so it must come back the same.
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== String(value).slice(0, 19)) throw new Refused(400, "bad_date", `${what} must be a UTC time like 2026-11-28T09:07:00Z.`);
  return inRange(at, what, now, days);
}
function inRange(at: number, what: string, now: number, days: number): number {
  if (at > now) throw new Refused(400, "future", `${what} would be in the future.`);
  if (at < now - days * DAY) throw new Refused(400, "too_old", `${what} would be more than ${days} days ago.`);
  return at;
}

/** Checks a request before anything is read. Anything it doesn't recognise is refused, not ignored. */
export function readMoves(body: unknown, now: number): Move[] {
  const items = body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).every((k) => k === "items") ? (body as { items?: unknown }).items : undefined;
  if (!Array.isArray(items) || !items.length || items.length > MOST_ITEMS) throw new Refused(400, "bad_request", `Send { "items": [...] } with 1 to ${MOST_ITEMS} items.`);
  const seen = new Set<string>();
  return items.map((raw: unknown, i): Move => {
    const what = `items[${i}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Refused(400, "bad_request", `${what} must be an object.`);
    const { kind, id, at, last, ...rest } = raw as Record<string, unknown>;
    if (Object.keys(rest).length) throw new Refused(400, "bad_request", `${what} has something that isn't allowed: ${Object.keys(rest)[0]}.`);
    if (typeof kind !== "string" || !Object.hasOwn(KINDS, kind)) throw new Refused(400, "bad_kind", `${what}.kind isn't one that can be dated.`);
    const name = kind as KindName;
    if (typeof id !== "string" || !id || id.length > 600 || (KINDS[name].id === "uuid" && !UUID.test(id))) throw new Refused(400, "bad_id", `${what}.id isn't valid.`);
    const key = `${name}\u0000${id.toLowerCase()}`;
    if (seen.has(key)) throw new Refused(400, "twice", `${what} is in the request more than once.`);
    seen.add(key);
    const { days = MOST_DAYS, last: takesLast }: Kind = KINDS[name];
    const from = toDate(at, `${what}.at`, now, days);
    if (!takesLast && last !== undefined) throw new Refused(400, "bad_request", `${what}.last is only for Brain items and trackers.`);
    if (takesLast && toDate(last, `${what}.last`, now, days) < from) throw new Refused(400, "order", `${what}.last is before ${what}.at.`);
    return { kind: name, id, at: at as string, ...(takesLast ? { last: last as string } : {}) };
  });
}

/** Calls `change` with every date at a path, and puts back what it returns. */
function eachDate(value: unknown, path: string[], change: (at: number) => number): void {
  const [key, ...rest] = path;
  if (Array.isArray(value) && key === "*") { for (const item of value) eachDate(item, rest, change); return; }
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, key)) return;
  const holder = value as Record<string, unknown>;
  if (rest.length) { eachDate(holder[key], rest, change); return; }
  const at = typeof holder[key] === "string" ? Date.parse(holder[key]) : NaN;
  if (!Number.isNaN(at)) holder[key] = new Date(change(at)).toISOString();
}
const parsed = (v: unknown): unknown => (typeof v === "string" ? JSON.parse(v) : v);
const time = (v: unknown): number => (v instanceof Date ? v : new Date(String(v))).getTime();

/** A chat's messages must fall between when it was started and when it was last changed. */
function checkChat(data: unknown, what: string) {
  const c = (data as { conversation?: { createdAt?: string; updatedAt?: string; messages?: { createdAt?: string }[] } }).conversation;
  const start = Date.parse(c?.createdAt ?? ""), end = Date.parse(c?.updatedAt ?? "");
  if (!c || Number.isNaN(start) || Number.isNaN(end)) return;
  let before = start;
  for (const m of c.messages ?? []) {
    const at = Date.parse(m.createdAt ?? "");
    if (Number.isNaN(at)) continue;
    if (at < before || at > end) throw new Refused(409, "order", `${what}: a message would fall outside its chat, or before the message above it.`);
    before = at;
  }
}

async function moveOne(client: PgPoolClient, move: Move, now: number): Promise<{ moved: Moved; answers: string[] }> {
  const kind: Kind = KINDS[move.kind], what = `${move.kind} ${move.id}`, cast = kind.id === "uuid" ? "::uuid" : "";
  const json = kind.json?.column ?? (kind.tools ? "data" : null);
  const columns = [kind.date, ...kind.also, ...(kind.off ? [kind.off] : []), ...(json ? [json] : []), ...(kind.tools ? ["tool", "query"] : [])];
  const { rows } = await client.query<Record<string, unknown>>(`SELECT ${columns.join(", ")} FROM ${kind.table} WHERE id = $1${cast}`, [move.id]);
  const row = rows[0];
  const fields = kind.tools ? (Object.hasOwn(kind.tools, String(row.tool)) ? kind.tools[String(row.tool)] : null) : (kind.json?.fields ?? []);
  if (!fields) throw new Refused(400, "bad_tool", `${what}: this tool's history can't be dated.`);
  if (kind.done && !row[kind.done]) throw new Refused(409, "not_done", `${what}: it's still running.`);
  if (kind.off && row[kind.off] !== false) throw new Refused(409, "switched_on", `${what}: it's switched on.`);

  const old = time(row[kind.date]), to = Date.parse(move.at), by = to - old, last = move.last ? Date.parse(move.last) : null;
  const shift = (at: number, name: string) => inRange(at + by, `${what}: ${name}`, now, kind.days ?? MOST_DAYS);
  const result: Moved = { kind: move.kind, id: move.id, from: new Date(old).toISOString(), to: new Date(to).toISOString(), changed: by !== 0 || (last !== null && kind.also.some((column) => time(row[column]) !== last)) };
  if (!result.changed) return { moved: result, answers: [] };

  const sets = [`${kind.date} = $2::timestamptz`], values: unknown[] = [move.id, new Date(to).toISOString()];
  const set = (column: string, type: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}::${type}`); };
  for (const column of kind.also) {
    if (last === null && (row[column] === null || row[column] === undefined)) continue;
    set(column, "timestamptz", new Date(last ?? shift(time(row[column]), column)).toISOString());
  }
  if (json && fields.length && row[json]) {
    const data = parsed(row[json]), before = JSON.stringify(data);
    for (const field of fields) eachDate(data, field.split("."), (at) => (last !== null ? last : shift(at, field)));
    if (kind.tools && row.tool === "chat") checkChat(data, what);
    if (JSON.stringify(data) !== before) set(json, "jsonb", JSON.stringify(data));
  }
  // It's checked again in the update itself, in case it was switched on a moment ago.
  const off = kind.off ? ` AND ${kind.off} = false` : "";
  const { rows: updated } = await client.query(`UPDATE ${kind.table} SET ${sets.join(", ")} WHERE id = $1${cast}${off} RETURNING 1`, values);
  if (kind.off && updated.length !== 1) throw new Refused(409, "switched_on", `${what}: it's switched on.`);

  const answers: string[] = [];
  for (const link of kind.linked ?? []) {
    const value = link.from === "id" ? move.id : row[link.from], match = `${link.key} = $1${link.from === "id" ? cast : ""}`;
    const range = (await client.query<{ lo: unknown; hi: unknown }>(`SELECT min(LEAST(${link.dates.join(", ")})) AS lo, max(GREATEST(${link.dates.join(", ")})) AS hi FROM ${link.table} WHERE ${match}`, [value])).rows[0];
    if (!range?.hi) continue;
    shift(time(range.lo), link.table);
    shift(time(range.hi), link.table);
    if (link.json) {
      const found = (await client.query<{ id: string; data: unknown }>(`SELECT id, ${link.json.column} AS data FROM ${link.table} WHERE ${match}`, [value])).rows;
      for (const item of found) {
        const data = parsed(item.data);
        for (const field of link.json.fields) eachDate(data, field.split("."), (at) => shift(at, field));
        await client.query(`UPDATE ${link.table} SET ${link.json.column} = $2::jsonb WHERE id = $1`, [item.id, JSON.stringify(data)]);
        answers.push(item.id);
      }
    }
    await client.query(`UPDATE ${link.table} SET ${link.dates.map((d) => `${d} = ${d} + $2::float8 * interval '1 millisecond'`).join(", ")} WHERE ${match}`, [value, by]);
  }
  return { moved: result, answers };
}

/**
 * The searches a fan-out run found list where they came from. One found only in answers takes its first and
 * last dates from them. One that was also found elsewhere can only have been seen earlier.
 */
async function dateSearches(client: PgPoolClient, sources: string[]) {
  const from = "FROM fanout_answers a WHERE a.id = ANY(q.srcs) OR a.run_id = ANY(q.srcs)";
  const all = "NOT EXISTS (SELECT 1 FROM unnest(q.srcs) AS s(id) WHERE NOT EXISTS (SELECT 1 FROM fanout_answers a WHERE a.id = s.id OR a.run_id = s.id))";
  await client.query(
    `UPDATE fanout_queries q SET
       first_seen = CASE WHEN ${all} THEN (SELECT min(a.created_at) ${from}) ELSE LEAST(q.first_seen, (SELECT min(a.created_at) ${from})) END,
       last_seen  = CASE WHEN ${all} THEN (SELECT max(a.created_at) ${from}) ELSE q.last_seen END
     WHERE q.srcs && $1::text[]`,
    [sources],
  );
}

/** Dates every item, or changes nothing. */
export async function backdate(db: { connect(): Promise<PgPoolClient> }, moves: Move[], now: number): Promise<Moved[]> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Every item has to be there before any of them is touched.
    const missing: string[] = [];
    for (const m of moves) {
      const kind: Kind = KINDS[m.kind];
      const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${kind.table} WHERE id = $1${kind.id === "uuid" ? "::uuid" : ""}`, [m.id]);
      if (Number(rows[0]?.n) !== 1) missing.push(`${m.kind} ${m.id}`);
    }
    if (missing.length) throw new Refused(404, "not_found", `Nothing was changed, because these don't exist: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}.`);

    const done: Moved[] = [], sources: string[] = [];
    for (const m of moves) {
      const { moved, answers } = await moveOne(client, m, now);
      done.push(moved);
      if (m.kind === "fanout" && moved.changed) sources.push(m.id, ...answers);
    }
    if (sources.length) await dateSearches(client, sources);
    const brain = done.filter((d) => d.kind === "brain" && d.changed).map((d) => d.id);
    if (brain.length) {
      // Two things can't have been linked before both of them were there.
      await client.query(
        `UPDATE brain_edges e SET created_at = GREATEST(s.created_at, t.created_at) FROM brain_nodes s, brain_nodes t
         WHERE s.id = e.source AND t.id = e.target AND (e.source = ANY($1::text[]) OR e.target = ANY($1::text[]))`,
        [brain],
      );
    }
    await client.query("COMMIT");
    return done;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
