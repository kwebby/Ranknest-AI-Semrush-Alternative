// Prompt Research may only spend from Research, or Enter in its topic box, and never while one is
// running. These tests open the real page and watch every request: opening it at any address, its views,
// categories and saved research, and pressing everything else, never start one. The checks that these
// tests fail without each protection are in components/airesponses/__tests__/mutants.mjs.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { address, go, type Fiber, type Page } from "@/components/aivis/__tests__/pageRunner";
import { NAMED, calls, gate, spends } from "@/components/airesponses/__tests__/server";
import { nothingDeleted, nothingSpent, onlyRead, open, placeholder, pressEverything, yes } from "@/components/airesponses/__tests__/pages";
import { pageQuestion, pickView, readPageTools, runExport } from "@/components/v2/shell/pageTools";

const BASE = "/geo/prompt-research";
const ADDRESSES = ["", "?view=map", "?view=table", "?saved=research-1", "?saved=research-1&view=map", "?saved=research-1&view=table", "?saved=missing&view=map", "?saved=run-1"];

const topic = (page: Page): Fiber => placeholder(page, "e.g. generative");
/** The two controls that start a run with no question: Research, and the topic box (its Enter key). */
const starts = (f: Fiber): boolean => String(f.props.placeholder ?? "").startsWith("e.g. generative") || (f.type === "button" && f.props["aria-busy"] === undefined && isResearch(f));
const isResearch = (f: Fiber): boolean => f.children.some((c) => c.text === "Research") && String(f.props.className).includes("rn-btn-pri");
const paid = () => calls.filter(spends);

describe("opening Prompt Research", () => {
  it("only reads, at every address", async () => {
    for (const at of ADDRESSES)
      for (const narrow of [false, true]) {
        const page = await open(BASE + at, { narrow });
        onlyRead(at || "with nothing");
        assert.ok(topic(page));
      }
  });

  it("shows the saved research in its address, and fills the form without running it", async () => {
    const page = await open(`${BASE}?saved=research-1`);
    assert.equal(topic(page).props.value, NAMED);
    assert.ok(page.text().includes("Canada"));
    assert.ok(page.text().includes("Esperanto"), "its language");
    assert.ok(page.all().some((f) => f.props["aria-label"] === "How-tos"));
    onlyRead("shown");
    await open(`${BASE}${address().search}`);
    onlyRead("its tab opened again");
    for (const id of ["missing", "run-1"]) {
      const empty = await open(`${BASE}?saved=${id}`);
      assert.ok(empty.text().includes("Enter a topic and hit Research"));
      assert.equal(address().search, "");
    }
  });
});

describe("starting one", () => {
  it("sends one request from Research, then keeps it in the address", async () => {
    const page = await open(BASE);
    assert.throws(() => page.button("Research"), "there's no topic");
    await page.type(topic(page), "   ");
    assert.throws(() => page.button("Research"), "only spaces");
    await page.key(topic(page), "Enter");
    onlyRead("no topic");
    await page.type(topic(page), "Trekking Poles");
    onlyRead("typing");
    await page.press(page.button("Research"));
    assert.deepEqual(paid().map((c) => [c.path, c.body]), [["/api/geo/prompt-research", { seed: "Trekking Poles", locationName: "United States", languageCode: "en", property: "sc-domain:example.com" }]]);
    assert.equal(address().search, "?saved=research-new");
    // The page's free read of results that aren't saved yet, when it opened, isn't part of finding the id.
    const opening = (c: { method: string; path: string }) => c.method === "GET" && c.path === "/api/geo/ai-responses/unsaved";
    assert.deepEqual(calls.filter((c) => c !== paid()[0] && !c.path.startsWith("/api/history") && !opening(c)), [], "finding its id only reads History");
  });

  it("sends one from Enter too, and none while it's running", async () => {
    const page = await open(BASE);
    let finish = () => {};
    gate.wait = new Promise((done) => (finish = done));
    await page.type(topic(page), "tents");
    await page.key(topic(page), "Enter");
    assert.ok(page.text().includes("Researching the queries people ask…"));
    await page.key(topic(page), "Enter");
    assert.throws(() => page.button("Research"));
    finish();
    await page.settle();
    assert.equal(paid().length, 1);
  });

  it("never tries again by itself, and says what went wrong", async () => {
    const page = await open(BASE, { works: false });
    await page.type(topic(page), "tents");
    await page.press(page.button("Research"));
    assert.equal(paid().length, 1);
    assert.ok(page.text().includes("Couldn’t run prompt research. Please try again."));
    assert.equal(address().search, "");
  });

  it("says when it couldn't be saved, and saving it again is free and only for this site", async () => {
    const page = await open(BASE, { saving: false });
    await page.type(topic(page), "tents");
    await page.press(page.button("Research"));
    assert.equal(paid().length, 1);
    assert.match(page.text(), /Not saved yet.*Saving failed, so these research results aren’t in History\. You’ve already paid for them, and saving them is free\./);
    await page.press(page.button("Save tents"));
    assert.deepEqual(
      calls.filter((c) => c.method === "POST" && c.path === "/api/geo/ai-responses/unsaved").map((c) => c.body),
      [{ tool: "promptresearch", id: "kept-1", property: "sc-domain:example.com" }],
    );
    assert.equal(paid().length, 1, "saving it again costs nothing");
    assert.ok(!page.text().includes("Not saved yet"));
  });

  it("says when the answer is sample data, which isn't saved", async () => {
    const page = await open(BASE, { login: false });
    await page.type(topic(page), "tents");
    await page.press(page.button("Research"));
    assert.ok(page.text().includes("Demo data — add your Keyword & SERP Data"));
    assert.equal(address().search, "");
    assert.equal(calls.filter((c) => c.path === "/api/history").length, 0);
  });

  it("doesn't replace a saved one opened while it runs, or change another page's address", async () => {
    let page = await open(BASE);
    let finish = () => {};
    gate.wait = new Promise((done) => (finish = done));
    await page.type(topic(page), "tents");
    await page.press(page.button("Research"));
    await page.press(page.button("History"));
    await page.press(page.buttons().find((b) => page.name(b).includes("31 prompts") && !page.name(b).startsWith("Delete"))!);
    finish();
    await page.settle();
    assert.ok(page.text().includes(`“${NAMED}”`), "the saved one is still on screen");
    assert.equal(address().search, "?saved=research-1");

    page = await open(BASE);
    gate.wait = new Promise((done) => (finish = done));
    await page.type(topic(page), "tents");
    await page.press(page.button("Research"));
    go("/dashboard");
    page.close();
    finish();
    for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
    assert.equal(address().pathname + address().search, "/dashboard");
  });
});

