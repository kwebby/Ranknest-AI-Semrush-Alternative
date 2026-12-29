// Approval cards: a choice card that shows a document — an outline, a draft, a slide
// script — and asks to approve it before the next step (kit.askApproval). End to end against a real
// PGlite and the scripted fake plan: the card as the user gets it (preview, text fields, showWhen,
// button words, the spend it stands for) and as the saved turn keeps it; the answer checked field by
// field (a hidden field keeps its default, text within its limit); the card counted as a paid call;
// and askApproval's own outcomes (approve, revise with notes, edited, cancel, no card, Stop, the limit).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { APPROVAL, request, setScript, waitFor } from "./setup";
import type { RunChoice, RunEvent, StartRunBody } from "../protocol";
import type { ToolContext, ToolResult } from "@/lib/ai/tools/types";

const runs = await import("../runs");
const protocol = await import("../protocol");
const { setRunLimitsForTests, DEFAULT_LIMITS } = await import("../loop");
const { loadConversation, conversationSaved } = await import("../conversation");
const runsRoute = await import("../../../../app/api/ai/runs/route");
const choiceRoute = await import("../../../../app/api/ai/runs/[runId]/choice/route");
const kit = await import("@/lib/ai/tools/kit");

const params = (runId: string) => ({ params: Promise.resolve({ runId }) });

async function start(body: Partial<StartRunBody> & { message: StartRunBody["message"] }) {
  const res = await runsRoute.POST(request("POST", "/api/ai/runs", { json: { surface: "chat", useMemory: false, ...body } }));
  const json = (await res.json()) as { runId: string; conversationId: string };
  assert.equal(res.status, 200, JSON.stringify(json));
  return { ...json, run: runs.getLiveRun(json.runId)! };
}

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) =>
  events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);

async function untilCard(run: { events: RunEvent[] }, n = 1) {
  return (await waitFor(() => ofType(run.events, "choice")[n - 1], `approval card ${n}`)).choice;
}

const answer = (runId: string, body: Record<string, unknown>) =>
  choiceRoute.POST(request("POST", `/api/ai/runs/${runId}/choice`, { json: body }), params(runId));

const toolStep = (run: { events: RunEvent[] }) => ofType(run.events, "step").filter((e) => e.step.tool === "approve" && e.step.status !== "running").at(-1)!.step;

