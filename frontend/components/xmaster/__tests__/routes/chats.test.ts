// X Master's chat, on the real page, routes and database, while replies are being written: each reply,
// card, picture and error stays in its own conversation. After each thing the user does, EVERY saved
// conversation is compared with how it was before.
//
// Four rules the tests refer to by number:
//   1. One reply at a time for each profile, so two can't be paid for at once. Another conversation can be
//      read and typed in meanwhile, and sends once that reply has ended.
//   2. A conversation changed in two windows is kept as two, rather than joined. Neither loses anything.
//   3. A reply that never starts saves nothing, and its question goes back in its box.
//   4. Deleting a conversation stops its reply first, so one can't be paid for while it's being deleted.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import type { XChatMessage } from "@/lib/x/profiles";
import { answers, asked, call, db, elements, finish, group, HANDLE, held, open, PROPERTY, stored, words, type El, type Opened } from "./harness";

const { ChatPage } = await import("../../ChatPage");
const { ConfirmCard } = await import("@/components/aichat/ConfirmCard");
const { ChoiceCard } = await import("@/components/aichat/ChoiceCard");
const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const { saveChat } = await import("@/lib/x/profiles");

/* ------------------------------------------------------------------ the agent */

interface Reply {
  /** What the page sent. */
  body: { conversationId: string; messages: { role: string; content: string }[]; kbProperty: string };
  event(e: object): Promise<void>;
  say(text: string): Promise<void>;
  end(): Promise<void>;
  /** The connection breaks. */
  drop(): Promise<void>;
  /** The page stopped it. */
  stopped: boolean;
}
let replies: Reply[] = [];
const breathe = () => new Promise((resolve) => setTimeout(resolve, 8));

function scriptAgent(): void {
  replies = [];
  // The agent's stream, as /api/ai/chat sends it. Each test writes it by hand.
  answers.set("POST /api/ai/chat", (body, _url, init) => {
    const signal = init.signal!;
    if (signal.aborted) throw new DOMException("This operation was aborted", "AbortError");
    let out!: ReadableStreamDefaultController<Uint8Array>;
    let over = false;
    const reply: Reply = {
      body: body as Reply["body"],
      stopped: false,
      async event(e) {
        if (!over) out.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
        await breathe();
      },
      say: (text) => reply.event({ type: "content", delta: text }),
      async end() {
        if (!over) out.close();
        over = true;
        await breathe();
      },
      async drop() {
        if (!over) out.error(new TypeError("network error"));
        over = true;
        await breathe();
      },
    };
    signal.addEventListener("abort", () => {
      reply.stopped = true;
      if (!over) out.error(new DOMException("This operation was aborted", "AbortError"));
      over = true;
    });
    replies.push(reply);
    return new Response(new ReadableStream<Uint8Array>({ start(c) { out = c; } }));
  });
}

/**
 * The app keeps what it couldn't save, even after the page is left. A test that left a chat unsaved
 * would put it in the next test's History.
 */
async function nothingLeft(): Promise<void> {
  answers.clear();
  await finish();
  const p = await openPage();
  const left = p.find((el) => el.type === "span" && /^(?:not saved|not sent|replying|making|waiting for)/.test(words(el)));
  assert.deepEqual(left.map((el) => words(el)), [], "this test left a chat busy or unsaved");
}

const chats = (name: string, tests: () => void) => group(name, tests, { before: scriptAgent, after: nothingLeft });

/* ------------------------------------------------------------------ what's saved */

const user = (content: string): XChatMessage => ({ role: "user", content });
const agent = (content: string, tools: XChatMessage["tools"] = []): XChatMessage => ({ role: "assistant", content, tools });

async function seed(title: string, ...messages: XChatMessage[]): Promise<string> {
  const id = randomUUID();
  const list = messages.length ? messages : [user(title), agent(`Answer to ${title}`)];
  assert.ok(await saveChat({ id, property: PROPERTY, title, messages: list }));
  return id;
}

type Saved = Map<string, { property: string; title: string; messages: XChatMessage[]; indexed: boolean; updated: string }>;

/** Every saved conversation, of every profile. */
async function everyChat(): Promise<Saved> {
  const { rows } = await (await db()).query<{ id: string; property: string; title: string; messages: XChatMessage[]; indexed_at: Date | null; updated_at: Date }>(
    "SELECT id, property, title, messages, indexed_at, updated_at FROM x_chats ORDER BY seq",
  );
  return new Map(rows.map((r) => [r.id, { property: r.property, title: r.title, messages: r.messages, indexed: !!r.indexed_at, updated: r.updated_at.toISOString() }]));
}

/** Checks that nothing but these conversations has changed (messages, title, profile or times), appeared or gone. */
async function onlyChanged(before: Saved, ...ids: string[]): Promise<Saved> {
  const now = await everyChat();
  const others = (all: Saved) => [...all].filter(([id]) => !ids.includes(id));
  assert.deepEqual(others(now), others(before), "another conversation changed");
  return now;
}
const contents = (chats: Saved, id: string) => chats.get(id)?.messages.map((m) => m.content);

/* ------------------------------------------------------------------ using the page */

const openPage = (search = "") => open(ChatPage, { handle: HANDLE }, search);
const onEl = (el: El, name: string) => el.props[name] as (...args: unknown[]) => void;

async function send(p: Opened, text: string) {
  const input = () => p.find((el) => el.type === "textarea").at(-1)!;
  onEl(input(), "onChange")({ target: { value: text } });
  await p.settle();
  onEl(input(), "onKeyDown")({ key: "Enter", shiftKey: false, preventDefault() {} });
  await p.settle();
}
/** The line in History with these words. */
function line(p: Opened, title: string): El | undefined {
  return lines(p).find((row) => words(row).includes(title));
}
const lines = (p: Opened) => p.find((el) => el.type === "li" && el.props.className === "group relative");
/** The text box's words. */
const typed = (p: Opened) => String(p.find((el) => el.type === "textarea").at(-1)!.props.value);
async function pick(p: Opened, title: string) {
  const row = line(p, title);
  assert.ok(row, `"${title}" isn't in History`);
  onEl(elements(row).find((el) => el.type === "button")!, "onClick")();
  await p.settle();
}
const dialog = (p: Opened) => p.find((el) => el.type === ConfirmDialog)[0];
async function askToDelete(p: Opened, title: string) {
  const row = line(p, title);
  assert.ok(row, `"${title}" isn't in History`);
  onEl(elements(row).find((el) => el.props.title === "Delete conversation")!, "onClick")();
  await p.settle();
}
async function remove(p: Opened, title: string) {
  await askToDelete(p, title);
  onEl(dialog(p), "onConfirm")();
  await p.settle();
}
/** The conversation on screen, without History beside it. */
function onScreen(p: Opened): string {
  const chat = p.find((el) => el.props["aria-label"] === "Conversation")[0];
  return elements(chat).flatMap((el) => [el.props.text, el.props.url]).filter((v) => typeof v === "string").join("\n") + words(chat);
}

