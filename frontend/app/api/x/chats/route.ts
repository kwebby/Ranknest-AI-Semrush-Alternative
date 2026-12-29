/**
 * Chat threads for one profile: history, and indexing what was said.
 *
 * Conversations are indexed into the same brain the generator retrieves from, because what a
 * user asks the agent is a real signal about what they care about — often a clearer one than
 * their published posts, since it includes the things they are still working out.
 *
 * Only the user's own turns are indexed. Feeding the assistant's replies back in would train
 * the model on its own output, which is how a voice drifts into the model's register rather
 * than the user's.
 *
 * Every save is also remembered in the profile's Brain (a `chat` node keyed by the thread id,
 * which the chat page also sends to /api/ai/chat as the conversation id, so the agent's tool
 * calls hang off the thread they were made in).
 *
 * GET    /api/x/chats?property=…        the latest ones
 * GET    /api/x/chats?property=…&id=…   one of any age ({ chat }, null when it isn't there)
 * POST   /api/x/chats            { property, id?, title?, messages[], create? | expect? }   id: a new or
 *        known uuid; `create` and `expect` as in lib/x/profiles saveChat. When one of those doesn't
 *        apply, nothing is saved: 409 "changed" with the chat as it is now, or 404 "gone".
 * PATCH  /api/x/chats            { property, id }   -> index this conversation
 * DELETE /api/x/chats?id=…
 */

import { NextResponse } from "next/server";
import { listChats, getChat, saveChat, deleteChat } from "@/lib/x/profiles";
import { failed, noDatabase, UUID_RE } from "@/lib/x/http";
import { askedIn, chatWork } from "@/lib/x/jobs/own";
import { paidJob, respond } from "@/lib/x/paid";
import { forgetXChat, recordXChat } from "@/lib/brain/x-activity";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: Request) {
  const query = new URL(req.url).searchParams;
  const property = query.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });
  const id = query.get("id");
  if (id === null) return NextResponse.json({ chats: await listChats(property) });
  // One conversation, however old. "Not there" and "can't look" must never be confused.
  try {
    const down = await noDatabase();
    if (down) return down;
    const chat = UUID_RE.test(id) ? await getChat(id) : null;
    return NextResponse.json({ chat: chat?.property === property ? chat : null });
  } catch (err) {
    return failed(err);
  }
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as Parameters<typeof saveChat>[0];
  if (!b?.property || !Array.isArray(b.messages)) {
    return NextResponse.json({ error: "property and messages required" }, { status: 400 });
  }
  // The first user line is the only title anyone recognises a thread by.
  const title =
    b.title ?? b.messages.find((m) => m.role === "user")?.content.slice(0, 70).replace(/\s+/g, " ") ?? null;
  // The id may be one the page picked before the first turn; anything but a uuid would fail the
  // column cast, so it starts a fresh thread instead.
  const id = typeof b.id === "string" && UUID_RE.test(b.id) ? b.id : null;
  // But one that says which conversation it's for never makes another instead.
  if (!id && (b.expect || b.create)) return NextResponse.json({ error: "bad id", message: "That isn't a conversation." }, { status: 400 });
  try {
    const down = await noDatabase();
    if (down) return down;
    const chat = await saveChat({ ...b, id, title });
    if (chat) {
      recordXChat(chat);
      return NextResponse.json({ chat });
    }
    const now = id ? await getChat(id) : null;
    return now && now.property === b.property
      ? NextResponse.json({ error: "changed", message: "This conversation was changed somewhere else, so this wasn't saved.", chat: now }, { status: 409 })
      : NextResponse.json({ error: "gone", message: "This conversation was deleted, so nothing was saved." }, { status: 404 });
  } catch (err) {
    return failed(err);
  }
}

export async function PATCH(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { property?: string; id?: string };
  if (!b.property || !b.id) return NextResponse.json({ error: "property and id required" }, { status: 400 });

  const { property, id } = b;
  try {
    const down = await noDatabase();
    if (down) return down;
    const asked = UUID_RE.test(id) ? await askedIn(property, id) : null;
    if (!asked) return NextResponse.json({ error: "chat not found", message: "This conversation was deleted, so nothing was indexed." }, { status: 404 });
    if (!asked.turns) return NextResponse.json({ indexed: 0, message: "Nothing asked yet." });
    const input = { id, text: asked.text, turns: asked.turns };
    return respond(await paidJob({ kind: "chat", property, input, label: `Conversation #${asked.seq}`, signal: req.signal, work: (pay) => chatWork(property, input, pay) }));
  } catch (err) {
    return failed(err);
  }
}

export async function DELETE(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    const down = await noDatabase();
    if (down) return down;
    const property = await deleteChat(id);
    if (property) forgetXChat(property, id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return failed(err);
  }
}
