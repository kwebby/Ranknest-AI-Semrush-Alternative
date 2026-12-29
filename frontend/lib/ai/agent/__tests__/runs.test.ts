// Runs end to end against a real PGlite and the scripted ChatGPT-shaped fake plan: lifecycle and
// seq replay from any point, two subscribers, Stop mid-tool, confirms (approve, decline, timeout,
// and every spend asking again), choice cards (answer, Cancel, timeout, Stop, values checked
// against the card), the budget caps ending in an answer round, the conversation the server saves
// at each stage, the one-run-per-conversation rule, and history to the model.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { chatgpt, pg, PICK_CHOICE, probe, request, setScript, typesOf, waitFor } from "./setup";
import type { RunChoice, RunEvent, StartRunBody } from "../protocol";
import type { ToolContext, ToolResult } from "@/lib/ai/tools/types";

const runs = await import("../runs");
const { setRunLimitsForTests } = await import("../loop");
const { loadConversation, conversationSaved } = await import("../conversation");
const { PROPERTY_LIST_CACHE_KEY } = await import("@/lib/gsc/store");
const runsRoute = await import("../../../../app/api/ai/runs/route");
const runRoute = await import("../../../../app/api/ai/runs/[runId]/route");
const eventsRoute = await import("../../../../app/api/ai/runs/[runId]/events/route");
const confirmRoute = await import("../../../../app/api/ai/runs/[runId]/confirm/route");
const choiceRoute = await import("../../../../app/api/ai/runs/[runId]/choice/route");
const kit = await import("@/lib/ai/tools/kit");

const params = (runId: string) => ({ params: Promise.resolve({ runId }) });

async function start(body: Partial<StartRunBody> & { message: StartRunBody["message"] }) {
  const res = await runsRoute.POST(request("POST", "/api/ai/runs", { json: { surface: "chat", useMemory: false, ...body } }));
  const json = (await res.json()) as { runId: string; conversationId: string; error?: string };
  assert.equal(res.status, 200, JSON.stringify(json));
  const run = runs.getLiveRun(json.runId);
  assert.ok(run, "the run is live right after POST");
  return { ...json, run: run! };
}

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) =>
  events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);

describe("run lifecycle", () => {
  it("runs a tool round and an answer round, with steps, rounds and a terminal event", async () => {
    setScript({ rounds: [{ text: "Let me check.", tools: [{ name: "echo", args: { text: "hi" } }] }, { text: "The answer is **42**." }] });
    const { run, conversationId } = await start({ message: { content: "what is the answer" } });
    await run.finished;
    const events = run.events;
    assert.deepEqual(typesOf(events), [
      "run:running",
      "content",
      "step:running",
      "step:done",
      "content",
      "run:done",
    ]);
    // seq: 1..N, strictly increasing, no gaps, every event stamped.
    events.forEach((e, i) => {
      assert.equal(e.seq, i + 1);
      assert.ok(!Number.isNaN(Date.parse(e.at)));
    });
    const content = ofType(events, "content");
    assert.deepEqual(content.map((c) => [c.round, c.delta]), [[0, "Let me check."], [1, "The answer is **42**."]]);
    const step = ofType(events, "step").at(-1)!.step;
    assert.equal(step.tool, "echo");
    assert.equal(step.label, "Echo"); // `text` is not a subject key
    assert.equal(step.detail, "Echoed hi"); // stepDetailFrom(summary)
    assert.equal(ofType(events, "run")[0].conversationId, conversationId);
    // The tool got the run's id, its signal and a reporter.
    const call = probe.calls.at(-1)!;
    assert.equal(call.ctx.runId, run.id);
    assert.equal(call.ctx.conversationId, conversationId);
    assert.ok(call.ctx.signal instanceof AbortSignal);
    assert.equal(typeof call.ctx.report?.confirm, "function");
    // The model was told the tool's result as JSON, in a `tool` message.
    const second = chatgpt.calls.at(-1)!;
    const toolMsg = second.messages.find((m) => m.role === "tool");
    assert.ok(toolMsg && String(toolMsg.content).includes("echo:hi"));
    // Every call may write the full answer (4 000 tokens; the old route capped at 2 048).
    assert.equal(second.maxTokens, 4000);
  });

  it("replays from any point: every `after` gives exactly the events after it, live or stored", async () => {
    setScript({ rounds: [{ text: "One.", tools: [{ name: "echo", args: { text: "a" } }] }, { text: "Two." }] });
    const { run } = await start({ message: { content: "replay me" } });
    await run.finished;
    const all = run.events;
    for (let after = 0; after <= all.length; after++) {
      const { replay } = runs.follow(run, after, () => undefined);
      assert.deepEqual(replay.map((e) => e.seq), all.filter((e) => e.seq > after).map((e) => e.seq));
    }
    // Through the SSE route: frames carry `id: <seq>` and the stream ends after the terminal event.
    const res = await eventsRoute.GET(request("GET", `/api/ai/runs/${run.id}/events?after=2`), params(run.id));
    assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
    const frames = await (await import("./setup")).readSseBody(res);
    assert.deepEqual(frames.map((f) => f.id), all.slice(2).map((e) => e.seq));
    assert.deepEqual(frames.map((f) => (f.data as RunEvent).seq), all.slice(2).map((e) => e.seq));
    // Caller already has the end: 204, which also stops an EventSource from reconnecting.
    const none = await eventsRoute.GET(request("GET", `/api/ai/runs/${run.id}/events?after=${all.length}`), params(run.id));
    assert.equal(none.status, 204);
    // Last-Event-ID works when ?after is absent.
    const resumed = await eventsRoute.GET(request("GET", `/api/ai/runs/${run.id}/events`, { headers: { "last-event-id": String(all.length - 1) } }), params(run.id));
    assert.deepEqual((await (await import("./setup")).readSseBody(resumed)).map((f) => f.id), [all.length]);

    // Out of memory (evicted / an earlier session): replayed from chat_runs — no content deltas there.
    await waitFor(async () => {
      const db = await pg();
      const { rows } = await db!.query<{ status: string }>("SELECT status FROM chat_runs WHERE id = $1", [run.id]);
      return rows[0]?.status === "done";
    }, "the stored copy to say done");
    runs.resetRunsForTests();
    const stored = await eventsRoute.GET(request("GET", `/api/ai/runs/${run.id}/events?after=0`), params(run.id));
    const storedFrames = (await (await import("./setup")).readSseBody(stored)).map((f) => f.data as RunEvent);
    // No content deltas, and each step in its newest state only (its "running" event is superseded).
    const lastOfStep = new Map(all.filter((e) => e.type === "step").map((e) => [(e as Extract<RunEvent, { type: "step" }>).step.id, e.seq]));
    assert.deepEqual(
      storedFrames.map((e) => e.seq),
      all.filter((e) => e.type !== "content" && (e.type !== "step" || lastOfStep.get(e.step.id) === e.seq)).map((e) => e.seq),
    );
    assert.ok(!storedFrames.some((e) => e.type === "step" && e.step.status === "running"));
    assert.equal(storedFrames.at(-1)!.type, "run");
    const summary = await (await runRoute.GET(request("GET", `/api/ai/runs/${run.id}`), params(run.id))).json();
    assert.equal(summary.run.status, "done");
    assert.equal(summary.run.lastSeq, all.length);
  });

  it("two subscribers see the same events, one from the start and one joining mid-run", async () => {
    setScript({ rounds: [{ text: "abcdefghij", chunk: 2, delayMs: 15, tools: [{ name: "echo", args: { text: "x" } }] }, { text: "klmnopqrst", chunk: 2, delayMs: 15 }] });
    const { run } = await start({ message: { content: "two subscribers" } });
    const a: RunEvent[] = [];
    const subA = runs.follow(run, 0, (e) => a.push(e));
    a.unshift(...subA.replay);
    await waitFor(() => run.events.some((e) => e.type === "step"), "the tool step");
    const joinedAt = run.events.length;
    const b: RunEvent[] = [];
    const subB = runs.follow(run, joinedAt - 3, (e) => b.push(e));
    b.unshift(...subB.replay);
    await run.finished;
    assert.deepEqual(a.map((e) => e.seq), run.events.map((e) => e.seq));
    assert.deepEqual(b.map((e) => e.seq), run.events.slice(joinedAt - 3).map((e) => e.seq));
    assert.deepEqual(b, run.events.slice(joinedAt - 3));
    // Listeners are dropped once the run ends.
    assert.equal(run.listeners.size, 0);
  });

  it("GET ?active=1 lists the working run with its live line, and not after it ends", async () => {
    setScript({ rounds: [{ tools: [{ name: "gate" }] }, { text: "Opened." }] });
    const { run, conversationId } = await start({ message: { content: "wait at the gate" } });
    await waitFor(() => run.events.some((e) => e.type === "step"), "the gate step");
    const res = await runsRoute.GET(request("GET", `/api/ai/runs?active=1&conversationId=${conversationId}`));
    const { runs: active } = (await res.json()) as { runs: { runId: string; status: string; statusText?: string; lastSeq: number }[] };
    assert.equal(active.length, 1);
    assert.equal(active[0].runId, run.id);
    assert.equal(active[0].status, "running");
    assert.equal(active[0].statusText, "Gate");
    assert.equal(active[0].lastSeq, run.seq);
    probe.openGate();
    await run.finished;
    const after = (await (await runsRoute.GET(request("GET", "/api/ai/runs?active=1"))).json()) as { runs: unknown[] };
    assert.equal(after.runs.length, 0);
  });
});

