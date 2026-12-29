// What a reply looks like, from a run's events or a saved message (components/aichat/runState):
// steps by id, narration vs answer, the live line and progress, confirms, choice cards, duplicates from a
// resumed stream, saved and older messages, the words for errors and times, artifact links, and
// approval cards (a document to approve: the live line, the transcript's words, hidden fields).
// `node components/aichat/__tests__/run.mjs runState`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const s = await import("../runState");
const protocol = await import("@/lib/ai/agent/protocol");
type RunEvent = import("@/lib/ai/agent/protocol").RunEvent;
type Body = import("@/lib/ai/agent/protocol").RunEventBody;

const T0 = Date.parse("2026-10-06T10:00:00.000Z");
/** Events with seq 1..n, one second apart. */
function events(...bodies: Body[]): RunEvent[] {
  return bodies.map((b, i) => ({ ...b, seq: i + 1, at: new Date(T0 + i * 1000).toISOString() }) as RunEvent);
}
const step = (id: string, label: string, status: "running" | "done" | "error" | "skipped", detail?: string): Body => ({
  type: "step",
  step: { id, kind: "tool", label, status, detail, tool: "gsc_metrics", startedAt: new Date(T0).toISOString() },
});

describe("reduceRun", () => {
  it("is 'starting' with no events", () => {
    const v = s.reduceRun([]);
    assert.equal(v.status, "starting");
    assert.equal(s.isWorking(v.status), true);
  });

  it("keeps one line per step id, in first-seen order, with its latest state", () => {
    const v = s.reduceRun(
      events(
        { type: "run", status: "running", conversationId: "c1", model: "gpt-x" },
        step("a", "Search Console: top movers", "running"),
        step("b", "Waited for the audit", "running"),
        step("a", "Search Console: top movers", "done", "8 queries"),
        step("b", "Waited for the audit", "error"),
      ),
    );
    assert.deepEqual(
      v.steps.map((x) => [x.id, x.status, x.detail]),
      [
        ["a", "done", "8 queries"],
        ["b", "error", undefined],
      ],
    );
    assert.equal(v.model, "gpt-x");
  });

  it("moves a round that led to tools into the narration, and keeps the last round as the answer", () => {
    const v = s.reduceRun(
      events(
        { type: "run", status: "running", conversationId: "c1" },
        { type: "content", round: 0, delta: "I'll check " },
        { type: "content", round: 0, delta: "Search Console." },
        step("a", "Search Console", "running"),
        step("a", "Search Console", "done"),
        { type: "content", round: 1, delta: "You lost **12** clicks." },
        { type: "run", status: "done", conversationId: "c1" },
      ),
    );
    assert.equal(v.narration, "I'll check Search Console.");
    assert.equal(v.answer, "You lost **12** clicks.");
    assert.equal(v.status, "done");
    assert.equal(v.liveLine, "");
  });

  it("shows a streaming round as the answer until a step proves it was narration", () => {
    const streaming = events(
      { type: "run", status: "running", conversationId: "c1" },
      { type: "content", round: 0, delta: "Let me look" },
    );
    assert.equal(s.reduceRun(streaming).answer, "Let me look");
    const then = [...streaming, ...events(step("a", "Look", "running")).map((e) => ({ ...e, seq: e.seq + 2 }))];
    const v = s.reduceRun(then);
    assert.equal(v.answer, "");
    assert.equal(v.narration, "Let me look");
  });

  it("reads the live line from the newest status or running step, and counted progress", () => {
    const v = s.reduceRun(
      events(
        { type: "run", status: "running", conversationId: "c1" },
        step("a", "Site audit of kelmio.example", "running"),
        { type: "status", text: "Crawling 120 of 500 pages", done: 120, total: 500 },
      ),
    );
    assert.equal(v.liveLine, "Crawling 120 of 500 pages");
    assert.deepEqual(v.progress, { done: 120, total: 500 });
    // A new step is newer news than the count.
    const w = s.reduceRun([...events({ type: "run", status: "running", conversationId: "c1" }), ...events(step("x", "Next", "running")).map((e) => ({ ...e, seq: 9 }))]);
    assert.equal(w.progress, null);
    assert.equal(w.liveLine, "Next");
  });

  it("does not keep a finished step's label as the live line", () => {
    const v = s.reduceRun(
      events(
        { type: "run", status: "running", conversationId: "c" },
        step("a", "Brain overview", "running"),
        step("a", "Brain overview", "done", "12 items"),
      ),
    );
    assert.equal(v.liveLine, "Working…");
    const writing = s.reduceRun(events({ type: "run", status: "running", conversationId: "c" }, step("a", "Look", "running"), step("a", "Look", "done"), { type: "content", round: 1, delta: "Here" }));
    assert.equal(writing.liveLine, "Writing the reply…");
    const answered = s.reduceRun(
      events(
        { type: "run", status: "running", conversationId: "c" },
        { type: "confirm", confirm: { id: "k", title: "Write it", detail: "", spend: "ai", tool: "write_content" } },
        { type: "confirmed", confirmId: "k", approved: true },
      ),
    );
    assert.equal(answered.liveLine, "Working…");
  });

  it("clamps progress and drops it once the run is over", () => {
    const v = s.reduceRun(events({ type: "run", status: "running", conversationId: "c" }, { type: "status", text: "x", done: 900, total: 500 }));
    assert.deepEqual(v.progress, { done: 500, total: 500 });
    const done = s.reduceRun(events({ type: "run", status: "running", conversationId: "c" }, { type: "status", text: "x", done: 1, total: 5 }, { type: "run", status: "done", conversationId: "c" }));
    assert.equal(done.progress, null);
  });

  it("tracks a confirm until its answer", () => {
    const confirm = { id: "k1", title: "Run a site audit of kelmio.example", detail: "Up to $0.10 at DataForSEO.", spend: "dataforseo" as const, tool: "audit_start" };
    const waiting = s.reduceRun(events({ type: "run", status: "running", conversationId: "c" }, { type: "confirm", confirm }, { type: "run", status: "waiting", conversationId: "c" }));
    assert.equal(waiting.status, "waiting");
    assert.deepEqual(waiting.confirms.map((c) => c.approved), [null]);
    assert.equal(waiting.liveLine, "Run a site audit of kelmio.example");
    const answered = s.reduceRun(events({ type: "run", status: "running", conversationId: "c" }, { type: "confirm", confirm }, { type: "confirmed", confirmId: "k1", approved: false }));
    assert.deepEqual(answered.confirms.map((c) => c.approved), [false]);
  });

  it("tells a timed-out question from the user's Skip by how long it waited", () => {
    const confirm = { id: "k2", title: "Write the client PDF", detail: "Uses your AI key.", spend: "ai" as const, tool: "audit_report_pdf" };
    const at = (ms: number) => new Date(T0 + ms).toISOString();
    const timedOut = s.reduceRun([
      { type: "run", status: "running", conversationId: "c", seq: 1, at: at(0) },
      { type: "confirm", confirm, seq: 2, at: at(1000) },
      { type: "confirmed", confirmId: "k2", approved: false, seq: 3, at: at(1000 + s.CONFIRM_TIMEOUT_MS) },
    ] as RunEvent[]);
    assert.equal(timedOut.confirms[0].by, "timeout");
    assert.equal(s.confirmOutcome(timedOut.confirms[0]), "No answer, not run");
    // A refusal seconds after the question is not a timeout — and nothing says it was the user's.
    const quick = s.reduceRun(events({ type: "run", status: "running", conversationId: "c" }, { type: "confirm", confirm }, { type: "confirmed", confirmId: "k2", approved: false }));
    assert.equal(quick.confirms[0].by, undefined);
    assert.equal(s.confirmOutcome(quick.confirms[0]), "Not run");
  });

  it("ignores an event it already has (a resumed stream overlapping)", () => {
    const list = events({ type: "run", status: "running", conversationId: "c" }, { type: "content", round: 0, delta: "Hi" });
    const v = s.reduceRun([...list, list[1]]);
    assert.equal(v.answer, "Hi");
    assert.equal(v.lastSeq, 2);
  });

  it("keeps artifacts by id and the reported error", () => {
    const art = { id: "a1", kind: "csv" as const, title: "Losing keywords", href: "/api/library/file?name=x" };
    const v = s.reduceRun(
      events(
        { type: "run", status: "running", conversationId: "c" },
        { type: "artifact", artifact: art },
        { type: "artifact", artifact: { ...art, title: "Losing keywords (28 days)" } },
        { type: "error", code: "upstream", message: "Search Console refused the request." },
        { type: "run", status: "error", conversationId: "c" },
      ),
    );
    assert.equal(v.artifacts.length, 1);
    assert.equal(v.artifacts[0].title, "Losing keywords (28 days)");
    assert.equal(v.error?.message, "Search Console refused the request.");
    assert.equal(s.isWorking(v.status), false);
  });

  it("knows its start and end, for the elapsed time", () => {
    const v = s.reduceRun(events({ type: "run", status: "running", conversationId: "c" }, { type: "content", round: 0, delta: "x" }, { type: "run", status: "cancelled", conversationId: "c" }));
    assert.equal(s.elapsedMs(v), 2000);
  });
});

