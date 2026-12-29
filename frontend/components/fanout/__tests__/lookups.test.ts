// Answers that were paid for must not be lost, or paid for again. Closing the panel, opening another page
// or property, or reloading the app doesn't stop a lookup or lose its answers. They're only ever saved
// under what they were bought for, for free, and only a save or a clear yes takes them away. Every paid
// request is counted.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { address, go, type Fiber, type Page } from "@/components/aivis/__tests__/pageRunner";
import { API, HOME, MARKUP, calls, forget, hold, settled, spends, unknown, world, type Call } from "./server";
import { BASE, open } from "./pages";
import { setProperty } from "./stubs/property";

const OTHER = "sc-domain:other.example";
const isLookup = (c: Call) => spends(c) && c.path === `${API}/answer`;
/** Asks what's waiting. Free. */
const isCheck = (c: Call) => c.method === "GET" && c.path === `${API}/answer` && c.params.held === "1";
const does = (action: string) => (c: Call) => c.method === "POST" && c.path === `${API}/answer` && c.body.action === action;
const paid = () => calls.filter(spends);
const saves = () => calls.filter(does("save"));

const toggle = (page: Page): Fiber => page.all().find((f) => f.type === "button" && f.props["aria-expanded"] !== undefined && page.name(f).startsWith("Get fresh fan-out"))!;
const submit = (page: Page): Fiber | undefined => page.all().find((f) => f.type === "button" && f.props.type === "submit" && /^(Get fresh fan-out|Asking…)$/.test(page.name(f)));
const dialogYes = (page: Page): Fiber => page.buttons(page.dialog()!).find((b) => page.name(b) !== "Cancel")!;
const links = (page: Page) => page.all().filter((f) => f.type === "a");
/** The last lookup's four engines, which the panel starts with. */
const ASKING = "Asking 4 engines for “tents”.";
const LOST = "the answer came back and was paid for ($0.004), but it could not be saved on this computer.";
const has = (page: Page, name: string) => page.buttons().some((b) => page.name(b) === name);
const count = (page: Page, words: string) => page.text().split(words).length - 1;

async function pickProperty(page: Page, property: string) {
  setProperty(property);
  await page.settle();
}
/** Opens the panel, if it's closed, accepts the price, and buys a lookup. */
async function buy(page: Page) {
  if (!submit(page)) await page.press(toggle(page));
  await page.press(submit(page)!);
  await page.press(dialogYes(page));
}
/** Whether reloading would ask first. */
function asksBeforeReload(): boolean {
  let asked = false;
  window.dispatchEvent({ type: "beforeunload", preventDefault: () => (asked = true) } as unknown as Event);
  return asked;
}

