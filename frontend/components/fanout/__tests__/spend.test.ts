// Nothing on these pages may spend unless its own price question was accepted. These tests open the real
// pages and watch every request: opening any address, opening a tab again, switching views and picking
// things only ever reads; pressing everything there is never spends; and each paid action then sends one
// request, with exactly what was on its card. mutants.mjs takes each protection away, and checks that
// these tests then fail.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pageQuestion, pickView, readPageTools } from "@/components/v2/shell/pageTools";
import { cleanHref, pageFor } from "@/components/v2/shell/routes";
import { address, go, setWide, type Fiber, type Page } from "@/components/aivis/__tests__/pageRunner";
import { API, CARD, QUOTE_HIGH, SIZE, calls, hold, holdNothing, onlyReads, spends, unknown, world } from "./server";
import { ADDRESSES, BASE, handedOver, open } from "./pages";

const list = (found: typeof calls) => found.map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body)}`);
const onlyRead = (what: string) => {
  assert.deepEqual(unknown, [], what);
  assert.deepEqual(list(calls.filter((c) => !onlyReads(c))), [], what);
  assert.equal(handedOver(), false, `${what}: nothing is sent to AI chat`);
};
/** Paid work that's waiting, or running in another window, on every page that shows any. */
const WAITING = [
  { lookup: "cutOff", analysis: "partial", report: "unsaved", cutReport: true, cutAnalysis: true },
  { lookup: "unreadable", analysis: "cutOff", report: "cutOff", onDisk: false },
  { lookup: "running", analysis: "running", report: "running" },
  { analysis: "unusable", report: "unusable" },
  { analysis: "unsaved" },
] as const;
/** A price for a lookup. The same route also says what's waiting to be saved, which isn't one. */
const asksPrice = (c: (typeof calls)[number]) => c.path === `${API}/answer` && c.params.held !== "1";
const nothingSpent = (what: string) => {
  assert.deepEqual(unknown, [], what);
  assert.deepEqual(list(calls.filter(spends)), [], what);
};
const confirm = (page: Page): Fiber => {
  const dialog = page.dialog();
  assert.ok(dialog, "it asks first");
  return dialog;
};
/** The button that says yes: the one that isn't Cancel. */
const yes = (page: Page): Fiber => page.buttons(confirm(page)).find((b) => page.name(b) !== "Cancel")!;
const field = (page: Page, label: RegExp): Fiber => page.all().find((f) => ["input", "select"].includes(String(f.type)) && label.test(`${f.props.placeholder ?? ""} ${f.props.id ?? ""} ${f.props["aria-label"] ?? ""}`))!;

describe("opening a page", () => {
  it("only reads, at every address, whatever is saved", async () => {
    for (const at of ADDRESSES)
      for (const state of [{}, { saved: "checks", covered: false, analyzed: false, compared: "read" }, { saved: "nothing", narrow: true, compared: "no" }, { copied: false, noKeys: true, compared: "earlier" }, { empty: true }, { noProperty: true }, ...WAITING, { ...WAITING[0], empty: true }, { heldFails: true }] as const) {
        const what = `${at || "Queries"} ${JSON.stringify(state)}`;
        const page = await open(at, state);
        onlyRead(what);
        assert.equal(page.dialog(), null, `${what}: a price question is only ever opened by a press`);
        assert.ok(!calls.some(asksPrice), `${what}: not even a price is asked for`);
        assert.ok(page.text().includes("Opportunities") && page.text().includes("History"), `${what}: the page really opened`);
      }
  });

  it("reads what each address asks for", async () => {
    await open("/keyword?q=tents&run=run-1");
    assert.deepEqual(calls.filter((c) => c.params.held !== "1").map((c) => [c.path, c.params.q, c.params.run]), [[`${API}/keyword`, "tents", "run-1"], [`${API}/keyword/coverage`, "tents", "run-1"]]);
    await open("/grounding/compare?keyword=tents");
    assert.ok(calls.some((c) => c.path === `${API}/grounding/compare` && c.params.keyword === "tents"));
  });

  it("from History, only reads the saved run", async () => {
    for (const view of ["", "?view=timeline"]) {
      const page = await open(`/history${view}`);
      const links = page.all().filter((f) => f.type === "a" && String(f.props.href).startsWith(`${BASE}/keyword`)).map((f) => String(f.props.href));
      assert.ok(links.some((l) => l.includes("run=run-1")), "a lookup opens its own run");
      for (const link of links) {
        await open(link.replace(BASE, ""));
        onlyRead(link);
      }
    }
  });
});

describe("a keyword's tab", () => {
  /** What the tab strip keeps, and opens again when the tab is clicked. */
  const remembered = (): string => {
    const href = cleanHref(address().pathname + address().search);
    assert.ok(href, "the tab has an address");
    return href;
  };

  it("is named by its address, and opening it again only reads", async () => {
    for (const view of [null, "map", "board"])
      for (const run of ["", "&run=run-1"]) {
        const page = await open(`/keyword?q=tents${run}`);
        if (view) pickView(view);
        await page.settle();
        const href = remembered();
        assert.equal(pageFor(href)?.label, "tents");
        await open(href.replace(BASE, ""));
        onlyRead(href);
        if (view) assert.equal(readPageTools().view, view, "it comes back as it was left");
      }
  });

  it("never buys again after a paid lookup, however often it's opened", async () => {
    const page = await open("/keyword?q=A%20new%20one", { saved: "nothing" });
    await page.press(page.button("Get fresh fan-out"));
    await page.press(yes(page));
    assert.equal(calls.filter(spends).length, 1);
    const href = remembered();
    assert.match(href, /run=run-2/, "the address holds the run that was saved");
    for (let i = 0; i < 3; i += 1) {
      await open(href.replace(BASE, ""), { saved: "nothing", keepBought: true });
      onlyRead(`${href}, opened again`);
      assert.ok(calls.some((c) => c.path === `${API}/keyword` && c.params.run === "run-2"));
    }
  });

  it("only reads when its address changes while it's open", async () => {
    const page = await open("/keyword?q=tents");
    for (const next of ["/keyword?q=winter%20tents", "/keyword?q=tents&run=run-1", "/keyword?q=tents&run=run-2&view=map", "/keyword?q=never%20looked%20up&run=x&fresh=1"]) {
      go(BASE + next);
      await page.settle();
      onlyRead(next);
      assert.equal(page.dialog(), null, next);
    }
  });

  it("only reads when a comparison's tab is opened again", async () => {
    for (const compared of ["no", "read", "earlier", "report"] as const) {
      const page = await open("/grounding/compare?keyword=tents", { compared });
      if (compared !== "no") pickView("depth");
      await page.settle();
      const href = remembered();
      assert.equal(pageFor(href)?.label, "Compare: tents");
      await open(href.replace(BASE, ""), { compared });
      onlyRead(`${href} ${compared}`);
    }
  });
});

describe("the toolbar", () => {
  it("has each page's views, opens on the usual one, and switching only reads", async () => {
    const VIEWS: Record<string, string[]> = {
      "": ["list", "map", "engines"],
      "/opportunities": ["list", "board", "map"],
      "/grounding": ["table", "matrix", "board"],
      "/grounding/compare?keyword=tents": ["comparison", "depth"],
      "/history": ["table", "timeline"],
      "/keyword?q=tents": ["answers", "map", "board"],
    };
    for (const [at, views] of Object.entries(VIEWS))
      for (const narrow of [false, true]) {
        const page = await open(at, { narrow });
        assert.deepEqual(readPageTools().views.map((v) => v.value), views, at);
        assert.equal(readPageTools().view, views[0], `${at} opens as it always has`);
        for (const view of [...views.slice(1), ...views]) {
          pickView(view);
          await page.settle();
          assert.equal(readPageTools().view, view, `${at} ${view}`);
          assert.ok(page.all().some((f) => f.type === "table") || at === "/opportunities", `${at} ${view} keeps its table`);
          onlyRead(`${at} ${view}`);
        }
        assert.ok((pageQuestion()?.length ?? 0) > 20, `${at} has a question for Ask AI`);
        onlyRead(`${at} question`);
      }
  });
});

describe("picking things", () => {
  it("in any map, board, list or table only reads", async () => {
    let marks = 0;
    for (const at of ADDRESSES)
      for (const narrow of [false, true]) {
        const page = await open(at, { narrow });
        const ids = page.all().filter((f) => f.type === "button" && f.props["aria-pressed"] !== undefined && f.props["aria-haspopup"] === undefined).map((f) => page.name(f));
        for (const name of new Set(ids)) {
          // Not the filter and engine chips: those have their own tests.
          const target = page.buttons().find((f) => page.name(f) === name && f.props["aria-pressed"] !== undefined);
          if (!target) continue;
          await page.press(target);
          await page.key(target, "Enter");
          await page.key(target, "ArrowDown");
          onlyRead(`${at} (${narrow ? "narrow" : "wide"}): "${name}"`);
          assert.equal(page.dialog(), null, `${at}: "${name}"`);
          marks += 1;
        }
      }
    assert.ok(marks > 250, `only ${marks} things were picked`);
  });
});

/** Presses everything on the page that isn't in a question, one after another, whatever that opens. */
async function pressEverything(page: Page, at: string, what: string, asked: Set<string>): Promise<number> {
  const done = new Set<string>();
  // Its own name and place, so the same button in another row or lane is pressed too, but only once.
  const idOf = (f: Fiber) => `${f.type} ${f.id} ${page.name(f)} ${f.props.placeholder ?? ""} ${page.name(f.parent!)}`;
  const check = async (action: string, isWrite: boolean) => {
    nothingSpent(`${what}: ${action}`);
    if (handedOver()) {
      assert.ok(isWrite, `${what}: ${action} sent a message to AI chat`);
      window.sessionStorage.removeItem("seofy.chat.handoff");
      go(BASE + at);
      await page.settle();
    }
    const dialog = page.dialog();
    if (!dialog) return;
    asked.add(page.text(page.all(dialog).find((f) => f.type === "h2")));
    await page.press(page.button("Cancel", dialog));
    assert.equal(page.dialog(), null, `${what}: ${action}: Cancel closes it`);
    nothingSpent(`${what}: ${action}, then Cancel`);
  };
  for (let i = 0; i < 500; i += 1) {
    const next = page.all().find((f) => ["button", "input", "select", "textarea"].includes(String(f.type)) && !f.props.disabled && !done.has(idOf(f)));
    if (!next) return done.size;
    const name = page.name(next);
    done.add(idOf(next));
    if (next.type === "button") {
      await page.press(next);
      await check(`button "${name}"`, /^Write( the fix in AI chat)?$/.test(name));
      await page.key(next, "Enter");
      await page.key(next, "ArrowRight");
    } else {
      const value = next.type === "select" ? String(next.props.value ?? "") : next.props.type === "checkbox" ? "on" : "tents";
      if (next.props.onChange) await page.type(next, value);
      await check(`${next.type} "${name || String(next.props.placeholder)}", typed`, false);
      await page.key(next, "Enter");
    }
    await check(`"${name}", with the keyboard`, false);
  }
  throw new Error(`${what}: it never ran out of things to press`);
}

describe("pressing everything", () => {
  const EVERY = [
    "", "?view=map", "?view=engines", "/opportunities", "/opportunities?view=board", "/opportunities?view=map", "/grounding", "/grounding?view=matrix", "/grounding?view=board",
    "/grounding/compare?keyword=tents", "/grounding/compare?keyword=tents&view=depth", "/history", "/history?view=timeline",
    "/keyword?q=tents", "/keyword?q=tents&view=map", "/keyword?q=tents&view=board", "/keyword?q=a%20new%20keyword",
  ];
  const asked = new Set<string>();
  for (const at of EVERY)
    it(`${at || "Queries"}: never spends, only Write goes to AI chat, and every question can be cancelled`, async () => {
      for (const state of [{}, { saved: "nothing", compared: "earlier", narrow: true }] as const) {
        const what = `${at} ${JSON.stringify(state)}`;
        const pressed = await pressEverything(await open(at, state), at, what, asked);
        assert.ok(pressed > 8, `${what}: only ${pressed} things to press`);
      }
    });

  for (const at of ["", "/opportunities", "/opportunities?view=board", "/grounding/compare", "/grounding/compare?keyword=tents"])
    it(`${at || "Queries"} with paid work waiting: never spends, and every question can be cancelled`, async () => {
      for (const state of WAITING) {
        const what = `${at} ${JSON.stringify(state)}`;
        assert.ok((await pressEverything(await open(at, state), at, what, asked)) > 8, what);
      }
    });

  it("reached every question", () => {
    const PRICES = [/^Get the fan-out for “/, /^Group 2 weak and uncovered queries with AI\?$/, /^Finish the AI analysis of example\.com\?$/, /^Write the AI report\?$/, /^Write what's missing from the AI report\?$/];
    const DISCARDS = [/^Discard this lookup's record\?$/, /^Discard this paid analysis\?$/, /^Discard this paid report\?$/, /^Discard this report's record\?$/];
    const titles = [...PRICES, ...DISCARDS];
    for (const title of titles) assert.ok([...asked].some((t) => title.test(t)), `${title} among ${[...asked].join(" | ")}`);
    assert.deepEqual([...asked].filter((t) => !titles.some((title) => title.test(t))), [], "and there are no others");
  });
});

describe("a fresh lookup", () => {
  /** The button in the panel, which asks for the price. The other one only opens the panel. */
  const ask = (page: Page): Fiber => page.buttons().find((b) => b.props.type === "submit" && page.name(b) === "Get fresh fan-out")!;

  it("asks first, and sends only what the card said", async () => {
    const page = await open("/keyword?q=tents");
    await page.press(page.button("Get fresh fan-out"));
    onlyRead("opening the panel");
    assert.ok(!calls.some(asksPrice), "opening it doesn't even ask for the price");
    await page.press(ask(page));
    onlyRead("asking for the price");
    const card = page.text(confirm(page));
    for (const words of ["Get the fan-out for “tents”?", "One answer per engine", "Already saved for this keyword, free to read: 2 earlier lookups", "Market: United States · English", "$0.06–$0.244", "you approve the high end", "Google (predicted): one call to your AI model", "Perplexity may not report its searches"]) assert.ok(card.includes(words), `the card says ${words}`);
    await page.press(page.button("Cancel", confirm(page)));
    onlyRead("cancelling");

    await page.press(ask(page));
    assert.equal(page.name(yes(page)), "Run · up to $0.244 + 1 AI call");
    await page.press(yes(page));
    const paid = calls.filter(spends);
    assert.equal(paid.length, 1, "one press, one lookup");
    assert.deepEqual(paid[0].body, { property: "sc-domain:example.com", keyword: "tents", engines: ["chatgpt", "gemini", "perplexity", "google_predicted"], approvedHigh: QUOTE_HIGH, approvedAi: true, locationName: "United States", languageCode: "en", approvedModel: SIZE.model, card: CARD }, "the same engines as last time, the price on the card and its market");
    assert.equal(address().searchParams.get("run"), "run-2", "then the page shows that run");
    assert.equal(page.dialog(), null);
  });

  it("buys the engines on its card, even if others are picked while it's priced, and only once", async () => {
    const page = await open("/keyword?q=a%20new%20keyword", { saved: "nothing" });
    const held = hold(asksPrice);
    await page.press(ask(page));
    const chips = page.all().find((f) => f.props["aria-label"] === "Engines")!;
    // Each chip names its engine, then its price.
    for (const name of [/^ChatGPT \$/, /^Gemini about/]) await page.press(page.button(name, chips));
    held[0].letGo();
    await page.settle();
    assert.ok(page.text(confirm(page)).includes("ChatGPT") && !page.text(confirm(page)).includes("Gemini"));
    holdNothing();
    const press = yes(page);
    await page.press(press);
    await page.press(press);
    assert.deepEqual(calls.filter(spends).map((c) => c.body.engines), [["chatgpt", "google_predicted"]]);
  });

  it("starts with ChatGPT and Google for a new keyword, and can't run without an engine", async () => {
    const page = await open("/keyword?q=a%20new%20keyword", { saved: "nothing" });
    const on = () => page.buttons(page.all().find((f) => f.props["aria-label"] === "Engines" && f.props.role === "group")!).filter((b) => b.props["aria-pressed"]).map((b) => page.name(b));
    assert.deepEqual(on(), ["ChatGPT $0.004", "GooglePredicted 1 AI call"], "never the dearer engines by themselves, each with its price");
    for (const name of [/^ChatGPT \$/, /^GooglePredicted/]) await page.press(page.button(name, page.all().find((f) => f.props["aria-label"] === "Engines")!));
    assert.equal(ask(page), undefined, "its button is off");
    onlyRead("choosing engines");
  });

  it("can't run without a property", async () => {
    const page = await open("/keyword?q=tents", { saved: "nothing", noProperty: true });
    assert.ok(page.text().includes("No property selected: pick one at the top to see its fan-out."));
    onlyRead("no property");
  });

  it("shows a new price instead of sending anything again", async () => {
    const page = await open("/keyword?q=tents", { saved: "checks", refuses: true });
    await page.press(ask(page));
    await page.press(yes(page));
    assert.equal(calls.filter(spends).length, 1);
    assert.equal(page.name(yes(page)), "Run · up to $0.30 + 1 AI call", "the card has the new price");
    await page.settle();
    assert.equal(calls.filter(spends).length, 1, "and waits to be accepted again");
  });

  it("can't run without its keys", async () => {
    const page = await open("/keyword?q=tents", { noKeys: true });
    await page.press(page.button("Run again"));
    await page.press(ask(page));
    assert.equal(page.name(yes(page)), "Can't run yet");
    assert.ok(page.all(confirm(page)).some((f) => f.type === "a" && f.props.href === "/settings/keys"));
    await page.press(yes(page));
    nothingSpent("without keys");
    assert.equal(page.dialog(), null);
  });

  it("keeps paid answers that couldn't be saved on the page, in every view", async () => {
    const page = await open("/keyword?q=tents", { unsaved: true });
    await page.press(page.button("Get fresh fan-out"));
    await page.press(ask(page));
    await page.press(yes(page));
    for (const view of ["answers", "map", "board", "answers"]) {
      pickView(view);
      await page.settle();
      assert.ok(page.text().includes("the answer came back and was paid for ($0.004), but it could not be saved"), view);
      assert.ok(page.all().some((f) => f.type === "a" && page.name(f) === "Open what was saved"), view);
      assert.ok(page.button("Save again") && page.button("Copy"), view);
    }
    assert.equal(calls.filter(spends).length, 1);
  });

  it("can't be priced or bought twice at once", async () => {
    const page = await open("/keyword?q=tents", { saved: "checks" });
    const redrawn = async () => {
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    };
    const asking = page.press(ask(page));
    await redrawn();
    await Promise.all([asking, page.press(ask(page))]);
    assert.equal(calls.filter(asksPrice).length, 1, "a second press while it's being priced does nothing");

    const running = page.press(yes(page));
    await redrawn();
    assert.equal(page.buttons(confirm(page)).length, 0, "while it runs, the card can't be accepted again or cancelled");
    assert.equal(ask(page), undefined, "and another price can't be asked for");
    await running;
    assert.equal(calls.filter(spends).length, 1);
  });
});

describe("opportunities", () => {
  it("searches the Knowledge Base only when asked, and for free", async () => {
    const page = await open("/opportunities", { covered: false, analyzed: false });
    assert.ok(page.all().some((f) => f.type === "button" && page.name(f) === "Analyze with AI" && f.props.disabled), "the AI step waits for it");
    onlyRead("before");
    await page.press(page.button("Search your Knowledge Base"));
    nothingSpent("searching");
    assert.deepEqual(calls.filter((c) => !onlyReads(c)).map((c) => c.body), [{ property: "sc-domain:example.com", action: "coverage" }]);
  });

  it("asks before its AI calls, and sends the number on the card", async () => {
    for (const at of ["/opportunities", "/opportunities?view=board", "/opportunities?view=map"]) {
      const page = await open(at);
      await page.press(page.button("Analyze again"));
      onlyRead(at);
      const card = page.text(confirm(page));
      for (const words of ["3 AI calls (gpt-5-mini, billed to your key)", "about 3,900 tokens in all", "in 2 batches and one call that merges them", "nothing on your site changes"]) assert.ok(card.includes(words), `${at}: the card says ${words}`);
      assert.equal(page.name(yes(page)), "Analyze · 3 AI calls");
      await page.press(yes(page));
      assert.deepEqual(calls.filter(spends).map((c) => c.body), [{ property: "sc-domain:example.com", action: "analyze", approvedCalls: 3, approvedTokens: SIZE.tokens, approvedModel: SIZE.model, card: CARD }], at);
    }
  });

  it("doesn't go again by itself when the number of calls changed", async () => {
    const page = await open("/opportunities", { refuses: true });
    await page.press(page.button("Analyze again"));
    await page.press(yes(page));
    assert.equal(calls.filter(spends).length, 1);
    assert.equal(page.dialog(), null);
    assert.ok(page.text().includes("The number of calls changed. Nothing was spent."));
  });

  it("can't be analyzed without an AI model", async () => {
    const page = await open("/opportunities", { noKeys: true });
    assert.ok(page.all().some((f) => f.type === "button" && page.name(f) === "Analyze again" && f.props.disabled));
    assert.ok(page.text().includes("Pick an AI model or plan in Settings → API keys & models."));
  });
});

describe("a comparison", () => {
  it("reads the pages only when asked, and can be stopped part-way", async () => {
    const page = await open("/grounding/compare?keyword=tents", { compared: "no" });
    onlyRead("opening");
    await page.press(page.button("Read and compare · 3 pages · free"));
    nothingSpent("reading");
    assert.deepEqual(calls.filter((c) => !onlyReads(c)).map((c) => c.body), [{ action: "read", keyword: "tents", urls: ["https://rival.example/tents", "https://slow.example/tents"], ours: "https://example.com/guides/tents" }]);
    assert.ok(page.text().includes("Reading pages: 1 of 3"));
    assert.equal(page.buttons().filter((b) => /^Read (again|and compare)/.test(page.name(b))).length, 0, "it can't be started twice");
    await page.press(page.button("Stop"));
    assert.deepEqual(calls.filter((c) => !onlyReads(c)).at(-1)!.body, { action: "cancel", job: "j1" });
    assert.ok(page.text().includes("Stopped. Nothing was saved."));
    nothingSpent("stopping");
  });

  it("shows what was saved when it had already finished", async () => {
    const page = await open("/grounding/compare?keyword=tents", { compared: "no", job: "done" });
    await page.press(page.button("Read and compare · 3 pages · free"));
    world.compared = "read";
    await page.press(page.button("Stop"));
    assert.ok(page.text().includes("Your page next to the cited pages"), "not an empty page");
    nothingSpent("it had finished");
  });

  it("asks before its report, and writes it once", async () => {
    for (const [compared, button] of [["read", "Write the AI report"], ["earlier", "Write the report for this read"], ["report", "Write the report again"]] as const)
      for (const view of ["", "&view=depth"]) {
        const page = await open(`/grounding/compare?keyword=tents${view}`, { compared });
        await page.press(page.button(button));
        onlyRead(button);
        const card = page.text(confirm(page));
        for (const words of ["Uses the 2 pages already read (free) + 1 call to your AI model (gpt-5-mini).", "for about 9,967 tokens", "nothing on your site changes"]) assert.ok(card.includes(words), `the card says ${words}: ${card}`);
        assert.equal(page.name(yes(page)), "Write it (1 AI call)");
        await page.press(yes(page));
        assert.deepEqual(calls.filter(spends).map((c) => c.body), [{ action: "report", id: "c1", approved: true, approvedTokens: SIZE.report, approvedModel: SIZE.model, card: CARD }], button);
        assert.equal(page.dialog(), null);
      }
  });

  it("has no report button without an AI model", async () => {
    const page = await open("/grounding/compare?keyword=tents", { compared: "read", noKeys: true });
    assert.ok(page.text().includes("No AI model is set up."));
    assert.equal(page.buttons().filter((b) => /report/i.test(page.name(b))).length, 0);
  });

  it("only reads another keyword's saved comparison", async () => {
    const page = await open("/grounding/compare?keyword=tents");
    await page.type(field(page, /keyword/i), "winter tents");
    await page.press(page.button("Compare"));
    assert.equal(address().search, "?keyword=winter%20tents");
    onlyRead("another keyword");
  });
});

describe("free actions", () => {
  it("track only what was picked, and only with their own button", async () => {
    const page = await open("");
    const boxes = page.all().filter((f) => f.type === "input" && /^Select “/.test(String(f.props["aria-label"])));
    await page.type(boxes[1], "on");
    await page.type(boxes[3], "on");
    onlyRead("checking rows");
    await page.press(page.button("Check in AI Visibility", page.all().find((f) => f.props["aria-label"] === "Selected queries")!));
    assert.deepEqual(calls.filter((c) => !onlyReads(c)).map((c) => c.body), [{ property: "sc-domain:example.com", action: "track", queries: ["tent weight comparison", "named-in-text.shop tents"] }]);
    nothingSpent("tracking");
    assert.ok(page.text().includes("Nothing was checked or spent"));
  });

  it("open any grounding row's details without writing its fix", async () => {
    // Only a row with something to fix could send anything, so each kind is opened, from everywhere.
    let fixable = 0;
    for (const view of ["", "?view=matrix", "?view=board"]) {
      const names = (await open(`/grounding${view}`)).buttons().filter((b) => b.props["aria-haspopup"] === "dialog").length;
      assert.equal(names, 8, "every row in the table opens its details");
      for (let i = 0; i < names; i += 1) {
        const page = await open(`/grounding${view}`);
        await page.press(page.buttons().filter((b) => b.props["aria-haspopup"] === "dialog")[i]);
        onlyRead(`${view} row ${i}, from the table`);
        await page.press(page.button("Close"));
        if (page.buttons().some((b) => page.name(b) === "Write the fix in AI chat")) fixable += 1;
        await page.press(page.button("Open details"));
        onlyRead(`${view} row ${i}, from the details panel`);
      }
    }
    assert.equal(fixable, 12, "half of them have something to fix");
  });

  it("hand only the pressed row's text to AI chat", async () => {
    setWide(true);
    for (const at of ["", "/opportunities", "/grounding", "/grounding/compare?keyword=tents", "/keyword?q=tents"]) {
      const page = await open(at);
      assert.equal(handedOver(), false);
      await page.press(page.button("Write"));
      assert.equal(address().pathname, "/ai/chat", at);
      const mark = JSON.parse(window.sessionStorage.getItem("seofy.chat.handoff")!) as { text: string };
      assert.equal(mark.text, address().searchParams.get("q"), `${at}: exactly what the address holds`);
      nothingSpent(at);
    }
  });
});
