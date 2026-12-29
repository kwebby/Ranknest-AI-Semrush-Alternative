// Sending a message, in the real provider with the real file tray (./liveProvider), against a made-up server:
//  - an approval card is always on screen in its own chat, or that chat is offered;
//  - a message only ever goes to the chat it was typed in, however quickly the user moves on;
//  - sending twice quickly starts one reply;
//  - when the server won't start because of the site (404 unknown_property, 503 sites_unavailable, 400 site_mismatch), its
//    words show, nothing the user made is lost, nothing is left behind, and they can pick a site and
//    send, or start a new chat when this one's site is gone;
//  - a chat shows the site the server filed it under, General included, never the one the page sent.
// `node components/aichat/__tests__/run.mjs sending`
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it as test } from "node:test";
import { finish, madeUpServer, open, settle, until } from "./liveProvider";

const { useChatRun } = await import("../ChatRunProvider");
const { chatPlace } = await import("../chatList");
const { retryExtras, useAttachments } = await import("../attachments");
const { RESUME_MESSAGE } = await import("@/lib/ai/agent/protocol");
type SendOptions = import("../types").SendOptions;
type How = Parameters<ReturnType<typeof useChatRun>["send"]>[2];

/** A message that's never answered fails its test instead of holding up the rest. */
const it = (name: string, fn: () => unknown) => test(name, { timeout: 4000 }, async () => void (await fn()));

let server: ReturnType<typeof madeUpServer>;
let app: Awaited<ReturnType<typeof openChat>>;
/** Both pages change this as a new chat takes the box's files along. */
let carry = 0;
/** Files that were ready in another chat, on any redraw. */
const strays: string[] = [];

/** Both chats' parts: the provider, and the file tray that also makes a new chat's id. */
const openChat = () =>
  open(() => {
    const chat = useChatRun();
    const files = useAttachments(chat.conversationId, {
      chatKey: chat.chatKey,
      carry,
      upload: async (target, file) => ({ id: `up_${file.name}`, name: file.name, size: file.size, mime: "text/plain", kind: "text", target }) as never,
    });
    for (const f of files.ready as unknown as { name: string; target: string }[]) if (f.target !== files.targetId) strays.push(`${f.name}, uploaded to ${f.target}, was ready in ${files.targetId}`);
    return { chat, files };
  }, server);

const chat = () => app.now().chat;
const files = () => app.now().files;
const SITE = { property: "sc-domain:a.example", propertyLabel: "a.example" };
const options = (over: Partial<SendOptions> = {}): SendOptions => ({ surface: "chat", provider: "openrouter", model: "m", ...SITE, references: [], systemPrompt: "", useMemory: true, webSearch: false, useKb: false, reasoning: false, ...over });
/** Sends as both chats' message boxes do. */
function say(text: string, over: Partial<SendOptions> = {}, how?: How): Promise<boolean> {
  const done = files().handOver?.();
  return chat().send(text, options({ attachments: files().ready, draftConversationId: files().draftId, ...over }), how).then((ok) => (done?.(ok), ok));
}
const words = () => chat().messages.map((m) => `${m.role}: ${m.content}${m.localError ? ` [${m.localError}]` : ""}`);
const run = (i = 0) => server.runs.get(server.starts[i].runId!)!;
/** The window looks for waiting chats once after it opens. Past that, only what the user does can start it looking again. */
const pastFirstLook = () => until(() => server.lists >= 2, "the first look");
const attach = async (name = "notes.txt") => {
  files().add([new File(["words"], name, { type: "text/plain" })]);
  await until(() => files().ready.some((f) => f.name === name), "the file uploaded");
};