/* ------------------------------------------------------------------ switching */

chats("opening another chat while one is replying", () => {
  it("saves the reply in its own chat, and leaves every other chat as it was", async () => {
    const a = await seed("Alpha");
    const b = await seed("Beta");
    await seed("Gamma");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("The first half");
    await pick(p, "Beta");
    await replies[0].say(" and the second half");
    await replies[0].end();
    await p.settle();

    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "More about Alpha", "The first half and the second half"]);
    assert.deepEqual(contents(after, b), ["Beta", "Answer to Beta"]);
    assert.equal(replies[0].stopped, false, "switching doesn't stop the reply");
    assert.match(onScreen(p), /Answer to Beta/);
    assert.doesNotMatch(onScreen(p), /second half/);
  });

  it("shows the reply again, as far as it's got, when the first chat is opened again", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("One, ");
    await pick(p, "Beta");
    assert.doesNotMatch(onScreen(p), /One, /);
    assert.equal(p.has("Stop"), false, "Beta isn't replying, so it has nothing to stop");
    await replies[0].say("two, ");
    assert.match(words(line(p, "Alpha")), /replying/);
    await pick(p, "Alpha");
    assert.match(onScreen(p), /One, two, /);
    assert.equal(p.has("Stop"), true);
    await replies[0].say("three.");
    assert.match(onScreen(p), /One, two, three\./);
    await replies[0].end();
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.equal(contents(after, a)?.at(-1), "One, two, three.");
  });

  // ON PURPOSE (1).
  it("can be typed in while the first replies, and sends once it has ended, each with its own reply and id", async () => {
    const a = await seed("Alpha");
    const b = await seed("Beta");
    await seed("Gamma");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "For Alpha");
    await replies[0].say("A1 ");
    await pick(p, "Beta");
    await send(p, "For Beta");
    assert.deepEqual([replies.length, typed(p)], [1, "For Beta"], "it isn't sent, and it isn't lost");
    await replies[0].say("A2");
    await replies[0].end();
    await p.settle();
    await onlyChanged(before, a);
    await send(p, typed(p));
    assert.equal(replies.length, 2);
    await replies[1].say("B1 ");
    await replies[1].say("B2");
    await replies[1].end();
    await p.settle();

    const after = await onlyChanged(before, a, b);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "For Alpha", "A1 A2"]);
    assert.deepEqual(contents(after, b), ["Beta", "Answer to Beta", "For Beta", "B1 B2"]);
    assert.deepEqual(replies.map((r) => r.body.conversationId), [a, b]);
    assert.deepEqual(replies[1].body.messages.map((m) => m.content), ["Beta", "Answer to Beta", "For Beta"]);
  });

  it("indexes the chat on screen, not the one whose reply just ended", async () => {
    await seed("Alpha");
    const b = await seed("Beta");
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More");
    await pick(p, "Beta");
    await replies[0].end();
    await p.settle();
    answers.set("PATCH /api/x/chats", () => ({ indexed: 1 }));
    await p.press("Add what you asked to your brain");
    assert.deepEqual(asked.filter((x) => x.line.startsWith("PATCH")).map((x) => x.body), [{ property: PROPERTY, id: b }]);
  });

  it("keeps each tool's result with its own reply", async () => {
    const a = await seed("Alpha");
    const before = await everyChat();
    await seed("Beta", user("Beta"), agent("Beta's answer", [{ id: "t1", name: "Beta's tool", headline: "Beta's result" }]));
    const beforeBoth = await everyChat();
    assert.equal(before.size + 1, beforeBoth.size);
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More");
    await replies[0].event({ type: "tool_call_start", id: "t1", name: "x_search", label: "Search X" });
    await pick(p, "Beta");
    await replies[0].event({ type: "tool_result", id: "t1", summary: { headline: "20 posts" } });
    await replies[0].event({ type: "tool_call_start", id: "t2", name: "score", label: "Score" });
    await replies[0].end();
    await p.settle();
    const after = await onlyChanged(beforeBoth, a);
    assert.deepEqual(after.get(a)?.messages.at(-1)?.tools, [
      { id: "t1", name: "Search X", headline: "20 posts" },
      { id: "t2", name: "Score", headline: "running…" },
    ]);
  });
});

chats("New, while a chat is replying", () => {
  it("leaves that reply in its own chat, and the new chat gets its own id", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("Half");
    await p.press("Start a new conversation");
    assert.doesNotMatch(onScreen(p), /Alpha|Half/);
    // ON PURPOSE (1).
    await send(p, "Something new");
    assert.deepEqual([replies.length, typed(p)], [1, "Something new"]);
    await replies[0].say(" done");
    await replies[0].end();
    await p.settle();
    await send(p, typed(p));
    assert.equal(replies.length, 2);
    await replies[1].say("New answer");
    await replies[1].end();
    await p.settle();

    const fresh = replies[1].body.conversationId;
    assert.notEqual(fresh, a);
    const after = await onlyChanged(before, a, fresh);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "More about Alpha", "Half done"]);
    assert.deepEqual(contents(after, fresh), ["Something new", "New answer"]);
    assert.deepEqual(replies[1].body.messages.map((m) => m.content), ["Something new"]);
  });

  it("leaves nothing of that reply in the new chat, and saves it all in its own", async () => {
    const a = await seed("Alpha");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("Half");
    await p.press("Start a new conversation");
    await replies[0].say(" and half");
    await replies[0].end();
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "More about Alpha", "Half and half"]);
    assert.equal(onScreen(p).includes("half"), false);
  });

  it("can be used before a new chat's first reply ends, and that chat can be opened again", async () => {
    await seed("Alpha");
    const before = await everyChat();
    const p = await openPage();
    await send(p, "A brand new question");
    await replies[0].say("Thinking");
    await p.press("Start a new conversation");
    assert.equal(onScreen(p).includes("Thinking"), false);
    const id = replies[0].body.conversationId;
    assert.match(words(line(p, "A brand new question")), /replying/, "it isn't saved yet, but it's still in History");
    await pick(p, "A brand new question");
    assert.match(onScreen(p), /Thinking/);
    await replies[0].say(" done");
    await replies[0].end();
    await p.settle();
    const after = await onlyChanged(before, id);
    assert.deepEqual(contents(after, id), ["A brand new question", "Thinking done"]);
    assert.equal(lines(p).length, 2, "it's in History once");
  });
});

/* ------------------------------------------------------------------ deleting */

