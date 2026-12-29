/**
 * What X Master's routes answer when a change wasn't made. Each has a `message` for the page to show,
 * so it never has to guess, or act as if the change worked.
 */

import { NextResponse } from "next/server";
import { dbReady } from "@/lib/db/pg";
import { X_DATA_GUIDE, xDataState } from "./data-provider";

/** Null when the database is there. Without it, the functions in lib/x quietly do nothing. */
export async function noDatabase(): Promise<NextResponse | null> {
  if (await dbReady()) return null;
  return NextResponse.json(
    { error: "database unavailable", message: "RanknestAI's database isn't available, so nothing was changed. Restart RanknestAI, then try again." },
    { status: 503 },
  );
}

/** Null when live X data is on. Without it, what needs it answers this, and nothing is asked for or charged. */
export async function noXData(): Promise<NextResponse | null> {
  const { provider, why } = await xDataState();
  return provider ? null : NextResponse.json({ error: "not_configured", message: why, guide: X_DATA_GUIDE }, { status: 400 });
}

/** A change that stopped part-way. Say it in words: an uncaught error has no message at all. */
export function failed(err: unknown): NextResponse {
  console.error("[x-master]", err);
  return NextResponse.json(
    { error: "failed", message: `RanknestAI couldn't make that change: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}` },
    { status: 500 },
  );
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
