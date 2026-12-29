// The one real database these tests share. The store makes its table once for the whole process, so a
// second database wouldn't have it, and every test after that would be cancelled.
import { PGlite } from "@electric-sql/pglite";
import type { Pg } from "../../../../../lib/db/pg";
import { ensureIlSchema } from "../../../../../lib/internal-links/store";

const raw = await PGlite.create();
export const query = async (text: string, params?: unknown[]) => ({ rowCount: 0, ...(await raw.query(text, params)) });
export const db = { query } as unknown as Pg;

/** Starts a file's tests with no saved crawls. */
export async function empty(): Promise<void> {
  await ensureIlSchema(db);
  await query("DELETE FROM il_runs");
}

/** Notes what these routes and the job log, and nothing the rest of the app does in the background. */
export const ours = (log: string[]) => (...args: unknown[]) => {
  const line = args.join(" ");
  if (line.startsWith("[internal-links]")) log.push(line);
};