describe("an approval card through a run", () => {
  it("shows the document, the editor, Approve / Ask for changes and the notes behind them, and what it costs", async () => {
    setScript({ rounds: [{ tools: [{ name: "approve" }] }, { text: "Written." }] });
    const { run, conversationId } = await start({ message: { content: "write me a post from an outline" } });
    const card = await untilCard(run);
    assert.equal(card.title, "Approve the outline");
    assert.deepEqual(card.preview, APPROVAL.preview);
    assert.equal(card.submitLabel, "Approve & write");
    assert.equal(card.spend, "ai");
    assert.deepEqual(
      card.fields.map((f) => [f.key, f.kind, f.options.map((o) => [o.id, o.submitLabel]), f.showWhen ?? null]),
      [
        ["edited", "text", [], null],
        ["decision", "single", [["approve", "Approve & write"], ["revise", "Revise"]], null],
        ["notes", "text", [], { field: "decision", equals: "revise" }],
      ],
    );
    const [edited, , notes] = card.fields;
    assert.equal(edited.editsPreview, true);
    assert.equal(edited.default, APPROVAL.preview.markdown, "the editor starts from the document");
    assert.equal(edited.maxLength, 20_000);
    assert.equal(notes.maxLength, 2000);
    assert.equal(notes.default, "");
    assert.match(notes.placeholder ?? "", /Shorter intro/);

    // A window that only lists runs reads that it waits for an approval, and that it needs the user.
    const listed = (await (await runsRoute.GET(request("GET", `/api/ai/runs?active=1&conversationId=${conversationId}`))).json()) as {
      runs: { statusText?: string; needsAnswer?: boolean }[];
    };
    assert.equal(listed.runs[0].statusText, "Waiting for your approval: Approve the outline");
    assert.equal(listed.runs[0].needsAnswer, true);
    // The saved stub keeps the whole card — the document and the spend — so a reload can show it.
    await conversationSaved(conversationId);
    const stub = (await loadConversation(conversationId))!.conversation.messages.at(-1)!;
    assert.deepEqual(stub.choices, [{ choice: card, values: null }]);

    assert.deepEqual(await (await answer(run.id, { choiceId: card.id, values: { decision: "approve" } })).json(), { ok: true });
    await run.finished;
    assert.equal(toolStep(run).detail, "Approval: approve");
    const values = { edited: APPROVAL.preview.markdown, decision: "approve", notes: "" };
    assert.deepEqual(ofType(run.events, "chosen")[0].values, values);
    // Answered, the run lists no question any more; the saved turn keeps what was approved, and what it cost.
    assert.equal(runs.summaryOf(run).needsAnswer, undefined);
    await conversationSaved(conversationId);
    const saved = (await loadConversation(conversationId))!.conversation.messages.at(-1)!.choices!;
    assert.deepEqual(saved, [{ choice: card, values }]);
    assert.equal(saved[0].choice.spend, "ai");
    assert.equal(saved[0].choice.preview?.markdown, APPROVAL.preview.markdown);
  });

  it("Ask for changes: the notes show, are checked and reach the tool", async () => {
    setScript({ rounds: [{ tools: [{ name: "approve" }] }, { text: "Revising." }] });
    const { run } = await start({ message: { content: "outline, then changes" } });
    const card = await untilCard(run);
    // Notes past their 2,000 characters while they show: refused, and the card keeps waiting.
    const long = await answer(run.id, { choiceId: card.id, values: { decision: "revise", notes: "x".repeat(2001) } });
    assert.equal(long.status, 400);
    assert.equal((await long.json()).error, "bad_values");
    assert.equal(run.status, "waiting");
    assert.equal(await runs.answerChoice(run.id, card.id, { values: { decision: "revise", notes: "  Shorter intro, add pricing  " } }), "ok");
    await run.finished;
    assert.equal(toolStep(run).detail, "Approval: revise · notes Shorter intro, add pricing");
    assert.equal(ofType(run.events, "chosen")[0].values!.notes, "  Shorter intro, add pricing  ", "the user's words, as typed");
  });

  it("a hidden field keeps its default: notes sent with Approve are ignored, even past their limit", async () => {
    setScript({ rounds: [{ tools: [{ name: "approve" }] }, { text: "Written." }] });
    const { run } = await start({ message: { content: "approve with stale notes" } });
    const card = await untilCard(run);
    const res = await answer(run.id, { choiceId: card.id, values: { decision: "approve", notes: "y".repeat(2500) } });
    assert.equal(res.status, 200);
    await run.finished;
    assert.equal(ofType(run.events, "chosen")[0].values!.notes, "");
    assert.equal(toolStep(run).detail, "Approval: approve");
  });

  it("edited in place: the user's Markdown reaches the tool; past 20,000 characters it is refused", async () => {
    setScript({ rounds: [{ tools: [{ name: "approve" }] }, { text: "Written." }] });
    const { run } = await start({ message: { content: "edit the outline" } });
    const card = await untilCard(run);
    // Past the route's own ceiling: not that shape at all.
    const huge = await answer(run.id, { choiceId: card.id, values: { edited: "z".repeat(20_001) } });
    assert.equal(huge.status, 400);
    assert.equal((await huge.json()).error, "bad_body");
    // An unknown key is refused, whatever else the answer says.
    const odd = await answer(run.id, { choiceId: card.id, values: { decision: "approve", title: "New title" } });
    assert.equal(odd.status, 400);
    assert.equal((await odd.json()).error, "bad_values");
    // A pick the card did not offer.
    assert.equal(await runs.answerChoice(run.id, card.id, { values: { decision: "publish" } }), "bad_values");
    const mine = "# Local SEO for dentists\n\n## Reviews first\n- Ask after every visit";
    assert.equal((await answer(run.id, { choiceId: card.id, values: { edited: mine, decision: "approve" } })).status, 200);
    await run.finished;
    assert.equal(toolStep(run).detail, `Approval: approve · edited ${mine.length}`);
  });

  it("Cancel: not continued, nothing more made, and the model hears why", async () => {
    setScript({ rounds: [{ tools: [{ name: "approve" }] }, { text: "Stopped there." }] });
    const { run } = await start({ message: { content: "cancel the approval" } });
    const card = await untilCard(run);
    assert.equal((await answer(run.id, { choiceId: card.id, values: {}, cancel: true })).status, 200);
    await run.finished;
    assert.equal(ofType(run.events, "chosen")[0].values, null);
    assert.equal(toolStep(run).detail, "Not continued: the user did not approve — Approve the outline.");
  });

  it("waits longer than a setup card (60 minutes, not 10): reading a long draft must not time it out", async () => {
    setRunLimitsForTests({ choiceTimeoutMs: 40, approvalTimeoutMs: 400 });
    try {
      setScript({ rounds: [{ tools: [{ name: "approve" }] }, { text: "No answer." }] });
      const { run } = await start({ message: { content: "approve slowly" } });
      await untilCard(run);
      await new Promise((r) => setTimeout(r, 150)); // well past a setup card's timeout
      assert.equal(run.status, "waiting");
      assert.equal(ofType(run.events, "chosen").length, 0, "still open");
      await run.finished;
      assert.equal(ofType(run.events, "chosen")[0].values, null, "then it times out like any card");
      assert.equal(toolStep(run).detail, "Not continued: the user did not approve — Approve the outline.");
    } finally {
      setRunLimitsForTests(null);
    }
    assert.deepEqual([DEFAULT_LIMITS.choiceTimeoutMs, DEFAULT_LIMITS.approvalTimeoutMs], [10 * 60_000, 60 * 60_000]);
  });

  it("Stop while the card waits: the tool stops, nothing approved", async () => {
    setScript({ rounds: [{ tools: [{ name: "approve" }] }, { text: "never" }] });
    const { run } = await start({ message: { content: "stop at the approval" } });
    const card = await untilCard(run);
    await runs.cancelRun(run.id);
    assert.equal(run.status, "cancelled");
    assert.equal(ofType(run.events, "chosen")[0].values, null);
    assert.equal((await answer(run.id, { choiceId: card.id, values: { decision: "approve" } })).status, 409);
  });

  it("where no card can be shown (a legacy stream without cards) it is refused, never approved by default", async () => {
    const chatRoute = await import("../../../../app/api/ai/chat/route");
    setScript({ rounds: [{ tools: [{ name: "approve" }] }, { text: "Could not ask." }] });
    const res = await chatRoute.POST(
      request("POST", "/api/ai/chat", { json: { messages: [{ role: "user", content: "write it, no cards" }], kbProperty: "x:@kelmio", useMemory: false } }),
    );
    const events = (await (await import("./setup")).readSseBody(res)).map((f) => f.data as { type: string; summary?: { headline: string } });
    assert.ok(!events.some((e) => e.type === "choice"));
    assert.equal(
      events.find((e) => e.type === "tool_result")?.summary?.headline,
      "Not run: Approve the outline — it needs the user's approval and this chat cannot ask for it.",
    );
  });

  it("an answered card that carries a spend is a paid call; past the answer's limit it is not even shown", async () => {
    setRunLimitsForTests({ maxPaidCalls: 1 });
    try {
      setScript({ rounds: [{ tools: [{ name: "approve" }] }, { tools: [{ name: "approve" }] }, { tools: [{ name: "approve", args: { spend: "none" } }] }, { text: "Done." }] });
      const { run } = await start({ message: { content: "approve twice" } });
      const card = await untilCard(run);
      assert.equal(await runs.answerChoice(run.id, card.id, { values: { decision: "approve" } }), "ok");
      // The third card costs nothing, so the limit does not stop it.
      const free = await untilCard(run, 2);
      assert.equal(free.spend, undefined);
      assert.equal(await runs.answerChoice(run.id, free.id, { values: { decision: "approve" } }), "ok");
      await run.finished;
      assert.equal(ofType(run.events, "choice").length, 2, "the second spend's card never showed");
      const details = ofType(run.events, "step").filter((e) => e.step.tool === "approve" && e.step.status !== "running").map((e) => [e.step.status, e.step.detail]);
      assert.deepEqual(details, [
        ["done", "Approval: approve"],
        ["skipped", "Not run: Approve the outline — this answer already made as many calls that spend credits as one answer may."],
        ["done", "Approval: approve"],
      ]);
    } finally {
      setRunLimitsForTests(null);
    }
  });
});

