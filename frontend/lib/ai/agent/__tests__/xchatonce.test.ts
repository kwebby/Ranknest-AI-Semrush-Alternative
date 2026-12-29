// One reply at a time in each X Master chat (runs.ts startLegacyRun), through the real chat route. The
// page can be open in two windows, and nothing else stops a second reply: these aren't saved here, so
// liveRunFor doesn't see them. Every call to the scripted AI plan counts as paid for.
// Same footing as the other files here: a real PGlite in a scratch folder, scripted plans, no network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatgpt, request, setScript, waitFor } from "./setup";

const runs = await import("../runs");
const chatRoute = await import("../../../../app/api/ai/chat/route");
const runsRoute = await import("../../../../app/api/ai/runs/route");

const BUSY = "A reply is already being written in this conversation, in another window. Send this again once it ends.";
const X = "x:@kelmio";
/** Each word takes this long, so a reply is still being written when the next request arrives. */
const SLOW = { rounds: [{ text: "one two three four", chunk: 5, delayMs: 40 }] };

let chats = 0;
const newChat = () => `once-chat-${++chats}`;
/** What X Master's ChatPage sends (components/xmaster/ChatPage.tsx). */
const body = (content: string, conversationId: string | undefined, over: object = {}) => ({
  messages: [{ role: "user", content }], systemPrompt: "You are X Master.", kbProperty: X, conversationId,
  useKb: false, useMemory: false, agent: false, noTools: true, interactive: true, ...over,
});

/** The questions the AI was paid to answer, since `from`. */
const paidFor = (from: number) =>
  chatgpt.calls.slice(from).map((call) => {
    const last = call.messages.filter((m) => m.role === "user").at(-1)!;
    return typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  });

/** Sends one, as a window does, and reads its stream as it arrives. */
async function send(json: object) {
  const res = await chatRoute.POST(request("POST", "/api/ai/chat", { json }));
  const reader = res.body!.getReader();
  const events: Record<string, unknown>[] = [];
  const ended = (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop()!;
      for (const block of blocks) if (block.startsWith("data:")) events.push(JSON.parse(block.slice(5)));
    }
  })();
  const ofType = (type: string) => events.filter((e) => e.type === type);
  return {
    ended,
    events,
    ofType,
    said: () => ofType("content").map((e) => e.delta).join(""),
    runId: () => waitFor(() => ofType("meta")[0]?.runId as string | undefined, "the reply to start"),
    /** What closing the window does. */
    close: () => reader.cancel(),
  };
}
type Sent = Awaited<ReturnType<typeof send>>;

/** Refused before anything: no run, not a word, and only this message. */
const refused = (sent: Sent) => assert.deepEqual(sent.events, [{ type: "error", message: BUSY }]);
const answered = (sent: Sent, words = "one two three four") => assert.deepEqual([sent.said(), sent.ofType("error")], [words, []]);

describe("the same X Master chat in two windows", () => {
  for (const [first, second] of [["question A", "question B"], ["question B", "question A"]]) {
    it(`${first} is being answered, so ${second} is refused before it's paid for`, async () => {
      setScript(SLOW);
      const [id, from] = [newChat(), chatgpt.calls.length];
      const a = await send(body(first, id));
      await waitFor(() => a.said(), "its first word");
      const b = await send(body(second, id));
      await b.ended;
      refused(b);
      await a.ended;
      answered(a);
      assert.deepEqual(paidFor(from), [first]);
    });

    it(`${first} and ${second} at the same moment: only one is paid for`, async () => {
      setScript(SLOW);
      const [id, from] = [newChat(), chatgpt.calls.length];
      const both = await Promise.all([send(body(first, id)), send(body(second, id))]);
      await Promise.all(both.map((sent) => sent.ended));
      assert.equal(paidFor(from).length, 1);
      const won = both.findIndex((sent) => sent.said());
      answered(both[won]);
      refused(both[1 - won]);
      assert.deepEqual(paidFor(from), [[first, second][won]]);
    });
  }

  it("five at the same moment: only one is paid for, and the next one after it is answered", async () => {
    setScript(SLOW);
    const [id, from] = [newChat(), chatgpt.calls.length];
    const all = await Promise.all(Array.from({ length: 5 }, (_, i) => send(body(`question ${i}`, id))));
    await Promise.all(all.map((sent) => sent.ended));
    assert.equal(paidFor(from).length, 1);
    assert.equal(all.filter((sent) => sent.ofType("error")[0]?.message === BUSY).length, 4);
    const next = await send(body("next", id));
    await next.ended;
    answered(next);
    assert.equal(paidFor(from).length, 2);
  });

  it("a profile written with other capitals is the same profile", async () => {
    setScript(SLOW);
    const [id, from] = [newChat(), chatgpt.calls.length];
    const both = await Promise.all([send(body("a", id)), send(body("b", id, { kbProperty: "x:@Kelmio" }))]);
    await Promise.all(both.map((sent) => sent.ended));
    assert.equal(paidFor(from).length, 1);
  });
});