// In one suite: outside it, the hooks would run around every other file's tests too.
describe("sending", () => {
  beforeEach(async () => {
    server = madeUpServer();
    strays.length = 0;
    app = await openChat();
  });
  // Waits for everything the test started to finish, and fails if something doesn't.
  afterEach(async () => {
    await app.close();
    assert.deepEqual(strays, [], "a file is only ever ready in the chat it was uploaded to");
  });

  describe("an approval card is always somewhere the user can answer it", () => {
    it("New chat pressed while the first message is still starting: that chat is offered when it asks", async () => {
      await pastFirstLook();
      server.slow = true;
      const sent = say("First");
      chat().newChat();
      server.release();
      assert.equal(await sent, true);
      server.ask(run());
      await until(() => chat().waitingElsewhere, "the chat that asks is offered");
      assert.equal(chat().waitingElsewhere!.conversationId, server.starts[0].conversationId);
      assert.deepEqual(chat().messages, [], "and the new chat is still empty");
      await chat().openConversation(chat().waitingElsewhere!.conversationId);
      await until(() => chat().needsAnswer, "its card is on screen once it's opened");
    });

    it("then sending in the new chat: each message has its own chat, with its own card", async () => {
      server.slow = true;
      const first = say("First");
      await settle();
      chat().newChat();
      await settle();
      const second = say("Second");
      server.release();
      assert.equal(await first, true);
      assert.equal(await second, true, "the second message is sent, not refused as if it were in the first chat");
      const [a, b] = server.starts.map((s) => s.conversationId);
      assert.notEqual(a, b);
      assert.equal(server.runs.size, 2);
      server.ask(run(1));
      await until(() => chat().needsAnswer, "the second chat's card is on screen");
      assert.equal(chat().conversationId, b);
      server.ask(run(0));
      await until(() => chat().waitingElsewhere?.conversationId === a, "and the first is offered");
    });

    it("a chat that's already working on a reply comes up with that reply and its card, even when this window had no chat open", async () => {
      const other = server.start(files().draftId!, "Asked in another window");
      server.ask(other);
      assert.equal(await say("Mine"), false);
      await until(() => chat().needsAnswer, "the card is on screen");
      assert.equal(chat().conversationId, other.conversationId);
      assert.ok(words().includes("user: Asked in another window"));
      assert.ok(!words().some((w) => w.includes("Mine")), "the message that wasn't sent isn't in it");
    });

    it("opening a chat that can't be opened leaves the reply, and its card, on screen", async () => {
      await pastFirstLook();
      await say("First");
      await until(() => chat().conversationId, "it started");
      assert.equal(await chat().openConversation("deleted"), false);
      server.ask(run());
      await until(() => chat().needsAnswer, "the card is on screen");
      assert.equal(chat().waitingElsewhere, null);
    });

    it("leaving a saved chat while its message starts, then coming back before it has: its card is on screen", async () => {
      await pastFirstLook();
      server.saveChat("x");
      server.saveChat("y");
      await chat().openConversation("x");
      await settle();
      server.busy = true;
      const sent = say("In x");
      await settle();
      await chat().openConversation("y");
      await chat().openConversation("x");
      await settle();
      server.release();
      assert.equal(await sent, true);
      server.ask(run());
      await until(() => chat().needsAnswer, "the card is on screen");
      assert.equal(chat().conversationId, "x");
    });

    it("a reply another window started in the chat on screen is followed, so its card shows", async () => {
      server.saveChat("x");
      await chat().openConversation("x");
      const other = server.start("x", "Asked in another window");
      server.ask(other);
      await until(() => chat().needsAnswer, "the card is on screen");
      assert.ok(words().includes("user: Asked in another window"));
    });

    it("Stop, then New chat, before it has started: it's stopped when it does", async () => {
      server.slow = true;
      const sent = say("First");
      await settle();
      await chat().stop();
      chat().newChat();
      server.release();
      await sent;
      await until(() => server.cancelled.includes(server.starts[0].runId!), "it's stopped");
    });
  });

  describe("a message only goes to the chat it was typed in", () => {
    it("never joins an earlier new chat, even one whose reply has finished", async () => {
      server.slow = true;
      const first = say("First");
      await settle();
      chat().newChat();
      await settle();
      server.slow = false;
      server.finish(run(0));
      await say("Second");
      server.release();
      await first;
      const [a, b] = server.starts.map((s) => s.conversationId);
      assert.notEqual(a, b);
      assert.deepEqual(server.chats.get(a)!.messages.filter((m) => m.role === "user").map((m) => m.content), ["First"]);
    });

    /** A new chat's first message waits for the header's list of sites. */
    const loading = () => {
      let loaded!: (p: Partial<SendOptions>) => void;
      const wait = new Promise<Partial<SendOptions>>((resolve) => (loaded = resolve));
      return { how: { late: () => wait } as How, loaded };
    };

    it("while the sites load, it's on screen at once, and goes with the site that loads", async () => {
      const { how, loaded } = loading();
      const sent = say("First", { property: null, propertyLabel: null }, how);
      await settle();
      assert.deepEqual(words(), ["user: First", "assistant: "]);
      assert.equal(chat().busy, true);
      assert.equal(server.starts.length, 0, "it hasn't gone yet");
      loaded({ property: "sc-domain:b.example", propertyLabel: "b.example" });
      assert.equal(await sent, true);
      assert.equal(server.starts[0].body.property, "sc-domain:b.example");
      assert.equal(server.starts[0].body.propertyLabel, "b.example");
    });

    it("a chat opened while the sites load doesn't get it", async () => {
      server.saveChat("y");
      const { how, loaded } = loading();
      const sent = say("First", {}, how);
      await settle();
      await chat().openConversation("y");
      await settle();
      loaded(SITE);
      assert.equal(await sent, true);
      assert.notEqual(server.starts[0].conversationId, "y");
      assert.equal(server.chats.get("y")!.messages.length, 2, "y is as it was");
      assert.equal(chat().conversationId, "y");
      server.ask(run());
      await until(() => chat().waitingElsewhere, "and the message's own chat is offered when it asks");
    });

    it("New chat and another message while the sites load: both go, each to its own chat", async () => {
      const one = loading();
      const two = loading();
      const first = say("First", {}, one.how);
      await settle();
      chat().newChat();
      await settle();
      const second = say("Second", {}, two.how);
      two.loaded(SITE);
      one.loaded(SITE);
      assert.deepEqual([await first, await second], [true, true]);
      const sent = Object.fromEntries(server.starts.map((s) => [s.body.message.content, s.conversationId]));
      assert.notEqual(sent.First, sent.Second);
      await until(() => chat().conversationId === sent.Second, "the second one's chat is on screen");
    });

    it("sent just as another chat opens, before that chat is on screen: refused, so it goes to neither", async () => {
      server.saveChat("x");
      await chat().openConversation("x");
      assert.equal(await say("Typed in the new chat"), false);
      await settle();
      assert.equal(server.starts.length, 0);
      assert.equal(chat().conversationId, "x");
      assert.equal(words().length, 2, "and x is as it was");
      assert.match(chat().notice ?? "", /wasn't sent/);
      assert.equal(await say("Typed in x"), true);
      assert.equal(server.starts[0].conversationId, "x");
    });

    it("sent just as a new chat is started, before it's on screen: refused, so it can't join the old one", async () => {
      server.down = true;
      await say("First");
      await settle();
      server.down = false;
      chat().newChat();
      assert.equal(await say("Second"), false);
      assert.equal(server.starts.length, 0);
      await settle();
      assert.equal(await say("Second"), true);
    });

    it("the pages never wait before handing the message over", () => {
      for (const file of ["../AiChatView.tsx", "../../minichat/MiniChatPanel.tsx"]) {
        const page = readFileSync(new URL(file, import.meta.url), "utf8");
        assert.doesNotMatch(page, /await whenLoaded\(/, file);
        assert.match(page, /late: /, file);
        assert.match(page, /chatKey/, file);
        // Nothing takes a question off the screen before its Try again has been accepted.
        assert.match(page, /if \(question === null/, file);
        assert.match(page, /retryExtras\(chat\.messages, msg\.id\)[\s\S]{0,40}again: msg\.id/, file);
      }
      // A refused message's words go before anything typed since, and the files follow their message.
      for (const file of ["../Composer.tsx", "../../minichat/MiniChatPanel.tsx"]) {
        const box = readFileSync(new URL(file, import.meta.url), "utf8");
        assert.match(box, /now\.trim\(\) \? `\$\{value\}\\n\\n\$\{now\}` : value/, file);
        assert.match(box, /files\.handOver\(\)/, file);
        assert.doesNotMatch(box, /files\.clear\(\)/, file);
      }
    });
  });

  describe("sending twice quickly", () => {
    it("in the same moment: one reply starts, and the other message is refused, not lost", async () => {
      server.slow = true;
      const [first, second, third] = [say("First"), say("Second"), say("Third")];
      assert.equal(await second, false);
      assert.equal(await third, false);
      await settle();
      assert.match(chat().notice ?? "", /wasn't sent/);
      server.release();
      assert.equal(await first, true);
      assert.equal(server.starts.length, 1);
      assert.equal(words().filter((w) => w.startsWith("user:")).length, 1);
    });

    it("right after it starts, before the page has redrawn", async () => {
      const first = say("First").then(() => say("Second"));
      assert.equal(await first, false);
      assert.equal(server.starts.length, 1);
    });

    it("Try again twice: one try, and the question is still there", async () => {
      server.down = true;
      await say("First");
      await settle();
      const failed = chat().messages[1];
      assert.ok(failed.localError);
      server.down = false;
      server.slow = true;
      const again = () => say(chat().questionFor(failed.id) ?? "First", {}, { again: failed.id } as How);
      const [one, two] = [again(), again()];
      assert.equal(await two, false);
      server.release();
      assert.equal(await one, true);
      assert.equal(server.starts.length, 1);
      await settle();
      assert.equal(words().filter((w) => w === "user: First").length, 1);
      assert.ok(!words().some((w) => w.includes("[")), "the failed try made way for this one");
    });
  });

  describe("files stay with their message", () => {
    it("a refused message keeps its files and their id, so sending again works", async () => {
      await attach();
      const id = files().draftId;
      server.refuse = { status: 404, error: "unknown_property", message: "Pick one of your sites." };
      assert.equal(await say("First"), false);
      await settle();
      assert.equal(files().ready.length, 1);
      assert.equal(files().draftId, id);
      server.refuse = null;
      assert.equal(await say("First"), true);
      assert.deepEqual(server.starts.map((s) => s.body.conversationId), [id, id]);
      assert.equal(server.starts[1].body.message.attachments.length, 1);
      await settle();
      assert.equal(files().items.length, 0, "sent, so they leave the tray");
    });

    it("New chat while it starts: the sent files go quietly, and the new chat's own files stay", async () => {
      await attach("first.txt");
      const id = files().draftId;
      server.slow = true;
      const first = say("First");
      await settle();
      chat().newChat();
      await settle();
      assert.equal(files().items.length, 0);
      assert.equal(files().notice, null, "they were sent, not removed");
      assert.notEqual(files().draftId, id, "the new chat has its own id");
      await attach("second.txt");
      server.release();
      assert.equal(await first, true);
      await settle();
      assert.deepEqual(files().items.map((f) => f.name), ["second.txt"], "the first message being sent doesn't clear them");
      assert.equal(server.starts[0].body.message.attachments[0].name, "first.txt");
    });

    it("New chat on an empty chat keeps the files already added to it", async () => {
      await attach();
      const id = files().draftId;
      chat().newChat();
      await settle();
      assert.equal(files().draftId, id);
      assert.equal(files().ready.length, 1);
    });

    it("Try again sends the files again, to the id they were uploaded to", async () => {
      await attach();
      const id = files().draftId;
      server.down = true;
      await say("First");
      await settle();
      server.down = false;
      const failed = chat().messages[1];
      await say("First", { ...retryExtras(chat().messages, failed.id) }, { again: failed.id } as How);
      assert.equal(server.starts[0].body.conversationId, id);
      assert.equal(server.starts[0].body.message.attachments.length, 1);
    });

    it("Try again also sends its references, and works for a message that's only files", async () => {
      await attach();
      const references = [{ type: "tool", name: "gsc", label: "Search Console" }] as never;
      server.down = true;
      await say("", { references });
      await settle();
      server.down = false;
      const failed = chat().messages[1];
      const question = chat().questionFor(failed.id);
      assert.equal(question, "");
      assert.equal(await say(question!, { ...retryExtras(chat().messages, failed.id) }, { again: failed.id } as How), true);
      assert.deepEqual(server.starts[0].body.message.references, references);
      assert.equal(server.starts[0].body.message.attachments.length, 1);
    });
  });

  for (const [error, status, message] of [
    ["unknown_property", 404, "That site isn't one of yours any more. Choose another site, then send it again."],
    ["sites_unavailable", 503, "Your sites couldn't be checked just now. Try again in a moment."],
    ["site_mismatch", 400, "This message asks for one site and another one's knowledge base. Pick the site, and try again."],
  ] as const) {
    describe(`the server won't start because of the site (${status} ${error})`, () => {
      const refused = () => (server.refuse = { status, error, message });
      /** Nothing half-started: its words show, and the chat can be used straight away. */
      const clean = () => {
        assert.equal(chat().notice, message);
        assert.equal(chat().busy, false, "no spinner");
        assert.equal(chat().activeRunId, null);
        assert.equal(server.runs.size, 0);
      };

      it("a new chat: the box gets everything back, the chat is still new, and it works with another site", async () => {
        await attach();
        const id = files().draftId;
        refused();
        const references = [{ type: "tool", name: "gsc", label: "Search Console" }] as never;
        assert.equal(await say("First", { references }), false, "false is what puts the words and references back in the box");
        await settle();
        clean();
        assert.deepEqual(chat().messages, [], "no reply or question left behind");
        assert.equal(chat().conversationId, null);
        assert.equal(files().ready.length, 1);
        server.refuse = null;
        assert.equal(await say("First", { references, property: "sc-domain:b.example", propertyLabel: "b.example" }), true);
        assert.equal(server.starts[1].body.property, "sc-domain:b.example");
        assert.equal(server.starts[1].body.conversationId, id);
        assert.equal(server.starts[1].body.message.attachments.length, 1);
        assert.deepEqual(server.starts[1].body.message.references, references);
        await until(() => chat().conversationId === id, "it's in its own chat");
        assert.equal(chat().notice, null, "and the old message is gone");
      });

      it("while the sites are still loading", async () => {
        refused();
        assert.equal(await say("First", {}, { late: async () => SITE } as How), false);
        await settle();
        clean();
        assert.deepEqual(chat().messages, []);
      });

      it("a saved chat stays exactly as it was", async () => {
        server.saveChat("x");
        await chat().openConversation("x");
        await settle();
        const before = words();
        refused();
        assert.equal(await say("More"), false);
        await settle();
        clean();
        assert.deepEqual(words(), before);
        assert.equal(chat().conversationId, "x");
        assert.equal(chat().offerNewChat, error === "unknown_property", "a new chat only helps when this chat's site is gone");
        chat().dismissNotice();
        await settle();
        assert.equal(chat().offerNewChat, false);
      });

      it("in a new chat, another one isn't offered: choosing a site is enough", async () => {
        refused();
        await say("First");
        await settle();
        assert.equal(chat().offerNewChat, false);
      });

      it("Continue where it stopped: nothing changes, so it can be pressed again", async () => {
        server.saveChat("x", [{ id: "q", role: "user", content: "Long job", createdAt: "" }, { id: "a", role: "assistant", content: "Part", runId: "r_old", runStatus: "interrupted", createdAt: "" }]);
        await chat().openConversation("x");
        await settle();
        refused();
        assert.equal(await chat().send(RESUME_MESSAGE, options({ resumeRunId: "r_old" })), false);
        await settle();
        clean();
        assert.deepEqual(words(), ["user: Long job", "assistant: Part"]);
        assert.equal(chat().messages[1].runStatus, "interrupted");
      });

      it("Try again: the question stays with its files and the server's words, and can be tried again with another site", async () => {
        await attach();
        const id = files().draftId;
        server.down = true;
        await say("First");
        await settle();
        server.down = false;
        refused();
        let failed = chat().messages[1];
        assert.equal(await say("First", { ...retryExtras(chat().messages, failed.id) }, { again: failed.id } as How), false);
        await settle();
        assert.deepEqual(words(), ["user: First", `assistant:  [${message}]`], "one question, with why it wasn't sent");
        assert.equal(chat().busy, false);
        assert.equal(chat().messages[0].attachments?.length, 1);
        server.refuse = null;
        failed = chat().messages[1];
        assert.equal(await say("First", { ...retryExtras(chat().messages, failed.id), property: "sc-domain:b.example" }, { again: failed.id } as How), true);
        const last = server.starts.at(-1)!;
        assert.equal(last.body.property, "sc-domain:b.example");
        assert.equal(last.body.conversationId, id);
        assert.equal(last.body.message.attachments.length, 1);
      });

      it("Try again on a saved reply that failed leaves that reply, and its button, in place", async () => {
        server.saveChat("x", [{ id: "q", role: "user", content: "Asked", createdAt: "" }, { id: "a", role: "assistant", content: "", runId: "r_old", runStatus: "error", createdAt: "" }]);
        await chat().openConversation("x");
        await settle();
        refused();
        assert.equal(await say("Asked", {}, { again: "a" } as How), false);
        await settle();
        clean();
        assert.deepEqual(chat().messages.map((m) => m.id), ["q", "a"]);
      });

      it("a message handed over by the dashboard: a new, empty chat, ready for it", async () => {
        server.saveChat("x");
        await chat().openConversation("x");
        refused();
        assert.equal(await chat().send("From the dashboard", options(), { fresh: true }), false);
        await settle();
        clean();
        assert.deepEqual(chat().messages, []);
        assert.equal(chat().conversationId, null);
      });

      it("another chat was opened meanwhile: that chat isn't changed, and the notice keeps the whole message", async () => {
        server.saveChat("y");
        await attach();
        refused();
        server.slow = true;
        const long = `First ${"word ".repeat(300)}end`;
        const sent = say(long);
        await settle();
        await chat().openConversation("y");
        await settle();
        const before = words();
        server.release();
        assert.equal(await sent, true, "true keeps its words out of y's box: one Enter there would send them to y");
        await settle();
        assert.deepEqual(words(), before);
        assert.equal(chat().conversationId, "y");
        assert.ok(chat().notice?.includes(message), String(chat().notice));
        assert.ok(chat().notice?.endsWith(long));
        assert.match(chat().notice!, /Attach its files again/);
      });
    });
  }

  describe("this chat's site is gone, so the user starts a new one", () => {
    it("takes the files along, uploaded again for the new chat, and sends them there", async () => {
      server.saveChat("x");
      await chat().openConversation("x");
      await settle();
      await attach();
      server.refuse = { status: 404, error: "unknown_property", message: "This chat is about a.example, which isn't connected any more. Start a new chat." };
      assert.equal(await say("More"), false);
      await until(() => chat().offerNewChat, "a new chat is offered");
      assert.equal((files().ready[0] as unknown as { target: string }).target, "x");
      server.refuse = null;
      // What both pages' "Start a new chat" does.
      assert.equal(chat().newChat(), true);
      carry++;
      await until(() => files().ready.length === 1 && files().targetId !== "x", "the file is uploaded again");
      const now = files().ready[0] as unknown as { target: string; name: string };
      assert.equal(now.name, "notes.txt");
      assert.equal(now.target, files().draftId, "to the new chat: the server only finds a chat's own files");
      assert.equal(files().notice, null, "nothing was removed");
      assert.deepEqual([chat().messages, chat().offerNewChat, chat().notice], [[], false, null]);
      assert.equal(await say("More"), true);
      const last = server.starts.at(-1)!;
      assert.equal(last.conversationId, now.target);
      assert.equal(last.body.message.attachments[0].target, last.conversationId);
      assert.equal(server.chats.get("x")!.messages.length, 2, "the old chat is as it was");
    });

    it("opening any other chat still drops them, and says so", async () => {
      server.saveChat("x");
      server.saveChat("y");
      await chat().openConversation("x");
      await settle();
      await attach();
      await chat().openConversation("y");
      await settle();
      assert.equal(files().items.length, 0);
      assert.match(files().notice ?? "", /removed because another chat was opened/);
    });

    it("both pages offer it beside the server's words, and keep what's in the box", () => {
      for (const file of ["../AiChatView.tsx", "../../minichat/MiniChatPanel.tsx"]) {
        const page = readFileSync(new URL(file, import.meta.url), "utf8");
        assert.match(page, /chat\.offerNewChat[\s\S]{0,160}(?:startOver|Start a new chat)/, file);
        const at = page.indexOf("const startOver = () => {");
        const over = page.slice(at, page.indexOf("\n  };", at));
        assert.match(over, /if \(!(?:chat\.)?newChat\(\)\) return;\s*setCarry\(\(n\) => n \+ 1\);/, file);
        assert.doesNotMatch(over, /setReferences\(\[\]\)|setText\(""\)|files\.clear/, file);
      }
    });
  });

  describe("the site a chat is filed under", () => {
    const SITES = [{ siteUrl: "https://a.example/", displayName: "a.example (https)" }, { siteUrl: "sc-domain:a.example", displayName: "a.example" }, { siteUrl: "sc-domain:b.example", displayName: "Boots & Co" }];
    const place = (rowScope?: string) => chatPlace(chat(), rowScope, SITES);
    const sentAs = { property: "sc-domain:a.example", propertyLabel: "a.example" };

    it("is the server's, once the chat is saved, whatever the page sent", async () => {
      server.label = "Boots & Co";
      assert.equal(place(), null, "a new chat has no site yet");
      await say("First", sentAs);
      await until(() => chat().saved, "the server's copy is on screen");
      assert.equal(chat().property, "Boots & Co");
      assert.deepEqual(place(), { scope: "b.example", name: "Boots & Co" });
      assert.deepEqual(place("b.example"), { scope: "b.example", name: "Boots & Co" });
    });

    it("is General for a new chat with no valid site, even before the chat list has it", async () => {
      server.label = null;
      await say("First", sentAs);
      await until(() => chat().saved, "the server's copy is on screen");
      assert.deepEqual(place(), { scope: "", name: "General" });
      assert.deepEqual(place(""), { scope: "", name: "General" });
    });

    it("is the server's name for a website that's two of the user's sites", async () => {
      server.saveChat("x");
      await chat().openConversation("x");
      await settle();
      assert.equal(place("a.example")!.name, "a.example", "not the first one in the list");
    });

    it("isn't known until the server has said, so the page doesn't guess from what it sent", async () => {
      server.slow = true;
      const sent = say("First", sentAs);
      await settle();
      assert.equal(place(), null);
      server.release();
      await sent;
    });

    it("both pages use it", () => {
      for (const file of ["../AiChatView.tsx", "../../minichat/MiniChatPanel.tsx"]) {
        const page = readFileSync(new URL(file, import.meta.url), "utf8");
        assert.match(page, /chatPlace\(chat, rowScope, properties\)/, file);
        assert.doesNotMatch(page, /brainScopeOf\(chat\.property\)/, file);
      }
    });
  });

  describe("any other problem starting", () => {
    it("still keeps the question in the chat, with what went wrong and Try again", async () => {
      server.refuse = { status: 500, error: "start_failed", message: "AI chat couldn't start working on that. Try again." };
      assert.equal(await say("First"), true);
      await settle();
      assert.deepEqual(words(), ["user: First", "assistant:  [AI chat couldn't start working on that. Try again.]"]);
      assert.equal(chat().busy, false);
    });
  });
});

describe("after the sending tests", () => {
  it("nothing had outlived its test, and no request was late", finish);
});