chats("deleting a chat while it's replying", () => {
  it("stops the reply, and nothing brings the chat back", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("Half");
    await remove(p, "Alpha");
    const stopped = replies[0].stopped;
    await replies[0].say(" more");
    await replies[0].end();
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.equal(after.has(a), false, "the deleted chat is back");
    assert.equal(stopped, true, "its reply carried on");
    assert.equal(line(p, "Alpha"), undefined);
    assert.equal(p.has("Stop"), false);
  });

  it("from another chat leaves that chat as it was, and nothing brings the first one back", async () => {
    const a = await seed("Alpha");
    const b = await seed("Beta");
    await seed("Gamma");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("Half");
    await pick(p, "Beta");
    await remove(p, "Alpha");
    await replies[0].end();
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.equal(after.has(a), false, "the deleted chat is back");
    assert.deepEqual(contents(after, b), ["Beta", "Answer to Beta"]);
    assert.match(onScreen(p), /Answer to Beta/);
  });

  it("wins over a reply that ends while it's being deleted", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("All of it");
    // The server deletes it at once, but its answer is slow. The reply ends in between.
    const answer = held<void>();
    answers.set("DELETE /api/x/chats", async (_body, url) => {
      const res = await call("DELETE", `${url.pathname}${url.search}`);
      await answer.wait();
      return res;
    });
    await remove(p, "Alpha");
    assert.equal((await everyChat()).has(a), false);
    await replies[0].end();
    await p.settle();
    answer.give();
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.equal(after.has(a), false, "the reply's save brought the chat back");
  });

  it("wins over a save that's already on its way", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    const saving = held<undefined>();
    answers.set("POST /api/x/chats", () => saving.wait());
    await replies[0].say("All of it");
    await replies[0].end();
    await p.settle();
    assert.equal(saving.waiting(), 1);
    await remove(p, "Alpha");
    saving.give(undefined); // the save reaches the server after the user deleted the chat
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.equal(after.has(a), false, "the late save brought the chat back");
  });

  it("works for a new chat that isn't saved yet", async () => {
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await send(p, "A brand new question");
    await replies[0].say("Thinking");
    await remove(p, "A brand new question");
    await replies[0].end();
    await p.settle();
    await onlyChanged(before);
    assert.equal(replies[0].stopped, true);
    assert.equal(line(p, "A brand new question"), undefined);
  });

  it("works for a new chat whose first save is already on its way", async () => {
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    const saving = held<undefined>();
    answers.set("POST /api/x/chats", () => saving.wait());
    await send(p, "A brand new question");
    await replies[0].say("An answer");
    await replies[0].end();
    await p.settle();
    assert.equal(saving.waiting(), 1);
    await remove(p, "A brand new question");
    saving.give(undefined); // its first save reaches the server after the user deleted it
    await p.settle();
    await onlyChanged(before);
    assert.equal(line(p, "A brand new question"), undefined);
  });

  it("that fails says so, and what the reply had written is saved", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("Half");
    answers.set("DELETE /api/x/chats", () => Response.json({ error: "failed", message: "Disk full." }, { status: 500 }));
    await remove(p, "Alpha");
    assert.match(words(dialog(p)), /Disk full\./);
    // ON PURPOSE (4). What it had written is saved.
    assert.equal(replies[0].stopped, true);
    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "More about Alpha", "Half"]);
    onEl(dialog(p), "onCancel")();
    await p.settle();
    assert.match(onScreen(p), /Half/);
  });
});

chats("a chat deleted somewhere else while it's replying", () => {
  it("isn't brought back. The page says so, and going on saves a new chat with the same messages", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("All of it");
    await call("DELETE", `/api/x/chats?id=${a}`); // another window
    await replies[0].end();
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.equal(after.has(a), false, "the late save brought the chat back");
    assert.match(p.text(), /This conversation was deleted, so nothing was saved\./);

    // It's kept as a new conversation from its own button.
    await p.press("Save it as a new conversation");
    assert.doesNotMatch(p.text(), /was deleted, so nothing was saved/);
    await send(p, "Carry on");
    const fresh = replies[1].body.conversationId;
    assert.notEqual(fresh, a);
    await replies[1].say("Carrying on");
    await replies[1].end();
    await p.settle();
    const last = await onlyChanged(before, a, fresh);
    assert.equal(last.has(a), false);
    assert.deepEqual(contents(last, fresh), ["Alpha", "Answer to Alpha", "More about Alpha", "All of it", "Carry on", "Carrying on"]);
  });
});

/* ------------------------------------------------------------------ leaving */

chats("leaving the page during a reply, and coming back", () => {
  it("stops the reply, saves what there is in its own chat, and shows it on return", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("Half an answer");
    await pick(p, "Beta");
    p.close();
    // Straight back, before the save has been answered.
    const back = await openPage();
    assert.equal(replies[0].stopped, true);
    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "More about Alpha", "Half an answer"]);
    await pick(back, "Alpha");
    assert.match(onScreen(back), /Half an answer/);

    await send(back, "Go on");
    assert.deepEqual(replies[1].body.messages.map((m) => m.content), ["Alpha", "Answer to Alpha", "More about Alpha", "Half an answer", "Go on"]);
    await replies[1].say("The rest");
    await replies[1].end();
    await back.settle();
    const last = await onlyChanged(before, a);
    assert.deepEqual(contents(last, a), ["Alpha", "Answer to Alpha", "More about Alpha", "Half an answer", "Go on", "The rest"]);
  });

  it("with a save that's slow to finish never shows or sends an older copy", async () => {
    const a = await seed("Alpha");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("Half an answer");
    const saving = held<undefined>();
    answers.set("POST /api/x/chats", () => saving.wait());
    p.close();
    const back = await openPage();
    if (line(back, "Alpha")) { // the list came before the save did
      await pick(back, "Alpha");
      await send(back, "Go on");
      assert.deepEqual(replies[1].body.messages.map((m) => m.content).slice(0, 4), ["Alpha", "Answer to Alpha", "More about Alpha", "Half an answer"]);
    }
    answers.delete("POST /api/x/chats");
    saving.give(undefined);
    await back.settle();
    await pick(back, "Alpha");
    assert.match(onScreen(back), /Half an answer/);
    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a)?.slice(0, 4), ["Alpha", "Answer to Alpha", "More about Alpha", "Half an answer"]);
  });

  it("saves a new chat's first reply too, and lists it on return", async () => {
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await send(p, "A brand new question");
    await replies[0].say("Half");
    await pick(p, "Beta");
    p.close();
    const back = await openPage();
    const id = replies[0].body.conversationId;
    const after = await onlyChanged(before, id);
    assert.deepEqual(contents(after, id), ["A brand new question", "Half"]);
    assert.ok(line(back, "A brand new question"));
  });

  it("[control] without switching saves the reply in its own chat", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More about Alpha");
    await replies[0].say("Half");
    p.close();
    await breathe();
    const back = await openPage();
    const after = await onlyChanged(before, a);
    assert.equal(contents(after, a)?.at(-1), "Half");
    back.close();
  });
});

