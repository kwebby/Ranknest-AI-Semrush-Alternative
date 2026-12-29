// X Master's conversations never mix. Whatever is opened, started, deleted or left during a reply, its words
// go only to the conversation that asked, and only that one is saved, under its own id. Each test compares
// every saved conversation before and after. Replies, saves and pictures end when the test says, not before.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { after, down, elements, gate, HANDLE, lost, open, profileOf, PROPERTY, refused, reload, restore, savedChats, words, type Answers, type Asked, type Opened, type Storage } from "./harness";

const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const { Markdown } = await import("@/components/ui/Markdown");
const { ChoiceCard } = await import("@/components/aichat/ChoiceCard");
const { ConfirmCard } = await import("@/components/aichat/ConfirmCard");
const { ChatPage } = await import("../ChatPage");
const { pictureWords, replyingIn, threads } = await import("../chatThreads");
const { PostPicture } = await import("../pictures");
const { ProfilesPage } = await import("../ProfilesPage");

afterEach(restore);

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER = "x:@example_other";
const PIC = (name: string) => `/api/thumbs/file?name=${name}.png`;
const user = (content: string) => ({ role: "user", content });
const agent = (content: string) => ({ role: "assistant", content });
const row = (id: string, seq: number, name: string, over: object = {}) => ({
  id, seq, property: PROPERTY, title: `Chat ${name}`, messages: [user(`Ask ${name}`), agent(`Answer ${name}`)], indexedAt: null, updatedAt: "2026-11-30T10:00:00.000Z", createdAt: "2026-11-30T10:00:00.000Z", ...over,
});

/** The agent. Each reply says what the test tells it to, and really stops when it's stopped. */
function agents() {
  const replies: { body: { conversationId: string; kbProperty: string; systemPrompt: string; messages: { role: string; content: string }[] }; signal?: AbortSignal; event(e: object): void; say(words: string): void; end(): void; fail(why: string): void }[] = [];
  const answer: Answers[string] = (_, body, signal) => {
    let out!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
    const quietly = (run: () => void) => {
      try {
        run();
      } catch {
        /* it was stopped */
      }
    };
    signal?.addEventListener("abort", () => quietly(() => out.error(new DOMException("Stopped", "AbortError"))));
    const event = (e: object) => quietly(() => out.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)));
    replies.push({ body: body as never, signal, event, say: (delta) => event({ type: "content", delta }), end: () => quietly(() => out.close()), fail: (why) => quietly(() => out.error(new Error(why))) });
    return new Response(stream);
  };
  return { replies, answer };
}

/** A browser on X Master's chat, with two saved conversations. */
function setup(rows: object[] = [row(A, 1, "A"), row(B, 2, "B")]) {
  const server = savedChats(...rows);
  const ai = agents();
  const storage: Storage = new Map();
  const answers: Answers = { ...server.answers, "POST /api/ai/chat": ai.answer, "POST /api/x/triage": () => ({ mode: "tools" }) };
  return { server, ai, storage, answers, chat: (handle = HANDLE, more: Answers = {}) => open(ChatPage, { handle }, { answers: { ...answers, ...more }, storage }) };
}