describe("looking at one", () => {
  it("has cards first, and switching views, categories and exports only reads", async () => {
    for (const narrow of [false, true]) {
      const page = await open(`${BASE}?saved=research-1`, { narrow });
      assert.deepEqual(readPageTools().views.map((v) => v.value), ["cards", "map", "table"]);
      assert.equal(readPageTools().view, "cards");
      for (const view of ["map", "table", "cards"]) {
        pickView(view);
        await page.settle();
        assert.equal(page.all().some((f) => f.type === "table"), view !== "cards", `${view}: the treemap always has its table`);
        await page.press(page.button(/^Comparisons 4$/));
        await page.press(page.button(/^All categories/));
        onlyRead(view);
      }
      runExport();
      await page.settle();
      assert.ok(pageQuestion()?.includes(NAMED));
      onlyRead("the export and the question");
    }
  });

  for (const at of ADDRESSES)
    it(`pressing everything else never spends or deletes (${at || "with nothing"})`, async () => {
      for (const narrow of [false, true]) {
        const found = await pressEverything(await open(BASE + at, { narrow }), `${at} ${narrow}`, starts);
        assert.ok(found.pressed > 5, `${found.pressed} pressed`);
        assert.ok([...found.asked].some((t) => /^Empty the Prompt Research bin/.test(t)));
      }
    });

  it("has every prompt on the treemap or said to be missing, and picks them without spending", async () => {
    const page = await open(`${BASE}?saved=research-1&view=map`);
    assert.ok(page.text().includes("1 prompt has no AI search volume, so it’s only in the table."));
    const tiles = page.all().filter((f) => f.props["data-mark"] !== undefined);
    assert.ok(tiles.length > 10);
    assert.equal(tiles.filter((t) => t.props.tabIndex === 0).length, 1, "one Tab stop");
    for (const tile of tiles) {
      await page.press(tile);
      (tile.props.onFocus as (e: unknown) => void)({ currentTarget: tile.node });
      await page.settle();
    }
    onlyRead("picking tiles");
    await page.press(page.button(/^Zoom into Comparisons/));
    assert.ok(page.text().includes("Comparisons: 4 prompts"));
    await page.press(page.button(/^Show all categories/));
    onlyRead("zooming");
  });

  it("asks before it deletes a saved one", async () => {
    const page = await open(BASE);
    await page.press(page.button("History"));
    await page.press(page.buttons().find((b) => page.name(b).startsWith("Delete “"))!);
    nothingDeleted("the question");
    await page.press(yes(page));
    assert.deepEqual(calls.filter((c) => c.method === "DELETE").map((c) => c.path), ["/api/history/research-1"]);
    nothingSpent("deleted");
  });
});
