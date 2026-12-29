// lib/history/store, for Brand Performance's tests: in memory, and a test can pause a save or a look for
// a saved report. Rows go through JSON, as the database's do. Its state is shared (see property.ts).
import { brainScopeOf } from "@/lib/brain/scope";

export interface Row {
  id: string;
  tool: string;
  query: string;
  title: string | null;
  subtitle: string | null;
  location: string | null;
  language: string | null;
  engine: null;
  createdAt: string;
  scope: string;
  meta: Record<string, unknown> | null;
  data: unknown;
}
interface State {
  rows: Row[];
  saving: Promise<void> | null;
  looking: Promise<void> | null;
  /** A save fails, as when the disk is full. "after": it's written, but still fails, so nobody can tell. */
  broken: boolean | "after";
  /** Whether a strict read fails (./saved), by what it reads: "reports", "elsewhere", "site" or "job". */
  unreadable: ((what: string) => boolean) | null;
  /** What the strict reads were asked for. */
  looks: string[];
  /** How many times a save was tried. */
  saves: number;
  n: number;
}
const shared = globalThis as unknown as { __historyStub?: State };
export const history: State = (shared.__historyStub ??= { rows: [], saving: null, looking: null, broken: false, unreadable: null, looks: [], saves: 0, n: 0 });
const copy = <T>(value: T): T => structuredClone(value);

export async function saveHistory(input: Partial<Row> & { tool: string; query: string; scope?: string | null }): Promise<string> {
  history.saves += 1;
  if (history.saving) await history.saving;
  if (history.broken === true) throw new Error("history couldn't be written");
  const n = ++history.n;
  const { title = null, subtitle = null, location = null, language = null, meta = null, data = null } = JSON.parse(JSON.stringify(input)) as Partial<Row>;
  history.rows.unshift({ id: `saved-${n}`, tool: input.tool, query: input.query, title, subtitle, location, language, engine: null, createdAt: new Date(Date.UTC(2026, 10, 1) + n * 60_000).toISOString(), scope: brainScopeOf(input.scope ?? ""), meta, data });
  if (history.broken === "after") throw new Error("the answer was lost");
  return `saved-${n}`;
}

export async function findHistoryEntry(tool: string, query: string): Promise<Row | null> {
  // The real one hides every database error like this, which is why nothing may be paid for because of it.
  if (history.unreadable?.("reports")) return null;
  // What's there when it's asked, as in a database. A report saved while it waits isn't in the answer.
  const row = history.rows.find((r) => r.tool === tool && r.query === query) ?? null;
  if (history.looking) await history.looking;
  return copy(row);
}
export const listHistory = async (tool?: string, limit = 200): Promise<Omit<Row, "data">[]> =>
  copy(history.rows.filter((r) => !tool || r.tool === tool).slice(0, limit).map(({ data: _data, ...item }) => item));
export const getHistoryEntry = async (id: string): Promise<Row | null> => copy(history.rows.find((r) => r.id === id) ?? null);
export const pruneToolHistory = async (): Promise<void> => undefined;