/* ------------------------------------------------------------------ Stop and errors */

chats("Stop", () => {
  it("only stops the chat it's pressed in", async () => {
    const a = await seed("Alpha");
    const b = await seed("Beta");
    await seed("Gamma");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "For Alpha");
    await replies[0].say("A");
    await pick(p, "Beta");
    // ON PURPOSE (1). Alpha's reply ends before Beta's can start.
    await replies[0].say("A");
    await replies[0].end();
    await p.settle();
    await send(p, "For Beta");
    assert.equal(replies.length, 2);
    await replies[1].say("B");
    await p.press("Stop");
    assert.deepEqual(replies.map((r) => r.stopped), [false, true]);
    await p.settle();
    const after = await onlyChanged(before, a, b);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "For Alpha", "AA"]);
    assert.deepEqual(contents(after, b), ["Beta", "Answer to Beta", "For Beta", "B"]);
  });

  it("isn't offered in a chat that isn't replying", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "For Alpha");
    await replies[0].say("All of ");
    await pick(p, "Beta");
    if (p.has("Stop")) await p.press("Stop");
    assert.equal(replies[0].stopped, false, "Stop in Beta stopped Alpha's reply");
    await replies[0].say("it");
    await replies[0].end();
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.equal(contents(after, a)?.at(-1), "All of it");
  });

  it("[control] saves what there is", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "For Alpha");
    await replies[0].say("Half");
    await p.press("Stop");
    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "For Alpha", "Half"]);
  });

  it("pressed before the reply starts never asks the agent, and only changes its own chat", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const triage = held<object>();
    let quickCheck: AbortSignal | null | undefined;
    answers.set("POST /api/x/triage", (_body, _url, init) => {
      quickCheck = init.signal;
      return triage.wait();
    });
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "For Alpha");
    await p.press("Stop");
    const cancelled = quickCheck?.aborted;
    await pick(p, "Beta");
    triage.give({ mode: "tools" });
    await p.settle();
    assert.equal(replies.length, 0);
    const after = await onlyChanged(before, a);
    assert.equal(contents(after, a)?.[2], "For Alpha");
    assert.equal(cancelled, true, "the quick check that picks how to answer (an AI request) carried on");
  });
});

chats("a reply that fails while another chat is open", () => {
  for (const [what, fail, said] of [
    ["an error from the agent", (r: Reply) => r.event({ type: "error", message: "The model is busy." }).then(() => r.end()), "The model is busy."],
    ["a dropped connection", (r: Reply) => r.drop(), "network error"],
  ] as const) {
    it(`(${what}) shows its error, and saves what there is, only in its own chat`, async () => {
      const a = await seed("Alpha");
      await seed("Beta");
      const before = await everyChat();
      const p = await openPage();
      await pick(p, "Alpha");
      await send(p, "For Alpha");
      await replies[0].say("Half");
      await pick(p, "Beta");
      await fail(replies[0]);
      await p.settle();
      const after = await onlyChanged(before, a);
      assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "For Alpha", "Half"]);
      assert.equal(onScreen(p).includes(said), false, "Alpha's error shows in Beta");
      await pick(p, "Alpha");
      assert.ok(onScreen(p).includes(said), "Alpha's error isn't in Alpha");
    });
  }

  // ON PURPOSE (3).
  it("(refused at the start) shows its error, puts its question back in its own box, and saves nothing", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const start = held<Response>();
    answers.set("POST /api/ai/chat", () => start.wait());
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "For Alpha");
    await pick(p, "Beta");
    start.give(new Response("no", { status: 500 }));
    await p.settle();
    await onlyChanged(before);
    assert.doesNotMatch(p.text(), /The agent couldn't start/);
    assert.equal(typed(p), "");
    await pick(p, "Alpha");
    assert.match(p.text(), /The agent couldn't start\. Your message is back in the box/);
    assert.equal(typed(p), "For Alpha");
    assert.ok(a);
  });
});

chats("a chat that can't be saved", () => {
  it("says so, keeps the reply when other chats are opened, and can be saved again", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "For Alpha");
    answers.set("POST /api/x/chats", () => Response.json({ error: "failed", message: "Disk full." }, { status: 500 }));
    await replies[0].say("An answer worth keeping");
    await replies[0].end();
    await p.settle();
    await onlyChanged(before);
    await pick(p, "Beta");
    assert.doesNotMatch(p.text(), /Disk full/);
    await pick(p, "Alpha");
    assert.match(onScreen(p), /An answer worth keeping/);
    assert.match(p.text(), /This conversation isn't all saved\. Disk full\./);
    assert.match(words(line(p, "Alpha")), /not saved/);

    answers.delete("POST /api/x/chats");
    await p.press("Save it again");
    const after = await onlyChanged(before, a);
    assert.equal(contents(after, a)?.at(-1), "An answer worth keeping");
    assert.doesNotMatch(p.text(), /Disk full/);
  });

  it("keeps the reply when the page is left and opened again", async () => {
    const a = await seed("Alpha");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "For Alpha");
    answers.set("POST /api/x/chats", () => { throw new TypeError("fetch failed"); });
    await replies[0].say("An answer worth keeping");
    await replies[0].end();
    await p.settle();
    p.close();
    const back = await openPage();
    await pick(back, "Alpha");
    assert.match(onScreen(back), /An answer worth keeping/);
    answers.delete("POST /api/x/chats");
    await back.press("Save it again");
    const after = await onlyChanged(before, a);
    assert.equal(contents(after, a)?.at(-1), "An answer worth keeping");
  });

  it("keeps what isn't saved, even when its saved copy has changed somewhere else", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "For Alpha");
    answers.set("POST /api/x/chats", (body) =>
      (body as { id: string }).id === a ? Response.json({ error: "failed", message: "Disk full." }, { status: 500 }) : undefined);
    await replies[0].say("An answer worth keeping");
    await replies[0].end();
    await p.settle();
    await saveChat({ id: a, property: PROPERTY, messages: [user("Alpha"), agent("Changed somewhere else")] });
    await pick(p, "Beta");
    await send(p, "More");
    await replies[1].end();
    await p.settle(); // History is loaded again, with Alpha's newer copy
    await pick(p, "Alpha");
    assert.match(onScreen(p), /An answer worth keeping/);
    answers.delete("POST /api/x/chats");
    await p.press("Save it again");
    // ON PURPOSE (2). Neither window's messages are lost: this one's become a new conversation.
    assert.match(p.text(), /This conversation was changed somewhere else, so this wasn't saved\./);
    await p.press("Save it as a new conversation");
    const all = await everyChat();
    assert.deepEqual(contents(all, a), ["Alpha", "Changed somewhere else"]);
    const made = [...all.keys()].find((id) => contents(all, id)?.at(-1) === "An answer worth keeping")!;
    assert.deepEqual(contents(all, made), ["Alpha", "Answer to Alpha", "For Alpha", "An answer worth keeping"]);
  });

  it("is saved in order, so an older copy never lands last", async () => {
    const a = await seed("Alpha");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    const first = held<undefined>();
    let saves = 0;
    // The first save is slow to reach the server. Later ones aren't.
    answers.set("POST /api/x/chats", () => (++saves === 1 ? first.wait() : undefined));
    await send(p, "One");
    await replies[0].say("Answer one");
    await replies[0].end();
    await p.settle();
    await send(p, "Two");
    await replies[1].say("Answer two");
    await replies[1].end();
    await p.settle();
    first.give(undefined);
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "One", "Answer one", "Two", "Answer two"]);
  });

  it("is saved in order from its very first save", async () => {
    const before = await everyChat();
    const p = await openPage();
    const first = held<undefined>();
    let saves = 0;
    answers.set("POST /api/x/chats", () => (++saves === 1 ? first.wait() : undefined));
    await send(p, "One");
    await replies[0].say("Answer one");
    await replies[0].end();
    await p.settle();
    await send(p, "Two");
    await replies[1].say("Answer two");
    await replies[1].end();
    await p.settle();
    first.give(undefined);
    await p.settle();
    const id = replies[0].body.conversationId;
    assert.equal(replies[1].body.conversationId, id);
    assert.deepEqual(contents(await onlyChanged(before, id), id), ["One", "Answer one", "Two", "Answer two"]);
  });

  it("a history that can't be loaded doesn't look like an empty one", async () => {
    await seed("Alpha");
    await seed("Beta");
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "More");
    answers.set("GET /api/x/chats", () => { throw new TypeError("fetch failed"); });
    await replies[0].end();
    await p.settle();
    assert.ok(line(p, "Beta"), "History was emptied");
  });
});