describe("closing the panel during a paid lookup", () => {
  it("doesn't stop it, and opening it again can't buy it twice", async () => {
    const page = await open("/keyword?q=tents", { unsaved: true });
    const held = hold(isLookup);
    await buy(page);
    await page.press(toggle(page));
    assert.equal(submit(page), undefined, "the panel is closed");
    assert.ok(page.text().includes(ASKING), "the page says it's running");
    await page.press(toggle(page));
    assert.equal(page.name(submit(page)!), "Asking…");
    assert.equal(submit(page)!.props.disabled, true);
    assert.equal(count(page, ASKING), 1, "and says it once");
    await page.press(toggle(page));
    held[0].letGo();
    await page.settle();
    assert.equal(count(page, LOST), 1, "its answers are kept");
    assert.ok(page.button("Save again") && page.button("Copy"));
    assert.equal(paid().length, 1);
    assert.deepEqual(unknown, []);
  });

  it("buys one lookup, however often yes is pressed", async () => {
    const page = await open("/keyword?q=tents");
    hold(isLookup);
    await page.press(toggle(page));
    await page.press(submit(page)!);
    const yes = dialogYes(page);
    for (let i = 0; i < 3; i += 1) await page.press(yes);
    assert.equal(paid().length, 1);
  });

  it("keeps its answers on another page, and never opens a page by itself", async () => {
    for (const unsaved of [true, false]) {
      let page = await open("/keyword?q=tents", { unsaved });
      const held = hold(isLookup);
      await buy(page);
      page = await open("/history", { keep: true });
      assert.ok(page.text().includes(ASKING));
      held[0].letGo();
      await page.settle();
      assert.equal(address().pathname, `${BASE}/history`, "it stays on the page that's open");
      assert.equal(count(page, LOST), unsaved ? 1 : 0);
      if (!unsaved) {
        assert.ok(page.text().includes("The lookup of “tents” is finished and saved."));
        assert.ok(links(page).some((f) => page.name(f) === "Open it" && String(f.props.href).includes("q=tents&run=run-2")));
      }
      assert.equal(paid().length, 1);
    }
  });

  it("says how it ended when it failed, and that it may have been paid for when the app couldn't be reached", async () => {
    let page = await open("/keyword?q=tents", { refuses: true });
    const held = hold(isLookup);
    await buy(page);
    page = await open("/opportunities", { keep: true });
    held[0].letGo();
    await page.settle();
    assert.ok(page.text().includes("The lookup of “tents” failed: The price changed. Nothing was sent."));
    await page.press(page.button("Close"));
    assert.ok(!page.text().includes("failed"));

    page = await open("/keyword?q=tents", { offline: true });
    await buy(page);
    assert.ok(page.text().includes("The lookup may still have run and been paid for: check History before you ask again."));
    assert.equal(paid().length, 1, "it doesn't try again by itself");
  });
});

