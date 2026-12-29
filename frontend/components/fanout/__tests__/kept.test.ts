// AI analyses and reports that were paid for, at least in part, and aren't saved. They always show, say
// what's missing, and can be saved, copied or discarded for free. Finishing one asks first, and sends
// exactly what its question showed: only what's missing. Every paid request is counted.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickView } from "@/components/v2/shell/pageTools";
import { go, type Fiber, type Page } from "@/components/aivis/__tests__/pageRunner";
import { API, CARD, HOME, MARKUP, SIZE, calls, hold, settled, spends, unknown, world, type Call } from "./server";
import { BASE, open } from "./pages";
import { setProperty } from "./stubs/property";

const OTHER = "sc-domain:other.example";
const OPPS = `${API}/opportunities`;
const COMPARE = `${API}/grounding/compare`;
const paid = () => calls.filter(spends);
const changes = () => calls.filter((c) => c.method === "POST");
const has = (page: Page, name: string | RegExp) => page.buttons().some((b) => (typeof name === "string" ? page.name(b) === name : name.test(page.name(b))));
const dialogYes = (page: Page): Fiber => page.buttons(page.dialog()!).find((b) => page.name(b) !== "Cancel")!;
const includes = (page: Page, ...words: string[]) => {
  for (const w of words) assert.ok(page.text().includes(w), `${w}\n\nin: ${page.text()}`);
};
async function pickProperty(page: Page, property: string) {
  setProperty(property);
  await page.settle();
}
/** Runs something with a clipboard, and returns what was copied. */
async function copying(run: () => Promise<void>): Promise<string[]> {
  const copied: string[] = [];
  const before = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
  Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
  try {
    await run();
  } finally {
    if (before) Object.defineProperty(globalThis.navigator, "clipboard", before);
    else delete (globalThis.navigator as { clipboard?: unknown }).clipboard;
  }
  return copied;
}