describe("what a card may carry (runs.cleanChoice)", () => {
  const field = (extra: Record<string, unknown>) => ({ key: "notes", label: "Notes", kind: "text", options: [], default: "", ...extra });

  it("cuts the document to 20,000 characters, keeps an in-app link only, and button words to 40", () => {
    const clean = runs.cleanChoice({
      tool: "t",
      title: "Approve",
      fields: [field({})],
      preview: { title: "T".repeat(300), markdown: "m".repeat(25_000), href: "https://evil.example/draft" },
      submitLabel: `Approve ${"and write ".repeat(10)}`,
      spend: "ai",
    } as unknown as Omit<RunChoice, "id">);
    assert.equal(clean.preview!.markdown.length, 20_000);
    assert.ok(!clean.preview!.markdown.endsWith("…"), "cut, not marked: it is the editor's starting text");
    assert.equal(clean.preview!.title!.length, 200);
    assert.equal(clean.preview!.href, undefined);
    assert.equal(clean.submitLabel!.length, 40);
    assert.equal(clean.spend, "ai");
    for (const href of ["//evil.example/x", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "javascript:alert(1)", "/flow/12 onmouseover=x"]) {
      const c = runs.cleanChoice({ tool: "t", title: "A", fields: [field({})], preview: { markdown: "x", href } } as unknown as Omit<RunChoice, "id">);
      assert.equal(c.preview!.href, undefined, href);
    }
    const ok = runs.cleanChoice({ tool: "t", title: "A", fields: [field({})], preview: { markdown: "x", href: "/flow/12" } } as Omit<RunChoice, "id">);
    assert.equal(ok.preview!.href, "/flow/12");
    // No document worth showing, no preview; a spend the cost line cannot name, no spend.
    const bare = runs.cleanChoice({ tool: "t", title: "A", fields: [field({})], preview: { markdown: "  " }, spend: "gold" } as unknown as Omit<RunChoice, "id">);
    assert.equal(bare.preview, undefined);
    assert.equal(bare.spend, undefined);
  });

  it("keeps a text field with no options; its limit at most 20,000, its starting text within it", () => {
    const clean = runs.cleanChoice({
      tool: "t",
      title: "A",
      fields: [
        field({ key: "headline", maxLength: 50_000, default: "h".repeat(30_000), placeholder: "  A   headline  " }),
        field({ key: "short", maxLength: 10, default: "abcdefghijklmnop" }),
        field({ key: "plain", options: [{ id: "x", label: "X" }] }),
      ],
    } as unknown as Omit<RunChoice, "id">);
    const [headline, short, plain] = clean.fields;
    assert.equal(headline.maxLength, 20_000);
    assert.equal(headline.default.length, 20_000);
    assert.equal(headline.placeholder, "A headline");
    assert.equal(short.default, "abcdefghij");
    assert.deepEqual(plain.options, [], "a text field offers no options");
    assert.equal(plain.maxLength, undefined, "the default limit (1,000) is protocol.ts choiceTextMax's");
    assert.equal(protocol.choiceTextMax(plain), 1000);
  });

  it("one editable preview at most, only on a card with a document; it starts from that document", () => {
    const fields = [field({ key: "draft", editsPreview: true, maxLength: 5, default: "ignored" }), field({ key: "second", editsPreview: true })];
    const clean = runs.cleanChoice({ tool: "t", title: "A", fields, preview: { markdown: "# Doc" } } as unknown as Omit<RunChoice, "id">);
    assert.deepEqual(clean.fields.map((f) => [f.key, f.editsPreview ?? false, f.default, f.maxLength]), [
      ["draft", true, "# Doc", 20_000],
      ["second", false, "", undefined],
    ]);
    const without = runs.cleanChoice({ tool: "t", title: "A", fields } as unknown as Omit<RunChoice, "id">);
    assert.ok(without.fields.every((f) => !f.editsPreview));
  });

  it("showWhen only on an earlier field and one of its options; otherwise the field always shows", () => {
    const decision = { key: "decision", label: "Next", kind: "single", default: "approve", options: [{ id: "approve", label: "A", submitLabel: "  Go  " }, { id: "revise", label: "R" }] };
    const clean = runs.cleanChoice({
      tool: "t",
      title: "A",
      fields: [
        field({ key: "early", showWhen: { field: "decision", equals: "revise" } }),
        decision,
        field({ key: "notes", showWhen: { field: "decision", equals: "revise" } }),
        field({ key: "wrong", showWhen: { field: "decision", equals: "publish" } }),
        field({ key: "nowhere", showWhen: { field: "ghost", equals: "x" } }),
      ],
    } as unknown as Omit<RunChoice, "id">);
    assert.deepEqual(clean.fields.map((f) => [f.key, f.showWhen ?? null]), [
      ["early", null],
      ["decision", null],
      ["notes", { field: "decision", equals: "revise" }],
      ["wrong", null],
      ["nowhere", null],
    ]);
    assert.equal(clean.fields[1].options[0].submitLabel, "Go");
  });

  it("the answer as it counts: a closed field reads as its default, so it can open nothing either", () => {
    const fields = runs.cleanChoice({
      tool: "t",
      title: "A",
      fields: [
        { key: "decision", label: "Next", kind: "single", default: "approve", options: [{ id: "approve", label: "A" }, { id: "revise", label: "R" }] },
        { key: "how", label: "How", kind: "single", default: "light", showWhen: { field: "decision", equals: "revise" }, options: [{ id: "light", label: "L" }, { id: "deep", label: "D" }] },
        field({ key: "notes", showWhen: { field: "how", equals: "deep" } }),
      ],
    } as unknown as Omit<RunChoice, "id">).fields;
    assert.deepEqual(protocol.choiceValuesShown(fields, { decision: "approve", how: "deep", notes: "left over" }), { decision: "approve", how: "light", notes: "" });
    assert.deepEqual(protocol.choiceValuesShown(fields, { decision: "revise", how: "deep", notes: "more" }), { decision: "revise", how: "deep", notes: "more" });
  });
});

