// A reply to an old request must never show, be saved or be paid for under another keyword or property.
// These tests hold the replies back and let them go in the worst order, then check which comparison the
// report button would pay for. Every paid request is counted.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { go, type Fiber, type Page } from "@/components/aivis/__tests__/pageRunner";
import { API, HOME, calls, hold, spends, unknown, world, type Call } from "./server";
import { BASE, open } from "./pages";
import { setProperty } from "./stubs/property";

const OTHER = "sc-domain:other.example";
const at = (keyword: string) => `/grounding/compare?keyword=${encodeURIComponent(keyword)}`;
const isCompare = (c: Call) => c.path === `${API}/grounding/compare`;
const isPlan = (c: Call) => isCompare(c) && c.method === "GET" && !!c.params.keyword;
const isPoll = (c: Call) => isCompare(c) && !!c.params.job;
const does = (action: string) => (c: Call) => isCompare(c) && c.body.action === action;

/** A link to another keyword, with the page still open. */
async function goTo(page: Page, keyword: string) {
  go(BASE + at(keyword));
  await page.settle();
}
async function pickProperty(page: Page, property: string) {
  setProperty(property);
  await page.settle();
}
/** The keyword whose pages are on the page. */
const showing = (page: Page): string | null => /The pages to read for “([^”]*)”/.exec(page.text())?.[1] ?? null;
const has = (page: Page, name: string | RegExp) => page.buttons().some((b) => (typeof name === "string" ? page.name(b) === name : name.test(page.name(b))));
const dialogYes = (page: Page): Fiber => page.buttons(page.dialog()!).find((b) => page.name(b) !== "Cancel")!;
const paid = () => calls.filter(spends);
/** Presses the report button and says yes: what it would really pay for. */
async function buyReport(page: Page) {
  await page.press(page.button(/^Write the (AI report|report)/));
  await page.press(dialogYes(page));
}
/** Waits for the page to ask how far a reading is. It asks every 1.2 seconds, and only intervals keep their time here. */
const onePoll = () =>
  new Promise<void>((done) => {
    const timer = setInterval(() => {
      clearInterval(timer);
      done();
    }, 1300);
  });

describe("a late reply about another keyword or property", () => {
  it("can't replace the newer keyword's plan, and its report is the one that's paid for", async () => {
    const page = await open(at("tents"), { compared: "read" });
    const held = hold(isPlan);
    await goTo(page, "stoves");
    await goTo(page, "lamps");
    assert.deepEqual(held.map((h) => h.call.params.keyword), ["stoves", "lamps"]);
    held[1].letGo();
    await page.settle();
    assert.equal(showing(page), "lamps");
    held[0].letGo();
    await page.settle();
    assert.equal(showing(page), "lamps", "the older reply came last");
    assert.equal(paid().length, 0);
    await buyReport(page);
    assert.deepEqual(paid().map((c) => [c.params.property, c.body.id]), [[HOME, `${HOME} lamps`]]);
    assert.deepEqual(unknown, []);
  });

  it("can't bring back an earlier visit to the same keyword (A, B, then A)", async () => {
    const page = await open("/grounding/compare", { compared: "read" });
    const held = hold(isPlan);
    await goTo(page, "tents");
    await goTo(page, "stoves");
    world.readings = 2;
    await goTo(page, "tents");
    assert.equal(held.length, 3);
    // The first visit's reply comes last. The page says "tents" either way, so only what's paid for can tell.
    for (const n of [1, 2, 0]) {
      held[n].letGo();
      await page.settle();
    }
    assert.equal(showing(page), "tents");
    await buyReport(page);
    assert.deepEqual(paid().map((c) => c.body.id), ["c1 (reading 2)"], "the comparison from the newest visit is the one that's paid for");
  });

  it("can't replace the newer property's, for the same keyword", async () => {
    const page = await open(at("tents"), { compared: "read" });
    const held = hold(isPlan);
    await pickProperty(page, OTHER);
    await pickProperty(page, HOME);
    await pickProperty(page, OTHER);
    assert.deepEqual(held.map((h) => h.call.params.property), [OTHER, HOME, OTHER]);
    // The other property's older reply comes last, and it's about the same keyword.
    for (const n of [2, 0, 1]) {
      held[n].letGo();
      await page.settle();
    }
    await buyReport(page);
    assert.deepEqual(paid().map((c) => [c.params.property, c.body.id]), [[OTHER, `${OTHER} tents`]], "this property's comparison is the one that's paid for");
    assert.deepEqual(unknown, []);
  });

  it("can't show its error", async () => {
    const page = await open(at("tents"), { compared: "read", broken: "stoves" });
    const held = hold(isPlan);
    await goTo(page, "stoves");
    await goTo(page, "lamps");
    for (const n of [1, 0]) {
      held[n].letGo();
      await page.settle();
    }
    assert.ok(!page.text().includes("Couldn't open"));
    assert.equal(showing(page), "lamps");
  });
});

