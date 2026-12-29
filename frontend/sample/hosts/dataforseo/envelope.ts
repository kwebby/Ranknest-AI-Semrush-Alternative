/** DataForSEO's reply format: the envelope, its errors and costs, and the filtering, sorting and paging it does. */
import { createHash } from "node:crypto";
import { seeded } from "../../world";

export type Payload = Record<string, unknown>;
export interface Task { code: number; message: string; cost: number; result: unknown[] | null }

export const ok = (result: unknown[], cost: number): Task => ({ code: 20000, message: "Ok.", cost: money(cost), result });
export const bad = (code: number, message: string): Task => ({ code, message, cost: 0, result: null });
export const missing = (field: string): Task => bad(40501, `Invalid Field: '${field}'.`);
/** No Search Results: DataForSEO charges for these, because the search still ran. */
export const nothingFound = (cost: number): Task => ({ code: 40102, message: "No Search Results.", cost: money(cost), result: null });

export const money = (n: number): number => Math.round(n * 1e6) / 1e6;
export const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
export const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** "2026-11-30 08:15:00 +00:00", the way DataForSEO writes times. */
export const stamp = (d: Date): string => `${d.toISOString().slice(0, 19).replace("T", " ")} +00:00`;

/** An id in DataForSEO's style. The same text always gives the same id. */
export function taskId(text: string, now = new Date()): string {
  const h = createHash("sha1").update(text).digest("hex"), p = (n: number) => String(n).padStart(2, "0");
  return `${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}${p(now.getUTCHours())}${p(now.getUTCMinutes())}-${h.slice(0, 4)}-${h.slice(4, 8)}-0000-${h.slice(8, 20)}`;
}

/** Whether a request asks to see an error. Anyone can, by putting "sample error" in what they type. */
export const wantsError = (value: unknown): boolean => /sample error/i.test(typeof value === "string" ? value : JSON.stringify(value ?? ""));
export const sampleError = (): Task => bad(50301, "3rd Party API Service Unavailable.");

export interface Sent { id: string; path: string[]; data: Payload; task: Task }

export function envelope(sent: Sent[], status = 200): Response {
  const body = {
    version: "0.1.20260901", status_code: 20000, status_message: "Ok.", time: "0.4121 sec.",
    cost: money(sent.reduce((n, s) => n + s.task.cost, 0)), tasks_count: sent.length, tasks_error: sent.filter((s) => s.task.code >= 40000).length,
    tasks: sent.map((s) => ({
      id: s.id, status_code: s.task.code, status_message: s.task.message, time: `${(0.1 + seeded(s.id) * 2).toFixed(4)} sec.`,
      cost: s.task.cost, result_count: s.task.result?.length ?? 0, path: ["v3", ...s.path], data: s.data, result: s.task.result,
    })),
  };
  return Response.json(body, { status });
}

/** A whole request that failed, before any task ran. */
export const refused = (status: number, code: number, message: string): Response =>
  Response.json({ version: "0.1.20260901", status_code: code, status_message: message, time: "0 sec.", cost: 0, tasks_count: 0, tasks_error: 0, tasks: null }, { status });

/* ───────────────────────────── filters, sorting and pages ───────────────────────────── */

const at = (item: unknown, path: string): unknown => path.split(".").reduce<unknown>((o, key) => (o && typeof o === "object" ? (o as Payload)[key] : undefined), item);

function test(item: unknown, [field, op, want]: unknown[]): boolean {
  const have = at(item, String(field)), list = Array.isArray(want) ? want : [want];
  const text = String(have ?? ""), a = Number(have), b = Number(want);
  const like = () => new RegExp(`^${String(want).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".")}$`, /^(not_)?ilike$/.test(String(op)) ? "i" : "").test(text);
  switch (String(op).toLowerCase()) {
    case "=": return have === want || (want === null && have === undefined);
    case "<>": return have !== want;
    case ">": return have != null && a > b;
    case ">=": return have != null && a >= b;
    case "<": return have != null && a < b;
    case "<=": return have != null && a <= b;
    case "in": return list.includes(have);
    case "not_in": return !list.includes(have);
    case "like": case "ilike": return like();
    case "not_like": case "not_ilike": return !like();
    case "regex": case "not_regex": {
      let hit = false;
      try { hit = new RegExp(String(want), "i").test(text); } catch { /* an invalid pattern matches nothing */ }
      return String(op).toLowerCase() === "regex" ? hit : !hit;
    }
    case "match": return text.toLowerCase().includes(String(want).toLowerCase());
    case "has": return Array.isArray(have) && have.includes(want);
    case "has_not": return !Array.isArray(have) || !have.includes(want);
    default: return true;
  }
}

/** One condition, or a list of conditions joined with "and" / "or", as DataForSEO takes them. */
export function matches(item: unknown, filters: unknown): boolean {
  if (!Array.isArray(filters) || !filters.length) return true;
  if (typeof filters[0] === "string" && filters.length === 3 && !/^(and|or)$/i.test(filters[0])) return test(item, filters);
  let result = true, join = "and";
  filters.forEach((f, i) => {
    if (typeof f === "string") { join = f.toLowerCase(); return; }
    const hit = matches(item, f);
    result = i === 0 ? hit : join === "or" ? result || hit : result && hit;
  });
  return result;
}

/** Sorts by rules such as "keyword_info.search_volume,desc". */
export function sorted<T>(items: T[], orderBy: unknown): T[] {
  const rules = strings(orderBy).map((r) => { const [field, dir] = r.split(","); return { field: field.trim(), desc: (dir ?? "asc").trim() === "desc" }; });
  if (!rules.length) return items;
  return [...items].sort((x, y) => {
    for (const { field, desc } of rules) {
      const a = at(x, field), b = at(y, field);
      if (a === b) continue;
      if (a == null) return 1;
      if (b == null) return -1;
      const c = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
      if (c) return desc ? -c : c;
    }
    return 0;
  });
}

/** Filters, sorts and pages a list, and says how many rows matched altogether. */
export function page<T>(all: T[], data: Payload, fallback = 100): { items: T[]; total: number; offset: number } {
  const kept = sorted(all.filter((x) => matches(x, data.filters)), data.order_by);
  const offset = Math.max(0, num(data.offset, 0)), limit = Math.max(1, Math.min(1000, num(data.limit, fallback)));
  return { items: kept.slice(offset, offset + limit), total: kept.length, offset };
}

/** The checks DataForSEO makes on every list call. */
export function listProblem(data: Payload): Task | null {
  if (data.limit !== undefined && (typeof data.limit !== "number" || data.limit < 1 || data.limit > 1000)) return missing("limit");
  if (data.offset !== undefined && (typeof data.offset !== "number" || data.offset < 0)) return missing("offset");
  return null;
}
