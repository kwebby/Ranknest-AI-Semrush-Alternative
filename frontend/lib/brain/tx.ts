/**
 * One database transaction for a change that must happen completely or not at all: deleting a saved
 * result, and bringing the Brain items made from it into line with the results that are left.
 *
 * The functions in ./store ask `brainDb()` for the database. Inside `inTransaction` that's the
 * transaction's own connection, so they join it without being told.
 *
 * NEVER call pg() inside `inTransaction`, or anything that does: the transaction holds the app's only
 * connection, so that call would wait for it forever, and so would every other page. Use `brainDb()`.
 *
 * On globalThis: Next evaluates a module once per route bundle, and they must all see the same
 * transaction.
 *
 * Server-only.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { pg, type Pg } from "@/lib/db/pg";

/** What both the database and a transaction can do. */
export type BrainDb = Pick<Pg, "query">;

interface Open {
  client: BrainDb;
  /** Work started inside a transaction can outlive it, and must not use its connection then. */
  over: boolean;
}

type TxGlobal = typeof globalThis & { __brainTx?: AsyncLocalStorage<Open> };
const g = globalThis as TxGlobal;
const current = (): AsyncLocalStorage<Open> => (g.__brainTx ??= new AsyncLocalStorage<Open>());

/** The open transaction's connection, or the database when there's none (null when it's unavailable). */
export async function brainDb(): Promise<BrainDb | null> {
  const open = current().getStore();
  return open && !open.over ? open.client : pg();
}

/** Runs `fn` in one transaction: all of its changes are kept, or none if anything fails. */
export async function inTransaction<T>(fn: () => Promise<T>): Promise<T> {
  const outer = current().getStore();
  if (outer && !outer.over) return fn();
  const db = await pg();
  if (!db) throw new Error("db_unavailable");
  const client = await db.connect();
  const open: Open = { client, over: false };
  try {
    await client.query("BEGIN");
    try {
      const out = await current().run(open, fn);
      // A failed statement cancels the whole transaction, even when the code around it ignored the
      // error. COMMIT would then undo everything without saying so; this fails instead.
      await client.query("SELECT 1");
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    }
  } finally {
    open.over = true;
    client.release();
  }
}