describe("viewFromMessage", () => {
  it("reads a saved reply from its run extras", () => {
    const v = s.viewFromMessage({
      content: "Answer",
      runId: "r1",
      runStatus: "interrupted",
      steps: [{ id: "a", kind: "tool", label: "Audit", status: "running", startedAt: "" }],
      narration: "Starting the audit.",
      durationMs: 65_000,
      artifacts: [],
    });
    assert.equal(v.status, "interrupted");
    assert.equal(v.narration, "Starting the audit.");
    assert.equal(s.elapsedMs(v), 65_000);
  });

  it("turns older tool cards and memory chips into transcript lines", () => {
    const v = s.viewFromMessage({
      content: "Here you go",
      createdAt: "2026-09-01T00:00:00Z",
      memories: [{ id: "m", kind: "fact", content: "x" }],
      toolRuns: [
        { id: "t1", name: "web_search", label: "Web Search", status: "done", summary: { headline: "8 sources" } },
        { id: "t2", name: "gsc_metrics", label: "GSC", status: "error", error: "No property" },
      ],
    });
    assert.deepEqual(
      v.steps.map((x) => [x.label, x.detail, x.status]),
      [
        ["Recalled 1 thing from your Brain", undefined, "done"],
        ["Web Search", "8 sources", "done"],
        ["GSC", "No property", "error"],
      ],
    );
    assert.equal(v.status, "done");
  });

  it("splits an older failure warning off the text instead of showing the sign", () => {
    const v = s.viewFromMessage({ content: "Partial text\n\n⚠️ The plan's limit was reached." });
    assert.equal(v.answer, "Partial text");
    assert.equal(v.error?.message, "The plan's limit was reached.");
    const only = s.viewFromMessage({ content: "⚠️ Failed to fetch" });
    assert.equal(only.status, "error");
    assert.equal(s.plainError(only.error), "RanknestAI's local server didn't answer.");
  });

  it("marks a turn that never reached the server as an error", () => {
    const v = s.viewFromMessage({ content: "", localError: "AI chat couldn't start working on that." });
    assert.equal(v.status, "error");
    assert.equal(s.plainError(v.error), "AI chat couldn't start working on that.");
  });
});

