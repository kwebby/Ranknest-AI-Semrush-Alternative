// "Always ask before any step that costs credits", end to end through X Master's chat: the legacy
// POST /api/ai/chat with `interactive: true` carries each card (with its run id), waits for POST
// /api/ai/runs/<id>/confirm (or …/choice, for a choice card) while the stream pings, and goes on
// with the user's answer; Stop
// declines; a caller that is not interactive still cannot ask, even with an older version's
// "spend without asking" row left in brain_prefs. The X research tools run from the REAL registry
// here (with a stand-in for the X data provider): each asks, a Skip never reaches the provider, and both
// count toward the paid-call cap.
// Same footing as the other files: a real PGlite in a scratch folder, scripted plans, no network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { pg, request, setScript, testToolbox, waitFor } from "./setup";

const runs = await import("../runs");
const { setRunLimitsForTests } = await import("../loop");
const { registryToolbox, setToolboxForTests } = await import("../toolbox");
const { turnOffFakeX, turnOnFakeX } = await import("@/lib/x/__tests__/fakeProvider");
const chatRoute = await import("../../../../app/api/ai/chat/route");
const confirmRoute = await import("../../../../app/api/ai/runs/[runId]/confirm/route");
const choiceRoute = await import("../../../../app/api/ai/runs/[runId]/choice/route");

const params = (runId: string) => ({ params: Promise.resolve({ runId }) });

/** What X Master's ChatPage sends (components/xmaster/ChatPage.tsx). */
const xBody = (content: string, extra: Record<string, unknown> = {}) => ({
  messages: [{ role: "user", content }],
  systemPrompt: "You are X Master.",
  kbProperty: "x:@kelmio",
  conversationId: `xchat-${content.replace(/\W+/g, "-").slice(0, 30)}`,
  useKb: false,
  useMemory: false,
  agent: true,
  noTools: false,
  interactive: true,
  ...extra,
});

type Item = { ping: true } | { data: Record<string, unknown> };

/** A legacy stream read as it arrives: its `data:` events and `: ping` comments, in order. */
function follow(res: Response) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const items: Item[] = [];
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
        if (block.startsWith(":")) items.push({ ping: true });
        else {
          const data = block
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .join("\n");
          if (data) items.push({ data: JSON.parse(data) });
        }
      }
    }
  })();
  const events = () => items.flatMap((i) => ("data" in i ? [i.data] : []));
  const ofType = (type: string) => events().filter((e) => e.type === type);
  const pings = () => items.filter((i) => "ping" in i).length;
  return { ended, events, ofType, pings };
}

type ConfirmFrame = { type: "confirm"; runId: string; confirm: { id: string; title: string; detail: string; spend: string; tool: string } };

async function nextCard(stream: ReturnType<typeof follow>, seen = 0): Promise<ConfirmFrame> {
  return (await waitFor(() => stream.ofType("confirm")[seen], `card ${seen + 1}`)) as unknown as ConfirmFrame;
}

const answer = (runId: string, confirmId: string, approve: boolean) =>
  confirmRoute.POST(request("POST", `/api/ai/runs/${runId}/confirm`, { json: { confirmId, approve } }), params(runId));

const headlines = (stream: ReturnType<typeof follow>) =>
  stream.ofType("tool_result").map((e) => (e.summary as { headline: string }).headline);

async function withLimits<T>(limits: Parameters<typeof setRunLimitsForTests>[0], fn: () => Promise<T>): Promise<T> {
  setRunLimitsForTests(limits);
  try {
    return await fn();
  } finally {
    setRunLimitsForTests(null);
  }
}

/* ───────────────────────────── interactive legacy stream ───────────────────────────── */

