/**
 * The ideas panel — AI suggestions the user can save, dismiss or turn into a draft.
 *
 * GET   /api/x/ideas?property=…&saved=1   list (saved first)
 * PATCH /api/x/ideas                      save / dismiss / mark used
 */

import { NextResponse } from "next/server";
import { listIdeas, setIdeaStatus } from "@/lib/x/profiles";
import { failed, noDatabase } from "@/lib/x/http";
import { recordXIdea } from "@/lib/brain/x-activity";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const property = url.searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  return NextResponse.json({
    ideas: await listIdeas(property, { savedOnly: url.searchParams.get("saved") === "1" }),
  });
}

export async function PATCH(req: Request) {
  const b = (await req.json().catch(() => ({}))) as {
    id?: string;
    saved?: boolean;
    status?: "new" | "saved" | "dismissed" | "used";
    title?: string;
    body?: string;
  };
  if (!b.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    const down = await noDatabase();
    if (down) return down;
    // The PATCH names only the idea; the updated row names its profile, and so its Brain.
    const idea = await setIdeaStatus(b.id, { saved: b.saved, status: b.status, title: b.title, body: b.body });
    if (!idea) return NextResponse.json({ error: "gone", message: "Nothing was changed, because that idea isn't there any more." }, { status: 404 });
    recordXIdea(idea);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return failed(err);
  }
}
