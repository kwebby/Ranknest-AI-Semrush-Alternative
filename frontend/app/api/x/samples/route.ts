/**
 * Someone's own posts, pasted or read from a file in the browser (lib/x/own-posts).
 *
 * POST { property, texts?, posts? }. This is how a profile learns its voice when nothing can read its
 * account (lib/x/data-provider), and the only voice a brand-new account has. Posts without a date
 * are samples: they go into the same brain as indexed posts, under source_kind 'text' so the
 * generator can weight them differently. Dated ones are kept as posts are, so the calendar and what
 * works have them too, with only the counts the file gave.
 */

import { NextResponse } from "next/server";
import { listSamples, deleteSample } from "@/lib/x/profiles";
import { noDatabase } from "@/lib/x/http";
import { samplesWork, type SamplesInput } from "@/lib/x/jobs/own";
import { MAX_OWN_POSTS, type OwnPost } from "@/lib/x/own-posts";
import { paidJob, respond } from "@/lib/x/paid";
import { recordXSamples } from "@/lib/brain/x-activity";

export const dynamic = "force-dynamic";

const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 2_000_000_000) : null);

/** The browser read the file, so each field is checked again here. Null: not a post. */
function postFrom(v: unknown): OwnPost | null {
  const p = (v ?? {}) as Partial<OwnPost>;
  const text = typeof p.text === "string" ? p.text.trim() : "";
  if (!text) return null;
  const at = typeof p.at === "string" && Number.isFinite(new Date(p.at).getTime()) ? p.at : null;
  return {
    text, at, id: typeof p.id === "string" && /^\d{5,25}$/.test(p.id) ? p.id : null, isReply: !!p.isReply,
    mediaKind: (["image", "carousel", "video", "gif"] as const).find((k) => k === p.mediaKind) ?? "text",
    extLinks: (Array.isArray(p.extLinks) ? p.extLinks : []).filter((u): u is string => typeof u === "string" && /^https?:\/\//i.test(u)).slice(0, 20),
    likes: count(p.likes), reposts: count(p.reposts), replies: count(p.replies), quotes: count(p.quotes), views: count(p.views), bookmarks: count(p.bookmarks),
  };
}

export async function GET(req: Request) {
  const property = new URL(req.url).searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  return NextResponse.json({ samples: await listSamples(property) });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { property?: string; texts?: unknown; posts?: unknown };
  const property = body.property;
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });

  const given = (Array.isArray(body.posts) ? body.posts : []).map(postFrom).filter((p) => p !== null);
  const pasted = (Array.isArray(body.texts) ? body.texts : []).filter((t): t is string => typeof t === "string").map((t) => t.trim()).filter(Boolean);
  const texts = [...new Set([...pasted, ...given.filter((p) => !p.at).map((p) => p.text)])];
  const posts = given.filter((p) => p.at);
  const n = texts.length + posts.length;
  if (!n) return NextResponse.json({ error: "texts required", message: "There are no posts here." }, { status: 400 });
  if (n > MAX_OWN_POSTS) return NextResponse.json({ error: "too_many", message: `Add up to ${MAX_OWN_POSTS} posts at a time.` }, { status: 400 });

  const down = await noDatabase();
  if (down) return down;
  const input: SamplesInput = posts.length ? { texts, posts } : { texts };
  return respond(await paidJob({
    kind: "samples", property, input, label: posts.length ? `${n} of your posts` : `${n} sample post${n === 1 ? "" : "s"}`, signal: req.signal,
    work: (pay) => samplesWork(property, input, pay),
  }));
}

export async function DELETE(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const property = await deleteSample(id);
  if (property) recordXSamples(property);
  return NextResponse.json({ ok: true });
}