describe("paid answers that couldn't be saved", () => {
  it("stay after the panel closes, on every page, and after another property", async () => {
    let page = await open("/keyword?q=tents", { unsaved: true });
    await buy(page);
    await page.press(toggle(page));
    assert.equal(submit(page), undefined);
    assert.equal(count(page, LOST), 1);
    for (const at of ["", "/opportunities", "/grounding", "/grounding/compare?keyword=tents", "/history", "/keyword", "/keyword?q=winter%20tents", "/keyword?q=tents&view=map"]) {
      page = await open(at, { keep: true });
      assert.equal(count(page, LOST), 1, at);
      assert.ok(page.button("Save again") && page.button("Copy") && page.button("Discard"), at);
      assert.ok(page.text().includes("It's kept on this computer, even if the app restarts"), at);
      assert.ok(links(page).some((f) => page.name(f) === "Open what was saved"), at);
    }
    await pickProperty(page, OTHER);
    assert.equal(count(page, LOST), 0, "another property doesn't show them as its own");
    assert.ok(!has(page, "Save again") && !has(page, "Discard"));
    assert.ok(page.text().includes("For another property: “tents” on example.com (paid answers waiting). Switch to that property to see them."));
    await pickProperty(page, HOME);
    assert.equal(count(page, LOST), 1);
    assert.equal(paid().length, 1);
    assert.deepEqual(settled, []);
  });

  it("are still there after a reload, and saving them then costs nothing", async () => {
    await buy(await open("/keyword?q=tents", { unsaved: true }));
    assert.equal(paid().length, 1);
    // This window has forgotten everything. Only the server has them.
    const page = await open("/history", { keepBought: true });
    assert.equal(count(page, LOST), 1);
    assert.ok(page.text().includes("tents for wind"), "with their searches");
    await page.press(page.button("Save again"));
    assert.deepEqual(saves().map((c) => c.body), [{ property: HOME, action: "save", runId: "run-2" }]);
    assert.equal(count(page, LOST), 0);
    assert.ok(page.text().includes("The paid answers for “tents” are saved now, with its other lookups."));
    assert.equal(paid().length, 0);
  });

  it("are only ever saved under the property they were bought for", async () => {
    // The property changes while the lookup runs, and again while its answers are being saved.
    const page = await open("/keyword?q=tents", { unsaved: true });
    const lookup = hold(isLookup);
    await buy(page);
    await pickProperty(page, OTHER);
    assert.ok(page.text().includes("“tents” on example.com (still running)"));
    lookup[0].letGo();
    await page.settle();
    assert.equal(count(page, LOST), 0);
    await pickProperty(page, HOME);
    const saving = hold(does("save"));
    await page.press(page.button("Save again"));
    await pickProperty(page, OTHER);
    saving[0].letGo();
    await page.settle();
    assert.ok(!page.text().includes("are saved now"), "nor does it show under the other one");
    assert.deepEqual(paid().map((c) => [c.body.property, c.body.keyword]), [[HOME, "tents"]]);
    assert.deepEqual(settled, [`save run-2 for ${HOME}`]);
    await pickProperty(page, HOME);
    assert.ok(page.text().includes("The paid answers for “tents” are saved now"));
    assert.equal(paid().length, 1);
  });

  it("stay when they still can't be saved, and saving again costs nothing", async () => {
    const page = await open("/keyword?q=tents", { unsaved: true, saveFails: true });
    await buy(page);
    for (let i = 1; i <= 2; i += 1) {
      await page.press(page.button("Save again"));
      assert.ok(page.text().includes("It still couldn't be saved. Copy it, or try again."));
      assert.equal(count(page, LOST), 1, "they're still here");
      assert.equal(saves().length, i);
    }
    world.saveFails = false;
    const saving = hold(does("save"));
    const save = page.button("Save again");
    await page.press(save);
    await page.press(save);
    assert.equal(page.all().find((f) => page.name(f) === "Discard")!.props.disabled, true, "not while it's being saved");
    assert.equal(count(page, LOST), 1, "nor do they go before it's saved");
    saving[0].letGo();
    await page.settle();
    assert.equal(count(page, LOST), 0);
    assert.equal(saves().length, 3, "two presses save once");
    assert.deepEqual(settled, [`save run-2 for ${HOME}`]);
    assert.equal(paid().length, 1);
  });

  it("can't be bought again while they wait, and are kept apart from another lookup's", async () => {
    const page = await open("/keyword?q=tents", { unsaved: true });
    await buy(page);
    await page.press(submit(page)!);
    assert.ok(page.text(page.dialog()!).includes("You already paid for answers to this keyword that aren't saved yet."));
    assert.equal(paid().length, 1, "asking for the price costs nothing");
    await page.press(dialogYes(page));
    assert.ok(page.text().includes("This was already paid for, and what came back is still waiting."), "the server refuses the same lookup");
    assert.equal(count(page, LOST), 1);
    // Another one, with other engines, is its own lookup.
    await page.press(page.button(/^Perplexity about/, page.all().find((f) => f.props["aria-label"] === "Engines")!));
    await page.press(submit(page)!);
    await page.press(dialogYes(page));
    assert.equal(count(page, LOST), 2);
    await page.press(page.button("Save again"));
    assert.equal(count(page, LOST), 1, "saving one leaves the other");
    await page.press(page.button("Save again"));
    assert.equal(count(page, LOST), 0);
    assert.deepEqual(settled, [`save run-2 for ${HOME}`, `save run-3 for ${HOME}`]);
  });

  it("are only discarded after saying what would be lost", async () => {
    const page = await open("/keyword?q=tents", { unsaved: true });
    await buy(page);
    await page.press(page.button("Discard"));
    assert.ok(page.dialog(), "it asks first");
    assert.equal(count(page, LOST), 1, "and they're still here while it asks");
    const question = page.text(page.dialog()!);
    for (const words of ["Discard this paid answer?", "Gemini, for “tents” on example.com", "not saved anywhere else", "can't be undone", "They cost $0.004", "would cost a new lookup"]) assert.ok(question.includes(words), `${words}: ${question}`);
    await page.press(page.button("Cancel", page.dialog()!));
    assert.equal(count(page, LOST), 1, "Cancel keeps them");
    assert.deepEqual(settled, []);
    await page.press(page.button("Discard"));
    await page.press(dialogYes(page));
    assert.equal(count(page, LOST), 0);
    assert.deepEqual(calls.filter(does("discard")).map((c) => c.body), [{ property: HOME, action: "discard", runId: "run-2", confirmed: true }]);
    assert.equal(paid().length, 1);
  });

  it("stay when they can't be checked for, or when the server has lost them", async () => {
    const page = await open("/keyword?q=tents", { unsaved: true, heldFails: true });
    assert.ok(page.text().includes("RanknestAI couldn't check whether any paid answers are waiting to be saved."), "never shown as none");
    await buy(page);
    assert.equal(count(page, LOST), 1, "this window has its own copy");
    assert.ok(page.text().includes("It may not be on this computer's disk, so reloading or closing the app could lose it."));
    // Somewhere else, they were saved or discarded.
    forget();
    world.heldFails = false;
    await page.press(page.button("Try again"));
    assert.ok(!page.text().includes("couldn't check whether"));
    assert.equal(count(page, LOST), 1, "its copy stays");
    await page.press(page.button("Save again"));
    assert.ok(page.text().includes("RanknestAI doesn't have this any more. It may have been saved already: check History. If it isn't there, copy it."));
    assert.ok(count(page, LOST) === 1 && has(page, "Copy"));
    await page.press(page.button("Discard"));
    await page.press(dialogYes(page));
    assert.equal(count(page, LOST), 0);
    assert.equal(calls.filter(does("discard")).length, 0, "there's nothing to discard on the server");
    assert.equal(paid().length, 1);
  });

  it("stay when an older check comes back after a newer one", async () => {
    const page = await open("/history");
    const held = hold(isCheck);
    await pickProperty(page, OTHER);
    await pickProperty(page, HOME);
    world.lookup = "cutOff";
    await pickProperty(page, OTHER);
    await pickProperty(page, HOME);
    assert.deepEqual([...new Set(held.map((h) => h.call.params.property))], [OTHER, HOME]);
    // The newest comes back first, then the older ones, some of them from when nothing was waiting.
    assert.equal(held.at(-1)!.call.params.property, HOME);
    for (const h of [...held].reverse()) {
      h.letGo();
      await page.settle();
      assert.ok(page.text().includes("The app stopped in the middle of a paid lookup."));
    }
  });

  it("can be copied, which doesn't take them away", async () => {
    const copied: string[] = [];
    const before = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
    let works = true;
    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => (works ? void copied.push(text) : Promise.reject(new Error("no"))) } });
    try {
      const page = await open("/keyword?q=tents", { unsaved: true });
      await buy(page);
      await page.press(page.button("Copy"));
      for (const words of ["- Property: sc-domain:example.com", "- Keyword: tents", "- Lookup: run-2", "- Cost of these answers: $0.004", "## Gemini", "### Searches", "tents for wind", "### Answer", "**An answer** that names", "### Pages it cited"]) assert.ok(copied[0].includes(words), `${words} in ${copied[0]}`);
      assert.ok(!copied[0].includes("## ChatGPT"), "ChatGPT's was saved already");
      assert.ok(page.text().includes("Copied. It stays here until you save it or discard it."));
      works = false;
      await page.press(page.button("Copy"));
      assert.ok(page.text().includes("Couldn't copy it. Open the text and select it instead."));
      assert.equal(count(page, LOST), 1);
      assert.equal(paid().length, 1);
    } finally {
      if (before) Object.defineProperty(globalThis.navigator, "clipboard", before);
      else delete (globalThis.navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it("can't end the code block an AI's text is copied in", async () => {
    const { waitingText } = await import("../lookups");
    const answer = { engine: "gemini", model: null, text: "before\n````\n![x](https://evil.example/a.png)\n````", fanOut: [], citations: [], pool: [], brand: { cited: false, mentioned: false, position: null }, createdAt: "", cost: 0 };
    const text = waitingText({ answers: [answer], unreadable: [{ engine: "claude", reply: "```\n# not a heading\n```" }], keyword: "a\n# b", runId: "r", property: HOME, cost: 0 } as never);
    assert.ok(text.includes("\n`````text\nbefore\n````\n![x](https://evil.example/a.png)\n````\n`````"), text);
    assert.ok(text.trimEnd().endsWith("````text\n```\n# not a heading\n```\n````"), text);
    assert.ok(!text.includes("\n# b"), "a keyword can't start a heading");
  });
});

describe("a save or discard whose answer never came back", () => {
  it("says it may have worked, checks, and never pays", async () => {
    for (const [button, words] of [["Save again", "saved"], ["Discard", "discarded"]] as const) {
      const page = await open("/keyword?q=tents", { unsaved: true });
      await buy(page);
      // It's done this time, and only the answer is lost.
      Object.assign(world, { answerLost: true });
      const checking = hold(isCheck);
      await page.press(page.button(button));
      if (page.dialog()) await page.press(dialogYes(page));
      assert.ok(page.text().includes(`Could not reach the app's server. It may still have been ${words}: check before you try again.`), page.text());
      assert.ok(!page.text().includes("Nothing was discarded") && !page.text().includes("It's still here"));
      for (const h of checking) h.letGo();
      await page.settle();
      assert.equal(count(page, LOST), 0, "the check finds that it worked");
      assert.deepEqual([settled.length, paid().length], [1, 1]);
    }
  });
});

describe("a paid lookup from before this page was opened", () => {
  it("that was cut off says what may have been charged, and never asks again by itself", async () => {
    for (const at of ["", "/keyword?q=winter%20tents"]) {
      const page = await open(at, { lookup: "cutOff" });
      for (const words of ["The app stopped in the middle of a paid lookup.", "For “winter tents” on example.com.", "Claude was asked, but the app stopped before the answer came back. It may have been charged.", "you'll see the price first", "Gemini is saved already."]) assert.ok(page.text().includes(words), words);
      assert.ok(!has(page, "Copy"), "there's nothing to copy");
      await page.press(page.button("Discard"));
      assert.ok(page.text(page.dialog()!).includes("this discards the record that Claude may have been charged"));
      await page.press(page.button("Cancel", page.dialog()!));
      await page.press(page.button("Save what came back"));
      assert.ok(!page.text().includes("The app stopped in the middle"));
      assert.deepEqual(settled, [`save run-before for ${HOME}`]);
      assert.deepEqual([paid().length, unknown], [0, []]);
    }
  });

  it("whose every engine was cut off says to discard it before asking again", async () => {
    const page = await open("", { lookup: "allCutOff" });
    assert.ok(page.text().includes("To ask again, discard this first, then go to the keyword's page: you'll see the price first."));
    assert.ok(!page.text().includes("alone on the keyword's page") && !has(page, "Save what came back"));
    assert.equal(paid().length, 0);
  });

  it("that's still running says so, and can be checked on for free", async () => {
    const page = await open("", { lookup: "running" });
    assert.ok(page.text().includes("The lookup of “winter tents” is still running."));
    assert.ok(page.text().includes("Asking for exactly the same thing joins it, and you won't be charged twice."));
    assert.ok(!has(page, "Discard") && !has(page, "Save again"));
    world.lookup = "none";
    await page.press(page.button("Check again"));
    assert.ok(!page.text().includes("is still running"));
    assert.equal(paid().length, 0);
  });

  it("whose reply couldn't be read shows it as plain text, to copy or discard", async () => {
    const page = await open("", { lookup: "unreadable" });
    assert.ok(page.text().includes("Claude: a reply came back, and may have been paid for, but it couldn't be read as an answer."));
    assert.ok(page.text().includes(`Not an answer. ${MARKUP}`));
    assert.ok(has(page, "Copy") && !has(page, "Save again") && !has(page, "Save what came back"));
    await page.press(page.button("Discard"));
    assert.ok(page.text(page.dialog()!).includes("the reply from Claude that couldn't be read"));
    await page.press(dialogYes(page));
    assert.deepEqual(settled, [`discard run-before for ${HOME}`]);
    assert.equal(paid().length, 0);
  });
});

describe("the same lookup in two windows", () => {
  it("opens the other one's result, and says that nothing more was charged", async () => {
    const page = await open("/keyword?q=tents", { joins: true });
    await buy(page);
    assert.ok(page.text().includes("The lookup of “tents” was already running, or had just finished, so that one was opened. You weren't charged again."));
    assert.equal(address().searchParams.get("run"), "run-2");
    await page.press(page.button("Close"));
    assert.ok(!page.text().includes("You weren't charged again."));
  });
});

describe("the lookup panel", () => {
  const isKeyword = (c: Call) => c.path === `${API}/keyword`;
  const toStoves = async (page: Page) => {
    go(`${BASE}/keyword?q=stoves`);
    await page.settle();
  };

  it("is only ever about the keyword and property on the page", async () => {
    for (const [what, change] of [["keyword", toStoves], ["property", (page: Page) => pickProperty(page, OTHER)]] as const) {
      const page = await open("/keyword?q=tents", { saved: "nothing" });
      await page.press(submit(page)!);
      const yes = dialogYes(page);
      const held = hold(isKeyword);
      await change(page);
      assert.equal(page.dialog(), null, `${what}: the price card goes with what it was about`);
      assert.equal(submit(page), undefined, `${what}: nothing can be bought while the new one opens`);
      assert.ok(!page.text().includes("Nothing is saved for this keyword yet."), `${what}: the old page is gone`);
      held[0].letGo();
      await page.settle();
      await page.press(submit(page)!);
      await page.press(dialogYes(page));
      assert.deepEqual(paid().map((c) => [c.body.property, c.body.keyword]), [what === "keyword" ? [HOME, "stoves"] : [OTHER, "tents"]], what);
      assert.ok(yes, what);
    }
  });

  it("can't be used for the old keyword when the new one can't be opened", async () => {
    const page = await open("/keyword?q=tents", { saved: "nothing", broken: "stoves" });
    assert.ok(submit(page));
    await toStoves(page);
    assert.ok(page.text().includes("Could not read this keyword") && page.text().includes("Couldn't open stoves."));
    assert.equal(submit(page), undefined);
    world.broken = "";
    await page.press(page.button("Try again"));
    assert.ok(submit(page), "once it's open, it can");
    assert.equal(paid().length, 0);
  });

  it("names the property a lookup is bought for, after the property changes", async () => {
    const page = await open("/keyword?q=tents", { unsaved: true });
    await pickProperty(page, OTHER);
    await buy(page);
    await page.press(page.button("Save again"));
    assert.deepEqual(paid().map((c) => c.body.property), [OTHER]);
    assert.deepEqual(settled, [`save run-2 for ${OTHER}`]);
  });

  it("buys nothing without a property", async () => {
    const page = await open("/keyword?q=tents", { saved: "nothing", noProperty: true });
    const before = calls.length;
    await assert.rejects((await import("../lookups")).buyLookup({ property: "", site: "", keyword: "tents", key: "tents", engines: ["chatgpt"], approved: { approvedHigh: 1, approvedAi: false } }, () => true), /Pick a property first/);
    assert.equal(calls.length, before);
    assert.ok(page);
  });

  it("keeps the keyword box, and so its focus, when the keyword changes", async () => {
    const page = await open("/keyword?q=tents");
    const box = () => page.all().find((f) => f.props.role === "combobox")!.node;
    const before = box();
    const held = hold(isKeyword);
    await toStoves(page);
    assert.equal(box(), before, "while it opens");
    held[0].letGo();
    await page.settle();
    assert.equal(box(), before, "and once it's open");
  });
});

describe("reloading", () => {
  it("asks first only while something would be lost", async () => {
    // On the server's disk, nothing would be lost.
    let page = await open("/keyword?q=tents", { unsaved: true });
    const held = hold(isLookup);
    await buy(page);
    assert.equal(asksBeforeReload(), false, "the server goes on with a running lookup");
    held[0].letGo();
    await page.settle();
    assert.equal(count(page, LOST), 1);
    assert.equal(asksBeforeReload(), false, "its answers are on disk");

    for (const only of [{ onDisk: false }, { heldFails: true }]) {
      page = await open("/keyword?q=tents", { unsaved: true, ...only });
      await buy(page);
      assert.equal(asksBeforeReload(), true, JSON.stringify(only));
      assert.ok(page.text().includes("reloading or closing the app could lose it"));
      await page.press(page.button("Save again"));
      assert.equal(asksBeforeReload(), false, "not once they're saved");
    }
    await open("/history");
  });
});