describe("answers to confirms", () => {
  const confirm = (id: string) => ({ id, title: `Spend ${id}`, detail: "", spend: "dataforseo" as const, tool: "audit_start" });

  it("says 'You skipped' only for the user's own answer", () => {
    const view = { ...s.EMPTY_VIEW, confirms: [{ confirm: confirm("a"), approved: false }, { confirm: confirm("b"), approved: null }, { confirm: confirm("c"), approved: true }] };
    const answers = new Map([
      ["a", false],
      ["b", true],
    ]);
    const v = s.withAnswers(view, answers);
    assert.deepEqual(
      v.confirms.map((c) => [c.confirm.id, c.approved, c.by ?? null]),
      [
        ["a", false, "you"],
        // Answered here, before the server's event: shown as answered at once.
        ["b", true, "you"],
        ["c", true, null],
      ],
    );
    assert.deepEqual(v.confirms.map(s.confirmOutcome), ["You skipped", "You approved", "You approved"]);
    // Nothing to lay over: the same object back (the views memo relies on it).
    assert.equal(s.withAnswers(view, new Map()), view);
  });

  it("does not claim an answer the server settled the other way", () => {
    const view = { ...s.EMPTY_VIEW, confirms: [{ confirm: confirm("a"), approved: false, by: "timeout" as const }] };
    const v = s.withAnswers(view, new Map([["a", true]]));
    assert.equal(s.confirmOutcome(v.confirms[0]), "No answer, not run");
  });

  it("keeps a saved turn's answered questions, and leaves an open one to the live run", () => {
    const v = s.viewFromMessage({
      content: "Done",
      runId: "r",
      runStatus: "done",
      confirms: [
        { confirm: confirm("a"), approved: true },
        { confirm: confirm("b"), approved: false },
        { confirm: confirm("c"), approved: null },
      ],
    });
    assert.deepEqual(v.confirms.map((c) => [c.confirm.id, c.approved]), [
      ["a", true],
      ["b", false],
    ]);
    // A replay that no longer carries them still shows them.
    const live = s.reduceRun(events({ type: "run", status: "running", conversationId: "c" }, { type: "run", status: "done", conversationId: "c" }));
    assert.equal(s.mergeViews(live, v).confirms.length, 2);
  });
});