describe("kit.askApproval", () => {
  const base: ToolContext = { siteUrl: null, property: null, demo: false };
  const asked: Omit<RunChoice, "id" | "tool">[] = [];
  const reporter = (extra: Record<string, unknown>) =>
    ({ status: () => undefined, artifact: () => undefined, confirm: async () => false, ...extra }) as unknown as ToolContext["report"];
  const answering = (values: Record<string, string> | null) =>
    reporter({
      choose: async (c: Omit<RunChoice, "id" | "tool">) => {
        asked.push(c);
        return values;
      },
    });
  const ask = { ...APPROVAL, spend: "ai" as const, editable: true };

  it("asks once, with the document, the editor, Approve / Ask for changes and the notes", async () => {
    asked.length = 0;
    const got = await kit.askApproval({ ...base, report: answering({ edited: APPROVAL.preview.markdown, decision: "approve", notes: "" }) }, ask);
    assert.deepEqual(got, { decision: "approve", notes: "", edited: null });
    assert.equal(asked.length, 1);
    assert.equal(asked[0].submitLabel, "Approve & write");
    assert.equal(asked[0].spend, "ai");
    assert.deepEqual(asked[0].fields.map((f) => f.key), ["edited", "decision", "notes"]);
  });

  it("Ask for changes with notes; edited text; unedited text is no edit", async () => {
    assert.deepEqual(await kit.askApproval({ ...base, report: answering({ decision: "revise", notes: "  More on pricing " }) }, ask), {
      decision: "revise",
      notes: "More on pricing",
      edited: null,
    });
    assert.deepEqual(await kit.askApproval({ ...base, report: answering({ decision: "approve", edited: "# Mine" }) }, ask), {
      decision: "approve",
      notes: "",
      edited: "# Mine",
    });
    // Notes only count with Ask for changes.
    assert.equal(((await kit.askApproval({ ...base, report: answering({ decision: "approve", notes: "stale" }) }, ask)) as { notes: string }).notes, "");
  });

  it("an emptied editor approved is not an approval of the original: the step stops; with notes it is a revision of what was shown", async () => {
    for (const emptied of ["", "   \n\n  "]) {
      const got = (await kit.askApproval({ ...base, report: answering({ decision: "approve", edited: emptied }) }, ask)) as ToolResult;
      assert.ok(kit.isToolResult(got), JSON.stringify(emptied));
      assert.equal(got.summary.headline, "Not continued: the user approved an empty document — Approve the outline.");
      assert.match(got.summary.note ?? "", /Nothing more was made or spent/);
    }
    assert.deepEqual(await kit.askApproval({ ...base, report: answering({ decision: "revise", edited: "", notes: "Shorter" }) }, ask), {
      decision: "revise",
      notes: "Shorter",
      edited: null,
    });
  });

  it("a document longer than the card shows is shown, but not offered for editing", async () => {
    asked.length = 0;
    await kit.askApproval({ ...base, report: answering({ decision: "approve" }) }, { ...ask, preview: { markdown: "x".repeat(20_001) } });
    assert.deepEqual(asked[0].fields.map((f) => f.key), ["decision", "notes"]);
  });

  it("Cancel or timeout: not continued; no card possible: refused; Stop: stopped; the limit: said as the limit", async () => {
    const none = (await kit.askApproval({ ...base, report: answering(null) }, ask)) as ToolResult;
    assert.equal(none.summary.headline, "Not continued: the user did not approve — Approve the outline.");
    for (const report of [undefined, reporter({}), reporter({ canAsk: false, choose: async () => ({ decision: "approve" }) })]) {
      const refused = (await kit.askApproval({ ...base, report }, ask)) as ToolResult;
      assert.ok(kit.isToolResult(refused));
      assert.match(refused.summary.headline, /^Not run: Approve the outline — it needs the user's approval and this chat cannot ask for it\.$/);
    }
    const ac = new AbortController();
    const stopped = (await kit.askApproval({ ...base, signal: ac.signal, report: reporter({ choose: async () => (ac.abort(), null) }) }, ask)) as ToolResult;
    assert.equal(stopped.summary.headline, "Stopped.");
    const limited = (await kit.askApproval({ ...base, report: reporter({ choose: async () => null, overSpendLimit: () => true }) }, ask)) as ToolResult;
    assert.match(limited.summary.headline, /as many calls that spend credits as one answer may/);
    assert.equal(kit.isToolResult({ decision: "approve", notes: "", edited: null }), false);
  });
});