describe("Stop", () => {
  it("aborts the tool's signal mid-tool and ends cancelled at once, even if the tool ignores it", async () => {
    setScript({ rounds: [{ text: "Looking.", tools: [{ name: "stubborn" }] }, { text: "never" }] });
    const { run, conversationId } = await start({ message: { content: "stop me" } });
    await waitFor(() => probe.calls.at(-1)?.name === "stubborn" && probe.calls.at(-1)!.ctx.runId === run.id, "the stubborn tool to start");
    const ctx = probe.calls.at(-1)!.ctx;
    assert.equal(ctx.signal?.aborted, false);
    const t0 = Date.now();
    const res = await runRoute.DELETE(request("DELETE", `/api/ai/runs/${run.id}`), params(run.id));
    assert.deepEqual(await res.json(), { ok: true, status: "cancelled" });
    assert.ok(Date.now() - t0 < 1000, "Stop did not wait for the tool");
    assert.equal(ctx.signal?.aborted, true);
    const last = run.events.at(-1)!;
    assert.ok(last.type === "run" && last.status === "cancelled");
    const step = ofType(run.events, "step").at(-1)!.step;
    assert.equal(step.status, "error");
    assert.equal(step.detail, "Stopped");
    // Nothing after the terminal event, even when the tool later reports.
    ctx.report?.status("late line");
    assert.equal(run.events.at(-1), last);
    await conversationSaved(conversationId);
    const saved = await loadConversation(conversationId);
    const msg = saved!.conversation.messages.at(-1)!;
    assert.equal(msg.runStatus, "cancelled");
    assert.equal(msg.narration ?? msg.content, "Looking.");
    // Stopping again is harmless.
    assert.deepEqual(await (await runRoute.DELETE(request("DELETE", `/api/ai/runs/${run.id}`), params(run.id))).json(), { ok: true, status: "cancelled" });
  });

  it("while the answer streams, chat_runs keeps last_seq current (content itself is never stored)", async () => {
    setScript({ rounds: [{ text: "x".repeat(60), chunk: 1, delayMs: 30 }] });
    const { run } = await start({ message: { content: "stream for a while" } });
    await new Promise((r) => setTimeout(r, 1300));
    const db = (await pg())!;
    const row = (await db.query<{ last_seq: number; events: RunEvent[] }>("SELECT last_seq, events FROM chat_runs WHERE id = $1", [run.id])).rows[0];
    assert.ok(row.last_seq > 10, `last_seq ${row.last_seq} kept up with ${run.seq}`);
    assert.ok(!row.events.some((e) => e.type === "content"));
    await runs.cancelRun(run.id);
  });

  it("aborts the model call too", async () => {
    setScript({ rounds: [{ text: "a slow answer that never ends", chunk: 1, delayMs: 50 }] });
    const { run } = await start({ message: { content: "slow model" } });
    await waitFor(() => run.events.some((e) => e.type === "content"), "the first delta");
    await runs.cancelRun(run.id);
    assert.equal(run.status, "cancelled");
    assert.equal(chatgpt.calls.at(-1)!.signal?.aborted, true);
  });

  it("404 for an unknown run", async () => {
    const res = await runRoute.DELETE(request("DELETE", "/api/ai/runs/run_0123456789abcdef"), params("run_0123456789abcdef"));
    assert.equal(res.status, 404);
  });
});