/* ------------------------------------------------------------------ cards */

const ask = { id: "c_1", title: "Search X for “tents”", detail: "One search.", spend: "x", tool: "x_search" };
const approval = {
  id: "ch_1", tool: "create_carousel", title: "Approve the slides", fields: [],
  preview: { title: "Five tents", markdown: "Slide 1", href: "/ai/carousels/7" },
};
const cardsOn = (p: Opened, type: unknown) => p.find((el) => el.type === type);

chats("an approval card", () => {
  it("only shows in its own chat, is still there later, and its answer goes to its own run", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "Find tents");
    await replies[0].event({ type: "confirm", runId: "run-a", confirm: ask });
    assert.equal(cardsOn(p, ConfirmCard).length, 1);
    await pick(p, "Beta");
    assert.equal(cardsOn(p, ConfirmCard).length, 0);
    assert.match(words(line(p, "Alpha")), /waiting for your answer/);
    await p.press("Start a new conversation");
    assert.equal(cardsOn(p, ConfirmCard).length, 0);
    await pick(p, "Alpha");
    assert.equal(cardsOn(p, ConfirmCard).length, 1, "the card is gone, so it can't be answered");

    answers.set("POST /api/ai/runs/run-a/confirm", () => ({ ok: true }));
    (cardsOn(p, ConfirmCard)[0].props.onAnswer as (yes: boolean) => void)(true);
    await pick(p, "Beta");
    await replies[0].event({ type: "confirmed", runId: "run-a", confirmId: "c_1", approved: true });
    await replies[0].say("Found 20 tents");
    await replies[0].end();
    await p.settle();
    assert.deepEqual(asked.filter((x) => x.line.includes("/runs/")), [{ line: "POST /api/ai/runs/run-a/confirm", body: { confirmId: "c_1", approve: true } }]);
    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "Find tents", "Found 20 tents"]);
    await pick(p, "Alpha");
    assert.equal(cardsOn(p, ConfirmCard).length, 0);
  });

  it("that arrives while another chat is open only shows in its own", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "Find tents and make slides");
    await pick(p, "Beta");
    await replies[0].event({ type: "confirm", runId: "run-a", confirm: ask });
    await replies[0].event({ type: "choice", runId: "run-a", choice: approval });
    await p.settle();
    assert.deepEqual([cardsOn(p, ConfirmCard).length, cardsOn(p, ChoiceCard).length], [0, 0], "Alpha's cards show in Beta");
    assert.match(words(line(p, "Alpha")), /waiting for your answer/);
    await pick(p, "Alpha");
    assert.deepEqual([cardsOn(p, ConfirmCard).length, cardsOn(p, ChoiceCard).length], [1, 1]);
    await replies[0].event({ type: "confirmed", runId: "run-a", confirmId: "c_1", approved: true });
    await replies[0].event({ type: "chosen", runId: "run-a", choiceId: "ch_1", values: {} });
    await replies[0].say("Done");
    await replies[0].end();
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.equal(contents(after, a)?.at(-1), "Done");
  });

  // ON PURPOSE (1). One at a time, so the second chat's card comes after the first chat's reply.
  it("in two chats, each is answered on its own", async () => {
    const a = await seed("Alpha");
    const b = await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "Find tents");
    await replies[0].event({ type: "confirm", runId: "run-a", confirm: ask });
    await pick(p, "Beta");
    assert.deepEqual([cardsOn(p, ConfirmCard).length, cardsOn(p, ChoiceCard).length], [0, 0]);
    await send(p, "Make slides");
    assert.deepEqual([replies.length, typed(p)], [1, "Make slides"]);
    await replies[0].end();
    await p.settle();
    await send(p, typed(p));
    assert.equal(replies.length, 2);
    await replies[1].event({ type: "choice", runId: "run-b", choice: approval });
    assert.deepEqual([cardsOn(p, ConfirmCard).length, cardsOn(p, ChoiceCard).length], [0, 1]);
    answers.set("POST /api/ai/runs/run-b/choice", () => ({ ok: true }));
    (cardsOn(p, ChoiceCard)[0].props.onSubmit as (v: object) => void)({});
    await replies[1].event({ type: "chosen", runId: "run-b", choiceId: "ch_1", values: {} });
    await replies[1].say("Slides made");
    await replies[1].end();
    await p.settle();
    await pick(p, "Alpha");
    assert.deepEqual([cardsOn(p, ConfirmCard).length, cardsOn(p, ChoiceCard).length], [0, 0], "its question went with its reply");
    const after = await onlyChanged(before, a, b);
    assert.equal(contents(after, b)?.at(-1), "Slides made");
    assert.equal(contents(after, a)?.at(2), "Find tents");
  });

  it("that can't be answered says so on its own card only", async () => {
    await seed("Alpha");
    await seed("Beta");
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "Find tents");
    await replies[0].event({ type: "confirm", runId: "run-a", confirm: ask });
    const answer = held<Response>();
    answers.set("POST /api/ai/runs/run-a/confirm", () => answer.wait());
    (cardsOn(p, ConfirmCard)[0].props.onAnswer as (yes: boolean) => void)(true);
    await pick(p, "Beta");
    answer.give(Response.json({ error: "failed", message: "The run isn't answering." }, { status: 500 }));
    await p.settle();
    assert.equal(cardsOn(p, ConfirmCard).length, 0, "Alpha's card and its error show in Beta");
    await pick(p, "Alpha");
    assert.equal(cardsOn(p, ConfirmCard)[0]?.props.error, "The run isn't answering.");
  });

  it("[control] keeps its note for after a reload while another chat is open, until it's answered", async () => {
    await seed("Alpha");
    await seed("Beta");
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "Find tents");
    await replies[0].event({ type: "confirm", runId: "run-a", confirm: ask });
    await pick(p, "Beta");
    assert.match(stored.get("seofy.xmaster.interrupted") ?? "", /Search X for/);
    await replies[0].event({ type: "confirmed", runId: "run-a", confirmId: "c_1", approved: false });
    await p.settle();
    assert.equal(stored.has("seofy.xmaster.interrupted"), false);
  });

  it("waiting on a saved draft, in a chat that's then stopped, says where the draft is only there", async () => {
    await seed("Alpha");
    await seed("Beta");
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "Make slides");
    await replies[0].event({ type: "choice", runId: "run-a", choice: approval });
    await p.press("Stop");
    assert.match(p.text(), /“Five tents” is saved as a draft/);
    await pick(p, "Beta");
    assert.doesNotMatch(p.text(), /Five tents/);
  });

  it("waiting on a saved draft, in a chat that's then deleted, still says where the draft is", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await send(p, "Make slides");
    await replies[0].event({ type: "choice", runId: "run-a", choice: approval });
    await pick(p, "Beta");
    await remove(p, "Alpha");
    const after = await onlyChanged(before, a);
    assert.equal(after.has(a), false);
    assert.equal(replies[0].stopped, true, "its card waits for nobody");
    assert.match(p.text(), /“Five tents” is saved as a draft/);
  });
});