describe("mergeViews", () => {
  it("fills what a replay no longer carries from the saved message", () => {
    const live = s.reduceRun(events({ type: "run", status: "running", conversationId: "c" }, { type: "run", status: "done", conversationId: "c" }));
    const saved = s.viewFromMessage({ content: "Saved answer", runId: "r", runStatus: "done", durationMs: 4000 });
    const v = s.mergeViews(live, saved);
    assert.equal(v.answer, "Saved answer");
    assert.equal(v.status, "done");
  });
});

describe("words", () => {
  it("formats elapsed time", () => {
    assert.equal(s.formatElapsed(800), "0 s");
    assert.equal(s.formatElapsed(12_400), "12 s");
    assert.equal(s.formatElapsed(72_000), "1 min 12 s");
    assert.equal(s.formatElapsed(120_000), "2 min");
    assert.equal(s.formatElapsed(3_840_000), "1 h 4 min");
  });

  it("never shows a code or a stack as the failure", () => {
    assert.equal(s.plainError({ code: "x", message: "TypeError: cannot read 'a' at foo (bar.js:1:2)" }), "Something went wrong and the reply stopped.");
    assert.equal(s.plainError({ code: "x", message: "upstream_401" }), "Something went wrong and the reply stopped.");
    assert.match(s.plainError({ code: "no_ai", message: "" }), /Settings → API keys & models/);
    assert.equal(s.plainError({ code: "x", message: "The audit didn't finish in time." }), "The audit didn't finish in time.");
    assert.equal(s.plainError(null), "Something went wrong and the reply stopped.");
  });

  it("drops a declined spend's note to the model from the step line, and keeps every other detail", () => {
    const declined = "Skipped: Write “AI SEO checklist” — the user did not approve it.";
    assert.equal(s.stepDetailText({ status: "skipped", detail: declined }), undefined);
    assert.equal(s.stepDetailText({ status: "skipped", detail: "Not run: Site audit — this chat cannot ask." }), undefined);
    assert.equal(s.stepDetailText({ status: "skipped", detail: "Already checked today" }), "Already checked today");
    // Only a skipped step loses it: a finished tool's own headline may start with any word.
    assert.equal(s.stepDetailText({ status: "done", detail: "Skipped 3 pages that redirect" }), "Skipped 3 pages that redirect");
    assert.equal(s.stepDetailText({ status: "done", detail: "  " }), undefined);
  });

  it("names every spend kind in plain words: what it costs and who pays — never 'don't ask again'", () => {
    for (const k of ["dataforseo", "ai", "image", "quota", "x"] as const) {
      assert.match(s.SPEND_WORDS[k].short, /^(Costs|Uses) /);
      assert.match(s.SPEND_WORDS[k].cost, /\.$/);
      assert.doesNotMatch(JSON.stringify(s.SPEND_WORDS[k]), /ask again|without asking/i);
    }
    assert.match(s.SPEND_WORDS.x.short, /X data/);
  });
});