describe("X Master's chat shows the cards (interactive legacy stream)", () => {
  it("the stream names the run and carries the card; Approve on the run, and the tool spends", async () => {
    setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "Spent and done." }] });
    const stream = follow(await chatRoute.POST(request("POST", "/api/ai/chat", { json: xBody("look up keywords for me") })));
    const card = await nextCard(stream);
    const meta = stream.ofType("meta")[0] as { runId?: string };
    assert.match(meta.runId ?? "", /^run_[0-9a-f]{32}$/);
    assert.equal(card.runId, meta.runId);
    assert.deepEqual(
      { title: card.confirm.title, detail: card.confirm.detail, spend: card.confirm.spend, tool: card.confirm.tool },
      { title: "Look up 3 keywords", detail: "About 1 DataForSEO credit.", spend: "dataforseo", tool: "spend" },
    );
    // Nothing has been spent while the card waits, and the run says so.
    const run = runs.getLiveRun(card.runId)!;
    assert.equal(run.status, "waiting");
    assert.deepEqual(headlines(stream), []);

    const res = await answer(card.runId, card.confirm.id, true);
    assert.deepEqual(await res.json(), { ok: true });
    await stream.ended;
    assert.deepEqual(stream.ofType("confirmed"), [{ type: "confirmed", runId: card.runId, confirmId: card.confirm.id, approved: true }]);
    assert.deepEqual(headlines(stream), ["Spent 1 credit"]);
    assert.equal(stream.events().at(-1)!.type, "done");
    // Answered once: a second answer is refused.
    assert.equal((await answer(card.runId, card.confirm.id, true)).status, 409);
  });

  it("Skip: the tool skips, the stream says so, and the answer still comes", async () => {
    setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "Skipped it." }] });
    const stream = follow(await chatRoute.POST(request("POST", "/api/ai/chat", { json: xBody("skip this spend") })));
    const card = await nextCard(stream);
    await answer(card.runId, card.confirm.id, false);
    await stream.ended;
    assert.equal(stream.ofType("confirmed")[0].approved, false);
    assert.match(headlines(stream)[0], /^Skipped:/);
    assert.equal(stream.events().at(-1)!.type, "done");
  });

  it("stays open while the card waits (pings), and ends cleanly once answered", async () => {
    await withLimits({ keepAliveMs: 20 }, async () => {
      setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "ok" }] });
      const stream = follow(await chatRoute.POST(request("POST", "/api/ai/chat", { json: xBody("wait a little on the card") })));
      const card = await nextCard(stream);
      const before = stream.pings();
      await waitFor(() => stream.pings() >= before + 3, "pings while the card waits");
      await answer(card.runId, card.confirm.id, true);
      await stream.ended;
      assert.equal(stream.events().at(-1)!.type, "done");
      // Ended means ended: no ping goes out after the close (an enqueue would throw into nothing).
      const after = stream.pings();
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(stream.pings(), after);
    });
  });

  it("Stop (the request closes) while the card waits: the run is cancelled and nothing is spent", async () => {
    setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "never" }] });
    const controller = new AbortController();
    const req = new NextRequest(request("POST", "/api/ai/chat", { json: xBody("stop at the card") }), { signal: controller.signal });
    const stream = follow(await chatRoute.POST(req));
    const card = await nextCard(stream);
    const run = runs.getLiveRun(card.runId)!;
    controller.abort();
    await run.finished;
    assert.equal(run.status, "cancelled");
    assert.equal(run.confirms.size, 0, "the open question was settled (declined)");
    assert.ok(!run.events.some((e) => e.type === "step" && e.step.detail === "Spent 1 credit"));
    assert.equal((await answer(card.runId, card.confirm.id, true)).status, 409, "too late to approve");
  });

  it("a caller that is not interactive still cannot ask, even with an older version's 'spend without asking' row", async () => {
    const db = (await pg())!;
    await db.query(
      `INSERT INTO brain_prefs (key, value) VALUES ('ai.spend_without_asking', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify({ dataforseo: true, ai: true, image: true, quota: true, x: true })],
    );
    try {
      setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "Could not." }] });
      const t0 = Date.now();
      const stream = follow(await chatRoute.POST(request("POST", "/api/ai/chat", { json: xBody("spend without cards", { interactive: false }) })));
      await stream.ended;
      assert.ok(Date.now() - t0 < 2000, "refused at once, no wait");
      assert.equal(stream.ofType("confirm").length, 0);
      assert.equal((stream.ofType("meta")[0] as { runId?: string }).runId, undefined);
      assert.deepEqual(headlines(stream), ["Not run: Look up 3 keywords — it uses DataForSEO credits and this chat cannot ask the user first."]);
    } finally {
      await db.query("DELETE FROM brain_prefs WHERE key = 'ai.spend_without_asking'");
    }
  });
});

describe("X Master's chat shows the choice cards too (interactive legacy stream)", () => {
  type ChoiceFrame = { type: "choice"; runId: string; choice: { id: string; title: string; fields: { key: string }[] } };
  const pick = (runId: string, body: Record<string, unknown>) =>
    choiceRoute.POST(request("POST", `/api/ai/runs/${runId}/choice`, { json: body }), params(runId));

  it("the stream carries the card with its run; the answer on the run reaches the tool and comes back as `chosen`", async () => {
    setScript({ rounds: [{ tools: [{ name: "pick" }] }, { text: "Set up." }] });
    const stream = follow(await chatRoute.POST(request("POST", "/api/ai/chat", { json: xBody("make a carousel for x") })));
    const card = (await waitFor(() => stream.ofType("choice")[0], "the choice card")) as unknown as ChoiceFrame;
    const meta = stream.ofType("meta")[0] as { runId?: string };
    assert.equal(card.runId, meta.runId);
    assert.equal(card.choice.title, "Set up your carousel");
    assert.deepEqual(card.choice.fields.map((f) => f.key), ["template", "brand", "colors"]);
    assert.equal(runs.getLiveRun(card.runId)!.status, "waiting");
    assert.deepEqual(headlines(stream), []);

    assert.equal((await pick(card.runId, { choiceId: card.choice.id, values: { template: "calm" } })).status, 200);
    await stream.ended;
    assert.deepEqual(stream.ofType("chosen"), [
      { type: "chosen", runId: card.runId, choiceId: card.choice.id, values: { template: "calm", brand: "kelmio", colors: "brand" } },
    ]);
    assert.deepEqual(headlines(stream), ["Picked calm · kelmio · brand"]);
    assert.equal(stream.events().at(-1)!.type, "done");
    assert.equal((await pick(card.runId, { choiceId: card.choice.id, values: { template: "bold" } })).status, 409);
  });

  it("Cancel: `chosen` with null, and the tool says the user did not choose", async () => {
    setScript({ rounds: [{ tools: [{ name: "pick" }] }, { text: "Fine." }] });
    const stream = follow(await chatRoute.POST(request("POST", "/api/ai/chat", { json: xBody("cancel the carousel card") })));
    const card = (await waitFor(() => stream.ofType("choice")[0], "the choice card")) as unknown as ChoiceFrame;
    await pick(card.runId, { choiceId: card.choice.id, values: {}, cancel: true });
    await stream.ended;
    assert.equal(stream.ofType("chosen")[0].values, null);
    assert.deepEqual(headlines(stream), ["Not started: Set up your carousel — the user did not choose."]);
  });

  it("Stop (the request closes) while the card waits: cancelled, nothing chosen", async () => {
    setScript({ rounds: [{ tools: [{ name: "pick" }] }, { text: "never" }] });
    const controller = new AbortController();
    const req = new NextRequest(request("POST", "/api/ai/chat", { json: xBody("stop at the carousel card") }), { signal: controller.signal });
    const stream = follow(await chatRoute.POST(req));
    const card = (await waitFor(() => stream.ofType("choice")[0], "the choice card")) as unknown as ChoiceFrame;
    const run = runs.getLiveRun(card.runId)!;
    controller.abort();
    await run.finished;
    assert.equal(run.status, "cancelled");
    assert.equal(run.choices.size, 0);
    assert.equal((await pick(card.runId, { choiceId: card.choice.id, values: { template: "calm" } })).status, 409);
  });
});

/* ───────────────────────────── X research from the real registry ───────────────────────────── */

describe("X research asks first and counts toward the cap (real registry tools)", () => {
  it("x_search and x_account_posts each show a card: Approve reaches the provider once, Skip never does; both are paid calls", async () => {
    const searched: unknown[] = [];
    const read: unknown[] = [];
    turnOnFakeX({
      search: async (opts) => {
        searched.push(opts);
        return {
          items: [{ id: "t1", source: "x", title: "Post", subtitle: "@someone", snippet: "AI SEO is changing", stats: { likes: 10, retweets: 2, replies: 1 } }],
          nextCursor: null,
          hasNext: false,
        } as never;
      },
      getUserPosts: async (opts) => {
        read.push(opts);
        return { posts: [], nextCursor: null, hasNext: false } as never;
      },
    });
    setToolboxForTests(registryToolbox);
    try {
      await withLimits({ maxPaidCalls: 2 }, async () => {
        setScript({
          rounds: [
            { tools: [{ name: "x_search", args: { query: "ai seo" } }] },
            { tools: [{ name: "x_account_posts", args: { handle: "@kelmio" } }] },
            { tools: [{ name: "x_search", args: { query: "geo" } }] },
            { text: "Done." },
          ],
        });
        const stream = follow(await chatRoute.POST(request("POST", "/api/ai/chat", { json: xBody("research X for me") })));
        const first = await nextCard(stream);
        assert.deepEqual(
          { title: first.confirm.title, spend: first.confirm.spend, tool: first.confirm.tool },
          { title: "Search X for “ai seo”", spend: "x", tool: "x_search" },
        );
        assert.equal(searched.length, 0, "nothing searched before the answer");
        await answer(first.runId, first.confirm.id, true);

        const second = await nextCard(stream, 1);
        assert.deepEqual(
          { title: second.confirm.title, spend: second.confirm.spend, tool: second.confirm.tool },
          { title: "Read @kelmio's recent X posts", spend: "x", tool: "x_account_posts" },
        );
        await answer(second.runId, second.confirm.id, false);
        await stream.ended;

        assert.equal(stream.ofType("confirm").length, 2, "the third call met the cap before asking");
        assert.equal(searched.length, 1);
        assert.deepEqual(searched[0], { query: "ai seo", type: "Top", limit: 10 });
        assert.equal(read.length, 0, "a Skip never reaches the provider");
        const [ran, skipped, capped] = headlines(stream);
        assert.equal(ran, "Searched X for “ai seo” — 1 posts");
        assert.equal(skipped, "Skipped: Read @kelmio's recent X posts — the user did not approve it.");
        assert.match(capped, /^Not run: this answer already made 2 calls that spend credits/);
        assert.equal(stream.events().at(-1)!.type, "done");
      });
    } finally {
      setToolboxForTests(testToolbox);
      turnOffFakeX();
    }
  });
});
