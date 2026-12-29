// Every request that changes something, pays or uses AI names the property it's about: the one whose data
// is on the page, never whichever one was picked a moment later. With none, nothing is sent. The server
// in ./server refuses a change that names no property, and the tests then find it in `unknown`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Fiber, Page } from "@/components/aivis/__tests__/pageRunner";
import { API, HOME, calls, hold, unknown, type Call } from "./server";
import { open } from "./pages";
import { setProperty } from "./stubs/property";

const OTHER = "sc-domain:other.example";
const changes = () => calls.filter((c) => c.method === "POST");
const named = (c: Call) => c.params.property ?? c.body.property;
const actions = () => changes().map((c) => [c.path.slice(API.length), c.body.action ?? "buy", named(c)]);
const dialogYes = (page: Page): Fiber => page.buttons(page.dialog()!).find((b) => page.name(b) !== "Cancel")!;
const has = (page: Page, name: string | RegExp) => page.buttons().some((b) => (typeof name === "string" ? page.name(b) === name : name.test(page.name(b))));
async function pickProperty(page: Page, property: string) {
  setProperty(property);
  await page.settle();
}
const picked = (page: Page) => page.all().find((f) => f.props["aria-label"] === "Selected queries");
const checkRow = (page: Page) => page.type(page.all().filter((f) => f.type === "input" && /^Select “/.test(String(f.props["aria-label"])))[1], "on");

describe("adding searches to a property's keywords", () => {
  it("from Queries, is only ever for the property they came from", async () => {
    const page = await open("");
    await checkRow(page);
    const old = page.button("Check in AI Visibility", picked(page)!);
    const held = hold((c) => c.method === "GET" && c.path === API);
    await pickProperty(page, OTHER);
    // The old property's button, if it's still there, or one that was pressed just before it went.
    await page.press(picked(page) ? page.button("Check in AI Visibility", picked(page)!) : old);
    assert.ok(changes().every((c) => named(c) === HOME), `example.com's searches were added for ${changes().map(named).join()}`);
    assert.ok(!picked(page) && !has(page, /Check in AI Visibility/), "they can't be picked under the new one");
    calls.length = 0;
    held[0].letGo();
    await page.settle();
    assert.equal(picked(page), undefined, "nothing is picked to begin with");
    await checkRow(page);
    await page.press(page.button("Check in AI Visibility", picked(page)!));
    assert.deepEqual(actions(), [["", "track", OTHER]]);
    assert.deepEqual(unknown, []);
  });

  it("from Queries, can't finish late under another property, or stop its own list from loading", async () => {
    const page = await open("");
    await checkRow(page);
    const held = hold((c) => c.method === "POST" || (c.path === API && c.params.property === OTHER));
    await page.press(page.button("Check in AI Visibility", picked(page)!));
    await pickProperty(page, OTHER);
    held.find((h) => h.call.method === "POST")!.letGo();
    await page.settle();
    assert.ok(!page.text().includes("added to your AI Visibility keywords"));
    held.find((h) => h.call.method === "GET")!.letGo();
    await page.settle();
    assert.ok(page.text().includes("tents for wind"), "the other property's list opens");
    assert.deepEqual(actions(), [["", "track", HOME]]);
  });

  it("from a keyword's page, is for the property on the page", async () => {
    const page = await open("/keyword?q=tents");
    await pickProperty(page, OTHER);
    await page.press(page.buttons().find((b) => /^Check “.*” in AI Visibility$/.test(String(b.props["aria-label"])))!);
    assert.deepEqual(actions(), [["", "track", OTHER]]);
    assert.deepEqual(unknown, []);
  });
});

describe("the one-time copy of earlier checks", () => {
  it("names its property on every page, and isn't started without one", async () => {
    for (const at of ["", "/opportunities", "/keyword?q=tents"]) {
      await open(at, { copied: false });
      assert.deepEqual(actions(), [["", "backfill", HOME]], at);
      await open(at, { copied: false, noProperty: true });
      assert.deepEqual([actions(), unknown], [[], []], `${at} without a property`);
    }
    const page = await open("/history", { copied: false });
    await page.press(page.all().find((f) => f.type === "input" && f.props.type === "checkbox")!).catch(() => undefined);
    await page.type(page.all().find((f) => f.type === "input" && f.props.type === "checkbox")!, "on");
    assert.ok(actions().length >= 1);
    assert.ok(actions().every(([, action, property]) => action === "backfill" && property === HOME), JSON.stringify(actions()));
  });
});