describe("an analysis that stopped part-way", () => {
  const MISSING = "7 queries weren't analyzed, and its lists weren't merged, so some things to write may repeat";

  it("shows whatever else is on the page, and nothing is sent by itself", async () => {
    for (const state of [{}, { empty: true }, { copied: false }, { covered: false, analyzed: false }, { noKeys: true }] as const)
      for (const view of ["", "?view=board", "?view=map"]) {
        const page = await open(`/opportunities${view}`, { ...state, analysis: "partial" });
        includes(page, "An AI analysis stopped part-way. It isn't complete, and what it found is kept.", `Missing: ${MISSING}.`, "It's kept on this computer, even if the app restarts");
        assert.deepEqual([paid().length, unknown], [0, []]);
        // The one-time copy of earlier checks takes its own free steps, and then the page is whole.
        assert.ok(changes().every((c) => c.body.action === "backfill"));
      }
  });

  it("is finished only after its price question, which sends exactly what it showed", async () => {
    const page = await open("/opportunities", { analysis: "partial" });
    await page.press(page.button("Finish the rest · 2 AI calls"));
    assert.equal(paid().length, 0, "it only asks");
    const question = page.text(page.dialog()!);
    for (const words of ["Finish the AI analysis of example.com?", "2 AI calls (gpt-5-mini, billed to your key)", "about 2,600 tokens in all", `Only for what's missing: ${MISSING}.`, "What it already found is kept, and isn't paid for again."]) assert.ok(question.includes(words), `${words}: ${question}`);
    assert.ok(!question.includes("may already have been charged"));
    assert.equal(page.name(dialogYes(page)), "Finish · 2 AI calls");
    const yes = dialogYes(page);
    await page.press(yes);
    await page.press(yes);
    assert.deepEqual(changes().map((c) => [c.path, c.body]), [[OPPS, { property: HOME, approvedCalls: 2, approvedTokens: SIZE.finish, approvedModel: SIZE.model, action: "finish", id: "w-analysis" }]], "one press, one request");
    assert.ok(!page.text().includes("stopped part-way"), "it's done");
    assert.equal(page.dialog(), null);
  });

  it("says when a call that's sent again may already have been charged", async () => {
    const page = await open("/opportunities", { analysis: "cutOff" });
    includes(page, "The app stopped in the middle of an AI analysis.", "1 AI call had been sent when the app stopped, and may have been charged: no answer came back, so finishing sends it again.");
    assert.ok(!has(page, "Save without the rest") && !has(page, "Copy"), "there's nothing to save or copy");
    await page.press(page.button(/^Finish the rest/));
    assert.ok(page.text(page.dialog()!).includes("This includes 1 AI call that had been sent when the app stopped. It may already have been charged, and would be sent again."));
    assert.equal(paid().length, 0);
  });

  it("stays when its price changed, with the new one, which needs its own yes", async () => {
    const page = await open("/opportunities", { analysis: "partial", refuses: true });
    await page.press(page.button(/^Finish the rest/));
    await page.press(dialogYes(page));
    assert.equal(paid().length, 1);
    assert.equal(page.dialog(), null);
    includes(page, "The number of calls changed. Nothing was spent.", "stopped part-way");
    await page.settle();
    assert.equal(paid().length, 1, "and doesn't go again by itself");
  });

  it("can't be finished without an AI model, but can still be saved, copied or discarded", async () => {
    const page = await open("/opportunities", { analysis: "partial", noKeys: true });
    assert.equal(page.all().find((f) => f.type === "button" && page.name(f).startsWith("Finish the rest"))!.props.disabled, true);
    includes(page, "It needs an AI model: pick one in Settings → API keys & models.");
    assert.ok(has(page, "Save without the rest") && has(page, "Copy") && has(page, "Discard"));
  });

  it("can be saved without the rest, free, and stays if that fails", async () => {
    const page = await open("/opportunities", { analysis: "partial", saveFails: true });
    includes(page, "If you save without the rest, it can't be finished later.");
    await page.press(page.button("Save without the rest"));
    includes(page, "It could not be saved. It's kept. It's still here.", "stopped part-way");
    world.saveFails = false;
    const held = hold((c) => c.body.action === "keep");
    const save = page.button("Save without the rest");
    await page.press(save);
    await page.press(save);
    assert.equal(page.all().find((f) => page.name(f) === "Discard")!.props.disabled, true);
    held[0].letGo();
    await page.settle();
    assert.equal(held.length, 1, "two presses save once");
    assert.ok(!page.text().includes("stopped part-way"));
    assert.deepEqual(changes().map((c) => c.body), [1, 2].map(() => ({ property: HOME, action: "keep", id: "w-analysis" })));
    assert.deepEqual([settled, paid().length], [[`keep w-analysis for ${HOME}`], 0]);
  });

  it("that finished but couldn't be saved only offers to save it again", async () => {
    const page = await open("/opportunities", { analysis: "unsaved", onDisk: false });
    includes(page, "An AI analysis finished and was paid for, but it could not be saved on this computer.", "reloading or closing the app could lose it");
    assert.ok(!has(page, /^Finish/));
    await page.press(page.button("Save again"));
    assert.deepEqual([settled, paid().length], [[`keep w-analysis for ${HOME}`], 0]);
  });

  it("keeps an answer that isn't a list, as plain text to copy or discard", async () => {
    const copied = await copying(async () => {
      const page = await open("/opportunities", { analysis: "unusable" });
      includes(page, "An AI analysis was paid for, but its answer wasn't the list it was asked for.", `Not a list. ${MARKUP}`);
      assert.ok(!has(page, "Save without the rest"));
      await page.press(page.button("Copy"));
      includes(page, "Copied. It stays here until you save it or discard it.");
    });
    assert.ok(copied[0].includes("## Answer 1 that couldn't be used\n\n```text\nNot a list."), copied[0]);
    assert.ok(copied[0].includes("- Site: example.com"), copied[0]);
    assert.equal(paid().length, 0);
  });

  it("is only discarded after saying what would be lost", async () => {
    const page = await open("/opportunities", { analysis: "partial" });
    await page.press(page.button("Discard"));
    const question = page.text(page.dialog()!);
    for (const words of ["Discard this paid analysis?", "For example.com: 2 things to write, from 1 AI call that was paid for.", "can't be undone", "Analyzing again pays for all of it."]) assert.ok(question.includes(words), `${words}: ${question}`);
    await page.press(page.button("Cancel", page.dialog()!));
    assert.deepEqual([changes().length, has(page, "Discard")], [0, true]);
    await page.press(page.button("Discard"));
    await page.press(dialogYes(page));
    assert.deepEqual(changes().map((c) => c.body), [{ property: HOME, action: "discard", id: "w-analysis", confirmed: true }]);
    assert.ok(!page.text().includes("stopped part-way"));
    assert.equal(paid().length, 0);
  });

  it("that's running in another window says so, and can be checked on for free", async () => {
    const page = await open("/opportunities", { analysis: "running" });
    includes(page, "The AI analysis of example.com is still running.");
    world.analysis = "none";
    await page.press(page.button("Check again"));
    assert.ok(!page.text().includes("is still running"));
    assert.equal(changes().length, 0);
  });

  it("that was joined says nothing more was charged", async () => {
    for (const [state, button] of [[{}, "Analyze again"], [{ analysis: "partial" }, "Finish the rest · 2 AI calls"]] as const) {
      const page = await open("/opportunities", { ...state, joins: true });
      await page.press(page.button(button));
      await page.press(dialogYes(page));
      includes(page, "This analysis was already running, or had just finished, so that one was opened. You weren't charged again.");
      assert.equal(paid().length, 1);
    }
  });

  it("says what's missing once it's saved, and in its export", async () => {
    const page = await open("/opportunities", { cutAnalysis: true });
    includes(page, `This analysis isn't complete: ${MISSING}.`);
    assert.ok(!(await open("/opportunities")).text().includes("isn't complete"));
  });
});