const box = (p: Opened) => elements(p.result()).find((el) => el.type === "textarea")!.props as unknown as { value: string; onChange(e: object): void };
const say = async (p: Opened, text: string) => {
  box(p).onChange({ target: { value: text } });
  await p.settle();
  await p.press("Send");
};
/** What the conversation on screen says: its questions, replies and pictures. */
const screen = (p: Opened): string[] =>
  elements(p.result()).flatMap((el) =>
    el.type === Markdown ? [String(el.props!.text)] : el.type === PostPicture ? [String(el.props!.url)] : el.type === "p" && /rounded-\[18px_18px/.test(String(el.props?.className)) ? [words(el)] : [],
  );
const text = (p: Opened) => elements(p.result()).flatMap((el) => Object.values(el.props ?? {}).filter((v): v is string => typeof v === "string")).join(" | ") + words(p.result());
/** Every saved conversation: its profile, and who said what. */
const saved = (server: { all(): Record<string, { property: string; messages: { role: string; content: string }[] }> }) =>
  Object.fromEntries(Object.entries(server.all()).map(([id, c]) => [id, { property: c.property, said: c.messages.map((m) => `${m.role}: ${m.content}`) }]));
const said = (...words: string[]) => words.map((w, i) => `${i % 2 ? "assistant" : "user"}: ${w}`);
const changes = (p: Opened) => p.asked.filter((a) => /^(POST|DELETE) \/api\/x\/chats/.test(a.line));
const idsSaved = (asked: Asked[]) => [...new Set(asked.filter((a) => a.line === "POST /api/x/chats").map((a) => (a.body as { id: string }).id))];
const ask = (p: Opened) => p.child(ConfirmDialog) as unknown as { detail: string; busy: boolean; children: unknown; onConfirm(): void; onCancel(): void };
const cards = (p: Opened) => elements(p.result()).filter((el) => el.type === ConfirmCard || el.type === ChoiceCard);
const paid = (p: Opened, what: RegExp) => p.asked.filter((a) => what.test(a.line));
const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("a reply, when something else is opened before it ends,", () => {
  for (const when of ["before its first word", "half-way through"] as const) {
    it(`goes to its own conversation, and never to a saved one opened ${when}`, async () => {
      const { server, ai, chat } = setup();
      const before = saved(server);
      const p = await chat();
      await p.press(/^#1 Chat A/);
      await say(p, "More A");
      if (when === "half-way through") {
        ai.replies[0].say("Reply ");
        await p.settle();
        assert.deepEqual(screen(p), ["Ask A", "Answer A", "More A", "Reply "]);
      }
      await p.press(/^#2 Chat B/);
      assert.deepEqual(screen(p), ["Ask B", "Answer B"]);
      ai.replies[0].say(when === "half-way through" ? "for A" : "Reply for A");
      ai.replies[0].event({ type: "tool_call_start", id: "t", name: "x_search", label: "X search" });
      await p.settle();
      assert.deepEqual(screen(p), ["Ask B", "Answer B"], "none of it appears in B");
      ai.replies[0].end();
      await p.settle();
      assert.deepEqual(screen(p), ["Ask B", "Answer B"]);
      assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: said("Ask A", "Answer A", "More A", "Reply for A") }, [B]: before[B] });
      assert.deepEqual([idsSaved(p.asked), changes(p).length], [[A], 1], "only A was saved, once");
      await p.press(/^#1 Chat A/);
      assert.deepEqual(screen(p), ["Ask A", "Answer A", "More A", "Reply for A"]);
      p.close();
    });
  }

  it("goes to its own new conversation, and never to the next new one", async () => {
    const { server, ai, chat } = setup();
    const before = saved(server);
    const p = await chat();
    await say(p, "First");
    const first = ai.replies[0].body.conversationId;
    ai.replies[0].say("Half ");
    await p.settle();
    await p.press("Start a new conversation");
    assert.deepEqual(screen(p), []);
    ai.replies[0].say("and half");
    await p.settle();
    assert.deepEqual(screen(p), []);
    // It can be found again before it's ever been saved.
    await p.press(/^Firstreplying/);
    assert.deepEqual(screen(p), ["First", "Half and half"]);
    await p.press("Start a new conversation");
    ai.replies[0].end();
    await p.settle();
    await say(p, "Second");
    const second = ai.replies[1].body.conversationId;
    ai.replies[1].say("Other reply");
    ai.replies[1].end();
    await p.settle();
    assert.notEqual(first, second);
    assert.deepEqual(ai.replies[1].body.messages, [user("Second")], "the agent isn't sent the other conversation either");
    assert.deepEqual(saved(server), { ...before, [first]: { property: PROPERTY, said: said("First", "Half and half") }, [second]: { property: PROPERTY, said: said("Second", "Other reply") } });
    p.close();
  });
});

describe("two replies", () => {
  it("can't run at once: the second isn't sent, its words stay, and each goes to its own", async () => {
    const { server, ai, chat } = setup();
    const p = await chat();
    await p.press(/^#1 Chat A/);
    await say(p, "More A");
    await p.press(/^#2 Chat B/);
    assert.match(text(p), /The agent is replying in/);
    box(p).onChange({ target: { value: "More B" } });
    await p.settle();
    assert.equal(p.control("Send").disabled, true);
    assert.equal(p.has("Stop"), false, "Stop is only where the reply is");
    // Enter doesn't send it either.
    (box(p) as unknown as { onKeyDown(e: object): void }).onKeyDown({ key: "Enter", shiftKey: false, preventDefault() {} });
    await p.settle();
    assert.deepEqual([ai.replies.length, box(p).value, screen(p)], [1, "More B", ["Ask B", "Answer B"]]);
    ai.replies[0].say("Reply A");
    ai.replies[0].end();
    await p.settle();
    await p.press("Send");
    // Anything late from the first has nowhere to go.
    ai.replies[0].say("LATE");
    ai.replies[1].say("Reply B");
    ai.replies[1].end();
    await p.settle();
    assert.deepEqual(saved(server), {
      [A]: { property: PROPERTY, said: said("Ask A", "Answer A", "More A", "Reply A") },
      [B]: { property: PROPERTY, said: said("Ask B", "Answer B", "More B", "Reply B") },
    });
    p.close();
  });

  it("aren't started by two quick presses", async () => {
    const { ai, chat } = setup();
    const p = await chat();
    box(p).onChange({ target: { value: "Once" } });
    await p.settle();
    const press = p.control("Send").onClick as () => void;
    press();
    press();
    await p.settle();
    assert.deepEqual([ai.replies.length, paid(p, /triage/).length, screen(p)], [1, 1, ["Once"]]);
    p.close();
  });
});

describe("deleting a conversation that's being replied to", () => {
  it("stops the reply, and nothing that comes later can bring it back", async () => {
    const { server, ai, chat } = setup();
    const before = saved(server);
    const p = await chat();
    await p.press(/^#1 Chat A/);
    await say(p, "More A");
    ai.replies[0].say("Half");
    await p.settle();
    await p.press("Delete conversation #1");
    assert.match(ask(p).detail, /The reply being written is stopped/);
    ask(p).onConfirm();
    await p.settle();
    assert.equal(ai.replies[0].signal?.aborted, true);
    ai.replies[0].say("LATE");
    ai.replies[0].end();
    await pause();
    await p.settle();
    assert.deepEqual(saved(server), { [B]: before[B] });
    assert.deepEqual(changes(p).map((a) => a.line), [`DELETE /api/x/chats?id=${A}`], "it was never saved again");
    assert.deepEqual([screen(p), p.has(/Chat A/), replyingIn(PROPERTY)], [[], false, null]);
    p.close();
  });

  it("waits for a save that's on its way, so that can't bring it back either", async () => {
    const { server, ai, chat } = setup();
    const before = saved(server);
    const wait = gate();
    const p = await chat();
    await say(p, "New one");
    const id = ai.replies[0].body.conversationId;
    server.saves.push(after(wait));
    ai.replies[0].say("Reply");
    ai.replies[0].end();
    await p.settle();
    await p.press("Delete conversation New one");
    ask(p).onConfirm();
    await p.settle();
    assert.deepEqual([changes(p).map((a) => a.line), ask(p).busy], [["POST /api/x/chats"], true], "it isn't deleted until that save has ended");
    wait.open();
    await p.settle();
    assert.deepEqual(changes(p).map((a) => a.line), ["POST /api/x/chats", `DELETE /api/x/chats?id=${id}`]);
    assert.deepEqual(saved(server), before);
    p.close();
  });

  it("that can't be deleted keeps it, with its reply so far, and says why", async () => {
    for (const how of [refused("The disk is full."), down]) {
      const { server, ai, chat } = setup();
      const before = saved(server);
      server.deletes.push(how);
      const p = await chat();
      await p.press(/^#1 Chat A/);
      await say(p, "More A");
      ai.replies[0].say("Half");
      await p.settle();
      await p.press("Delete conversation #1");
      ask(p).onConfirm();
      await p.settle();
      assert.match(JSON.stringify(ask(p).children), how === down ? /didn't answer/ : /The disk is full/);
      assert.equal(ask(p).busy, false);
      assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: said("Ask A", "Answer A", "More A", "Half") }, [B]: before[B] });
      ask(p).onCancel();
      await p.settle();
      assert.deepEqual([p.has(/^#1 Chat A/), screen(p)], [true, ["Ask A", "Answer A", "More A", "Half"]]);
      p.close();
      restore();
    }
  });

  it("leaves the one on screen alone when another is deleted", async () => {
    const { server, ai, chat } = setup();
    const p = await chat();
    await p.press(/^#1 Chat A/);
    await say(p, "More A");
    await p.press("Delete conversation #2");
    assert.doesNotMatch(ask(p).detail, /stopped/);
    ask(p).onConfirm();
    await p.settle();
    assert.equal(ai.replies[0].signal?.aborted, false);
    ai.replies[0].say("Reply A");
    ai.replies[0].end();
    await p.settle();
    assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: said("Ask A", "Answer A", "More A", "Reply A") } });
    assert.deepEqual(screen(p), ["Ask A", "Answer A", "More A", "Reply A"]);
    p.close();
  });
});

describe("changing profile during a reply", () => {
  it("stops it, saves it under its own profile, and shows nothing of it in the other", async () => {
    const { server, ai, chat } = setup([row(A, 1, "A"), row(B, 2, "B", { property: OTHER })]);
    const before = saved(server);
    const context = { "GET /api/x/agent-context": (u: URL) => ({ systemPrompt: `You help ${u.searchParams.get("property")}`, stats: { indexedPosts: 1, chunks: 1, drafts: 0, upcoming: 0, population: "sub25k" }, promptIdeas: [] }) };
    const p = await chat(HANDLE, context);
    await p.press(/^#1 Chat A/);
    await say(p, "More A");
    ai.replies[0].say("Half");
    await p.settle();
    p.rerender({ handle: "example_other" });
    await p.settle();
    assert.equal(ai.replies[0].signal?.aborted, true);
    ai.replies[0].say("LATE");
    await pause();
    await p.settle();
    assert.deepEqual([screen(p), p.has(/Chat A/), p.has(/Chat B/)], [[], false, true]);
    assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: said("Ask A", "Answer A", "More A", "Half") }, [B]: before[B] });
    await say(p, "Hi from the other");
    const { conversationId, kbProperty, systemPrompt, messages } = ai.replies[1].body;
    assert.deepEqual([kbProperty, systemPrompt, messages], [OTHER, `You help ${OTHER}`, [user("Hi from the other")]]);
    ai.replies[1].say("Hello");
    ai.replies[1].end();
    await p.settle();
    assert.deepEqual(saved(server)[conversationId], { property: OTHER, said: said("Hi from the other", "Hello") });
    p.close();
  });

  it("ignores slow answers for the last one: its list, and what the agent is told", async () => {
    const { answers, storage } = setup([row(A, 1, "A"), row(B, 2, "B", { property: OTHER })]);
    const wait = gate();
    const slow = (path: string, reply: (u: URL) => unknown): Answers => ({ [path]: async (u) => (u.searchParams.get("property") === PROPERTY && (await wait.promise), reply(u)) });
    const p = await open(ChatPage, { handle: HANDLE }, {
      storage,
      answers: {
        ...answers, ...slow("GET /api/x/chats", (u) => answers["GET /api/x/chats"](u, null)),
        ...slow("GET /api/x/agent-context", (u) => ({ systemPrompt: `You help ${u.searchParams.get("property")}`, stats: { indexedPosts: 1, chunks: 1, drafts: 0, upcoming: 0, population: "sub25k" }, promptIdeas: [`Idea for ${u.searchParams.get("property")}`] })),
      },
    });
    p.rerender({ handle: "example_other" });
    await p.settle();
    wait.open();
    await p.settle();
    assert.deepEqual([p.has(/Chat A/), p.has(/Chat B/), p.has(`Idea for ${OTHER}`), p.has(`Idea for ${PROPERTY}`)], [false, true, true, false]);
    p.close();
  });

  it("deleting a profile stops its reply and waits for its saves, so neither outlives it", async () => {
    for (const refuse of [false, true]) {
      const { server, ai, storage, answers, chat } = setup();
      const before = saved(server);
      const wait = gate();
      const p = await chat();
      await say(p, "New one");
      const id = ai.replies[0].body.conversationId;
      ai.replies[0].say("Reply");
      await p.settle();
      server.saves.push(after(wait));
      p.close();
      const page = await open(ProfilesPage as (x: object) => unknown, {}, {
        storage,
        answers: {
          ...answers,
          "GET /api/x/profiles": () => ({ profiles: [profileOf(HANDLE)] }),
          "DELETE /api/x/profiles": () => {
            if (refuse) return Response.json({ error: "failed", message: "No." }, { status: 500 });
            server.rows.clear();
            return { ok: true };
          },
        },
      });
      await page.press(`Delete Name of ${HANDLE}`);
      ask(page).onConfirm();
      await page.settle();
      assert.equal(page.asked.filter((a) => a.line.startsWith("DELETE")).length, 0, "not until the save has ended");
      wait.open();
      await page.settle();
      await pause();
      assert.equal(page.asked.filter((a) => a.line.startsWith("DELETE")).length, 1);
      assert.deepEqual(saved(server), refuse ? { ...before, [id]: { property: PROPERTY, said: said("New one", "Reply") } } : {});
      assert.equal(threads.all().length > 0, refuse);
      page.close();
      restore();
    }
  });
});

describe("leaving during a reply", () => {
  it("stops it and saves what it had, even if the page comes back first", async () => {
    const { server, ai, chat } = setup();
    const before = saved(server);
    const wait = gate();
    server.saves.push(after(wait));
    const p = await chat();
    await p.press(/^#1 Chat A/);
    await say(p, "More A");
    ai.replies[0].say("Half");
    await p.settle();
    p.close();
    assert.equal(ai.replies[0].signal?.aborted, true);
    const back = await chat();
    // The list is still the old one, but A is here in full.
    await back.press(/^#1 Chat A/);
    assert.deepEqual(screen(back), ["Ask A", "Answer A", "More A", "Half"]);
    await say(back, "Again");
    assert.deepEqual(ai.replies[1].body.messages.map((m) => m.content), ["Ask A", "Answer A", "More A", "Half", "Again"]);
    wait.open();
    await back.settle();
    ai.replies[0].say("LATE");
    ai.replies[1].say("Sure");
    ai.replies[1].end();
    await back.settle();
    assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: said("Ask A", "Answer A", "More A", "Half", "Again", "Sure") }, [B]: before[B] });
    back.close();
  });

  it("by a reload keeps it for the next visit, which saves it under its own id", async () => {
    for (const kind of ["a saved conversation", "a new one"]) {
      const { server, ai, storage, chat } = setup();
      const before = saved(server);
      const p = await chat();
      if (kind === "a saved conversation") await p.press(/^#1 Chat A/);
      await say(p, "More");
      const id = ai.replies[0].body.conversationId;
      ai.replies[0].say("Half");
      await p.settle();
      p.fire("pagehide");
      // The reload: everything in memory is gone, and so is the old page, with nothing more sent.
      const copy = new Map(storage);
      reload();
      p.close();
      await pause();
      assert.deepEqual(saved(server), before);
      storage.clear();
      for (const [k, v] of copy) storage.set(k, v);

      const back = await chat();
      const want = { ...before, [id]: { property: PROPERTY, said: kind === "a new one" ? said("More", "Half") : said("Ask A", "Answer A", "More", "Half") } };
      assert.deepEqual(saved(server), want, kind);
      assert.equal([...storage.keys()].filter((k) => k.startsWith("seofy.xmaster.chat.")).length, 0, "once it's saved, no copy is left");
      await back.press(kind === "a new one" ? /More/ : /^#1 Chat A/);
      assert.equal(screen(back).at(-1), "Half");
      back.close();
      restore();
    }
  });

  it("by a reload never brings back one deleted since, and keeps both if it was changed since", async () => {
    for (const since of ["deleted", "changed"] as const) {
      const { server, storage, chat } = setup();
      storage.set(`seofy.xmaster.chat.${A}`, JSON.stringify({ id: A, property: PROPERTY, messages: [user("Ask A"), agent("Answer A"), user("Mine")], savedAt: "2026-11-30T10:00:00.000Z" }));
      storage.set("seofy.xmaster.chat.bad", "{oops");
      storage.set("seofy.xmaster.chat.other", JSON.stringify({ id: "other", property: OTHER, messages: [user("Not yours")], savedAt: null }));
      if (since === "deleted") server.rows.delete(A);
      else server.change(A, { messages: [user("Ask A"), agent("Answer A"), user("Theirs")] });
      const before = saved(server);
      const p = await chat();
      const { [A]: a, [B]: b, ...more } = saved(server);
      assert.deepEqual([a, b], [before[A], before[B]], since);
      assert.deepEqual(Object.values(more), since === "deleted" ? [] : [{ property: PROPERTY, said: said("Ask A", "Answer A", "Mine") }]);
      assert.deepEqual([...storage.keys()].sort(), ["seofy.xmaster.chat.bad", "seofy.xmaster.chat.other"]);
      p.close();
      restore();
    }
  });
});

describe("a reply that doesn't finish", () => {
  it("by Stop keeps and saves what it had, only in its own conversation", async () => {
    const { server, ai, chat } = setup();
    const before = saved(server);
    const p = await chat();
    await p.press(/^#1 Chat A/);
    await say(p, "More A");
    ai.replies[0].say("Half");
    await p.settle();
    await p.press("Stop");
    ai.replies[0].say("LATE");
    await p.settle();
    assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: said("Ask A", "Answer A", "More A", "Half") }, [B]: before[B] });
    assert.deepEqual([screen(p).at(-1), p.has("Stop"), changes(p).length], ["Half", false, 1]);
    p.close();
  });

  it("stopped before the agent is asked never asks it", async () => {
    const { server, ai, chat } = setup();
    const before = saved(server);
    const p = await chat(HANDLE, { "POST /api/x/triage": () => new Promise(() => undefined) });
    await say(p, "Never mind");
    await p.press("Stop");
    await p.settle();
    assert.deepEqual([ai.replies.length, paid(p, /ai\/chat/).length], [0, 0]);
    assert.deepEqual(Object.values(saved(server)).map((c) => c.said), [before[A].said, before[B].said, said("Never mind")], "the question is kept, with no empty reply");
    p.close();
  });

  it("because of an error keeps the question and what it had, and shows the error only there", async () => {
    for (const [what, go, kept, shows] of [
      ["cut off", (r: ReturnType<typeof agents>["replies"][0]) => (r.say("Half"), r.fail("The connection was lost")), ["More A", "Half"], /The connection was lost/],
      ["its own error", (r: ReturnType<typeof agents>["replies"][0]) => (r.say("Half"), r.event({ type: "error", message: "Your plan is at its limit" }), r.end()), ["More A", "Half"], /Your plan is at its limit/],
    ] as const) {
      const { server, ai, chat } = setup();
      const before = saved(server);
      const p = await chat();
      await p.press(/^#1 Chat A/);
      await say(p, "More A");
      await p.press(/^#2 Chat B/);
      go(ai.replies[0]);
      await p.settle();
      assert.doesNotMatch(text(p), shows, `${what}: not in B`);
      assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: said("Ask A", "Answer A", ...kept) }, [B]: before[B] }, what);
      await p.press(/^#1 Chat A/);
      assert.match(text(p), shows, what);
      p.close();
      restore();
    }
  });
});

describe("a reply that can't start", () => {
  const json = (body: unknown, status: number) => () => Response.json(body, { status });
  const stream = (...events: unknown[]) => () => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  const GENERAL = /^The agent couldn't start\./;
  const STARTS: [how: string, answer: () => unknown, says: RegExp][] = [
    ["400, with a message", json({ error: "bad", message: "That message is too long." }, 400), /^That message is too long\./],
    ["404, with a message", json({ error: "unknown_site", message: "This profile isn't set up any more." }, 404), /^This profile isn't set up any more\./],
    ["503, with a message", json({ error: "busy", message: "RanknestAI is updating. Try again in a minute." }, 503), /^RanknestAI is updating\./],
    ["400, with only a code", json({ error: "invalid_json" }, 400), GENERAL],
    ["a message that isn't words", json({ message: { a: 1 } }, 500), GENERAL],
    ["502, that isn't JSON", () => new Response("<html>Bad gateway</html>", { status: 502 }), GENERAL],
    ["200, that isn't a reply", () => new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } }), GENERAL],
    ["200, with an error in JSON", json({ error: "no", message: "Choose a model first." }, 200), /^Choose a model first\./],
    ["no answer", () => { throw new TypeError("Failed to fetch"); }, /^RanknestAI didn't answer\./],
    ["only an error event, as the app sends when a run can't start", stream({ type: "error", message: "Your plan is at its limit." }), /^Your plan is at its limit\./],
    ["an end with nothing in it", stream(), GENERAL],
    ["damaged events", () => new Response("data: {oops\n\ndata: [DONE]\n\n"), GENERAL],
    ["cut off before its first word", () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError("network error")) })), GENERAL],
  ];
  const copies = (storage: Storage) => [...storage.keys()].filter((k) => k.startsWith("seofy.xmaster.chat."));
  const errors = (p: Opened) => elements(p.result()).filter((el) => el.props?.tone === "bad" && typeof el.props.children === "string").map((el) => String(el.props!.children));
  /** Nothing is left over: no reply, "Working…", Stop, card or saved copy. */
  const clean = (p: Opened, storage: Storage, why: string) => {
    assert.deepEqual([elements(p.result()).filter((el) => el.type === "article" && el.props?.["aria-label"] === "The agent's reply" && !words(el).trim() && !elements(el).some((x) => x.type === Markdown || x.type === PostPicture)).length, /Working…/.test(text(p)), p.has("Stop"), replyingIn(PROPERTY), cards(p).length], [0, false, false, null, 0], why);
    assert.deepEqual([copies(storage), changes(p).filter((c) => c.line.startsWith("POST"))], [[], []], `${why}: nothing is saved`);
  };

  for (const kind of ["a saved conversation", "a new one"] as const) {
    it(`keeps the words in ${kind}, says why, saves nothing, and can be sent again`, async () => {
      for (const [how, answer, says] of STARTS) {
        const { server, ai, storage, chat } = setup();
        const before = saved(server);
        let broken = true;
        const p = await chat(HANDLE, { "POST /api/ai/chat": (u, b, s) => (broken ? answer() : ai.answer(u, b, s)) });
        if (kind === "a saved conversation") await p.press(/^#1 Chat A/);
        const had = screen(p);
        await say(p, "Line one\n\nLine two");
        assert.equal(box(p).value, "Line one\n\nLine two", how);
        assert.equal(errors(p).length, 1, how);
        assert.match(errors(p)[0], says, how);
        assert.deepEqual([screen(p), saved(server)], [had, before], how);
        clean(p, storage, how);
        assert.equal(p.has(/^Delete conversation Line/), false, `${how}: no empty conversation is listed`);

        broken = false;
        await p.press("Send");
        assert.deepEqual(errors(p), [], `${how}: the old error goes`);
        assert.deepEqual([box(p).value, ai.replies[0].body.messages.at(-1)], ["", user("Line one\n\nLine two")], `${how}: sent without typing it again`);
        ai.replies[0].say("Now it works");
        ai.replies[0].end();
        await p.settle();
        const id = ai.replies[0].body.conversationId;
        const start = kind === "a new one" ? [] : ["Ask A", "Answer A"];
        assert.deepEqual(saved(server), { ...before, [id]: { property: PROPERTY, said: said(...start, "Line one\n\nLine two", "Now it works") } }, how);
        p.close();
        restore();
      }
    });

    it(`keeps the words and the error in ${kind}, if another is opened first`, async () => {
      for (const [how, answer, says] of STARTS) {
        for (const other of [/^#2 Chat B/, "Start a new conversation"] as const) {
          const { server, storage, chat } = setup();
          const before = saved(server);
          const wait = gate();
          const p = await chat(HANDLE, { "POST /api/ai/chat": async () => (await wait.promise, answer()) });
          if (kind === "a saved conversation") await p.press(/^#1 Chat A/);
          await say(p, "Words for the first");
          await p.press(other);
          box(p).onChange({ target: { value: "Words for the second" } });
          await p.settle();
          const second = screen(p);
          wait.open();
          await p.settle();
          assert.deepEqual([box(p).value, errors(p), screen(p)], ["Words for the second", [], second], `${how}: the one on screen isn't changed`);
          assert.deepEqual(saved(server), before, how);
          clean(p, storage, how);

          await p.press(kind === "a saved conversation" ? /^#1 Chat A/ : /^Words for the first/);
          assert.equal(box(p).value, "Words for the first", how);
          assert.match(errors(p).join(), says, how);
          assert.deepEqual(screen(p), kind === "a saved conversation" ? ["Ask A", "Answer A"] : [], how);
          p.close();
          restore();
        }
      }
    });
  }

  it("keeps what was typed while it was starting as well", async () => {
    const { storage, chat } = setup();
    const wait = gate();
    const p = await chat(HANDLE, { "POST /api/ai/chat": async () => (await wait.promise, Response.json({ message: "No." }, { status: 503 })) });
    await p.press(/^#1 Chat A/);
    await say(p, "Sent");
    box(p).onChange({ target: { value: "Typed since" } });
    await p.settle();
    wait.open();
    await p.settle();
    assert.equal(box(p).value, "Sent\n\nTyped since");
    clean(p, storage, "both are kept");
    p.close();
  });

  it("keeps them if the page is left and opened again, and never in another profile", async () => {
    const { server, chat } = setup();
    const before = saved(server);
    const refuse: Answers = { "POST /api/ai/chat": () => Response.json({ message: "No." }, { status: 503 }) };
    const p = await chat(HANDLE, refuse);
    await say(p, "My long question");
    p.close();
    const other = await chat("example_other", refuse);
    assert.deepEqual([box(other).value, other.has(/My long question/)], ["", false]);
    other.close();
    const back = await chat(HANDLE, refuse);
    await back.press(/^My long question/);
    assert.deepEqual([box(back).value, saved(server)], ["My long question", before]);
    back.close();
  });

  it("with a picture on its way: that's saved, without the message that wasn't sent", async () => {
    const { server, chat } = setup();
    const before = saved(server);
    const [image, start] = [gate(), gate()];
    const p = await chat(HANDLE, {
      "POST /api/x/image": async () => (await image.promise, { url: PIC("p") }),
      "POST /api/ai/chat": async () => (await start.promise, Response.json({ message: "No." }, { status: 503 })),
    });
    await p.press(/^#1 Chat A/);
    await p.press("Image from this");
    await say(p, "Not sent");
    image.open();
    await p.settle();
    const want = { ...before, [A]: { property: PROPERTY, said: [...before[A].said, `assistant: ![generated image](${PIC("p")})`] } };
    assert.deepEqual(saved(server), want, "not even for a moment");
    start.open();
    await p.settle();
    assert.deepEqual([saved(server), box(p).value, screen(p)], [want, "Not sent", ["Ask A", "Answer A", PIC("p")]]);
    p.close();
  });

  it("is different from one that says something first: what it said is kept, and the message was sent", async () => {
    for (const [event, kept] of [
      [{ type: "content", delta: "Half" }, "Half"],
      [{ type: "tool_call_start", id: "t", name: "x_search", label: "X search" }, ""],
    ] as const) {
      const { server, chat, ai } = setup();
      const before = saved(server);
      const p = await chat();
      await p.press(/^#1 Chat A/);
      await say(p, "More A");
      ai.replies[0].event(event);
      await p.settle();
      ai.replies[0].fail("Lost");
      await p.settle();
      assert.deepEqual(saved(server)[A].said, [...before[A].said, "user: More A", `assistant: ${kept}`]);
      assert.deepEqual([box(p).value, errors(p)], ["", ["Lost"]]);
      p.close();
      restore();
    }
  });

  it("a question suggested by the page never clears what's in the box", async () => {
    const { ai, chat } = setup();
    const p = await chat();
    box(p).onChange({ target: { value: "Half a thought" } });
    await p.settle();
    await p.press("What should I post today?");
    assert.deepEqual([ai.replies[0].body.messages.at(-1), box(p).value], [user("What should I post today?"), "Half a thought"]);
    p.close();
  });
});

describe("a card that waits for an answer", () => {
  const confirm = { type: "confirm", runId: "run-A", confirm: { id: "c1", title: "Search X?", detail: "About $0.003" } };
  const choice = { type: "choice", runId: "run-A", choice: { id: "p1", tool: "create_carousel", title: "Set up your carousel", fields: [] } };
  const answered = (p: Opened) => p.asked.filter((a) => /^POST \/api\/ai\/runs\//.test(a.line));

  it("only shows in its own conversation, and only runs what it asked about, once", async () => {
    for (const [event, kind, answer, route] of [
      [confirm, ConfirmCard, (c: Record<string, any>) => c.onAnswer(true), "confirm"],
      [choice, ChoiceCard, (c: Record<string, any>) => c.onSubmit({ template: "bold" }), "choice"],
    ] as const) {
      const { server, ai, chat } = setup();
      const before = saved(server);
      const p = await chat();
      await p.press(/^#1 Chat A/);
      await say(p, "More A");
      ai.replies[0].event(event);
      await p.settle();
      assert.equal(cards(p).length, 1);
      /** What a screen reader is told is waiting. */
      const announced = () => elements(p.result()).filter((el) => el.props?.["aria-live"] === "polite").map(words).join("");
      assert.notEqual(announced(), "");
      const stale = cards(p)[0].props!;
      for (const elsewhere of [/^#2 Chat B/, "Start a new conversation"]) {
        await p.press(elsewhere);
        assert.deepEqual([cards(p).length, announced()], [0, ""], "it's never shown or announced in another conversation");
        assert.match(text(p), /The agent is waiting for your answer in/);
      }
      assert.deepEqual(answered(p), []);
      await p.press("Open it");
      assert.deepEqual(screen(p), ["Ask A", "Answer A", "More A"]);
      const card = cards(p)[0];
      assert.equal(card.type, kind);
      answer(card.props!);
      answer(card.props!);
      await p.settle();
      assert.deepEqual(answered(p).map((a) => a.line), [`POST /api/ai/runs/run-A/${route}`]);
      ai.replies[0].event(event === confirm ? { type: "confirmed", confirmId: "c1" } : { type: "chosen", choiceId: "p1" });
      ai.replies[0].say("Done");
      ai.replies[0].end();
      await p.settle();
      // Once that reply has ended, its card can't start anything, whatever is being replied to now.
      await p.press(/^#2 Chat B/);
      await say(p, "More B");
      ai.replies[1].event({ ...event, runId: "run-B" });
      await p.settle();
      answer(stale);
      await p.settle();
      assert.equal(answered(p).length, 1, "a card from A can't answer B's");
      ai.replies[1].end();
      await p.settle();
      assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: said("Ask A", "Answer A", "More A", "Done") }, [B]: { ...before[B], said: [...before[B].said, "user: More B"] } });
      p.close();
      restore();
    }
  });

  it("goes when its reply is stopped, or its page is left, and can't be answered after that", async () => {
    for (const how of ["Stop", "leave", "delete"] as const) {
      const { ai, chat } = setup();
      const p = await chat();
      await p.press(/^#1 Chat A/);
      await say(p, "More A");
      ai.replies[0].event(confirm);
      await p.settle();
      const stale = cards(p)[0].props! as unknown as { onAnswer(x: boolean): void };
      if (how === "Stop") await p.press("Stop");
      else if (how === "leave") p.close();
      else {
        await p.press("Delete conversation #1");
        ask(p).onConfirm();
      }
      await pause();
      await p.settle();
      stale.onAnswer(true);
      await p.settle();
      assert.deepEqual(answered(p), [], how);
      if (how !== "leave") {
        assert.equal(cards(p).length, 0);
        p.close();
      }
      restore();
    }
  });
});

describe("saving a conversation", () => {
  it("that fails keeps it, even if it's left and opened again, and can be tried again", async () => {
    const { server, ai, chat } = setup();
    const before = saved(server);
    server.saves.push(refused("The disk is full."));
    const p = await chat();
    await p.press(/^#1 Chat A/);
    await say(p, "More A");
    ai.replies[0].say("Reply A");
    ai.replies[0].end();
    await p.settle();
    assert.match(text(p), /This conversation isn't all saved\. The disk is full\./);
    assert.deepEqual(saved(server), before);
    await p.press(/^#2 Chat B/);
    assert.doesNotMatch(text(p), /The disk is full/);
    await p.press(/^#1 Chat A/);
    assert.deepEqual(screen(p), ["Ask A", "Answer A", "More A", "Reply A"], "not the app's older copy");
    await p.press("Save it again");
    assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: said("Ask A", "Answer A", "More A", "Reply A") }, [B]: before[B] });
    assert.doesNotMatch(text(p), /isn't all saved/);
    p.close();
  });

  it("whose answer is lost is carried on from, as one conversation", async () => {
    for (const first of [true, false]) {
      const { server, ai, chat } = setup();
      const before = saved(server);
      server.saves.push(lost);
      const p = await chat();
      if (!first) await p.press(/^#1 Chat A/);
      await say(p, "One");
      const id = ai.replies[0].body.conversationId;
      ai.replies[0].say("Reply one");
      ai.replies[0].end();
      await p.settle();
      await say(p, "Two");
      ai.replies[1].say("Reply two");
      ai.replies[1].end();
      await p.settle();
      assert.equal(ai.replies[1].body.conversationId, id);
      const mine = said(...(first ? [] : ["Ask A", "Answer A"]), "One", "Reply one", "Two", "Reply two");
      assert.deepEqual(saved(server), { ...before, [id]: { property: PROPERTY, said: mine } });
      assert.doesNotMatch(text(p), /changed somewhere else|isn't all saved/);
      p.close();
      restore();
    }
  });

  it("never replaces what another window saved, or brings back what it deleted, but keeps this as a new one", async () => {
    for (const since of ["changed", "deleted"] as const) {
      const { server, ai, chat } = setup();
      const p = await chat();
      await p.press(/^#1 Chat A/);
      await say(p, "Mine");
      if (since === "changed") server.change(A, { messages: [user("Ask A"), agent("Answer A"), user("Theirs"), agent("Reply to theirs")] });
      else server.rows.delete(A);
      const before = saved(server);
      ai.replies[0].say("Reply to mine");
      ai.replies[0].end();
      await p.settle();
      assert.deepEqual(saved(server), before);
      assert.match(text(p), since === "changed" ? /This conversation was changed somewhere else, so this wasn't saved/ : /This conversation was deleted, so nothing was saved/);
      await p.press("Save it as a new conversation");
      const { [A]: a, [B]: b, ...more } = saved(server);
      assert.deepEqual([a, b, Object.values(more)], [before[A], before[B], [{ property: PROPERTY, said: said("Ask A", "Answer A", "Mine", "Reply to mine") }]]);
      assert.deepEqual(screen(p), ["Ask A", "Answer A", "Mine", "Reply to mine"]);
      p.close();
      restore();
    }
  });

  it("opens the newer copy, whichever that is", async () => {
    const { server, chat } = setup();
    const p = await chat();
    await p.press(/^#1 Chat A/);
    await p.press(/^#2 Chat B/);
    server.change(A, { messages: [user("Ask A"), agent("Answer A"), user("From another window")] });
    p.close();
    const back = await chat();
    await back.press(/^#1 Chat A/);
    assert.equal(screen(back).at(-1), "From another window");
    back.close();
  });

  it("the list stays as it is when it can't be loaded", async () => {
    const { answers, storage } = setup();
    let broken = false;
    const p = await open(ChatPage, { handle: HANDLE }, { storage, answers: { ...answers, "GET /api/x/chats": (u, b) => (broken ? Response.json({ error: "no" }, { status: 500 }) : answers["GET /api/x/chats"](u, b)) } });
    broken = true;
    await p.press("Delete conversation #2");
    ask(p).onConfirm();
    await p.settle();
    assert.deepEqual([p.has(/^#1 Chat A/), p.has(/^#2 Chat B/)], [true, false], "only the one that was really deleted has gone");
    p.close();
  });
});

describe("“Image from this”", () => {
  const made = (n: () => number): Answers => ({ "POST /api/x/image": () => ({ url: PIC(`made${n()}`) }) });
  const asked = (p: Opened) => paid(p, /\/api\/x\/image/).map((a) => a.body);

  it("always sends the reply's words, never a picture's address or a failure, and one press is one request", async () => {
    let n = 0;
    const { server, chat } = setup();
    const before = saved(server);
    const p = await chat(HANDLE, made(() => (n += 1)));
    await p.press(/^#1 Chat A/);
    for (const count of [1, 2, 3]) {
      await p.press("Image from this");
      assert.deepEqual(asked(p), Array(count).fill({ property: PROPERTY, text: "Answer A" }), `press ${count}`);
      assert.deepEqual(saved(server)[A].said.slice(2), Array.from({ length: count }, (_, i) => `assistant: ![generated image](${PIC(`made${i + 1}`)})`), "and it's saved straight away");
    }
    assert.deepEqual(saved(server)[B], before[B]);
    p.close();

    const old = [agent("Words ![x](/api/thumbs/file?name=in.png) here"), agent("Could not generate an image: no key"), agent(`![generated image](${PIC("z")})`)];
    assert.equal(pictureWords(old as never), "Words  here");
    assert.equal(pictureWords(old.slice(1) as never), null);
    assert.equal(pictureWords([user("Only a question")] as never), null);
    assert.equal(pictureWords([agent("x".repeat(900))] as never)!.length, 600);
  });

  it("isn't paid for twice by quick presses, and goes to its own conversation if another is opened", async () => {
    const wait = gate();
    const { server, chat } = setup();
    const before = saved(server);
    const p = await chat(HANDLE, { "POST /api/x/image": async () => (await wait.promise, { url: PIC("one") }) });
    await p.press(/^#1 Chat A/);
    const press = p.control("Image from this").onClick as () => void;
    press();
    press();
    await p.settle();
    press();
    assert.equal(p.control("Image from this").disabled, true);
    await p.press(/^#2 Chat B/);
    assert.equal(p.control("Image from this").disabled, false, "B's own button still works");
    wait.open();
    await p.settle();
    assert.deepEqual([asked(p).length, screen(p)], [1, ["Ask B", "Answer B"]]);
    assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: [...before[A].said, `assistant: ![generated image](${PIC("one")})`] }, [B]: before[B] });
    p.close();
  });

  it("is saved if the page is left first, and never brings back a deleted conversation", async () => {
    for (const deleted of [false, true]) {
      const wait = gate();
      const { server, chat } = setup();
      const before = saved(server);
      const p = await chat(HANDLE, { "POST /api/x/image": async () => (await wait.promise, { url: PIC("late") }) });
      await p.press(/^#1 Chat A/);
      await p.press("Image from this");
      if (deleted) {
        await p.press("Delete conversation #1");
        ask(p).onConfirm();
        await p.settle();
      }
      p.close();
      wait.open();
      await pause();
      assert.deepEqual(saved(server), deleted ? { [B]: before[B] } : { ...before, [A]: { property: PROPERTY, said: [...before[A].said, `assistant: ![generated image](${PIC("late")})`] } });
      restore();
    }
  });

  it("that arrives during a reply comes after it, and a save in the middle doesn't lose the end", async () => {
    const wait = gate();
    const { server, ai, chat } = setup();
    const before = saved(server);
    const p = await chat(HANDLE, { "POST /api/x/image": async () => (await wait.promise, { url: PIC("mid") }) });
    await p.press(/^#1 Chat A/);
    await p.press("Image from this");
    await say(p, "More A");
    ai.replies[0].say("First half");
    await p.settle();
    wait.open();
    await p.settle();
    assert.deepEqual(saved(server)[A].said.slice(2), ["user: More A", "assistant: First half", `assistant: ![generated image](${PIC("mid")})`]);
    ai.replies[0].event({ type: "confirm", runId: "r", confirm: { id: "c", title: "Search X?" } });
    await p.settle();
    assert.equal(cards(p).length, 1, "its card shows with the reply, not with the picture");
    ai.replies[0].event({ type: "confirmed", confirmId: "c" });
    ai.replies[0].say(", second half");
    ai.replies[0].end();
    await p.settle();
    assert.deepEqual(saved(server), { [A]: { property: PROPERTY, said: [...before[A].said, "user: More A", "assistant: First half, second half", `assistant: ![generated image](${PIC("mid")})`] }, [B]: before[B] });
    p.close();
  });

  it("that can't be made says so, adds nothing to the conversation, and isn't tried again by itself", async () => {
    for (const [answer, why] of [
      [() => Response.json({ error: "generation_failed", message: "No image key." }, { status: 502 }), /Could not generate an image: No image key\./],
      [() => ({ url: null }), /Could not generate an image: the model returned no image\./],
      [() => { throw new TypeError("Failed to fetch"); }, /If it was made, it'll be here when RanknestAI answers\./],
    ] as const) {
      const { server, chat } = setup();
      const before = saved(server);
      const p = await chat(HANDLE, { "POST /api/x/image": answer });
      await p.press(/^#1 Chat A/);
      await p.press("Image from this");
      assert.match(text(p), why);
      assert.deepEqual([saved(server), changes(p), asked(p).length, screen(p)], [before, [], 1, ["Ask A", "Answer A"]]);
      await p.press(/^#2 Chat B/);
      assert.doesNotMatch(text(p), /Could not generate/);
      p.close();
      restore();
    }
  });
});
