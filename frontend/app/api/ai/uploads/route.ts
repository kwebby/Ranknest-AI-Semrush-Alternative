/**
 * POST /api/ai/uploads — attach one file to an AI chat message (lib/ai/attachments).
 *   multipart/form-data: conversationId (the chat it is for — a new chat's id is minted by the
 *   composer and becomes the conversation's on its first message), file
 *   → 200 { attachment: { id, name, mime, bytes } }
 *   400 { error: "bad_conversation" | "no_file" | "bad_type" | "empty" | "mismatch" | "too_many" | "bad_form", message }
 *   413 { error: "too_large", message }
 *   403 { error: "cross_site" | "bad_host" } from another page, a rebound host, or a body that is not multipart.
 *
 * The file is kept under SEOFY_DATA_DIR/chat-uploads/<conversation>/ by its sha256 and never served
 * back; the message then names it by id, and the run reads it from that conversation's folder only.
 * Type and size are checked again here (the composer's checks are a courtesy): the extension must
 * be one chat reads and the bytes must agree with it.
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSiteUpload } from "@/lib/http/sameOrigin";
import { saveChatUpload } from "@/lib/ai/attachments/store";
import { MAX_ATTACHMENT_BYTES, formatBytes } from "@/lib/ai/attachments/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const bad = (error: string, message: string, status = 400) => NextResponse.json({ error, message }, { status, headers: NO_STORE });

export async function POST(req: NextRequest) {
  const refused = refuseCrossSiteUpload(req);
  if (refused) return refused;
  // The framing of a multipart body is a few hundred bytes; anything far past the cap is refused
  // before it is parsed.
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_ATTACHMENT_BYTES + 64 * 1024) return bad("too_large", `Files can be up to ${formatBytes(MAX_ATTACHMENT_BYTES)}.`, 413);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return bad("bad_form", "The file didn't arrive whole. Try attaching it again.");
  }
  const conversationId = form.get("conversationId");
  const file = form.get("file");
  if (typeof conversationId !== "string" || !conversationId) return bad("bad_conversation", "That conversation id isn't valid.");
  if (!(file instanceof File)) return bad("no_file", "No file was sent.");
  if (file.size > MAX_ATTACHMENT_BYTES) return bad("too_large", `${file.name || "That file"} is ${formatBytes(file.size)}. Files can be up to ${formatBytes(MAX_ATTACHMENT_BYTES)}.`, 413);

  let saved: Awaited<ReturnType<typeof saveChatUpload>>;
  try {
    saved = await saveChatUpload(conversationId, { name: file.name, type: file.type, buf: new Uint8Array(await file.arrayBuffer()) });
  } catch (err) {
    console.error("[ai/uploads] could not keep an attachment:", (err as Error).message);
    return bad("save_failed", "The file couldn't be saved on this computer. Check that the data folder has space, then try again.", 500);
  }
  if (!saved.ok) return bad(saved.code, saved.message, saved.status);
  return NextResponse.json({ attachment: saved.attachment }, { headers: NO_STORE });
}
