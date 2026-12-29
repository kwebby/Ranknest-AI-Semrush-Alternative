// AI Responses may only spend from the button in its price question. These tests open the real page and
// watch every request: opening it at any address, its views, saved runs, follow-ups, and pressing
// everything there is, never ask an assistant anything. mutants.mjs takes each protection away in turn,
// and checks that these tests then fail.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pageQuestion, pickView, readPageTools } from "@/components/v2/shell/pageTools";
import { address, go, type Fiber, type Page } from "@/components/aivis/__tests__/pageRunner";
import { PROMPT, calls, gate, spends } from "./server";
import { dialogOf, field, nothingDeleted, nothingSpent, onlyRead, open, pressEverything, yes } from "./pages";

const BASE = "/geo/ai-responses";
const ANSWERS = "/api/geo/ai-responses";
const ADDRESSES = ["", "?view=agreement", "?view=full", "?saved=run-1", "?saved=run-1&view=agreement", "?saved=run-1&view=full", "?saved=run-chat", "?saved=missing", "?saved=serp-1", "?saved=research-1&view=full"];

const prompt = (page: Page): Fiber => field(page, (f) => f.props.id === "air-prompt");
const picker = (page: Page): Fiber => page.all().find((f) => f.props["aria-labelledby"] === "air-models")!;
const choose = (page: Page, name: RegExp) => page.press(page.button(name, picker(page)));
const asks = () => calls.filter((c) => c.method === "POST" && c.path === ANSWERS);

/** Types a question and presses Search. */
async function search(page: Page, text = "Which tent is best?") {
  await page.type(prompt(page), text);
  await page.press(page.button("Search"));
}

describe("opening AI Responses", () => {
  it("only reads, at every address", async () => {
    for (const at of ADDRESSES)
      for (const narrow of [false, true]) {
        const page = await open(BASE + at, { narrow });
        onlyRead(at || "with nothing");
        assert.ok(!page.dialog(), `${at}: a price question is only ever opened by a press`);
        assert.ok(calls.some((c) => c.path === `${ANSWERS}/models`), `${at} really opened`);
      }
  });

  it("shows the saved run in its address, and nothing for one that's gone or another tool's", async () => {
    let page = await open(`${BASE}?saved=run-1`);
    assert.equal(prompt(page).props.value, PROMPT);
    assert.equal(page.all().filter((f) => f.type === "article").length, 4, "the four answers that were saved");
    for (const id of ["missing", "serp-1", "research-1"]) {
      page = await open(`${BASE}?saved=${id}`);
      assert.equal(page.all().filter((f) => f.type === "article").length, 0);
      assert.ok(page.text().includes("Type a prompt, choose which assistants to ask"));
      assert.equal(address().search, "", `${id} is taken out of the address`);
    }
  });

  it("starts with only ChatGPT, on its cheapest model", async () => {
    const page = await open(BASE);
    assert.deepEqual(page.buttons(picker(page)).filter((b) => b.props["aria-pressed"] === true).map((b) => page.name(b)), ["ChatGPTOpenAI"]);
    await search(page);
    assert.match(page.text(dialogOf(page)), /ChatGPT \(chat_gpt-cheap, web search\)/);
  });

  it("only reads again when its tab is opened again", async () => {
    const page = await open(`${BASE}?saved=run-1`);
    pickView("agreement");
    await page.settle();
    const kept = address().search;
    assert.deepEqual([...new URLSearchParams(kept)].sort(), [["saved", "run-1"], ["view", "agreement"]]);
    await open(BASE + kept);
    onlyRead("reopened");
  });
});

