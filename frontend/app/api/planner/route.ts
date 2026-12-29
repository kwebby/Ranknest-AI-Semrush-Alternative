import { type NextRequest, NextResponse } from "next/server";
import { selectedPropertyFromCookie } from "@/lib/brain/active";
import { recordPlanner } from "@/lib/brain/activity";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { listPageItems, parseSaveBody, savePageDiff } from "@/lib/planner/store";
import { parsePageId, type PlannerPageResponse } from "@/lib/planner/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/planner?page=day:2026-09-24 → PlannerPageResponse — every item on one page.
 * 400 `bad_page` for an id that is not a real month, Monday-keyed week or day.
 */
export async function GET(req: NextRequest) {
  const page = parsePageId(req.nextUrl.searchParams.get("page"));
  if (!page) return NextResponse.json({ error: "bad_page" }, { status: 400 });
  const items = await listPageItems(page.id).catch((err: Error) => err);
  if (items instanceof Error) return NextResponse.json({ error: "db_error", message: items.message }, { status: 500 });
  if (!items) return NextResponse.json({ error: "no_db" }, { status: 503 });
  return NextResponse.json({ page: page.id, items } satisfies PlannerPageResponse);
}

/**
 * PUT /api/planner — the board's autosave: `{ page, upserts, deletes }` with only what changed
 * since its last save, applied in one transaction. Deletes only ever touch this page.
 *
 * → `{ ok: true, updatedAt }`, plus `rejected: [{ id, error }]` when some items were left out
 * (bad id, oversized, wrong page…). Those are not saved; everything else is. A structurally bad
 * body (no page, over 500 upserts or deletes) is a 400 and nothing is saved. 403 `cross_site`
 * for anything but a same-site JSON request (lib/http/sameOrigin).
 */
export async function PUT(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = await req.json().catch(() => null);
  const parsed = parseSaveBody(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { page, upserts, deletes, rejected } = parsed;
  const extra = rejected.length ? { rejected } : {};
  if (!upserts.length && !deletes.length) {
    return NextResponse.json({ ok: true, updatedAt: new Date().toISOString(), ...extra });
  }

  const property = await selectedPropertyFromCookie();
  let saved: Awaited<ReturnType<typeof savePageDiff>>;
  try {
    saved = await savePageDiff(page.id, upserts, deletes, property);
  } catch (err) {
    return NextResponse.json({ error: "db_error", message: (err as Error).message }, { status: 500 });
  }
  if (!saved) return NextResponse.json({ error: "no_db" }, { status: 503 });
  // Settled and gated in the recorder: a burst of saves re-reads the page once, and the Brain
  // hears about real changes at most once a minute. A page an item was just moved away from
  // ("Move to date…") is re-read too: the board never sends a delete for it there.
  recordPlanner(page.id);
  for (const from of saved.movedFrom) recordPlanner(from);
  return NextResponse.json({ ok: true, updatedAt: saved.updatedAt, ...extra });
}