describe("another keyword or property", () => {
  it("clears the old plan, choices, comparison, report and their buttons at once", async () => {
    for (const [change, how] of [["keyword", (page: Page) => goTo(page, "stoves")], ["property", (page: Page) => pickProperty(page, OTHER)]] as const) {
      const page = await open(at("tents"), { compared: "read" });
      const box = page.all().find((f) => f.props.type === "checkbox")!;
      await page.type(box, "off");
      assert.ok(page.text().includes("1 of 2 chosen"), change);
      await page.press(page.button("Write the AI report"));
      assert.ok(page.dialog(), "the price question is open");
      hold((c) => isCompare(c) && c.method === "GET");
      await how(page);
      assert.equal(page.dialog(), null, `${change}: the question goes with what it was about`);
      assert.equal(showing(page), null, change);
      assert.ok(!/of 2 chosen|Your page next to the cited pages|AI report/.test(page.text()), change);
      assert.ok(!has(page, /^Write the|^Read (again|and compare)|\.md export|Open page/), `${change}: ${page.buttons().map((b) => page.name(b)).join(" | ")}`);
      assert.equal(paid().length, 0, change);
    }
  });

  it("clears the keywords the other property offered", async () => {
    const page = await open("/grounding/compare");
    assert.ok(page.all().some((f) => f.type === "option"));
    hold((c) => isCompare(c));
    await pickProperty(page, OTHER);
    assert.ok(!page.all().some((f) => f.type === "option"));
  });

  it("follows the address, keeps the field, and counts at once when it's typed", async () => {
    const page = await open(at("tents"), { compared: "read" });
    const input = () => page.all().find((f) => f.type === "input" && String(f.props.placeholder).startsWith("Type to find"))!;
    const before = input().node;
    await goTo(page, "stoves");
    assert.equal(showing(page), "stoves");
    assert.equal(input().props.value, "stoves");
    assert.equal(input().node, before, "it isn't made again, so it keeps the focus");
    await page.type(input(), "  winter   lamps ");
    await page.press(page.button("Compare"));
    assert.equal(showing(page), "winter lamps");
    // Back to the keyword it was picked over.
    await goTo(page, "stoves");
    assert.equal(showing(page), "stoves");
    assert.equal(paid().length, 0);
  });
});

describe("a reading", () => {
  it("that started late doesn't show under another keyword", async () => {
    const page = await open(at("tents"), { compared: "read" });
    const held = hold(does("read"));
    await page.press(page.button(/^Read again/));
    await goTo(page, "stoves");
    held[0].letGo();
    await page.settle();
    assert.ok(!has(page, "Stop") && !page.text().includes("Reading pages:"));
    await goTo(page, "tents");
    assert.ok(!has(page, "Stop"), "nor on a later visit to the same one");
  });

  it("that finished late doesn't load, or show an error, under another keyword", async () => {
    for (const broken of [false, true]) {
      const page = await open(at("tents"), { compared: "read" });
      await page.press(page.button(/^Read again/));
      world.job = "done";
      const held = hold(isPoll);
      await onePoll();
      assert.ok(held.length >= 1, "it asked how far it was");
      await goTo(page, "stoves");
      const before = calls.filter(isPlan).length;
      if (broken) world.broken = "tents";
      for (const h of held) h.letGo();
      await page.settle();
      assert.equal(showing(page), "stoves");
      assert.equal(calls.filter(isPlan).length, before, "nothing is loaded for the old one");
      assert.ok(!page.text().includes("Couldn't open"));
    }
  });

  it("can't be changed by a late Stop for another one", async () => {
    const page = await open(at("tents"), { compared: "read" });
    await page.press(page.button(/^Read again/));
    const held = hold(does("cancel"));
    await page.press(page.button("Stop"));
    for (const keyword of ["stoves", "tents"]) await goTo(page, keyword);
    await page.press(page.button(/^Read again/));
    assert.deepEqual(calls.filter(does("read")).length, 2);
    held[0].letGo();
    await page.settle();
    assert.equal(held[0].call.body.job, "j1");
    assert.ok(has(page, "Stop"), "the second reading goes on");
    assert.ok(!page.text().includes("Stopped. Nothing was saved."));
  });
});