describe("confirms", () => {
  async function untilConfirm(run: { events: RunEvent[] }) {
    const ev = await waitFor(() => ofType(run.events, "confirm").at(-1), "a confirm card");
    return ev.confirm;
  }

  it("approve: the run waits (status waiting), then spends and carries on", async () => {
    setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "Here are the keywords." }] });
    const { run, conversationId } = await start({ message: { content: "spend please" } });
    const confirm = await untilConfirm(run);
    assert.equal(confirm.spend, "dataforseo");
    assert.equal(confirm.tool, "spend");
    assert.equal(confirm.title, "Look up 3 keywords");
    assert.equal(run.status, "waiting");
    // The saved stub says it is waiting, and chat_runs mirrors it.
    await conversationSaved(conversationId);
    assert.equal((await loadConversation(conversationId))!.conversation.messages.at(-1)!.runStatus, "waiting");
    const res = await confirmRoute.POST(request("POST", `/api/ai/runs/${run.id}/confirm`, { json: { confirmId: confirm.id, approve: true } }), params(run.id));
    assert.deepEqual(await res.json(), { ok: true });
    await run.finished;
    assert.deepEqual(typesOf(run.events), [
      "run:running",
      "step:running",
      "confirm",
      "run:waiting",
      "confirmed",
      "run:running",
      "step:done",
      "content",
      "run:done",
    ]);
    assert.equal(ofType(run.events, "confirmed")[0].approved, true);
    assert.equal(ofType(run.events, "step").at(-1)!.step.detail, "Spent 1 credit");
    // Answering twice: 409.
    const again = await confirmRoute.POST(request("POST", `/api/ai/runs/${run.id}/confirm`, { json: { confirmId: confirm.id, approve: true } }), params(run.id));
    assert.equal(again.status, 409);
  });

  it("decline: the tool skips, the step says skipped, the run still answers", async () => {
    setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "Skipped the lookup." }] });
    const { run, conversationId } = await start({ message: { content: "decline it" } });
    const confirm = await untilConfirm(run);
    // While it waits, the saved stub already holds the question, unanswered.
    await conversationSaved(conversationId);
    assert.deepEqual((await loadConversation(conversationId))!.conversation.messages.at(-1)!.confirms, [{ confirm, approved: null }]);
    assert.equal(await runs.answerConfirm(run.id, confirm.id, false), "ok");
    await run.finished;
    assert.equal(ofType(run.events, "confirmed")[0].approved, false);
    const step = ofType(run.events, "step").at(-1)!.step;
    assert.equal(step.status, "skipped");
    assert.equal(run.status, "done");
    // A reload still says "You skipped": the answer is on the saved turn, not only in the events.
    await conversationSaved(conversationId);
    assert.deepEqual((await loadConversation(conversationId))!.conversation.messages.at(-1)!.confirms, [{ confirm, approved: false }]);
  });

  it("a declined extra the tool does without: the step is done (it did its work), not skipped", async () => {
    setScript({ rounds: [{ tools: [{ name: "optional_spend" }] }, { text: "Made it without images." }] });
    const { run } = await start({ message: { content: "make a carousel" } });
    const confirm = await untilConfirm(run);
    assert.equal(await runs.answerConfirm(run.id, confirm.id, false), "ok");
    await run.finished;
    const step = ofType(run.events, "step").at(-1)!.step;
    assert.equal(step.status, "done");
    assert.equal(step.detail, "Made the carousel without images");
    // The tool that skips on a no still reads skipped (the "decline" case above).
  });

  it("Stop while a confirm waits: nothing spends, and the saved turn reads the question as declined", async () => {
    setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "never" }] });
    const { run, conversationId } = await start({ message: { content: "stop at the card" } });
    const confirm = await untilConfirm(run);
    await runs.cancelRun(run.id);
    assert.equal(run.status, "cancelled");
    await conversationSaved(conversationId);
    const msg = (await loadConversation(conversationId))!.conversation.messages.at(-1)!;
    assert.equal(msg.runStatus, "cancelled");
    assert.deepEqual(msg.confirms, [{ confirm, approved: false }]);
    assert.ok(!ofType(run.events, "step").some((e) => e.step.detail === "Spent 1 credit"));
  });

  it("timeout: unanswered is declined", async () => {
    setRunLimitsForTests({ confirmTimeoutMs: 40 });
    try {
      setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "Nobody answered." }] });
      const { run } = await start({ message: { content: "nobody answers" } });
      await run.finished;
      assert.equal(ofType(run.events, "confirmed")[0].approved, false);
      assert.equal(ofType(run.events, "step").at(-1)!.step.status, "skipped");
    } finally {
      setRunLimitsForTests(null);
    }
  });

  it("the confirm's wait is not part of the time budget", async () => {
    setRunLimitsForTests({ budgetMs: 150 });
    try {
      setScript({ rounds: [{ tools: [{ name: "spend" }] }, { tools: [{ name: "echo", args: { text: "after" } }] }, { text: "Done in budget." }] });
      const { run } = await start({ message: { content: "slow user" } });
      const confirm = await untilConfirm(run);
      await new Promise((r) => setTimeout(r, 250)); // longer than the whole budget
      await runs.answerConfirm(run.id, confirm.id, true);
      await run.finished;
      // The echo round still ran: the budget had not been spent by waiting on the user.
      assert.ok(ofType(run.events, "step").some((e) => e.step.tool === "echo" && e.step.status === "done"));
      assert.ok(run.clock.spentMs < 150, `spent ${run.clock.spentMs} ms`);
    } finally {
      setRunLimitsForTests(null);
    }
  });

  it("an answer covers one card: a `remember` an older window sends is ignored, and the next spend asks again", async () => {
    setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "ok" }] });
    const first = await start({ message: { content: "remember my answer" } });
    const confirm = await untilConfirm(first.run);
    const res = await confirmRoute.POST(
      request("POST", `/api/ai/runs/${first.run.id}/confirm`, { json: { confirmId: confirm.id, approve: true, remember: true } }),
      params(first.run.id),
    );
    assert.deepEqual(await res.json(), { ok: true });
    await first.run.finished;
    assert.equal(ofType(first.run.events, "step").at(-1)!.step.detail, "Spent 1 credit");
    // Nothing was saved for later: no row in brain_prefs, and the next run asks again.
    const db = (await pg())!;
    assert.equal((await db.query("SELECT 1 FROM brain_prefs WHERE key = 'ai.spend_without_asking'")).rows.length, 0);

    setScript({ rounds: [{ tools: [{ name: "spend" }, { name: "spend" }] }, { text: "ok" }] });
    const second = await start({ message: { content: "spend twice now" } });
    const a = await untilConfirm(second.run);
    await runs.answerConfirm(second.run.id, a.id, true);
    const b = await waitFor(() => ofType(second.run.events, "confirm").find((e) => e.confirm.id !== a.id), "the second card");
    await runs.answerConfirm(second.run.id, b.confirm.id, true);
    await second.run.finished;
    assert.equal(ofType(second.run.events, "confirm").length, 2, "one card per spend, even of the same kind in the same answer");
  });

  it("a kind an older version stored as 'spend without asking' still shows its card", async () => {
    // What an older version saved when the user turned every switch on (or ticked "Don't ask again").
    const db = (await pg())!;
    await db.query(
      `INSERT INTO brain_prefs (key, value) VALUES ('ai.spend_without_asking', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify({ dataforseo: true, ai: true, image: true, quota: true, x: true })],
    );
    try {
      setScript({ rounds: [{ tools: [{ name: "spend" }] }, { text: "Asked anyway." }] });
      const { run } = await start({ message: { content: "spend with the old switch on" } });
      const confirm = await untilConfirm(run);
      assert.equal(confirm.spend, "dataforseo");
      assert.equal(run.status, "waiting");
      assert.ok(!ofType(run.events, "step").some((e) => e.step.detail === "Spent 1 credit"), "nothing spent before the answer");
      await runs.answerConfirm(run.id, confirm.id, false);
      await run.finished;
      assert.equal(ofType(run.events, "step").at(-1)!.step.status, "skipped");
    } finally {
      await db.query("DELETE FROM brain_prefs WHERE key = 'ai.spend_without_asking'");
    }
  });

  it("a tool run without a reporter is not allowed to spend (the tool's own rule)", async () => {
    const { testToolbox } = await import("./setup");
    const res = await testToolbox.run("spend", {}, { siteUrl: null, property: null, demo: false });
    assert.match(res.summary.headline, /Skipped/);
  });
});

describe("choice cards", () => {
  async function untilChoice(run: { events: RunEvent[] }) {
    const ev = await waitFor(() => ofType(run.events, "choice").at(-1), "a choice card");
    return ev.choice;
  }
  const choose = (runId: string, body: Record<string, unknown>) =>
    choiceRoute.POST(request("POST", `/api/ai/runs/${runId}/choice`, { json: body }), params(runId));

  it("waits on the card (saved with values null), and the user's answer resumes the tool", async () => {
    setScript({ rounds: [{ tools: [{ name: "pick" }] }, { text: "Made it." }] });
    const { run, conversationId } = await start({ message: { content: "make me a carousel" } });
    const choice = await untilChoice(run);
    assert.match(choice.id, /^ch_[A-Za-z0-9]{16}$/);
    assert.equal(choice.tool, "pick");
    assert.equal(choice.title, "Set up your carousel");
    assert.deepEqual(choice.fields.map((f) => [f.key, f.kind, f.default]), [
      ["template", "gallery", "bold"],
      ["brand", "brand", "kelmio"],
      ["colors", "palette", "brand"],
    ]);
    assert.equal(run.status, "waiting");
    // The live line asks for the choice, for a window that only lists runs.
    const listed = (await (await runsRoute.GET(request("GET", `/api/ai/runs?active=1&conversationId=${conversationId}`))).json()) as {
      runs: { statusText?: string }[];
    };
    assert.equal(listed.runs[0].statusText, "Waiting for your choice: Set up your carousel");
    // The saved stub holds the card, unanswered, so a reload knows a choice is waiting.
    await conversationSaved(conversationId);
    const stub = (await loadConversation(conversationId))!.conversation.messages.at(-1)!;
    assert.equal(stub.runStatus, "waiting");
    assert.deepEqual(stub.choices, [{ choice, values: null }]);

    const res = await choose(run.id, { choiceId: choice.id, values: { template: "calm", colors: "custom:#AABBCC,#112233" } });
    assert.deepEqual(await res.json(), { ok: true });
    await run.finished;
    assert.deepEqual(typesOf(run.events), [
      "run:running",
      "step:running",
      "choice",
      "run:waiting",
      "chosen",
      "run:running",
      "step:done",
      "content",
      "run:done",
    ]);
    // The whole answer: what was left out kept its default, custom colours in one spelling.
    const values = { template: "calm", colors: "custom:#aabbcc,#112233", brand: "kelmio" };
    assert.deepEqual(ofType(run.events, "chosen")[0], { ...ofType(run.events, "chosen")[0], choiceId: choice.id, values });
    assert.equal(ofType(run.events, "step").at(-1)!.step.detail, "Picked calm · kelmio · custom:#aabbcc,#112233");
    // A reload reads the answer from the saved turn.
    await conversationSaved(conversationId);
    assert.deepEqual((await loadConversation(conversationId))!.conversation.messages.at(-1)!.choices, [{ choice, values }]);
    // Answered once: a second answer is refused.
    assert.equal((await choose(run.id, { choiceId: choice.id, values: { template: "bold" } })).status, 409);
  });

  it("refuses a value the card did not offer or a key it did not ask (400), and the card keeps waiting", async () => {
    setScript({ rounds: [{ tools: [{ name: "pick" }] }, { text: "ok" }] });
    const { run } = await start({ message: { content: "pick with care" } });
    const choice = await untilChoice(run);
    const refused = async (body: Record<string, unknown>, error: string) => {
      const res = await choose(run.id, { choiceId: choice.id, ...body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal((await res.json()).error, error);
    };
    await refused({ values: { template: "nope" } }, "bad_values");
    await refused({ values: { template: "calm", size: "big" } }, "bad_values");
    // Custom colours only where the field offers them, and only as #rrggbb.
    await refused({ values: { template: "custom:#111111" } }, "bad_values");
    await refused({ values: { colors: "custom:red" } }, "bad_values");
    await refused({ values: { colors: "custom:#111111,#222222,#333333,#444444,#555555,#666666" } }, "bad_values");
    await refused({ values: { template: 3 } }, "bad_body");
    await refused({ values: ["calm"] }, "bad_body");
    await refused({ values: { a: "1", b: "2", c: "3", d: "4", e: "5", f: "6", g: "7" } }, "bad_body");
    await refused({ values: { template: "calm" }, cancel: "yes" }, "bad_body");
    assert.equal((await choose(run.id, { choiceId: "cf_notachoice", values: {} })).status, 400);
    assert.equal((await choose("run_0123456789abcdef", { choiceId: choice.id, values: {} })).status, 404);
    // Nothing reached the tool, and the card still waits for a real answer.
    assert.equal(run.status, "waiting");
    assert.equal(ofType(run.events, "chosen").length, 0);
    assert.equal(await runs.answerChoice(run.id, choice.id, { values: { brand: "none" } }), "ok");
    await run.finished;
    assert.deepEqual(ofType(run.events, "chosen")[0].values, { brand: "none", template: "bold", colors: "brand" });
  });

  it("Cancel: nothing is chosen, the tool does not go on, and the model hears the user did not choose", async () => {
    setScript({ rounds: [{ tools: [{ name: "pick" }] }, { text: "No carousel then." }] });
    const { run, conversationId } = await start({ message: { content: "cancel the card" } });
    const choice = await untilChoice(run);
    assert.deepEqual(await (await choose(run.id, { choiceId: choice.id, values: {}, cancel: true })).json(), { ok: true });
    await run.finished;
    assert.equal(ofType(run.events, "chosen")[0].values, null);
    const step = ofType(run.events, "step").at(-1)!.step;
    assert.equal(step.status, "skipped");
    assert.equal(step.detail, "Not started: Set up your carousel — the user did not choose.");
    const toolMsg = chatgpt.calls.at(-1)!.messages.find((m) => m.role === "tool");
    assert.match(String(toolMsg?.content), /did not choose/);
    assert.match(String(toolMsg?.content), /Nothing was made or spent/);
    await conversationSaved(conversationId);
    const msg = (await loadConversation(conversationId))!.conversation.messages.at(-1)!;
    assert.equal(msg.runStatus, "done");
    assert.deepEqual(msg.choices, [{ choice, values: null }]);
  });

  it("timeout: unanswered is nothing chosen", async () => {
    setRunLimitsForTests({ choiceTimeoutMs: 40 });
    try {
      setScript({ rounds: [{ tools: [{ name: "pick" }] }, { text: "Nobody chose." }] });
      const { run } = await start({ message: { content: "nobody picks" } });
      await run.finished;
      assert.equal(ofType(run.events, "chosen")[0].values, null);
      assert.equal(ofType(run.events, "step").at(-1)!.step.status, "skipped");
      assert.equal(run.choices.size, 0);
    } finally {
      setRunLimitsForTests(null);
    }
  });

  it("Stop while a card waits: cancelled, nothing chosen, and a late answer is refused", async () => {
    setScript({ rounds: [{ tools: [{ name: "pick" }] }, { text: "never" }] });
    const { run, conversationId } = await start({ message: { content: "stop at the choice" } });
    const choice = await untilChoice(run);
    await runs.cancelRun(run.id);
    assert.equal(run.status, "cancelled");
    assert.equal(run.choices.size, 0, "the open card was settled");
    assert.equal(ofType(run.events, "chosen")[0].values, null);
    assert.ok(!ofType(run.events, "step").some((e) => /^Picked/.test(e.step.detail ?? "")));
    assert.equal((await choose(run.id, { choiceId: choice.id, values: { template: "calm" } })).status, 409);
    await conversationSaved(conversationId);
    const msg = (await loadConversation(conversationId))!.conversation.messages.at(-1)!;
    assert.equal(msg.runStatus, "cancelled");
    assert.deepEqual(msg.choices, [{ choice, values: null }]);
  });

  it("the user's time on the card counts against neither the tool's deadline nor the budget", async () => {
    setRunLimitsForTests({ toolTimeoutMs: 60, budgetMs: 150 });
    try {
      setScript({ rounds: [{ tools: [{ name: "pick" }] }, { tools: [{ name: "echo", args: { text: "after" } }] }, { text: "In time." }] });
      const { run } = await start({ message: { content: "slow chooser" } });
      const choice = await untilChoice(run);
      await new Promise((r) => setTimeout(r, 250)); // past the tool's deadline and the whole budget
      await runs.answerChoice(run.id, choice.id, { values: { template: "calm" } });
      await run.finished;
      const steps = ofType(run.events, "step").map((e) => e.step);
      assert.equal(steps.find((s) => s.tool === "pick" && s.status !== "running")!.detail, "Picked calm · kelmio · brand");
      assert.ok(steps.some((s) => s.tool === "echo" && s.status === "done"), "the next round still ran");
    } finally {
      setRunLimitsForTests(null);
    }
  });

  it("a card is cleaned before anyone sees it: caps, shapes, same-origin images, #rrggbb colours, a valid default", () => {
    const options = Array.from({ length: 70 }, (_, i) => ({ id: `t${i}`, label: `T${i}` }));
    const ask = {
      tool: "pick",
      title: "x".repeat(400),
      fields: [
        {
          key: "template",
          label: "Template",
          kind: "gallery",
          default: "missing",
          options: [
            { id: "a", label: "A", imageUrl: "https://evil.example/a.png" },
            { id: "b", label: "B", imageUrl: "//evil.example/b.png" },
            { id: "c", label: "C", imageUrl: "/\\evil.example/c.png" },
            { id: "d", label: "D", imageUrl: "/carousel-refs/d/cover.jpg" },
            { id: "d", label: "D again" },
            { id: "bad id!", label: "Bad" },
            ...options,
          ],
        },
        { key: "Bad-Key", label: "Bad", kind: "single", default: "x", options: [{ id: "x", label: "X" }] },
        { key: "empty", label: "Empty", kind: "single", default: "x", options: [] },
        {
          key: "colors",
          label: "Colours",
          kind: "palette",
          allowCustom: true,
          default: "custom:#AABBCC",
          options: [{ id: "p", label: "P", colors: ["#ABCDEF", "red", "#12345", "#000000", "#111111", "#222222", "#333333", "#444444"], colorsFrom: "nowhere" }],
        },
        { key: "size", label: "Size", kind: "single", allowCustom: true, default: "custom:#111111", options: [{ id: "s", label: "S" }] },
        ...["one", "two", "three", "four", "five"].map((key) => ({ key, label: key, kind: "single", default: "o", options: [{ id: "o", label: "O" }] })),
      ],
    } as unknown as Omit<RunChoice, "id">;
    const clean = runs.cleanChoice(ask);
    assert.equal(clean.title.length, 200);
    // At most 6 fields; keys only of [a-z_] (Bad-Key goes), and a field with no options goes.
    assert.deepEqual(clean.fields.map((f) => f.key), ["template", "colors", "size", "one", "two", "three"]);
    const [template, colors, size] = clean.fields;
    assert.equal(template.options.length, 60);
    assert.deepEqual(template.options.slice(0, 4).map((o) => [o.id, o.imageUrl ?? null]), [
      ["a", null],
      ["b", null],
      ["c", null],
      ["d", "/carousel-refs/d/cover.jpg"],
    ]);
    assert.equal(template.default, "a", "a default that is not an option falls back to the first");
    assert.deepEqual(colors.options[0].colors, ["#abcdef", "#000000", "#111111", "#222222", "#333333"]);
    assert.equal(colors.options[0].colorsFrom, undefined, "a swatch follows only a field on the card");
    assert.equal(colors.default, "custom:#aabbcc");
    assert.equal(size.allowCustom, undefined, "custom colours only on a palette");
    assert.equal(size.default, "s");
  });
});

describe("kit.askChoice where no card can be shown", () => {
  const base: ToolContext = { siteUrl: null, property: null, demo: false };
  const defaults = { template: "bold", brand: "kelmio", colors: "brand" };
  const reporter = (extra: Record<string, unknown>) =>
    ({ status: () => undefined, artifact: () => undefined, confirm: async () => false, ...extra }) as unknown as ToolContext["report"];

  it("takes every field's default with no reporter, a reporter that cannot ask, or one without choose", async () => {
    assert.deepEqual(await kit.askChoice(base, PICK_CHOICE), defaults);
    let asked = 0;
    const choose = async () => {
      asked++;
      return { template: "calm" };
    };
    assert.deepEqual(await kit.askChoice({ ...base, report: reporter({ canAsk: false, choose }) }, PICK_CHOICE), defaults);
    assert.deepEqual(await kit.askChoice({ ...base, report: reporter({}) }, PICK_CHOICE), defaults);
    assert.equal(asked, 0, "nobody was asked");
    // Where a card can be shown: the answer over the defaults.
    assert.deepEqual(await kit.askChoice({ ...base, report: reporter({ choose }) }, PICK_CHOICE), { ...defaults, template: "calm" });
  });

  it("says the user did not choose on a null, and Stop on an aborted call", async () => {
    const none = (await kit.askChoice({ ...base, report: reporter({ choose: async () => null }) }, PICK_CHOICE)) as ToolResult;
    assert.equal(none.summary.headline, "Not started: Set up your carousel — the user did not choose.");
    const ac = new AbortController();
    const stopped = (await kit.askChoice(
      { ...base, signal: ac.signal, report: reporter({ choose: async () => (ac.abort(), null) }) },
      PICK_CHOICE,
    )) as ToolResult;
    assert.equal(stopped.summary.headline, "Stopped.");
  });

  it("a legacy stream that cannot ask (X Master without cards) hands the tool its defaults at once", async () => {
    const chatRoute = await import("../../../../app/api/ai/chat/route");
    setScript({ rounds: [{ tools: [{ name: "pick" }] }, { text: "Made with the defaults." }] });
    const t0 = Date.now();
    const res = await chatRoute.POST(
      request("POST", "/api/ai/chat", { json: { messages: [{ role: "user", content: "carousel, no cards" }], kbProperty: "x:@kelmio", useMemory: false } }),
    );
    const events = (await (await import("./setup")).readSseBody(res)).map((f) => f.data as { type: string; summary?: { headline: string } });
    assert.ok(Date.now() - t0 < 2000, "no wait");
    assert.ok(!events.some((e) => e.type === "choice"));
    assert.equal(events.find((e) => e.type === "tool_result")?.summary?.headline, "Picked bold · kelmio · brand");
  });
});

describe("budgets", () => {
  it("at the tool-round cap, one last call with no tools writes the answer", async () => {
    setRunLimitsForTests({ maxToolRounds: 3 });
    try {
      const loopRound = { text: "More.", tools: [{ name: "echo", args: { text: "again" } }] };
      setScript({ rounds: [loopRound, loopRound, loopRound, { ...loopRound, text: "Final answer from what I have." }] });
      const before = chatgpt.calls.length;
      const { run, conversationId } = await start({ message: { content: "loop forever" } });
      await run.finished;
      const calls = chatgpt.calls.slice(before);
      assert.equal(calls.length, 4);
      assert.ok(calls.slice(0, 3).every((c) => c.tools?.length));
      // The answer round offers no tools, and replays tool results as data messages.
      assert.equal(calls[3].tools, undefined);
      assert.ok(!calls[3].messages.some((m) => m.role === "tool" || m.tool_calls));
      assert.match(String(calls[3].messages.at(-1)!.content), /final answer/i);
      assert.equal(ofType(run.events, "step").filter((e) => e.step.status === "done").length, 3);
      await conversationSaved(conversationId);
      const msg = (await loadConversation(conversationId))!.conversation.messages.at(-1)!;
      assert.equal(msg.content, "Final answer from what I have.");
      assert.equal(msg.narration, "More.\n\nMore.\n\nMore.");
    } finally {
      setRunLimitsForTests(null);
    }
  });

  it("past the time budget, the remaining calls are skipped and the answer round follows", async () => {
    setRunLimitsForTests({ budgetMs: 40 });
    try {
      setScript({
        rounds: [
          { tools: [{ name: "slowish" }, { name: "echo", args: { text: "skipped" } }] },
          { tools: [{ name: "echo", args: { text: "never" } }], text: "Answer after the budget." },
        ],
      });
      const { run } = await start({ message: { content: "slow tools" } });
      await run.finished;
      const steps = ofType(run.events, "step").map((e) => e.step);
      assert.deepEqual([...new Set(steps.map((s) => s.tool))], ["slowish"]);
      const answer = ofType(run.events, "content").at(-1)!;
      assert.equal(answer.delta, "Answer after the budget.");
      assert.equal(chatgpt.calls.at(-1)!.tools, undefined);
    } finally {
      setRunLimitsForTests(null);
    }
  });

  it("a long tool (a job wait) shows as waiting with progress lines, outside the budget", async () => {
    setRunLimitsForTests({ budgetMs: 40 });
    try {
      setScript({ rounds: [{ tools: [{ name: "job_wait" }] }, { tools: [{ name: "echo", args: { text: "still in budget" } }] }, { text: "Audit done." }] });
      const { run } = await start({ message: { content: "wait for the audit" } });
      await run.finished;
      const types = typesOf(run.events);
      assert.deepEqual(types.slice(0, 7), ["run:running", "step:running", "run:waiting", "status", "status", "status", "run:running"]);
      const statuses = ofType(run.events, "status");
      assert.deepEqual(statuses.map((s) => [s.text, s.done, s.total]), [
        ["Crawling 10 of 30 pages", 10, 30],
        ["Crawling 20 of 30 pages", 20, 30],
        ["Crawling 30 of 30 pages", 30, 30],
      ]);
      const wait = ofType(run.events, "step").find((e) => e.step.tool === "job_wait")!.step;
      assert.equal(wait.kind, "wait");
      assert.ok(ofType(run.events, "step").some((e) => e.step.tool === "echo"), "the 75 ms job did not use up the 40 ms budget");
    } finally {
      setRunLimitsForTests(null);
    }
  });

  it("a deliverable raises the answer's room to 8 000 tokens and is kept as an artifact", async () => {
    setScript({ rounds: [{ tools: [{ name: "make_csv" }] }, { text: "Saved the table." }] });
    const before = chatgpt.calls.length;
    const { run, conversationId } = await start({ message: { content: "export it" } });
    await run.finished;
    const calls = chatgpt.calls.slice(before);
    assert.deepEqual(calls.map((c) => c.maxTokens), [4000, 8000]);
    const art = ofType(run.events, "artifact")[0].artifact;
    assert.match(art.id, /^art_/);
    assert.equal(art.kind, "csv");
    assert.deepEqual(art.preview?.rows, [["seo"]]);
    await conversationSaved(conversationId);
    const msg = (await loadConversation(conversationId))!.conversation.messages.at(-1)!;
    assert.equal(msg.artifacts?.[0].title, "Top queries");
  });
});

describe("the conversation the server saves", () => {
  it("at the start (message + running stub), after each step, and at the end", async () => {
    setScript({ rounds: [{ text: "Opening the gate.", tools: [{ name: "gate" }] }, { tools: [{ name: "echo", args: { text: "two" } }] }, { text: "All done." }] });
    const { run, conversationId } = await start({
      message: { content: "save me as you go", references: [{ type: "conversation", id: "no-such-chat", title: "Old chat" }] },
      property: null,
    });

    // 1. Start: the user's message and a stub, before any step finished.
    await waitFor(() => run.events.some((e) => e.type === "step"), "the gate step");
    await conversationSaved(conversationId);
    let saved = (await loadConversation(conversationId))!;
    assert.equal(saved.conversation.title, "save me as you go");
    assert.equal(saved.conversation.messages.length, 2);
    const [user, stub] = saved.conversation.messages;
    assert.equal(user.role, "user");
    assert.equal(user.content, "save me as you go");
    assert.deepEqual(user.references, [{ type: "conversation", id: "no-such-chat", title: "Old chat" }]);
    assert.equal(stub.role, "assistant");
    assert.equal(stub.runId, run.id);
    assert.equal(stub.runStatus, "running");

    // 2. After a step: the step and the narration are in the saved turn.
    probe.openGate();
    await waitFor(() => ofType(run.events, "step").some((e) => e.step.tool === "echo" && e.step.status === "done"), "the echo step");
    await conversationSaved(conversationId);
    saved = (await loadConversation(conversationId))!;
    const mid = saved.conversation.messages[1];
    assert.ok(mid.steps!.some((s) => s.tool === "gate" && s.status === "done"));
    await run.finished;

    // 3. The end: answer, narration apart, steps, durations, tool runs for the Brain.
    await conversationSaved(conversationId);
    saved = (await loadConversation(conversationId))!;
    assert.equal(saved.conversation.messages.length, 2, "one row per turn, never duplicated");
    const end = saved.conversation.messages[1];
    assert.equal(end.runStatus, "done");
    assert.equal(end.content, "All done.");
    assert.equal(end.narration, "Opening the gate.");
    assert.deepEqual(end.steps!.map((s) => [s.tool, s.status]), [["gate", "done"], ["echo", "done"]]);
    assert.ok((end.durationMs ?? -1) >= 0);
    assert.equal(end.toolRuns?.length, 2);
    assert.equal(end.toolRuns?.[1].summary?.headline, "Echoed two");
    // One history row per conversation (dedupe), filed under the General Brain here.
    const db = await pg();
    const { rows } = await db!.query<{ n: number; scope: string }>(
      "SELECT count(*)::int AS n, max(scope) AS scope FROM history WHERE tool = 'chat' AND query = $1",
      [conversationId],
    );
    assert.equal(rows[0].n, 1);
    assert.equal(rows[0].scope, "");
    // chat_runs: done, and no content deltas in the stored log.
    await waitFor(async () => (await db!.query<{ status: string }>("SELECT status FROM chat_runs WHERE id = $1", [run.id])).rows[0]?.status === "done", "chat_runs done");
    const stored = (await db!.query<{ events: RunEvent[]; last_seq: number }>("SELECT events, last_seq FROM chat_runs WHERE id = $1", [run.id])).rows[0];
    assert.equal(stored.last_seq, run.seq);
    assert.ok(!stored.events.some((e) => e.type === "content"));
    assert.ok(stored.events.some((e) => e.type === "step"));
  });

  it("the next turn reads earlier turns from the saved conversation, with a memory of their steps", async () => {
    setScript({ rounds: [{ tools: [{ name: "echo", args: { text: "first" } }] }, { text: "First answer." }] });
    const first = await start({ message: { content: "turn one" } });
    await first.run.finished;
    await conversationSaved(first.conversationId);
    setScript({ rounds: [{ text: "Second answer." }] });
    const before = chatgpt.calls.length;
    const second = await start({ conversationId: first.conversationId, message: { content: "turn two" } });
    await second.run.finished;
    const call = chatgpt.calls[before];
    const roles = call.messages.map((m) => `${m.role}:${typeof m.content === "string" ? m.content.slice(0, 20) : ""}`);
    assert.deepEqual(roles.slice(1), ["user:turn one", "assistant:First answer.", "user:turn two"]);
    const system = String(call.messages[0].content);
    assert.match(system, /<earlier_steps>\n- Asked "turn one": Echo — Echoed first\n<\/earlier_steps>/);
    await conversationSaved(first.conversationId);
    const saved = (await loadConversation(first.conversationId))!;
    assert.deepEqual(saved.conversation.messages.map((m) => m.role), ["user", "assistant", "user", "assistant"]);
    assert.equal(saved.conversation.messages[3].content, "Second answer.");
  });

  it("one run per conversation: a second start gets 409 with the working run's id", async () => {
    setScript({ rounds: [{ tools: [{ name: "gate" }] }, { text: "ok" }] });
    const { run, conversationId } = await start({ message: { content: "busy" } });
    const res = await runsRoute.POST(
      request("POST", "/api/ai/runs", { json: { surface: "dock", conversationId, message: { content: "again" } } }),
    );
    assert.equal(res.status, 409);
    const json = await res.json();
    assert.equal(json.error, "run_active");
    assert.equal(json.runId, run.id);
    await waitFor(() => probe.calls.at(-1)?.name === "gate" && probe.calls.at(-1)!.ctx.runId === run.id, "the gate to be waiting");
    probe.openGate();
    await run.finished;
  });

  it("refuses bad bodies plainly", async () => {
    const empty = await runsRoute.POST(request("POST", "/api/ai/runs", { json: { surface: "chat", message: { content: "  " } } }));
    assert.equal(empty.status, 400);
    const badConv = await runsRoute.POST(request("POST", "/api/ai/runs", { json: { surface: "chat", conversationId: "../x y", message: { content: "hi" } } }));
    assert.equal(badConv.status, 400);
    const notJson = await runsRoute.POST(request("POST", "/api/ai/runs", { raw: "{nope" }));
    assert.equal(notJson.status, 400);
  });

  it("a model failure becomes an error event, then a terminal error, and the turn is saved with it", async () => {
    setScript({ rounds: [{ text: "partial", fail: { message: "Your plan's limit was reached. It resets at 5 pm.", code: "plan-limit", when: "stream" } }] });
    const { run, conversationId } = await start({ message: { content: "fail please" } });
    await run.finished;
    const err = ofType(run.events, "error")[0];
    assert.equal(err.code, "plan-limit");
    assert.equal(err.message, "Your plan's limit was reached. It resets at 5 pm.");
    assert.ok(run.events.at(-1)!.type === "run" && (run.events.at(-1) as { status: string }).status === "error");
    await conversationSaved(conversationId);
    const msg = (await loadConversation(conversationId))!.conversation.messages.at(-1)!;
    assert.equal(msg.runStatus, "error");
    assert.equal(msg.content, "partial");
  });
});

describe("Brain and property", () => {
  // Both are connected: a run only starts for a connected property (lib/ai/agent/context.ts).
  const holder = globalThis as unknown as Record<string, unknown>;
  before(() => {
    holder[PROPERTY_LIST_CACHE_KEY] = {
      at: Date.now() + 3_600_000,
      result: { properties: [{ siteUrl: "sc-domain:other.example", displayName: "other.example" }, { siteUrl: "sc-domain:kelmio.example", displayName: "kelmio.example" }], connected: true },
    };
  });
  after(() => {
    holder[PROPERTY_LIST_CACHE_KEY] = null;
  });

  it("the Brain's recall is a memory event plus the first transcript step, and the chat stays pinned to its property", async () => {
    const db = (await pg())!;
    await db.query(
      "INSERT INTO brain_nodes (id, scope, kind, label, summary) VALUES ($1, 'kelmio.example', 'keyword', 'best seo tools', 'Keyword research: best seo tools') ON CONFLICT (id) DO NOTHING",
      ["kelmio.example::keyword:best seo tools"],
    );
    setScript({ rounds: [{ tools: [{ name: "echo", args: { text: "scoped" } }] }, { text: "From your Brain." }] });
    const before = chatgpt.calls.length;
    const { run, conversationId } = await start({ message: { content: "what did I research?" }, property: "sc-domain:kelmio.example", useMemory: true });
    await run.finished;
    const memory = ofType(run.events, "memory")[0];
    assert.ok(memory.items.some((i) => i.content.includes("best seo tools")));
    const step = ofType(run.events, "step")[0].step;
    assert.equal(step.kind, "memory");
    assert.equal(step.label, "Recalled from your Brain for kelmio.example");
    assert.match(step.detail ?? "", /^\d+ related items?$/);
    const system = String(chatgpt.calls[before].messages[0].content);
    assert.match(system, /Selected property: kelmio\.example \(Search Console site: sc-domain:kelmio\.example\)\./);
    assert.match(system, /## Memory — the user's Brain for kelmio\.example/);
    assert.match(system, /<brain_history>[\s\S]*best seo tools[\s\S]*<\/brain_history>/);
    assert.equal(probe.calls.at(-1)!.ctx.scope, "kelmio.example");
    assert.equal(probe.calls.at(-1)!.ctx.siteUrl, "sc-domain:kelmio.example");
    await conversationSaved(conversationId);
    const saved = (await loadConversation(conversationId))!;
    assert.equal(saved.scope, "kelmio.example");
    assert.equal(saved.conversation.property, "kelmio.example");
    assert.ok(saved.conversation.messages[1].memories?.length);

    // Continued while the header shows another property: still kelmio.example's chat and Brain.
    setScript({ rounds: [{ tools: [{ name: "echo", args: { text: "still" } }] }, { text: "ok" }] });
    const next = await start({ conversationId, message: { content: "and now?" }, property: "sc-domain:other.example", useMemory: true });
    await next.run.finished;
    assert.equal(probe.calls.at(-1)!.ctx.scope, "kelmio.example");
    assert.equal(probe.calls.at(-1)!.ctx.siteUrl, "sc-domain:kelmio.example", "and its site, for every tool");
    await conversationSaved(conversationId);
    assert.equal((await loadConversation(conversationId))!.scope, "kelmio.example");
  });
});

describe("a new process", () => {
  it("marks runs the last process left running or waiting as interrupted, and fixes their stub", async () => {
    const db = (await pg())!;
    const { saveConversation } = await import("../conversation");
    const conversationId = "conv-interrupted-1";
    const runId = "run_deadbeefdeadbeefdeadbeefdeadbeef";
    const at = new Date().toISOString();
    await saveConversation(
      {
        id: conversationId,
        title: "Left mid-run",
        property: null,
        createdAt: at,
        updatedAt: at,
        messages: [
          { id: "u1", role: "user", content: "audit my site", createdAt: at },
          {
            id: "a1",
            role: "assistant",
            content: "",
            narration: "Starting the audit.",
            runId,
            runStatus: "waiting",
            steps: [{ id: "s1", kind: "wait", label: "Waited for the audit", status: "running", tool: "job_wait", startedAt: at }],
            confirms: [{ confirm: { id: "cf_1", title: "Run a site audit", detail: "", spend: "dataforseo", tool: "audit_start" }, approved: null }],
            choices: [{ choice: { id: "ch_1abc", tool: "pick", title: "Set up your carousel", fields: [] }, values: null }],
            createdAt: at,
          },
        ],
      },
      "",
      { final: true },
    );
    await conversationSaved(conversationId);
    const events: RunEvent[] = [
      { type: "run", status: "running", conversationId, seq: 1, at },
      { type: "step", step: { id: "s1", kind: "wait", label: "Waited for the audit", status: "running", tool: "job_wait", startedAt: at }, seq: 2, at },
      { type: "run", status: "waiting", conversationId, seq: 3, at },
    ];
    await db.query(
      "INSERT INTO chat_runs (id, conversation_id, status, events, last_seq) VALUES ($1, $2, 'waiting', $3::jsonb, 7)",
      [runId, conversationId, JSON.stringify(events)],
    );

    // A fresh process: nothing in memory, recovery not done yet.
    runs.resetRunsForTests();
    const list = await runs.listRuns({ active: true });
    assert.equal(list.length, 0);

    const row = (await db.query<{ status: string; events: RunEvent[]; last_seq: number }>("SELECT status, events, last_seq FROM chat_runs WHERE id = $1", [runId])).rows[0];
    assert.equal(row.status, "interrupted");
    // Past anything a client can have seen: last_seq is mirrored at most once a second.
    assert.equal(row.last_seq, 1007);
    assert.deepEqual(row.events.at(-1), { type: "run", status: "interrupted", conversationId, seq: 1007, at: row.events.at(-1)!.at });

    await conversationSaved(conversationId);
    const msg = (await loadConversation(conversationId))!.conversation.messages[1];
    assert.equal(msg.runStatus, "interrupted");
    assert.equal(msg.narration, "Starting the audit.");
    assert.equal(msg.steps![0].status, "error");
    assert.equal(msg.steps![0].detail, "The app was closed");
    // The question the closed app was waiting on was never answered: it reads as declined.
    assert.equal(msg.confirms![0].approved, false);
    // …and the choice card it was waiting on stays unchosen (null) on an interrupted turn.
    assert.deepEqual(msg.choices, [{ choice: { id: "ch_1abc", tool: "pick", title: "Set up your carousel", fields: [] }, values: null }]);

    // A window that had seen more of the run than was stored still gets the end.
    const late = await eventsRoute.GET(request("GET", `/api/ai/runs/${runId}/events?after=40`), params(runId));
    assert.deepEqual((await (await import("./setup")).readSseBody(late)).map((f) => (f.data as RunEvent).type === "run" && (f.data as { status: string }).status), ["interrupted"]);
    // Replaying it ends on the interrupted event.
    const res = await eventsRoute.GET(request("GET", `/api/ai/runs/${runId}/events?after=0`), params(runId));
    const frames = await (await import("./setup")).readSseBody(res);
    assert.deepEqual(frames.at(-1)!.data, row.events.at(-1));
    // Recovery runs once per process.
    await db.query("UPDATE chat_runs SET status = 'running' WHERE id = $1", [runId]);
    await runs.ensureRecovered();
    assert.equal((await db.query<{ status: string }>("SELECT status FROM chat_runs WHERE id = $1", [runId])).rows[0].status, "running");
    await db.query("UPDATE chat_runs SET status = 'interrupted' WHERE id = $1", [runId]);
  });

  it("a route that only reads a conversation can recover without the tool loop (./recovery.ts)", async () => {
    const db = (await pg())!;
    const { saveConversation } = await import("../conversation");
    const recovery = await import("../recovery");
    const conversationId = "conv-interrupted-2";
    const runId = "run_feedfacefeedfacefeedfacefeedface";
    const at = new Date().toISOString();
    await saveConversation(
      {
        id: conversationId,
        title: "Closed while writing",
        createdAt: at,
        updatedAt: at,
        messages: [
          { id: "u1", role: "user", content: "write it", createdAt: at },
          { id: "a1", role: "assistant", content: "Half an answ", runId, runStatus: "running", steps: [], createdAt: at },
        ],
      },
      "",
      { final: true },
    );
    await conversationSaved(conversationId);
    await db.query("INSERT INTO chat_runs (id, conversation_id, status, events, last_seq) VALUES ($1, $2, 'running', '[]'::jsonb, 12)", [runId, conversationId]);
    runs.resetRunsForTests();
    await recovery.ensureRecovered();
    await conversationSaved(conversationId);
    const msg = (await loadConversation(conversationId))!.conversation.messages[1];
    assert.equal(msg.runStatus, "interrupted");
    assert.equal(msg.content, "Half an answ");
    // runs.ts shares the slot: recovery is not run a second time there.
    assert.equal(runs.ensureRecovered(), recovery.ensureRecovered());
    // The light module never pulls in the tool loop.
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../recovery.ts", import.meta.url), "utf8");
    assert.ok(!/from "\.\/(loop|runs|toolbox)"/.test(src));
  });

  // Cold open after a restart: the chat page (or the Dock) reads the last chat before anything has
  // touched the run registry. Both reads now recover first, so a dead run is never shown working.
  it("GET /api/ai/chat/conversation, read first after a restart, says interrupted — not running", async () => {
    const db = (await pg())!;
    const { saveConversation } = await import("../conversation");
    const conversationRoute = await import("../../../../app/api/ai/chat/conversation/route");
    const conversationId = "conv-cold-open-1";
    const runId = "run_c01d0be0c01d0be0c01d0be0c01d0be0";
    const at = new Date().toISOString();
    await saveConversation(
      {
        id: conversationId,
        title: "Closed mid-run",
        createdAt: at,
        updatedAt: at,
        messages: [
          { id: "u1", role: "user", content: "audit it", createdAt: at },
          { id: "a1", role: "assistant", content: "", runId, runStatus: "running", steps: [], createdAt: at },
        ],
      },
      "",
      { final: true },
    );
    await conversationSaved(conversationId);
    await db.query("INSERT INTO chat_runs (id, conversation_id, status, events, last_seq) VALUES ($1, $2, 'running', '[]'::jsonb, 3)", [runId, conversationId]);
    // A new process: nothing has asked the registry for anything yet.
    runs.resetRunsForTests();
    const res = await conversationRoute.GET(request("GET", `/api/ai/chat/conversation?id=${conversationId}`));
    assert.equal(res.status, 200);
    const { conversation } = (await res.json()) as { conversation: { messages: { runStatus?: string }[] } };
    assert.equal(conversation.messages.at(-1)!.runStatus, "interrupted");
    assert.equal((await db.query<{ status: string }>("SELECT status FROM chat_runs WHERE id = $1", [runId])).rows[0].status, "interrupted");
  });

  it("GET /api/history?tool=chat, read first after a restart, recovers before it lists", async () => {
    const db = (await pg())!;
    const { saveConversation } = await import("../conversation");
    const historyRoute = await import("../../../../app/api/history/route");
    const conversationId = "conv-cold-open-2";
    const runId = "run_c01d0be1c01d0be1c01d0be1c01d0be1";
    const at = new Date().toISOString();
    await saveConversation(
      {
        id: conversationId,
        title: "Closed while waiting",
        createdAt: at,
        updatedAt: at,
        messages: [
          { id: "u1", role: "user", content: "check it", createdAt: at },
          { id: "a1", role: "assistant", content: "", runId, runStatus: "waiting", steps: [], createdAt: at },
        ],
      },
      "",
      { final: true },
    );
    await conversationSaved(conversationId);
    await db.query("INSERT INTO chat_runs (id, conversation_id, status, events, last_seq) VALUES ($1, $2, 'waiting', '[]'::jsonb, 3)", [runId, conversationId]);
    runs.resetRunsForTests();
    // Another tool's list does not wait for chat recovery…
    const audits = await historyRoute.GET(request("GET", "/api/history?tool=audit"));
    assert.equal(audits.status, 200);
    assert.equal((await db.query<{ status: string }>("SELECT status FROM chat_runs WHERE id = $1", [runId])).rows[0].status, "waiting");
    // …the chat list does, so every chat it lists is already settled.
    const res = await historyRoute.GET(request("GET", "/api/history?tool=chat"));
    assert.equal(res.status, 200);
    const { items } = (await res.json()) as { items: { query: string }[] };
    assert.ok(items.some((i) => i.query === conversationId));
    assert.equal((await db.query<{ status: string }>("SELECT status FROM chat_runs WHERE id = $1", [runId])).rows[0].status, "interrupted");
    await conversationSaved(conversationId);
    assert.equal((await loadConversation(conversationId))!.conversation.messages.at(-1)!.runStatus, "interrupted");
  });
});