describe("the price question", () => {
  it("lists each assistant with its price, and Cancel spends nothing", async () => {
    const page = await open(BASE);
    for (const name of [/^Gemini/, /^Claude/, /^Perplexity/, /^Google AI Mode/]) await choose(page, name);
    onlyRead("choosing assistants");
    await search(page);
    nothingSpent("Search");
    const card = page.text(dialogOf(page));
    assert.match(card, /^Ask 5 assistants\?/);
    for (const line of [/ChatGPT \(chat_gpt-cheap, web search\): about \$/, /Gemini \(/, /Claude \(/, /Perplexity \(/, /Google AI Mode \(desktop, United States, English\): \$0\.004/, /from your DataForSEO balance/]) assert.match(card, line);
    assert.match(page.name(yes(page)), /^Ask · about \$[\d.]+–\$[\d.]+$/);
    await page.press(page.button("Cancel", dialogOf(page)));
    assert.ok(!page.dialog());
    nothingSpent("cancelled");
  });

  it("asks exactly what it listed, once, then compares and saves the answers", async () => {
    const page = await open(BASE);
    await choose(page, /^Google AI Mode/);
    await choose(page, /^Claude/);
    await page.press(page.button("Claude web search"));
    await search(page, "  Which tent is best?  ");
    await page.press(yes(page));
    assert.deepEqual(
      asks().map((c) => c.body),
      [
        { provider: "chat_gpt", model: "chat_gpt-cheap", prompt: "Which tent is best?", webSearch: true },
        { provider: "claude", model: "claude-cheap", prompt: "Which tent is best?", webSearch: false },
        { provider: "ai_mode", model: "Google AI Mode", prompt: "Which tent is best?", webSearch: true, location: "United States", language: "en", device: "desktop" },
      ],
    );
    assert.deepEqual(calls.filter(spends).map((c) => c.path), [ANSWERS, ANSWERS, ANSWERS, `${ANSWERS}/analyze`], "and one comparison");
    assert.equal(calls.filter((c) => c.path === `${ANSWERS}/save`).length, 1);
    const [saved] = calls.filter((c) => c.path === `${ANSWERS}/save`);
    assert.equal((saved.body as { property?: unknown }).property, "sc-domain:example.com", "saved for the site that was selected when it was asked");
    assert.ok(page.text().includes("DataForSEO charged $0.044 for these answers."), "what it really cost");
    assert.equal(address().search, "?saved=run-new", "its tab comes back to it");
    assert.ok(!page.dialog());
  });

  it("can't be skipped with the keyboard, and Enter alone does nothing", async () => {
    const page = await open(BASE);
    await page.type(prompt(page), "Which tent is best?");
    await page.key(prompt(page), "Enter");
    onlyRead("Enter");
    assert.ok(!page.dialog());
    (prompt(page).props.onKeyDown as (e: unknown) => void)({ key: "Enter", metaKey: true });
    await page.settle();
    nothingSpent("Cmd+Enter");
    assert.ok(dialogOf(page));
    (prompt(page).props.onKeyDown as (e: unknown) => void)({ key: "Enter", ctrlKey: true });
    await page.settle();
    nothingSpent("Ctrl+Enter while it's asking");
  });

  it("is still asked when the free check fails", async () => {
    const page = await open(BASE, { check: false });
    await search(page);
    nothingSpent("the check failed");
    assert.match(page.text(dialogOf(page)), /^Ask ChatGPT\?/);
  });

  it("isn't reached in a language Google AI Mode doesn't answer in", async () => {
    const page = await open(BASE, { language: false });
    await choose(page, /^Google AI Mode/);
    await search(page);
    onlyRead("an unsupported language");
    assert.ok(!page.dialog());
    assert.ok(page.text().includes("Google AI Mode doesn't answer in Esperanto yet."));
  });

  it("can't be opened without a question or an assistant, or while a run is going", async () => {
    const page = await open(BASE);
    assert.throws(() => page.button("Search"), "there's no question");
    await page.type(prompt(page), "   ");
    assert.throws(() => page.button("Search"), "only spaces");
    await page.type(prompt(page), "Which tent is best?");
    await choose(page, /^ChatGPT/);
    assert.throws(() => page.button("Search"), "no assistant");
    assert.ok(page.text().includes("Select at least one model"));
    await choose(page, /^ChatGPT/);

    let finish = () => {};
    gate.wait = new Promise((done) => (finish = done));
    await page.press(page.button("Search"));
    await page.press(yes(page));
    assert.ok(page.text().includes("ChatGPT is thinking…"));
    assert.throws(() => page.button(/^(Search|Asking…)$/), "a run is going");
    (prompt(page).props.onKeyDown as (e: unknown) => void)({ key: "Enter", metaKey: true });
    await page.settle();
    assert.equal(asks().length, 1);
    finish();
    await page.settle();
    assert.equal(asks().length, 1);
  });

  it("never asks again by itself when nobody answers", async () => {
    const page = await open(BASE, { works: false });
    await search(page);
    await page.press(yes(page));
    await page.settle();
    assert.equal(calls.filter(spends).length, 1, "no retry, and nothing to compare");
    assert.ok(page.text().includes("ChatGPT couldn’t respond"));
    assert.equal(address().search, "", "there's nothing to come back to");
  });

  it("isn't needed for the free samples, which say what they are", async () => {
    const page = await open(BASE, { login: false });
    assert.ok(!page.text().includes("about $"), "no price is shown when it's free");
    await search(page);
    assert.ok(!page.dialog());
    assert.equal(asks().length, 1);
    assert.ok(page.text().includes("Sample answers. Nothing was charged."));
    assert.ok(!page.text().includes("DataForSEO charged"));
  });
});

describe("saving a run", () => {
  type Saved = { bundle: { prompt: string; answers: { provider: string }[]; analysis: unknown } };
  const saves = () => calls.filter((c) => c.method === "POST" && c.path === `${ANSWERS}/save`).map((c) => c.body as unknown as Saved);

  it("keeps every real answer and the comparison, and puts the run in the address", async () => {
    const page = await open(BASE);
    await choose(page, /^Gemini/);
    await search(page);
    await page.press(yes(page));
    await page.settle();
    const [save, ...more] = saves();
    assert.equal(more.length, 0);
    assert.deepEqual(save.bundle.answers.map((a) => a.provider).sort(), ["chat_gpt", "gemini"]);
    assert.ok(save.bundle.analysis);
    assert.equal(new URLSearchParams(address().search).get("saved"), "run-new");
  });

  it("says when paid answers couldn't be saved, and saving them again is free and only for this site", async () => {
    const page = await open(BASE, { saving: false });
    await search(page, "Which tent is best?");
    await page.press(yes(page));
    const before = calls.filter(spends).length;
    assert.match(page.text(), /Not saved yet.*Saving failed, so these answers aren’t in History\. You’ve already paid for them, and saving them is free\./);
    await page.press(page.button("Save Which tent is best?"));
    assert.deepEqual(
      calls.filter((c) => c.method === "POST" && c.path === `${ANSWERS}/unsaved`).map((c) => c.body),
      [{ tool: "airesponses", id: "kept-1", property: "sc-domain:example.com" }],
    );
    assert.equal(calls.filter(spends).length, before, "saving them again costs nothing");
    assert.ok(!page.text().includes("Not saved yet"));
  });

  it("never saves samples: History would show them as real, with their made-up cost as charged", async () => {
    const page = await open(BASE, { login: false });
    await search(page);
    await page.settle();
    assert.ok(page.text().includes("Sample answers. Nothing was charged."), "they were shown");
    assert.equal(saves().length, 0);
    assert.equal(address().search, "");
  });

  it("with one sample among real answers, keeps the real ones, and not the comparison made with it", async () => {
    const page = await open(BASE, { samples: ["gemini"] });
    await choose(page, /^Gemini/);
    await search(page);
    await page.press(yes(page));
    await page.settle();
    const [save, ...more] = saves();
    assert.equal(more.length, 0);
    assert.deepEqual(save.bundle.answers.map((a) => a.provider), ["chat_gpt"]);
    assert.equal(save.bundle.analysis, null);
  });
});

describe("looking at a run", () => {
  it("has three views, and switching between them only reads", async () => {
    for (const narrow of [false, true]) {
      const page = await open(`${BASE}?saved=run-1`, { narrow });
      assert.deepEqual(readPageTools().views.map((v) => v.value), ["side", "agreement", "full"]);
      assert.equal(readPageTools().view, "side", "it opens as it always has");
      for (const view of ["agreement", "full", "side", "full"]) {
        pickView(view);
        await page.settle();
        assert.equal(readPageTools().view, view);
        onlyRead(view);
      }
      assert.ok(pageQuestion()?.includes(PROMPT));
      onlyRead("Ask AI's question");
    }
  });

  for (const at of ADDRESSES)
    it(`pressing everything never spends or deletes (${at || "with nothing"})`, async () => {
      for (const narrow of [false, true]) {
        const page = await open(BASE + at, { narrow });
        const found = await pressEverything(page, `${at} ${narrow}`);
        assert.ok(found.pressed > 15, `${found.pressed} pressed`);
        for (const title of [/^Ask 4 assistants\?/, /^Empty the AI Responses bin/]) assert.ok([...found.asked].some((t) => title.test(t)), `${title} among ${[...found.asked].join(" | ")}`);
      }
    });

  it("a question Google suggests only fills the box", async () => {
    const page = await open(`${BASE}?saved=run-1`);
    const chip = page.buttons().find((b) => String(b.props.title ?? "").startsWith("Put “"))!;
    await page.press(chip);
    assert.equal(prompt(page).props.value, page.name(chip));
    onlyRead("a suggestion");
    assert.ok(!page.dialog());
  });

  it("opening a saved run from History only reads it", async () => {
    const page = await open(BASE);
    await page.press(page.button("History"));
    const window = page.all().find((f) => f.props.role === "dialog")!;
    await page.press(page.buttons(window).find((b) => page.name(b).includes(PROMPT) && !page.name(b).startsWith("Delete"))!);
    onlyRead("opened");
    assert.equal(page.all().filter((f) => f.type === "article").length, 4);
    assert.equal(address().search, "?saved=run-1");
    nothingDeleted("opened");
  });
});

describe("deleting a saved run", () => {
  it("asks first, and deletes only that one", async () => {
    const page = await open(BASE);
    await page.press(page.button("History"));
    const remove = () => page.press(page.buttons().find((b) => page.name(b).startsWith(`Delete “${PROMPT}”`))!);
    await remove();
    nothingDeleted("the question");
    assert.match(page.text(dialogOf(page)), /can’t be undone/);
    await page.press(page.button("Cancel", dialogOf(page)));
    nothingDeleted("cancelled");
    await remove();
    await page.press(yes(page));
    assert.deepEqual(calls.filter((c) => c.method === "DELETE").map((c) => c.path), ["/api/history/run-1"]);
    nothingSpent("deleted");
  });
});

describe("a run that's still going", () => {
  /** Starts a run and stops it before its answer. */
  async function start() {
    const page = await open(BASE);
    let finish = () => {};
    gate.wait = new Promise((done) => (finish = done));
    await search(page);
    await page.press(yes(page));
    return { page, finish };
  }

  it("is still compared and saved, but doesn't replace a saved run opened meanwhile", async () => {
    const { page, finish } = await start();
    await page.press(page.button("History"));
    const window = page.all().find((f) => f.props.role === "dialog")!;
    await page.press(page.buttons(window).find((b) => page.name(b).includes(PROMPT) && !page.name(b).startsWith("Delete"))!);
    finish();
    gate.wait = null;
    await page.settle();
    assert.equal(page.all().filter((f) => f.type === "article").length, 4, "the saved run is still on screen");
    assert.ok(!page.text().includes("You asked: Which tent is best?"), "with none of the new answers in it");
    assert.equal(address().search, "?saved=run-1");
    assert.equal(asks().length, 1);
    assert.equal(calls.filter((c) => c.path === `${ANSWERS}/save`).length, 1, "what was paid for is kept");
  });

  it("isn't replaced by the saved run in the address, however late that arrives", async () => {
    let arrive = () => {};
    const wait = new Promise<void>((done) => (arrive = done));
    const page = await open(`${BASE}?saved=run-1`, { hold: { wait, holds: (c) => c.path === "/api/history/run-1" } });
    assert.ok(page.text().includes("Opening your saved run…"));
    await search(page);
    await page.press(yes(page));
    arrive();
    await page.settle();
    assert.equal(page.all().filter((f) => f.type === "article").length, 1, "the new answer is still on screen");
    assert.ok(page.text().includes("You asked: Which tent is best?"));
    assert.equal(prompt(page).props.value, "Which tent is best?");
    assert.equal(address().search, "?saved=run-new");
  });

  it("never changes the address of the page the user went to", async () => {
    const { page, finish } = await start();
    go("/dashboard?view=calendar");
    page.close();
    finish();
    gate.wait = null;
    for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
    assert.equal(calls.filter((c) => c.path === `${ANSWERS}/save`).length, 1, "what was paid for is kept");
    assert.equal(address().pathname + address().search, "/dashboard?view=calendar");
  });

});
