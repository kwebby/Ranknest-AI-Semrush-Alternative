import { type NextRequest, NextResponse } from "next/server";
import { activeScope } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import { siteOrNone } from "@/lib/gsc/requestSite";
import { SaveRefused, SavedUnavailable, saveAgain, waitingIn, type KeptTool } from "../kept";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TOOLS: readonly KeptTool[] = ["airesponses", "promptresearch"];
const toolOf = (value: unknown): KeptTool | null => (TOOLS.includes(value as KeptTool) ? (value as KeptTool) : null);

const MESSAGE = {
  not_kept: "That result isn’t waiting to be saved any more.",
  other_property: "That result belongs to another property. Select it in the sidebar to save it.",
  unknown: "RanknestAI couldn’t check whether it’s already saved. It’s still being kept, and nothing was charged. Please try again.",
  failed: "It couldn’t be saved. It’s still being kept, and nothing was charged. Please try again.",
} as const;

/** The site's Brain: the property the page names (it has to be the account's), else the cookie's. */
async function scopeOf(property: unknown): Promise<{ scope: string; refused?: undefined } | { scope?: undefined; refused: NextResponse }> {
  if (property === undefined) return { scope: await activeScope().catch(() => "") };
  const { property: site, refused } = await siteOrNone(property);
  return refused ? { refused } : { scope: brainScopeOf(site ?? "") };
}

/**
 * GET /api/geo/ai-responses/unsaved?tool=airesponses|promptresearch&property=…
 * → { unsaved: [{ id, title, keptAt, onDisk }] }: this site's paid results that couldn't be saved yet
 * (./kept). Free, and it never lists another site's. If it can't tell, it's a 503, not an empty list.
 */
export async function GET(req: NextRequest) {
  const tool = toolOf(req.nextUrl.searchParams.get("tool"));
  if (!tool) return NextResponse.json({ error: "unknown_tool" }, { status: 400 });
  const { scope, refused } = await scopeOf(req.nextUrl.searchParams.get("property") ?? undefined);
  if (refused) return refused;
  try {
    return NextResponse.json({ unsaved: waitingIn(tool, scope) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "saved_unavailable", message: MESSAGE.unknown }, { status: 503 });
  }
}

/**
 * POST /api/geo/ai-responses/unsaved { tool, id, property } → { id } (its History id).
 * Saves a kept result again. It's free: nothing here can call DataForSEO or an AI model. Only the site
 * it was made for can save it, and it's only ever saved once.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { tool?: unknown; id?: unknown; property?: unknown } | null;
  const tool = toolOf(body?.tool);
  if (!tool || typeof body?.id !== "string") return NextResponse.json({ error: "not_kept", message: MESSAGE.not_kept }, { status: 404 });
  const { scope, refused } = await scopeOf(body.property);
  if (refused) return refused;
  try {
    return NextResponse.json({ id: await saveAgain(tool, body.id, scope) });
  } catch (err) {
    if (err instanceof SaveRefused) return NextResponse.json({ error: err.code, message: MESSAGE[err.code] }, { status: 404 });
    const unknown = err instanceof SavedUnavailable;
    return NextResponse.json({ error: unknown ? "saved_unavailable" : "save_failed", message: unknown ? MESSAGE.unknown : MESSAGE.failed }, { status: unknown ? 503 : 500 });
  }
}
