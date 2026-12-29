/**
 * GET    /api/brain/node/[id] → BrainNodeDetail, or 404.
 * DELETE /api/brain/node/[id] → forget it: the node, its edges, its indexed text, and any
 *                               entity it leaves orphaned. 404 if it was not there.
 *
 * Both answer 503 when the database can't do it. The page takes a 404 to mean "already gone", and
 * must never say that about something that's still saved. Forgetting does all of it or none of it.
 *
 * Node ids carry colons and slashes ("page:https://kelmio.example/x"), so the client sends them
 * URL-encoded. Next decodes a dynamic segment once already — but page ids are themselves
 * percent-encoded URLs ("page:https://x.com/caf%C3%A9"), so blindly decoding a second time
 * would turn a valid id into one that does not exist. The id is therefore looked up exactly as
 * received first, and only when that misses and it still looks encoded is a second decode tried
 * (covers a runtime that hands the segment over raw).
 */

import { NextResponse } from "next/server";
import { getBrainNode } from "@/lib/brain/graph";
import { forgetNode } from "@/lib/brain/store";
import { settleBeforeForget } from "@/lib/brain/activity";
import { inBrainQueue } from "@/lib/brain/ingest";
import { inTransaction } from "@/lib/brain/tx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const decodedOnceMore = (id: string): string | null => {
  if (!/%[0-9a-f]{2}/i.test(id)) return null;
  try {
    const decoded = decodeURIComponent(id).trim();
    return decoded && decoded !== id ? decoded : null;
  } catch {
    return null;
  }
};

const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404 });

const failed = (what: string, err: unknown) => {
  console.error(`[brain] ${what}`, err);
  return NextResponse.json({ error: what }, { status: 503 });
};

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  const id = String(raw ?? "").trim();
  if (!id || id.length > 1000) return notFound();

  try {
    let node = id.includes(":") ? await getBrainNode(id) : null;
    if (!node) {
      const retry = decodedOnceMore(id);
      if (retry && retry.includes(":")) node = await getBrainNode(retry);
    }
    return node ? NextResponse.json(node) : notFound();
  } catch (err) {
    return failed("This memory can't be opened right now.", err);
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  const id = String(raw ?? "").trim();
  if (!id || id.length > 1000) return notFound();
  const forget = async (nodeId: string) => {
    // A held or queued write for this node would otherwise re-create it right after.
    await settleBeforeForget({ nodeId });
    // In the queue its text is saved in too, so that can't put the text back halfway through.
    return inBrainQueue(() => inTransaction(() => forgetNode(nodeId)));
  };
  try {
    let gone = id.includes(":") ? await forget(id) : false;
    if (!gone) {
      const retry = decodedOnceMore(id);
      if (retry && retry.includes(":")) gone = await forget(retry);
    }
    return gone ? NextResponse.json({ ok: true }) : notFound();
  } catch (err) {
    return failed("This memory couldn't be forgotten.", err);
  }
}