describe("Stop", () => {
  it("can't change a newer reading of the same keyword", async () => {
    const page = await open(at("tents"), { compared: "read" });
    await page.press(page.button(/^Read again/));
    const held = hold(does("cancel"));
    await page.press(page.button("Stop"));
    // The page hears that it stopped before Stop's own reply comes back, so another can start.
    world.job = "cancelled";
    await onePoll();
    await page.settle();
    assert.ok(page.text().includes("Stopped. Nothing was saved."));
    world.job = "reading";
    await page.press(page.button(/^Read again/));
    assert.equal(calls.filter(does("read")).length, 2);
    held[0].letGo();
    await page.settle();
    assert.ok(has(page, "Stop"), "the second reading goes on");
    assert.ok(!page.text().includes("Stopped. Nothing was saved."));
  });
});

describe("a report that's being written", () => {
  it("isn't shown under another keyword, and can't be bought again after coming back", async () => {
    const page = await open(at("tents"), { compared: "read" });
    const held = hold(does("report"));
    await buyReport(page);
    assert.equal(paid().length, 1);
    await goTo(page, "stoves");
    assert.ok(!page.text().includes("Writing the report…"));
    assert.ok(has(page, "Write the AI report"), "this one can have its own");
    await goTo(page, "tents");
    assert.ok(page.text().includes("Writing the report…"));
    assert.ok(!has(page, /^Write the/), "the one that's being written can't be bought again");
    await goTo(page, "stoves");
    held[0].letGo();
    await page.settle();
    assert.ok(!page.text().includes("Written"), "it isn't shown under another keyword");
    await goTo(page, "tents");
    assert.ok(page.text().includes("Written"), "it's there on coming back");
    assert.deepEqual(paid().map((c) => [c.params.property, c.body.id]), [[HOME, "c1"]], "one report was paid for");
  });

  it("can't be bought again after another page or property, or before a slow plan", async () => {
    let page = await open(at("tents"), { compared: "read" });
    const held = hold(does("report"));
    await buyReport(page);
    await open("/history", { keep: true });
    page = await open(at("tents"), { keep: true });
    assert.ok(page.text().includes("Writing the report…") && !has(page, /^Write the/));
    await pickProperty(page, OTHER);
    assert.ok(has(page, "Write the AI report") && !page.text().includes("Writing the report…"));
    // The plan is read before the report is saved, and comes back after it.
    const plans = hold(isPlan);
    await pickProperty(page, HOME);
    held[0].letGo();
    await page.settle();
    plans[0].letGo();
    await page.settle();
    assert.ok(page.text().includes("Written"), "the older plan doesn't take the report away");
    assert.ok(!has(page, "Write the AI report"));
    assert.equal(paid().length, 1);
  });

  it("shows its error only where it belongs, and never tries again by itself", async () => {
    const page = await open(at("tents"), { compared: "read", reportFails: true });
    const held = hold(does("report"));
    await buyReport(page);
    await goTo(page, "stoves");
    held[0].letGo();
    await page.settle();
    assert.ok(!page.text().includes("The AI model didn't answer."));
    await goTo(page, "tents");
    assert.ok(page.text().includes("The AI model didn't answer."));
    assert.ok(has(page, "Write the AI report"), "it can be asked for again");
    assert.equal(paid().length, 1);
  });
});

describe("the report's price question", () => {
  /** Opens the question, then a new reading brings another comparison. */
  const readAgain = async () => {
    const page = await open(at("tents"), { compared: "read" });
    await page.press(page.button(/^Read again/));
    await page.press(page.button("Write the AI report"));
    const yes = dialogYes(page);
    Object.assign(world, { job: "done", readings: 2 });
    await onePoll();
    await page.settle();
    assert.equal(paid().length, 0);
    return { page, yes };
  };

  it("closes when there's another comparison, and the next one is about that", async () => {
    const { page } = await readAgain();
    assert.equal(page.dialog(), null, "it closes when a new reading brings another comparison");
    await buyReport(page);
    assert.deepEqual(paid().map((c) => c.body.id), ["c1 (reading 2)"]);
  });

  it("only ever pays for what it was about", async () => {
    const { page, yes } = await readAgain();
    // The yes of a question that's still there, or one that was pressed just before it closed.
    await page.press(page.dialog() ? dialogYes(page) : yes);
    assert.ok(!paid().some((c) => c.body.id !== "c1"), `it paid for ${paid().map((c) => c.body.id).join()}`);
    assert.ok(!page.text().includes("Written"), "and that report isn't shown under the new reading");
  });

  it("pays once, however often yes is pressed", async () => {
    const page = await open(at("tents"), { compared: "read" });
    hold(does("report"));
    await page.press(page.button("Write the AI report"));
    const yes = dialogYes(page);
    for (let i = 0; i < 3; i += 1) await page.press(yes);
    assert.equal(paid().length, 1);
  });
});