/* ------------------------------------------------------------------ pictures */

chats("Image from this", () => {
  const URL_1 = "/api/thumbs/file?name=generated%2Fone.png";
  const drawn = () => asked.filter((x) => x.line === "POST /api/x/image").map((x) => (x.body as { text: string }).text);

  it("saves the picture in the chat straight away", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    answers.set("POST /api/x/image", () => ({ url: URL_1 }));
    const p = await openPage();
    await pick(p, "Alpha");
    await p.press("Image from this");
    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", `![generated image](${URL_1})`]);
  });

  it("draws the answer again when it's pressed again, never the picture's link", async () => {
    const a = await seed("Alpha");
    answers.set("POST /api/x/image", () => ({ url: URL_1 }));
    const p = await openPage();
    await pick(p, "Alpha");
    await p.press("Image from this");
    await p.press("Image from this");
    assert.deepEqual(drawn(), ["Answer to Alpha", "Answer to Alpha"]);
    assert.equal(contents(await everyChat(), a)?.length, 4);
  });

  it("puts the picture in the chat it was made for, whatever is open by then", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const making = held<object>();
    answers.set("POST /api/x/image", () => making.wait());
    const p = await openPage();
    await pick(p, "Alpha");
    await p.press("Image from this");
    await pick(p, "Beta");
    making.give({ url: URL_1 });
    await p.settle();
    assert.equal(onScreen(p).includes(URL_1), false, "Alpha's picture is in Beta");
    const after = await onlyChanged(before, a);
    assert.equal(contents(after, a)?.at(-1), `![generated image](${URL_1})`);
  });

  it("keeps a picture that's ready after the page has been left", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const making = held<object>();
    answers.set("POST /api/x/image", () => making.wait());
    const p = await openPage();
    await pick(p, "Alpha");
    await p.press("Image from this");
    p.close();
    const back = await openPage();
    await pick(back, "Alpha");
    await send(back, "And now?");
    await replies[0].say("This");
    making.give({ url: URL_1 });
    await back.settle();
    await replies[0].say(" and that");
    await replies[0].end();
    await back.settle();
    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "And now?", "This and that", `![generated image](${URL_1})`]);
  });

  it("and a reply being written at the same time don't end up in each other", async () => {
    const a = await seed("Alpha");
    const before = await everyChat();
    const making = held<object>();
    answers.set("POST /api/x/image", () => making.wait());
    const p = await openPage();
    await pick(p, "Alpha");
    await p.press("Image from this");
    await send(p, "And now?");
    await replies[0].say("This");
    making.give({ url: URL_1 });
    await p.settle();
    await replies[0].say(" and that");
    await replies[0].end();
    await p.settle();
    const after = await onlyChanged(before, a);
    assert.deepEqual(contents(after, a), ["Alpha", "Answer to Alpha", "And now?", "This and that", `![generated image](${URL_1})`]);
  });

  it("that fails says so without adding to the chat, and its error is never drawn", async () => {
    await seed("Alpha");
    const before = await everyChat();
    answers.set("POST /api/x/image", () => Response.json({ error: "generation_failed", message: "Out of credit." }, { status: 502 }));
    const p = await openPage();
    await pick(p, "Alpha");
    await p.press("Image from this");
    assert.match(p.text(), /Could not generate an image: Out of credit\./);
    await p.press("Image from this");
    assert.deepEqual(drawn(), ["Answer to Alpha", "Answer to Alpha"]);
    await onlyChanged(before);
  });

  it("skips the pictures and failed pictures that chats already hold", async () => {
    await seed("Alpha", user("Alpha"), agent(`Use this one ![generated image](${URL_1})`), agent(`![generated image](${URL_1})`), agent("Could not generate an image: Out of credit."));
    await seed("Only a picture", user("Only a picture"), agent(`![generated image](${URL_1})`));
    answers.set("POST /api/x/image", () => ({ url: URL_1 }));
    const p = await openPage();
    await pick(p, "Alpha");
    await p.press("Image from this");
    assert.deepEqual(drawn(), ["Use this one"]);
    await pick(p, "Only a picture");
    assert.equal(p.control("Image from this").disabled, true, "there's no answer to draw");
  });
});

