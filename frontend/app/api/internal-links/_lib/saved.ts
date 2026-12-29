import { NextResponse } from "next/server";
import { pg } from "@/lib/db/pg";

const UNREADABLE = {
  error: "saved_unavailable",
  message: "Your saved crawls couldn't be read. Nothing was changed. Try again, or restart RanknestAI if it keeps happening.",
};

/**
 * Answers with saved crawls (`read`, as `key`), or 503 saved_unavailable when they can't be read.
 *
 * The store (lib/internal-links/store) returns nothing when there's no database. That looks just like a
 * site that was never crawled, and the page would show the demo in place of the user's own crawl. So
 * the database is checked here first. Check the site before calling this, so a refused one is still
 * refused when the database is down.
 *
 * The database's own error is only logged, never sent.
 */
export async function fromSaved(key: "map" | "runs", read: () => Promise<unknown>): Promise<NextResponse> {
  let why = "no database";
  try {
    if (await pg()) return NextResponse.json({ [key]: await read() });
  } catch (err) {
    why = String((err as Error)?.message ?? err).slice(0, 200);
  }
  console.error("[internal-links] couldn't read the saved crawls:", why);
  return NextResponse.json({ [key]: key === "runs" ? [] : null, ...UNREADABLE }, { status: 503, headers: { "Cache-Control": "no-store" } });
}
