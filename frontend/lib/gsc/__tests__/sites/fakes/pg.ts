// Stands in for lib/db/pg: the gsc_store table as a Map, so a test can hold, fail or fake one query.
// On globalThis, so every copy of this module shares it.
type Hook = ((sql: string, key: string) => Promise<void>) | null;

class FakeDb {
  rows = new Map<string, unknown>();
  /** Keys that a DELETE says it removed, but doesn't. */
  keep = new Set<string>();
  /** Runs before each query. It can wait or throw. */
  before: Hook = null;
  /** What the query that's waiting in `before` found, as it was when it began. */
  answer: unknown[] | null = null;
  /** No database: pg() is null. */
  down = false;
  /** Runs each time pg() is asked for while it's down. */
  beforeDown: (() => Promise<void>) | null = null;

  reset() {
    Object.assign(this, { rows: new Map(), keep: new Set(), before: null, answer: null, down: false, beforeDown: null });
  }

  async query(sql: string, params: unknown[] = []) {
    const text = sql.trim();
    const key = String(params[0] ?? "");
    if (this.before) {
      await this.before(text, key);
      const rows = this.answer;
      this.answer = null;
      if (rows) return { rows, rowCount: rows.length };
    }
    if (text.startsWith("SELECT")) return { rows: this.rows.has(key) ? [{ value: structuredClone(this.rows.get(key)) }] : [], rowCount: 0 };
    if (text.startsWith("DELETE")) {
      if (!this.keep.has(key)) this.rows.delete(key);
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith("INSERT")) {
      this.rows.set(key, JSON.parse(String(params[1])));
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`unexpected query: ${text}`);
  }
}

const holder = globalThis as typeof globalThis & { __sitesFakeDb?: FakeDb };
export const db: FakeDb = (holder.__sitesFakeDb ??= new FakeDb());

export const pg = async () => {
  if (!db.down) return db;
  if (db.beforeDown) await db.beforeDown();
  return null;
};
export const dbReady = async () => !db.down;