/* ------------------------------------------------------------------ an ordinary chat, and the route */

chats("an ordinary conversation", () => {
  it("[control] is saved under the id its first turn was sent with, and grows", async () => {
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await send(p, "First question");
    await replies[0].say("First ");
    await replies[0].say("answer");
    await replies[0].end();
    await p.settle();
    const id = replies[0].body.conversationId;
    await send(p, "Second question");
    await replies[1].say("Second answer");
    await replies[1].end();
    await p.settle();
    assert.equal(replies[1].body.conversationId, id);
    assert.equal(replies[1].body.kbProperty, PROPERTY);
    const after = await onlyChanged(before, id);
    assert.equal(after.get(id)?.title, "First question");
    assert.deepEqual(contents(after, id), ["First question", "First answer", "Second question", "Second answer"]);
  });

  it("[control] opens the chat a link names", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const p = await openPage(`chat=${a}`);
    assert.match(onScreen(p), /Answer to Alpha/);
  });
});

chats("a chat changed in another window", () => {
  it("[control] shows its newer messages when it's opened again here", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const p = await openPage();
    await pick(p, "Alpha");
    await pick(p, "Beta");
    await breathe();
    await saveChat({ id: a, property: PROPERTY, messages: [user("Alpha"), agent("Answer to Alpha"), user("From the other window")] });
    const before = await everyChat();
    await send(p, "Something in Beta");
    // Nothing is saved for a reply that never says anything (3), so this one does.
    await replies[0].say("OK");
    await replies[0].end();
    await p.settle(); // History is loaded again, with Alpha's newer copy
    await pick(p, "Alpha");
    assert.match(onScreen(p), /From the other window/);
    await send(p, "Next");
    await replies[1].say("Answer");
    await replies[1].end();
    await p.settle();
    const now = await everyChat();
    assert.deepEqual(contents(now, a), ["Alpha", "Answer to Alpha", "From the other window", "Next", "Answer"]);
    assert.equal(before.size, now.size);
  });
});

