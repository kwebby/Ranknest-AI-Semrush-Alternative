/** GET one business with its runs (no data). PATCH { name?, keywords?, watched?, … }. DELETE removes it and everything bought for it. */
import { NextResponse } from "next/server";
import { resumeStale as resumeAi } from "@/lib/local/ai/runner";
import { localBusinessDeleted } from "@/lib/local/brain";
import { resumeGridRuns } from "@/lib/local/grid/runner";
import { bodyOf, isOwned, settleStale } from "@/lib/local/paid";
import { deleteDraftsOf } from "@/lib/local/reviews/drafts";
import { resumePulls } from "@/lib/local/reviews/runner";
import { deleteBusiness, getBusiness, listRuns, updateBusiness } from "@/lib/local/store";
import type { BusinessPatch } from "@/lib/local/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const business = await getBusiness(id);
  if (!business) return NextResponse.json({ error: "not_found" }, { status: 404 });
  // Work a restart cut off: queued work carries on collecting for free; Live work in flight is marked
  // interrupted. Each runner decides, so the Overview never shows "Running" for something nobody runs.
  await Promise.all([
    resumeGridRuns().catch(() => undefined),
    resumePulls().catch(() => undefined),
    resumeAi(getBusiness).catch(() => undefined),
    settleStale("gaps").catch(() => undefined),
    settleStale("neighbours").catch(() => undefined),
    settleStale("info").catch(() => undefined),
  ]);
  return NextResponse.json({ business, runs: await listRuns(id) });
}

const list = (v: unknown, max: number, len: number): string[] | undefined =>
  Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(Boolean).map((s) => s.slice(0, len)))].slice(0, max) : undefined;
const line = (v: unknown, len: number): string | null | undefined => (v === null ? null : typeof v === "string" ? v.trim().slice(0, len) || null : undefined);

export async function PATCH(req: Request, { params }: Ctx) {
  const { id } = await params;
  const body = await bodyOf(req);
  const patch: BusinessPatch = {};
  const name = line(body.name, 200);
  if (typeof name === "string") patch.name = name;
  const keywords = list(body.keywords, 50, 120);
  if (keywords) patch.keywords = keywords;
  const watched = list(body.watched, 50, 40);
  if (watched) patch.watched = watched;
  const prompts = list(body.prompts, 20, 300);
  if (prompts) patch.prompts = prompts;
  for (const key of ["locationName", "url", "domain", "phone", "category"] as const) {
    const value = line(body[key], 300);
    if (value !== undefined) patch[key] = value;
  }
  const business = await updateBusiness(id, patch);
  return business ? NextResponse.json({ business }) : NextResponse.json({ error: "not_found" }, { status: 404 });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const { id } = await params;
  if (!(await getBusiness(id))) return NextResponse.json({ error: "not_found" }, { status: 404 });
  // Paid work still running would go on spending and its results would be thrown away.
  const running = (await listRuns(id)).filter((r) => r.status === "running" || isOwned(r.id));
  if (running.length) {
    return NextResponse.json({ error: "running", message: `Wait for ${running.length === 1 ? "the work that's running" : `the ${running.length} things running`} to finish, then delete it.` }, { status: 409 });
  }
  const gone = await deleteBusiness(id);
  // Its reply drafts are kept in a file, not the database: they go too. So does everything the Brain kept of it.
  if (gone) await deleteDraftsOf(id).catch(() => undefined);
  if (gone) await localBusinessDeleted(id);
  return gone ? NextResponse.json({ ok: true, runs: gone.runs }) : NextResponse.json({ error: "Couldn't delete it: the database isn't ready." }, { status: 503 });
}
