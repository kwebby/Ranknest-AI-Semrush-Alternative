// X Master's drafts tools through the real loop and the real registry (lib/ai/tools/xdrafts.ts):
// offered in X Master chats only (loop.ts X_CHAT_TOOLS), and saving a draft the model wrote and
// scored asks nothing, while saving one after the answer read the account's posts (outside text)
// waits for the user's approval card (loop.ts NO_OUTSIDE_TEXT, ctx.turn.outside()).
// Same footing as the other files here: a real PGlite in a scratch folder, scripted plans, no network.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { chatgpt, readSseBody, request, setScript, testToolbox, waitFor } from "./setup";

const runs = await import("../runs");
const { registryToolbox, setToolboxForTests } = await import("../toolbox");
const { XDRAFTS_META } = await import("@/lib/ai/tools/meta/xdrafts");
const { saveProfile, listDrafts } = await import("@/lib/x/profiles");
const runsRoute = await import("../../../../app/api/ai/runs/route");
const chatRoute = await import("../../../../app/api/ai/chat/route");
const choiceRoute = await import("../../../../app/api/ai/runs/[runId]/choice/route");

const X = "x:@kelmio";
await saveProfile(X, { name: "Kelmio", handle: "kelmio", niche: "technical SEO" });

const toolNames = (call: { tools?: { function: { name: string } }[] }) => (call.tools ?? []).map((t) => t.function.name);

let chats = 0;
/** What X Master's ChatPage sends (components/xmaster/ChatPage.tsx). */
const xBody = (content: string) => ({
  messages: [{ role: "user", content }],
  systemPrompt: "You are X Master.",
  kbProperty: X,
  conversationId: `xdrafts-chat-${++chats}`,
  useKb: false,
  useMemory: false,
  agent: true,
  noTools: false,
  interactive: true,
});

/** A legacy stream read as it arrives: its `data:` events, in order. */
function follow(res: Response) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: Record<string, unknown>[] = [];
  let buffer = "";
  const ended = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const data = block
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .join("\n");
        if (data) events.push(JSON.parse(data));
      }
    }
  })();
  return { ended, ofType: (type: string) => events.filter((e) => e.type === type) };
}

const draftTexts = async () => (await listDrafts(X, 500)).map((d) => d.tweets.map((t) => t.text).join(" / "));

describe("X Master's drafts tools in the loop (real registry)", () => {
  before(() => setToolboxForTests(registryToolbox));
  after(() => setToolboxForTests(testToolbox));

  it("are offered in an X Master chat and never in a website chat", async () => {
    setScript({ rounds: [{ text: "hi" }] });
    let at = chatgpt.calls.length;
    const res = await runsRoute.POST(request("POST", "/api/ai/runs", { json: { surface: "chat", useMemory: false, message: { content: "plan my X posts for the week" } } }));
    const { runId } = (await res.json()) as { runId: string };
    await runs.getLiveRun(runId)!.finished;
    const site = toolNames(chatgpt.calls[at]);
    assert.ok(site.length > 20, "the website chat got the catalogue");
    for (const m of XDRAFTS_META) assert.ok(!site.includes(m.name), `${m.name} stays out of a website chat`);
    assert.ok(site.includes("brand_voice_read") && site.includes("brand_lint"), "Brand Voice tools are not X-only");

    setScript({ rounds: [{ text: "hi" }] });
    at = chatgpt.calls.length;
    await readSseBody(await chatRoute.POST(request("POST", "/api/ai/chat", { json: xBody("plan my week") })));
    const x = toolNames(chatgpt.calls[at]);
    for (const m of XDRAFTS_META) assert.ok(x.includes(m.name), `${m.name} offered in X Master`);
  });

  it("a draft written, scored and saved in one answer is saved with no card", async () => {
    setScript({
      rounds: [
        { tools: [{ name: "x_score_draft", args: { text: "Fix internal links before buying backlinks." } }] },
        { tools: [{ name: "x_save_draft", args: { tweets: ["Fix internal links before buying backlinks."] } }] },
        { text: "Saved as a draft." },
      ],
    });
    const stream = follow(await chatRoute.POST(request("POST", "/api/ai/chat", { json: xBody("write a post about links, score it and save it") })));
    await stream.ended;
    assert.equal(stream.ofType("choice").length, 0, "no card");
    assert.ok((await draftTexts()).includes("Fix internal links before buying backlinks."));
  });

  it("after the answer read the account's posts, the save waits for the user's approval", async () => {
    setScript({
      rounds: [
        { tools: [{ name: "x_my_posts", args: {} }] },
        { tools: [{ name: "x_save_draft", args: { tweets: ["A post shaped like my best one."] } }] },
        { text: "Saved." },
      ],
    });
    const stream = follow(await chatRoute.POST(request("POST", "/api/ai/chat", { json: xBody("look at my posts and save a draft like my best one") })));
    const card = (await waitFor(() => stream.ofType("choice")[0], "the approval card")) as { runId: string; choice: { id: string; title: string; preview?: { markdown: string } } };
    assert.equal(card.choice.title, "Save this X draft for @kelmio?");
    assert.equal(card.choice.preview?.markdown, "A post shaped like my best one.");
    assert.ok(!(await draftTexts()).includes("A post shaped like my best one."), "nothing saved before the answer");
    const answered = await choiceRoute.POST(
      request("POST", `/api/ai/runs/${card.runId}/choice`, { json: { choiceId: card.choice.id, values: { decision: "approve" } } }),
      { params: Promise.resolve({ runId: card.runId }) },
    );
    assert.equal(answered.status, 200);
    await stream.ended;
    assert.ok((await draftTexts()).includes("A post shaped like my best one."));
  });
});