describe("artifact links", () => {
  it("opens a Library file on its Library page and downloads the file itself", () => {
    const href = "/api/library/file?name=2026-10%2Fabc.csv&id=u1";
    assert.equal(s.openHrefOf({ href, libraryId: "u1", librarySeq: 12 }), "/library/item/12");
    assert.equal(s.openHrefOf({ href, libraryId: "u1" }), "/library/item/u1");
    assert.equal(s.downloadHrefOf(href), `${href}&download=1`);
    assert.equal(s.downloadHrefOf(`${href}&download=1`), `${href}&download=1`);
  });

  it("looks a Library item up in the chat's own property, not the header's", () => {
    assert.equal(s.libraryScopedHref("/library/item/12", "kelmio.example"), "/library/item/12?siteUrl=kelmio.example");
    assert.equal(s.libraryScopedHref("/api/library/u1", "x:@kelmio"), "/api/library/u1?siteUrl=x%3A%40kelmio");
    assert.equal(s.libraryScopedHref("/library/item/12?tab=a#top", "kelmio.example/blog"), "/library/item/12?tab=a&siteUrl=kelmio.example%2Fblog#top");
    // General cannot be named (an empty siteUrl means "the header's"), and other hrefs are not lookups.
    assert.equal(s.libraryScopedHref("/library/item/12", ""), "/library/item/12");
    assert.equal(s.libraryScopedHref("/api/library/file?name=a.csv", "kelmio.example"), "/api/library/file?name=a.csv");
    assert.equal(s.libraryScopedHref("/flow/12", "kelmio.example"), "/flow/12");
    assert.equal(s.libraryScopedHref("/library/item/12?siteUrl=a.com", "kelmio.example"), "/library/item/12?siteUrl=a.com");
  });

  it("navigates to an in-app page as it is, and never to an API path or another site", () => {
    assert.equal(s.openHrefOf({ href: "/flow/12" }), "/flow/12");
    assert.equal(s.openHrefOf({ href: "/api/library/file?name=x" }), null);
    assert.equal(s.openHrefOf({ href: "https://example.com" }), null);
    assert.equal(s.openHrefOf({ href: "//evil.example/x" }), null);
    // One slash, and still another site: the URL parser reads "\" as "/" and drops tabs and newlines.
    for (const href of ["/\\evil.example/x", "/\t/evil.example", "/\n/evil.example", "javascript:alert(1)", "https://x"]) {
      assert.equal(s.openHrefOf({ href }), null, JSON.stringify(href));
      assert.equal(s.inAppPageHref(href), false, JSON.stringify(href));
    }
    assert.equal(s.inAppPageHref("/%5Cevil"), true);
    assert.equal(s.inAppPageHref("/library/item/3"), true);
    assert.equal(s.inAppPageHref("/flow/12?x=1#a"), true);
    assert.equal(s.inAppPageHref("/seo/audit/abc"), true);
    assert.equal(s.downloadHrefOf("/flow/12"), null);
  });
});