describe("the chat is free again", () => {
  /** The next reply, sent as soon as the last one's stream has ended. */
  const next = async (id: string) => {
    setScript({ rounds: [{ text: "Here it is." }] });
    const from = chatgpt.calls.length;
    const sent = await send(body("next question", id));
    await sent.ended;
    answered(sent, "Here it is.");
    assert.deepEqual(paidFor(from), ["next question"]);
  };

  it("when a reply ends", async () => {
    setScript({ rounds: [{ text: "Done." }] });
    const id = newChat();
    for (let i = 0; i < 3; i++) {
      const sent = await send(body("question", id));
      await sent.ended;
      answered(sent, "Done.");
    }
    await next(id);
  });

  for (const when of ["start", "stream"] as const) {
    it(`when one fails at its ${when}`, async () => {
      setScript({ rounds: [{ text: "Some words", chunk: 4, fail: { message: "The plan failed.", when } }] });
      const id = newChat();
      const sent = await send(body("question", id));
      await sent.ended;
      assert.equal(sent.ofType("error").length, 1);
      assert.notEqual(sent.ofType("error")[0].message, BUSY);
      await next(id);
    });
  }

  it("when one is stopped, even while the AI says nothing", async () => {
    setScript({ rounds: [{ text: "never said", delayMs: 60_000 }] });
    const id = newChat();
    const sent = await send(body("question", id));
    runs.abortRun(await sent.runId());
    await sent.ended;
    assert.equal(sent.said(), "");
    await next(id);
  });

  it("when its window is closed", async () => {
    setScript({ rounds: [{ text: "never said", delayMs: 60_000 }] });
    const id = newChat();
    const sent = await send(body("question", id));
    const run = runs.getLiveRun(await sent.runId())!;
    await sent.close();
    await run.finished;
    assert.equal(run.status, "cancelled");
    await next(id);
  });

  it("when one couldn't start: before its run was made, or after", async () => {
    setScript({ rounds: [{ text: "never asked for" }] });
    const [id, from] = [newChat(), chatgpt.calls.length];
    const nothing = { onEvent: () => undefined, onTap: () => undefined };
    const broken = new Proxy([], { get: () => { throw new Error("couldn't read it"); } });
    await assert.rejects(runs.startLegacyRun(body("question", id, { references: broken }) as never, nothing), /couldn't read it/);
    await assert.rejects(runs.startLegacyRun(body("question", id) as never, { ...nothing, onStart: () => { throw new Error("couldn't start"); } }), /couldn't start/);
    assert.deepEqual(paidFor(from), []);
    await next(id);
  });

  it("but a refused request never frees it for another", async () => {
    setScript(SLOW);
    const [id, from] = [newChat(), chatgpt.calls.length];
    const a = await send(body("question", id));
    await waitFor(() => a.said(), "its first word");
    for (let i = 0; i < 3; i++) {
      const sent = await send(body(`again ${i}`, id));
      await sent.ended;
      refused(sent);
    }
    await a.ended;
    assert.deepEqual(paidFor(from), ["question"]);
  });
});

describe("everything else works as it did", () => {
  /** Both sent at once, and both answered. */
  async function bothAnswered(one: object, other: object) {
    setScript(SLOW);
    const from = chatgpt.calls.length;
    const both = await Promise.all([send(one), send(other)]);
    await Promise.all(both.map((sent) => sent.ended));
    for (const sent of both) answered(sent);
    assert.equal(paidFor(from).length, 2);
  }

  it("two different chats at once", () => bothAnswered(body("a", newChat()), body("b", newChat())));
  it("the same chat id in two profiles", () => {
    const id = newChat();
    return bothAnswered(body("a", id), body("b", id, { kbProperty: "x:@someone_else" }));
  });
  it("requests with no chat id, or one that isn't text", async () => {
    await bothAnswered(body("a", undefined), body("b", undefined));
    await bothAnswered(body("a", undefined, { conversationId: 7 }), body("b", undefined, { conversationId: "  " }));
  });
  it("a chat that isn't X Master's, on the same route", () => {
    const id = newChat();
    return bothAnswered(body("a", id, { kbProperty: undefined }), body("b", id, { kbProperty: undefined }));
  });
  it("normal AI Chat, with the same id as an X Master chat that's busy", async () => {
    setScript(SLOW);
    const [id, from] = [newChat(), chatgpt.calls.length];
    const x = await send(body("x", id));
    await waitFor(() => x.said(), "its first word");
    const start = () => runsRoute.POST(request("POST", "/api/ai/runs", { json: { surface: "chat", conversationId: id, tools: "plain", useMemory: false, message: { content: "site" } } }));
    const res = await start();
    const { runId } = (await res.json()) as { runId: string };
    assert.ok(runId, `it started (${res.status})`);
    assert.equal((await start()).status, 409, "its own check still works");
    await Promise.all([x.ended, runs.getLiveRun(runId)!.finished]);
    answered(x);
    assert.equal(paidFor(from).filter((q) => q === "x").length, 1);
  });
});