chats("the same chat in two windows", () => {
  const fromAnotherWindow = (id: string, ...added: XChatMessage[]) =>
    saveChat({ id, property: PROPERTY, messages: [user("Alpha"), agent("Answer to Alpha"), ...added] });

  // Rule 2. This window's is saved as a new conversation, when asked.
  it("keeps what each one added, on the server and on screen", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    await fromAnotherWindow(a, user("From window two"), agent("Answer two"));
    await send(p, "From window one");
    await replies[0].say("Answer one");
    await replies[0].end();
    await p.settle();
    const theirs = ["Alpha", "Answer to Alpha", "From window two", "Answer two"];
    const mine = ["Alpha", "Answer to Alpha", "From window one", "Answer one"];
    assert.deepEqual(contents(await onlyChanged(before, a), a), theirs, "the other window's is never replaced");
    assert.match(p.text(), /This conversation was changed somewhere else, so this wasn't saved\./);
    assert.match(onScreen(p), /From window one/);
    await p.press("Save it as a new conversation");
    const made = [...(await everyChat()).keys()].find((id) => !before.has(id))!;
    const both = await onlyChanged(before, a, made);
    assert.deepEqual([contents(both, a), contents(both, made)], [theirs, mine]);

    // And from here on, this window's conversation is its own.
    await saveChat({ id: a, property: PROPERTY, messages: [...(await everyChat()).get(a)!.messages, user("Window two again")] });
    await send(p, "Window one again");
    assert.equal(replies[1].body.conversationId, made);
    await replies[1].say("Answer three");
    await replies[1].end();
    await p.settle();
    const last = await onlyChanged(before, a, made);
    assert.deepEqual([contents(last, a), contents(last, made)], [[...theirs, "Window two again"], [...mine, "Window one again", "Answer three"]]);
    assert.doesNotMatch(p.text(), /changed somewhere else/);
  });

  // ON PURPOSE (2).
  it("keeps a reply in its own message when a save partway through finds the other window's", async () => {
    const a = await seed("Alpha");
    const before = await everyChat();
    const making = held<object>();
    answers.set("POST /api/x/image", () => making.wait());
    const p = await openPage();
    await pick(p, "Alpha");
    await p.press("Image from this");
    await send(p, "From window one");
    await replies[0].say("Answer ");
    await fromAnotherWindow(a, user("From window two"), agent("Answer two"));
    making.give({ url: "/api/thumbs/file?name=one.png" }); // the picture is saved while the reply is being written
    await p.settle();
    await replies[0].say("one");
    await replies[0].end();
    await p.settle();
    assert.deepEqual(contents(await onlyChanged(before, a), a), ["Alpha", "Answer to Alpha", "From window two", "Answer two"]);
    await p.press("Save it as a new conversation");
    const all = await everyChat();
    const made = [...all.keys()].find((id) => !before.has(id))!;
    assert.deepEqual(contents(all, made), [
      "Alpha", "Answer to Alpha", "From window one", "Answer one", "![generated image](/api/thumbs/file?name=one.png)",
    ]);
  });

  // ON PURPOSE (2). However often the other window saves, this one never replaces it.
  it("keeps everything when the other window saves again in between, and says so", async () => {
    const a = await seed("Alpha");
    const p = await openPage();
    await pick(p, "Alpha");
    const added: XChatMessage[] = [];
    let busyWindow = 2;
    answers.set("POST /api/x/chats", async () => {
      if (busyWindow-- > 0) {
        await breathe(); // so it isn't saved in the same millisecond
        await fromAnotherWindow(a, ...(added.push(user(`Window two, ${added.length + 1}`)) ? added : []));
      }
      return undefined;
    });
    await send(p, "From window one");
    await replies[0].say("Answer one");
    await replies[0].end();
    await p.settle();
    const theirs = contents(await everyChat(), a)!;
    assert.deepEqual([theirs.slice(0, 3), theirs.includes("From window one")], [["Alpha", "Answer to Alpha", "Window two, 1"], false]);
    assert.match(p.text(), /This conversation was changed somewhere else, so this wasn't saved\./);
    assert.match(onScreen(p), /From window one[\s\S]*Answer one|Answer one[\s\S]*From window one/);
    answers.delete("POST /api/x/chats");
    const before = await everyChat();
    await p.press("Save it as a new conversation");
    const all = await everyChat();
    const made = [...all.keys()].find((id) => !before.has(id))!;
    assert.deepEqual([contents(all, a), contents(all, made)], [theirs, ["Alpha", "Answer to Alpha", "From window one", "Answer one"]]);
  });

  it("isn't what a save of its own looks like when the answer to it is lost", async () => {
    const a = await seed("Alpha");
    const before = await everyChat();
    const making = held<object>();
    answers.set("POST /api/x/image", () => making.wait());
    const p = await openPage();
    await pick(p, "Alpha");
    await p.press("Image from this");
    await send(p, "And now?");
    await replies[0].say("Half");
    // The picture is saved partway through the reply. The server gets that save, but its answer is lost.
    answers.set("POST /api/x/chats", async (body) => {
      answers.delete("POST /api/x/chats");
      await call("POST", "/api/x/chats", body);
      throw new TypeError("fetch failed");
    });
    making.give({ url: "/api/thumbs/file?name=one.png" });
    await p.settle();
    await replies[0].say(" and half");
    await replies[0].end();
    await p.settle();
    assert.deepEqual(contents(await onlyChanged(before, a), a), [
      "Alpha", "Answer to Alpha", "And now?", "Half and half", "![generated image](/api/thumbs/file?name=one.png)",
    ]);
    assert.doesNotMatch(p.text(), /isn't all saved/);
  });

  it("[control] a chat only changed here never counts as changed somewhere else", async () => {
    const a = await seed("Alpha");
    const p = await openPage();
    await pick(p, "Alpha");
    for (let n = 1; n <= 15; n += 1) {
      await send(p, `Question ${n}`);
      await replies.at(-1)!.say(`Answer ${n}`);
      await replies.at(-1)!.end();
      await p.settle();
      assert.equal(contents(await everyChat(), a)?.length, 2 + n * 2);
    }
  });
});

chats("a profile that's deleted, then added again", () => {
  it("doesn't get back the conversations the first one couldn't save", async () => {
    const { ProfilesPage } = await import("../../ProfilesPage");
    const { saveProfile } = await import("@/lib/x/profiles");
    const p = await openPage();
    answers.set("POST /api/x/chats", () => Response.json({ error: "failed", message: "Disk full." }, { status: 500 }));
    await send(p, "From the first profile");
    await replies[0].say("An answer");
    await replies[0].end();
    await p.settle();
    assert.match(words(line(p, "From the first profile")), /not saved/);
    p.close();
    answers.delete("POST /api/x/chats");
    const profiles = await open(ProfilesPage, {});
    await profiles.press("Delete Example Outdoors");
    onEl(dialog(profiles), "onConfirm")();
    await profiles.settle();
    profiles.close();
    await saveProfile(PROPERTY, { name: "Example Outdoors", handle: HANDLE });
    const back = await openPage();
    assert.equal(line(back, "From the first profile"), undefined);
    assert.equal((await everyChat()).size, 0);
  });
});

chats("a profile deleted while a new chat's first save is on its way", () => {
  it("doesn't get that chat back when it's added again", async () => {
    const { ProfilesPage } = await import("../../ProfilesPage");
    const saving = held<undefined>();
    const p = await openPage();
    await send(p, "From the first profile");
    await replies[0].say("An answer");
    answers.set("POST /api/x/chats", () => saving.wait());
    p.close();
    const profiles = await open(ProfilesPage, {});
    assert.equal(saving.waiting(), 1);
    await profiles.press("Delete Example Outdoors");
    onEl(dialog(profiles), "onConfirm")();
    await profiles.settle();
    saving.give(undefined); // the save reaches the server after the user asked for the delete
    await profiles.settle();
    assert.equal(dialog(profiles), undefined);
    assert.equal((await everyChat()).size, 0, "the deleted profile's chat is back");
  });
});

chats("History", () => {
  it("that loads slowly can't bring back the line of a chat deleted since", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const p = await openPage();
    await pick(p, "Beta");
    await send(p, "More");
    // The list loaded after Beta's reply is read before the delete, but answers after it.
    const answer = held<void>();
    let loads = 0;
    answers.set("GET /api/x/chats", async (_body, url) => {
      if (++loads > 1) return undefined;
      const res = await call("GET", `${url.pathname}${url.search}`);
      await answer.wait();
      return res;
    });
    await replies[0].end();
    await p.settle();
    await remove(p, "Alpha");
    assert.equal(line(p, "Alpha"), undefined);
    answer.give();
    await p.settle();
    assert.equal(line(p, "Alpha"), undefined, "the deleted chat is listed again");
    assert.equal((await everyChat()).has(a), false);
  });
});

chats("the same page for another profile", () => {
  it("never adds to the first profile's chat", async () => {
    const a = await seed("Alpha");
    await seed("Beta");
    const before = await everyChat();
    const p = await openPage();
    await pick(p, "Alpha");
    const { saveProfile } = await import("@/lib/x/profiles");
    await saveProfile("x:@second_profile", { name: "Second", handle: "second_profile" });
    await p.become("second_profile");
    assert.doesNotMatch(onScreen(p), /Alpha/);
    await send(p, "For the second profile");
    await replies[0].say("Hello");
    await replies[0].end();
    await p.settle();
    const fresh = replies[0].body.conversationId;
    assert.notEqual(fresh, a);
    assert.deepEqual(replies[0].body.messages.map((m) => m.content), ["For the second profile"]);
    const after = await onlyChanged(before, fresh);
    assert.equal(after.get(fresh)?.property, "x:@second_profile");
  });
});

chats("POST /api/x/chats", () => {
  const post = (body: object) => call("POST", "/api/x/chats", { property: PROPERTY, messages: [user("Hi")], ...body });

  // `expect` is the version the update was written from.
  it("with `expect` only updates: it never creates, and never touches another profile's chat", async () => {
    const a = await seed("Alpha");
    const before = await everyChat();
    const version = before.get(a)!.updated;
    for (const body of [{ id: randomUUID(), expect: version }, { id: a, expect: version, property: "x:@someone_else" }]) {
      const res = await post(body);
      assert.equal(res.status, 404);
      assert.equal((await res.json()).error, "gone");
    }
    assert.equal((await post({ id: "not-an-id", expect: version })).status, 400);
    assert.equal((await post({ id: "not-an-id", create: true })).status, 400);
    const stale = await post({ id: a, expect: "2020-01-01T00:00:00.000Z" });
    assert.equal(stale.status, 409);
    const { error, chat } = await stale.json();
    assert.deepEqual([error, chat.id, chat.messages.length], ["changed", a, 2]);
    await onlyChanged(before);
    assert.equal((await post({ id: a, expect: version })).status, 200);
    assert.deepEqual(contents(await onlyChanged(before, a), a), ["Hi"]);
  });

  it("[control] without it still creates a new chat under the id it's given", async () => {
    const id = randomUUID();
    const before = await everyChat();
    assert.equal((await post({ id })).status, 200);
    assert.deepEqual(contents(await onlyChanged(before, id), id), ["Hi"]);
  });
});