describe("choice cards", () => {
  type RunChoice = import("@/lib/ai/agent/protocol").RunChoice;
  const choice: RunChoice = {
    id: "ch_1",
    tool: "create_carousel",
    title: "Set up your carousel",
    fields: [
      { key: "template", label: "Template", kind: "gallery", default: "bold", options: [{ id: "bold", label: "Bold grid" }, { id: "calm", label: "Calm notes" }] },
      { key: "brand", label: "Brand", kind: "brand", default: "kelmio", options: [{ id: "kelmio", label: "kelmio.example" }, { id: "none", label: "No brand" }] },
      { key: "colors", label: "Colours", kind: "palette", allowCustom: true, default: "brand", options: [{ id: "brand", label: "The brand's colours", colorsFrom: "brand" }] },
    ],
  };
  const start: Body = { type: "run", status: "running", conversationId: "c" };
  const running = step("s1", "Make a carousel", "running");

  it("tracks a card until it is settled, and the live line asks for the choice meanwhile", () => {
    const waiting = s.reduceRun(events(start, running, { type: "choice", choice }, { type: "run", status: "waiting", conversationId: "c" }));
    assert.deepEqual(waiting.choices, [{ choice, values: null, settled: false }]);
    assert.equal(waiting.liveLine, "Waiting for your choice: Set up your carousel");
    assert.equal(s.needsAnswerOf(waiting), true);
    const values = { template: "calm", brand: "kelmio", colors: "custom:#111111,#ff3b30" };
    const chosen = s.reduceRun(events(start, running, { type: "choice", choice }, { type: "chosen", choiceId: "ch_1", values }));
    assert.deepEqual(chosen.choices, [{ choice, values, settled: true }]);
    assert.equal(chosen.liveLine, "Make a carousel");
    assert.equal(s.needsAnswerOf(chosen), false);
    // Nobody chose: settled with nothing, and a refusal ten minutes on was the timeout.
    const at = (ms: number) => new Date(T0 + ms).toISOString();
    const timedOut = s.reduceRun([
      { type: "run", status: "running", conversationId: "c", seq: 1, at: at(0) },
      { type: "choice", choice, seq: 2, at: at(1000) },
      { type: "chosen", choiceId: "ch_1", values: null, seq: 3, at: at(1000 + s.CHOICE_TIMEOUT_MS) },
    ] as RunEvent[]);
    assert.deepEqual([timedOut.choices[0].settled, timedOut.choices[0].values, timedOut.choices[0].by], [true, null, "timeout"]);
    assert.equal(s.choiceOutcome(timedOut.choices[0]), "No answer, not started");
    // An approval card (a preview) waits an hour: a null fifteen minutes on was the user's Cancel.
    const approval = { ...choice, preview: { title: "Draft", markdown: "# Draft" } };
    const settledAt = (ms: number) =>
      s.reduceRun([
        { type: "run", status: "running", conversationId: "c", seq: 1, at: at(0) },
        { type: "choice", choice: approval, seq: 2, at: at(1000) },
        { type: "chosen", choiceId: "ch_1", values: null, seq: 3, at: at(1000 + ms) },
      ] as RunEvent[]).choices[0].by;
    assert.deepEqual([settledAt(15 * 60_000), settledAt(s.APPROVAL_TIMEOUT_MS)], [undefined, "timeout"]);
  });

  it("lays the user's own answer over an open card at once, and a Cancel reads as theirs", () => {
    const open = s.reduceRun(events(start, { type: "choice", choice }));
    const mine = s.withChoices(open, new Map([["ch_1", { template: "calm" }]]));
    // Shown settled straight away, with the defaults for what the user left alone.
    assert.deepEqual(mine.choices[0], { choice, values: { template: "calm", brand: "kelmio", colors: "brand" }, settled: true, by: "you" });
    assert.equal(s.needsAnswerOf({ ...mine, status: "waiting" }), false);
    const cancelled = s.withChoices(open, new Map([["ch_1", null]]));
    assert.equal(s.choiceOutcome(cancelled.choices[0]), "You cancelled");
    // The server said otherwise (the card timed out before the answer landed): its word stands.
    const timedOut = { ...open, choices: [{ choice, values: null, settled: true, by: "timeout" as const }] };
    assert.equal(s.choiceOutcome(s.withChoices(timedOut, new Map([["ch_1", { template: "calm" }]])).choices[0]), "No answer, not started");
    // Nothing to lay over: the same object back (the views memo relies on it).
    assert.equal(s.withChoices(open, new Map()), open);
  });

  it("a reload keeps answered cards, and an unanswered one only once the turn has ended", () => {
    const values = { template: "bold", brand: "none", colors: "brand" };
    const working = s.viewFromMessage({
      content: "",
      runId: "r",
      runStatus: "waiting",
      choices: [
        { choice: { ...choice, id: "ch_a" }, values },
        { choice: { ...choice, id: "ch_b" }, values: null },
      ],
    });
    // The open card is the live run's to draw: a card from the save could be answered twice.
    assert.deepEqual(working.choices.map((c) => [c.choice.id, c.settled]), [["ch_a", true]]);
    assert.equal(s.needsAnswerOf(working), false);
    const ended = s.viewFromMessage({ content: "Stopped.", runId: "r", runStatus: "interrupted", choices: [{ choice, values: null }] });
    assert.deepEqual(ended.choices, [{ choice, values: null, settled: true }]);
    assert.equal(s.choiceOutcome(ended.choices[0]), "Not chosen");
    // A replay that no longer carries them still shows them.
    const live = s.reduceRun(events(start, { type: "run", status: "done", conversationId: "c" }));
    assert.equal(s.mergeViews(live, working).choices.length, 1);
    assert.equal(s.mergeViews(s.reduceRun(events(start, { type: "choice", choice })), working).choices[0].choice.id, "ch_1");
  });

  it("words the picks by their labels, custom colours by their values", () => {
    assert.equal(
      s.choiceSummary(choice, { template: "calm", brand: "kelmio", colors: "custom:#111111,#FF3B30" }),
      "Template: Calm notes · Brand: kelmio.example · Colours: Custom (#111111, #ff3b30)",
    );
    assert.equal(s.choiceSummary(choice, { template: "gone" }), "Template: gone");
    assert.equal(s.choiceOutcome({ values: { template: "calm" } }), "You chose");
  });

  it("drops the tool's 'did not choose' note from the skipped step line (the card's line says it)", () => {
    assert.equal(s.stepDetailText({ status: "skipped", detail: "Not started: Set up your carousel — the user did not choose." }), undefined);
  });
});