describe("Opportunities", () => {
  it("names the property on the page for each of its actions", async () => {
    let page = await open("/opportunities");
    await pickProperty(page, OTHER);
    await page.press(page.button("Search again"));
    await page.press(page.button("Analyze again"));
    await page.press(dialogYes(page));
    assert.deepEqual(actions(), [["/opportunities", "coverage", OTHER], ["/opportunities", "analyze", OTHER]]);
    for (const [analysis, button, action] of [["partial", /^Finish the rest/, "finish"], ["partial", "Save without the rest", "keep"], ["partial", "Discard", "discard"]] as const) {
      page = await open("/opportunities", { analysis });
      await pickProperty(page, OTHER);
      assert.ok(!has(page, button), `${action}: it's example.com's`);
      await pickProperty(page, HOME);
      await page.press(page.button(button));
      if (page.dialog()) await page.press(dialogYes(page));
      assert.deepEqual(actions(), [["/opportunities", action, HOME]]);
    }
    assert.deepEqual(unknown, []);
  });
});

describe("a lookup", () => {
  it("names its property when it's bought, saved and discarded", async () => {
    for (const [button, action] of [["Save again", "save"], ["Discard", "discard"]] as const) {
      const page = await open("/keyword?q=tents", { unsaved: true });
      await pickProperty(page, OTHER);
      await page.press(page.buttons().find((b) => b.props["aria-expanded"] !== undefined && page.name(b).startsWith("Get fresh fan-out"))!);
      await page.press(page.buttons().find((b) => b.props.type === "submit" && page.name(b) === "Get fresh fan-out")!);
      await page.press(dialogYes(page));
      await page.press(page.button(button));
      if (page.dialog()) await page.press(dialogYes(page));
      assert.deepEqual(actions(), [["/answer", "buy", OTHER], ["/answer", action, OTHER]]);
    }
    assert.deepEqual(unknown, []);
  });
});

describe("a comparison", () => {
  const at = "/grounding/compare?keyword=tents";

  it("names the property on the page for each of its actions", async () => {
    let page = await open(at, { compared: "read" });
    await pickProperty(page, OTHER);
    await page.press(page.button(/^Read again/));
    await page.press(page.button("Stop"));
    await page.press(page.button("Write the AI report"));
    await page.press(dialogYes(page));
    assert.deepEqual(actions(), ["read", "cancel", "report"].map((action) => ["/grounding/compare", action, OTHER]));

    page = await open(at, { cutReport: true });
    await pickProperty(page, OTHER);
    await page.press(page.button("Write what's missing · asks first"));
    await page.press(dialogYes(page));
    assert.deepEqual(actions(), [["/grounding/compare", "finish", OTHER]]);

    for (const [button, action] of [["Save again", "save"], ["Discard", "discard"]] as const) {
      page = await open(at, { report: "unsaved" });
      await pickProperty(page, OTHER);
      await pickProperty(page, HOME);
      await page.press(page.button(button));
      if (page.dialog()) await page.press(dialogYes(page));
      assert.deepEqual(actions(), [["/grounding/compare", action, HOME]]);
    }
    assert.deepEqual(unknown, []);
  });
});

describe("another property's rows", () => {
  it("go at once from every page, so nothing on it can use them", async () => {
    for (const [at, words] of [["", "tents for wind"], ["/opportunities", "Add a weight table"], ["/grounding", "/guides/tents"], ["/history", "winter tents"]] as const) {
      const page = await open(at);
      if (at === "/history") await page.settle();
      const shows = at === "/history" ? "named-in-text.shop review" : words;
      assert.ok(page.text().includes(shows), `${at} has its rows`);
      const held = hold((c) => c.method === "GET");
      await pickProperty(page, OTHER);
      assert.ok(!page.text().includes(shows), `${at}: the old rows are gone`);
      assert.ok(!has(page, "Write"), `${at}: and so is Write`);
      for (const h of held) h.letGo();
      await page.settle();
      assert.ok(page.text().includes(shows), `${at}: the new ones are there`);
    }
  });
});
