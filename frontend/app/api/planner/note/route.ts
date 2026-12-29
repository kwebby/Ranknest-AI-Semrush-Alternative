import { type NextRequest, NextResponse } from "next/server";
import { selectedPropertyFromCookie } from "@/lib/brain/active";
import { recordPlanner } from "@/lib/brain/activity";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { addQuickNote, parseQuickNote } from "@/lib/planner/store";
import type { QuickNoteResponse } from "@/lib/planner/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/planner/note — the dock's "+" quick note: `{ day, time?, markdown, color? }`.
 *
 * The note goes on that day's page, in the first free slot of its notes area, as its own row —
 * so a board that has the page open keeps it (its diff never deletes ids it did not load) and
 * adds it live from the dock's `planner:item-added` event.
 *
 * → QuickNoteResponse `{ item }`. 400 `bad_day` | `empty_note` | `bad_time` | `too_large`. 403
 * `cross_site` for anything but a same-site JSON request: a note lands in the Brain, which AI
 * Chat replays as memory, so no other website may write one (lib/http/sameOrigin).
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const parsed = parseQuickNote(await req.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const property = await selectedPropertyFromCookie();
  let item: Awaited<ReturnType<typeof addQuickNote>>;
  try {
    item = await addQuickNote(parsed.value, property);
  } catch (err) {
    return NextResponse.json({ error: "db_error", message: (err as Error).message }, { status: 500 });
  }
  if (!item) return NextResponse.json({ error: "no_db" }, { status: 503 });
  recordPlanner(item.page);
  return NextResponse.json({ item } satisfies QuickNoteResponse);
}