describe("approval cards (a choice card with a document)", () => {
  type RunChoice = import("@/lib/ai/agent/protocol").RunChoice;
  const doc = "# Local SEO for dentists\n\n## Why it matters";
  const approval: RunChoice = {
    id: "ch_ap",
    tool: "write_content",
    title: "Approve the outline",
    preview: { title: "Outline", markdown: doc, href: "/flow/12" },
    submitLabel: "Approve & write",
    spend: "ai",
    fields: [
      { key: "edited", label: "Edit", kind: "text", options: [], default: doc, multiline: true, maxLength: 20_000, editsPreview: true },
      {
        key: "decision",
        label: "Next",
        kind: "single",
        default: "approve",
        options: [
          { id: "approve", label: "Approve & write", submitLabel: "Approve & write" },
          { id: "revise", label: "Ask for changes", submitLabel: "Revise" },
        ],
      },
      { key: "notes", label: "What should change?", kind: "text", options: [], default: "", multiline: true, maxLength: 2000, showWhen: { field: "decision", equals: "revise" } },
    ],
  };
  const start: Body = { type: "run", status: "running", conversationId: "c" };

  it("the live line waits for an approval, naming it", () => {
    const waiting = s.reduceRun(events(start, step("s1", "Write", "running"), { type: "choice", choice: approval }));
    assert.equal(waiting.liveLine, "Waiting for your approval: Approve the outline");
    assert.equal(s.needsAnswerOf(waiting), true);
    // The protocol's own line (GET /api/ai/runs statusText) says the same.
    assert.equal(protocol.liveLine(events(start, { type: "choice", choice: approval })), "Waiting for your approval: Approve the outline");
  });

  it("words the outcome as one line: approved, edited and approved, changes asked for (the notes, cut)", () => {
    const by = (values: Record<string, string> | null, who?: "you" | "timeout") => s.approvalOutcome({ choice: approval, values, by: who });
    assert.deepEqual(by({ edited: doc, decision: "approve", notes: "" }), { outcome: "You approved", about: "Approve the outline" });
    assert.deepEqual(by({ edited: `${doc}\n- Reviews`, decision: "approve", notes: "" }), { outcome: "You edited and approved", about: "Approve the outline" });
    // Notes typed and then hidden again (back to Approve) say nothing.
    assert.deepEqual(by({ edited: doc, decision: "approve", notes: "left over" }), { outcome: "You approved", about: "Approve the outline" });
    assert.deepEqual(by({ edited: doc, decision: "revise", notes: "Shorter\n\nintro" }), { outcome: "You asked for changes", about: "Shorter intro" });
    const long = by({ edited: doc, decision: "revise", notes: "word ".repeat(100) })!;
    assert.ok(long.about.length <= 160 && long.about.endsWith("…"));
    assert.deepEqual(by({ edited: doc, decision: "revise", notes: "  " }), { outcome: "You asked for changes", about: "Approve the outline" });
    assert.deepEqual(by(null, "you"), { outcome: "You cancelled", about: "Approve the outline" });
    assert.deepEqual(by(null, "timeout"), { outcome: "No answer, not continued", about: "Approve the outline" });
    assert.deepEqual(by(null), { outcome: "Not approved", about: "Approve the outline" });
    // Any other card is not an approval.
    assert.equal(s.approvalOutcome({ choice: { ...approval, preview: undefined }, values: {} }), null);
  });

  it("the user's answer laid over the open card counts as the server will: a hidden field keeps its default", () => {
    const open = s.reduceRun(events(start, { type: "choice", choice: approval }));
    const mine = s.withChoices(open, new Map([["ch_ap", { decision: "approve", notes: "stale" }]]));
    assert.deepEqual(mine.choices[0].values, { edited: doc, decision: "approve", notes: "" });
  });

  it("a reloaded turn keeps the document and the spend, read-only", () => {
    const values = { edited: doc, decision: "approve", notes: "" };
    const saved = s.viewFromMessage({ content: "Written.", runId: "r", runStatus: "done", choices: [{ choice: approval, values }] });
    assert.deepEqual(saved.choices, [{ choice: approval, values, settled: true }]);
    assert.equal(saved.choices[0].choice.preview?.markdown, doc);
    assert.equal(saved.choices[0].choice.spend, "ai");
  });

  it("a text answer reads as one short line in a choice's summary; an edited document never does", () => {
    const headline: RunChoice = {
      ...approval,
      preview: undefined,
      fields: [
        { key: "headline", label: "Headline", kind: "text", options: [], default: "" },
        { key: "size", label: "Size", kind: "single", default: "a", options: [{ id: "a", label: "Square" }] },
      ],
    };
    assert.equal(s.choiceSummary(headline, { headline: "Five\nfixes ".repeat(20), size: "a" }).length < 120, true);
    assert.equal(s.choiceSummary(headline, { headline: "", size: "a" }), "Size: Square");
    assert.equal(s.choiceSummary(approval, { edited: "x".repeat(5000), decision: "revise", notes: "More" }), "Next: Ask for changes · What should change?: More");
  });
});
