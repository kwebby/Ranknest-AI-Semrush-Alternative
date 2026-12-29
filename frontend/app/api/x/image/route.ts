/**
 * Generate an image for a post.
 *
 * The prompt is assembled, not typed: the profile's master image prompt (brand rules, style)
 * plus its colours plus the post's own text as the subject. That keeps brand consistency in one
 * place instead of asking the user to retype it for every post, and it is why a single click
 * can produce something on-brand.
 *
 * Aspect ratio defaults to 4:5 rather than 16:9. X does NOT crop single images — it caps the
 * rendered height at 510px and narrows the block — so 4:5 renders 408x510 against 16:9's
 * 516x290, nearly double the feed height for the same post.
 *
 * POST /api/x/image  { property, text, aspect?, quality?, model?, provider?, extra?, source? }
 */

import { NextResponse } from "next/server";
import { noDatabase } from "@/lib/x/http";
import { pictureInput, pictureWork } from "@/lib/x/jobs/picture";
import { paidJob, placeOf, respond } from "@/lib/x/paid";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown> & { property?: string };
  const { property } = body;
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  const input = pictureInput(body);
  if (!input.text) {
    return NextResponse.json({ error: "text required", message: "Write the post first — the image is generated from it." }, { status: 400 });
  }
  const down = await noDatabase();
  if (down) return down;
  return respond(await paidJob({
    kind: "picture", property, input, label: `Picture for “${input.text.slice(0, 60).replace(/\s+/g, " ")}”`,
    place: placeOf(req), signal: req.signal, work: (pay) => pictureWork(property, input, pay),
  }));
}