describe("a save or discard whose answer never came back", () => {
  it("never says that nothing happened", async () => {
    for (const [at, state, saveButton] of [["/opportunities", { analysis: "partial" }, "Save without the rest"], ["/grounding/compare?keyword=tents", { report: "unsaved" }, "Save again"]] as const)
      for (const [button, words] of [[saveButton, "saved"], ["Discard", "discarded"]] as const) {
        const page = await open(at, { ...state, answerLost: true });
        await page.press(page.button(button));
        if (page.dialog()) await page.press(dialogYes(page));
        includes(page, `It may still have been ${words}: check before you try again.`);
        assert.ok(!/Nothing was discarded|It's still here/.test(page.text()));
        assert.ok(!has(page, "Discard"), "it was checked, and it's gone");
        assert.deepEqual([settled.length, paid().length], [1, 0]);
      }
  });
});

describe("an approval", () => {
  const isOpps = (c: Call) => c.method === "GET" && c.path === OPPS;

  it("for one property's analysis can never pay for another's", async () => {
    for (const [state, button, seen] of [[{}, "Analyze again", "Group 2 weak"], [{ analysis: "partial" }, /^Finish the rest/, "Finish the AI analysis of example.com?"]] as const) {
      const page = await open("/opportunities", state);
      await page.press(page.button(button));
      assert.ok(page.text(page.dialog()!).includes(seen));
      const yes = dialogYes(page);
      const held = hold(isOpps);
      await pickProperty(page, OTHER);
      // The yes of a question that's still there, or one that was pressed just before it closed.
      await page.press(page.dialog() ? dialogYes(page) : yes);
      assert.deepEqual(paid().map((c) => c.body.property), [], "example.com's price was never approved for other.example");
      assert.equal(page.dialog(), null, "the question goes with what it was about");
      assert.ok(!has(page, /^(Analyze|Finish|Save|Search)/), "and so do its buttons");
      held[0].letGo();
      await page.settle();
      await page.press(page.button("Analyze again"));
      await page.press(dialogYes(page));
      assert.deepEqual(paid().map((c) => c.body.property), [OTHER]);
    }
  });

  it("isn't answered under another property by a late reply", async () => {
    const page = await open("/opportunities", { refuses: true });
    const held = hold((c) => c.body.action === "analyze");
    await page.press(page.button("Analyze again"));
    await page.press(dialogYes(page));
    await pickProperty(page, OTHER);
    const before = calls.length;
    held[0].letGo();
    await page.settle();
    assert.ok(!page.text().includes("The number of calls changed."));
    assert.equal(calls.length, before, "and nothing is loaded for it");
    assert.ok(has(page, "Analyze again"), "this one can have its own");
    assert.deepEqual(paid().map((c) => c.body.property), [HOME]);
  });

  it("that couldn't reach the app says it may have been paid for", async () => {
    const page = await open("/opportunities", { offline: true });
    await page.press(page.button("Analyze again"));
    await page.press(dialogYes(page));
    includes(page, "The analysis may still be running, and may have been paid for.");
    const compare = await open("/grounding/compare?keyword=tents", { compared: "read", offline: true });
    await compare.press(compare.button("Write the AI report"));
    await compare.press(dialogYes(compare));
    includes(compare, "The report may still be being written, and may have been paid for.");
    assert.equal(paid().length, 1, "neither tries again by itself");
  });
});

describe("a paid report that isn't saved", () => {
  const at = (keyword: string) => `/grounding/compare${keyword && `?keyword=${keyword}`}`;

  it("shows for every keyword, in both views, and only for its own property", async () => {
    for (const keyword of ["", "tents", "stoves"])
      for (const view of ["comparison", "depth"]) {
        const page = await open(at(keyword), { report: "unsaved" });
        if (keyword) pickView(view);
        await page.settle();
        includes(page, "An AI report was paid for, but it could not be saved on this computer.", "For “tents” on example.com", "It's kept on this computer, even if the app restarts", `The AI's words. ${MARKUP}`);
        await pickProperty(page, OTHER);
        assert.ok(!page.text().includes("An AI report was paid for"));
        assert.equal(changes().length, 0);
      }
  });

  it("is saved again for free, once, and stays if that fails", async () => {
    const page = await open(at("stoves"), { report: "unsaved", saveFails: true });
    await page.press(page.button("Save again"));
    includes(page, "It could not be saved. It's kept. It's still here.", "An AI report was paid for");
    world.saveFails = false;
    const held = hold((c) => c.body.action === "save");
    const save = page.button("Save again");
    await page.press(save);
    await page.press(save);
    held[0].letGo();
    await page.settle();
    assert.equal(held.length, 1, "two presses save once");
    assert.ok(!page.text().includes("An AI report was paid for"));
    assert.deepEqual(changes().map((c) => [c.params.property, c.body]), [1, 2].map(() => [HOME, { action: "save", work: "w-report" }]));
    assert.deepEqual([settled, paid().length], [[`save w-report for ${HOME}`], 0]);
  });

  it("keeps an answer that isn't a report, to copy, and is only discarded after a question", async () => {
    const copied = await copying(async () => {
      const page = await open(at("tents"), { report: "unusable" });
      includes(page, "An AI report was paid for, but the AI's answer wasn't a report.", "Writing the report again is a new AI call.");
      assert.ok(!has(page, "Save again"));
      await page.press(page.button("Copy"));
      await page.press(page.button("Discard"));
      const question = page.text(page.dialog()!);
      for (const words of ["Discard this paid report?", "The AI's answer for “tents” on example.com", "can't be undone", "is a new AI call"]) assert.ok(question.includes(words), `${words}: ${question}`);
      await page.press(page.button("Cancel", page.dialog()!));
      assert.equal(changes().length, 0);
      await page.press(page.button("Discard"));
      await page.press(dialogYes(page));
      assert.deepEqual(changes().map((c) => [c.params.property, c.body]), [[HOME, { action: "discard", work: "w-report", confirmed: true }]]);
      assert.ok(!has(page, "Discard"));
    });
    assert.ok(copied[0].includes("# AI report for “tents”, as the AI sent it") && copied[0].includes("```text\nThe AI's words."), copied[0]);
    assert.equal(paid().length, 0);
  });

  it("says when it may have been charged, or is being written in another window", async () => {
    let page = await open(at("tents"), { report: "cutOff" });
    includes(page, "The app stopped while an AI report was being written.", "No answer came back, and it may have been charged.", "you'll see the price before anything is sent");
    assert.ok(!has(page, "Copy") && !has(page, "Save again") && has(page, "Discard"));
    page = await open(at("stoves"), { report: "running" });
    includes(page, "The AI report for “tents” is still running.");
    world.report = "none";
    await page.press(page.button("Check again"));
    assert.ok(!page.text().includes("is still running"));
    assert.equal(changes().length, 0);
  });

  it("is never shown as none when it can't be checked for, or replaced by an older check", async () => {
    let page = await open(at("tents"), { report: "unsaved", heldFails: true });
    includes(page, "RanknestAI couldn't check whether any paid reports are waiting to be saved. If there are, they're still kept.");
    world.heldFails = false;
    await page.press(page.button("Try again", page.all().find((f) => f.props.role === "alert" && page.text(f).includes("any paid reports"))!));
    includes(page, "An AI report was paid for");

    page = await open(at("tents"));
    const held = hold((c) => c.path === COMPARE && c.params.held === "1");
    await pickProperty(page, OTHER);
    await pickProperty(page, HOME);
    world.report = "unsaved";
    await pickProperty(page, OTHER);
    await pickProperty(page, HOME);
    for (const n of [3, 1, 0, 2]) {
      held[n].letGo();
      await page.settle();
      includes(page, "An AI report was paid for");
    }
  });

  it("is found straight after it's bought, without asking for another", async () => {
    const page = await open(at("tents"), { compared: "read", reportFails: true });
    await page.press(page.button("Write the AI report"));
    world.report = "unusable";
    await page.press(dialogYes(page));
    includes(page, "An AI report was paid for, but the AI's answer wasn't a report.");
    assert.equal(paid().length, 1);
  });

  it("that was joined says nothing more was charged", async () => {
    const page = await open(at("tents"), { compared: "read", joins: true });
    await page.press(page.button("Write the AI report"));
    await page.press(dialogYes(page));
    includes(page, "This report was already being written, or had just been written, so that one was opened. You weren't charged again.");
    assert.equal(paid().length, 1);
  });
});

describe("a report that was cut off", () => {
  const CUT = "This report isn't complete: the AI's answer was cut off. Missing or cut short: the fixes, what not to copy.";

  it("says what's missing, and asks before writing only that", async () => {
    const page = await open("/grounding/compare?keyword=tents", { cutReport: true });
    includes(page, CUT);
    await page.press(page.button("Write what's missing · asks first"));
    assert.equal(paid().length, 0);
    const question = page.text(page.dialog()!);
    for (const words of ["Write what's missing from the AI report?", "Only for what's missing or cut short: the fixes, what not to copy.", "isn't paid for again", "for about 4,321 tokens"]) assert.ok(question.includes(words), `${words}: ${question}`);
    const yes = dialogYes(page);
    await page.press(yes);
    await page.press(yes);
    assert.deepEqual(paid().map((c) => [c.params.property, c.body]), [[HOME, { action: "finish", id: "c1", approved: true, approvedTokens: SIZE.rest, approvedModel: SIZE.model, card: CARD }]]);
    assert.ok(!page.text().includes("isn't complete"));
  });

  it("can't be finished for another keyword or property than its question", async () => {
    for (const change of [(page: Page) => pickProperty(page, OTHER), async (page: Page) => (go(`${BASE}/grounding/compare?keyword=stoves`), page.settle())]) {
      const page = await open("/grounding/compare?keyword=tents", { cutReport: true });
      await page.press(page.button("Write what's missing · asks first"));
      const yes = dialogYes(page);
      await change(page);
      await page.press(page.dialog() ? dialogYes(page) : yes);
      assert.equal(page.dialog(), null);
      assert.equal(paid().length, 0);
    }
  });

  it("says so in its export, and when it's from an earlier reading", async () => {
    const { exportedReport } = await import("../grounding/KeptReports");
    const report = { summary: "A summary.", why: [], lacks: [], fixes: [], dontCopy: [], model: "m", createdAt: "" };
    assert.equal(exportedReport({ ...report, missing: ["fixes", "dontCopy"] } as never)!.summary, "This report isn't complete. Missing or cut short: the fixes, what not to copy. A summary.");
    assert.equal(exportedReport(report)!.summary, "A summary.");
    const page = await open("/grounding/compare?keyword=tents", { cutReport: true, compared: "earlier" });
    includes(page, CUT);
    assert.ok(!has(page, "Write what's missing · asks first"), "its pages have been read again since");
  });
});
