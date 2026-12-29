// Nothing on these pages may spend unless its own price question was accepted. These tests open the real
// pages and watch every request: opening any address, switching views, and pressing everything there is
// only ever asks; each paid action then sends one request, with the price that was on its card.
// mutants.mjs takes each protection away in turn, and checks that these tests then fail.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planMentions } from "@/lib/geo/mentions/plan";
import { pageQuestion, pickView, readPageTools, runExport } from "@/components/v2/shell/pageTools";
import { address, followed, type Fiber, type Page } from "./pageRunner";
import { TOTAL, calls, onlyReads, spends, unknown, world } from "./server";
import { ADDRESSES, BASE, open } from "./pages";
import { pickProperty } from "./stubs/property";

const API = "/api/geo/ai-visibility";
const list = (found: typeof calls) => found.map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body)}`);
const onlyRead = (what: string) => {
  assert.deepEqual(unknown, [], what);
  assert.deepEqual(list(calls.filter((c) => !onlyReads(c))), [], what);
};
const nothingSpent = (what: string) => {
  assert.deepEqual(unknown, [], what);
  assert.deepEqual(list(calls.filter(spends)), [], what);
};
/** What the open dialog says, or null. Compare this, not the dialog: a failed check prints what it compared, and a dialog brings the whole page, which takes minutes to print. */
const question = (page: Page): string | null => {
  const open = page.dialog();
  return open ? page.text(open) : null;
};
const confirm = (page: Page): Fiber => {
  const dialog = page.dialog();
  assert.ok(dialog, "it asks first");
  return dialog;
};
/** The button that says yes: the one that isn't Cancel. */
const yes = (page: Page): Fiber => page.buttons(confirm(page)).find((b) => page.name(b) !== "Cancel")!;

describe("opening a page", () => {
  it("only reads, at every address, whatever its run is doing", async () => {
    for (const at of ADDRESSES)
      for (const state of [{}, { run: "running" }, { run: "paused", narrow: true }, { run: "none", report: false }, { counted: false, run: "posting" }] as const) {
        const page = await open(at, state);
        onlyRead(`${at || "Overview"} ${JSON.stringify(state)}`);
        assert.equal(question(page), null, `${at}: a price question is only ever opened by a press`);
        assert.ok(calls.some((c) => c.path === `${API}/track`), `${at} really opened`);
        assert.ok(page.text().includes("Your site, example.com"), at);
      }
  });

  it("only reads again when its tab is opened again, with what was last on it", async () => {
    const page = await open("/keywords");
    pickView("board");
    await page.settle();
    assert.equal(address().search, "?view=board", "a tab remembers this address");
    await open("/keywords?view=board");
    onlyRead("reopened");
  });
});

describe("the toolbar", () => {
  it("has each page's views, and switching between them only reads", async () => {
    const VIEWS: Record<string, string[]> = {
      "": ["charts", "table"],
      "/results": ["table", "matrix"],
      "/keywords": ["keywords", "board"],
      "/competitors": ["table", "share", "board"],
      "/pages": ["pages", "map"],
      "/mentions": ["report", "feed", "timeline"],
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
          onlyRead(`${at} ${view}`);
        }
        assert.ok(pageQuestion()?.includes("example"), `${at} has a question for Ask AI`);
        if (readPageTools().canExport) {
          runExport();
          await page.settle();
          assert.match(followed.at(-1) ?? "", /^\/api\/geo\/ai-visibility\/track\/export\?/, `${at}: the export only reads`);
        }
        onlyRead(`${at} export and question`);
      }
  });
});

/** Whether it's one of the sites at the top, which would go to another one: "opening a competitor" presses those. */
const inSites = (f: Fiber | null): boolean => !!f && (f.props["aria-label"] === "Whose keywords to look at" || inSites(f.parent));

/** After a press: nothing was spent. If a question opened, Cancel closes it, and still nothing is. Returns its title. */
async function afterPress(page: Page, what: string): Promise<string | null> {
  nothingSpent(what);
  const dialog = page.dialog();
  if (!dialog) return null;
  const title = page.text(page.all(dialog).find((f) => f.type === "h2"));
  await page.press(page.button("Cancel", dialog));
  assert.equal(question(page), null, `${what}: Cancel closes it`);
  nothingSpent(`${what}, then Cancel`);
  return title;
}

/** Presses everything on the page that isn't in a question, one after another, whatever that opens. */
async function pressEverything(page: Page, what: string): Promise<{ pressed: Set<string>; asked: Set<string> }> {
  const asked = new Set<string>();
  const done = new Set<string>();
  const pressed = new Set<string>();
  // Its own name and place, so the same button in another row or lane is pressed too, but only once.
  const idOf = (f: Fiber) => `${f.type} ${f.id} ${page.name(f)} ${f.props["aria-label"] ?? ""} ${f.props.placeholder ?? ""} ${page.name(f.parent!)}`;
  const check = async (action: string) => {
    const title = await afterPress(page, `${what}: ${action}`);
    if (title) asked.add(title);
  };
  for (let i = 0; i < 400; i += 1) {
    const next = page.all().find((f) => ["button", "input", "select", "textarea"].includes(String(f.type)) && !f.props.disabled && !done.has(idOf(f)) && !inSites(f));
    if (!next) break;
    const action = `${next.type} "${page.name(next)}"`;
    done.add(idOf(next));
    if (next.type === "button") {
      pressed.add(page.name(next));
      await page.press(next);
      await check(action);
      await page.key(next, "Enter");
      await page.key(next, "ArrowRight");
    } else {
      const value = next.type === "select" ? String(next.props.value ?? "") : next.props.type === "checkbox" ? "on" : next.props.type === "number" ? "50" : "rival.example";
      if (next.props.onChange) await page.type(next, value);
      await check(`${action}, typed`);
      await page.key(next, "Enter");
    }
    await check(`${action}, with the keyboard`);
  }
  return { pressed, asked };
}

describe("pressing everything", () => {
  const EVERY = [
    "", "?view=table", "/results", "/results?view=matrix", "/competitors?view=share", "/competitors?view=board", "/pages", "/pages?view=map",
    "/keywords", "/keywords?view=board", "/keywords?target=rival.example",
    "/mentions", "/mentions?view=feed", "/mentions?view=timeline", "/mentions?tab=prompts", "/mentions?tab=mentions", "/mentions?tab=sov", "/mentions?tab=pages", "/mentions?tab=compare", "/mentions?target=rival.example",
  ];
  const asked = new Set<string>();
  for (const at of EVERY)
    it(`${at || "Overview"}: never spends, and every question can be cancelled`, async () => {
      for (const state of [{}, { run: "paused", narrow: true }] as const) {
        const what = `${at} ${JSON.stringify(state)}`;
        let page = await open(at, state);
        const there = page.buttons().filter((b) => !inSites(b)).map((b) => page.name(b));
        assert.ok(there.length > 5, `${what}: ${there.length} buttons`);
        const found = await pressEverything(page, what);
        for (const title of found.asked) asked.add(title);
        // One press can lead away from another button (a tab, say). Those get a page of their own.
        for (const name of new Set(there.filter((n) => !found.pressed.has(n)))) {
          page = await open(at, state);
          await page.press(page.button(name));
          const title = await afterPress(page, `${what}: "${name}"`);
          if (title) asked.add(title);
        }
      }
    });

  // Compare isn't here: pressing everything also removes the competitor it needs. It has its own test.
  it("reached every other question", () => {
    for (const title of [/^Check 3 keywords/, /^Send the 15 checks/, /^Count rival\.example's ranked keywords/, /^AI mentions report for example\.com/, /^Get every mention of example\.com/, /^Remove rival\.example/, /^Remove 1 keyword/])
      assert.ok([...asked].some((t) => title.test(t)), `${title} among ${[...asked].join(" | ")}`);
  });
});

describe("a tracking run", () => {
  const CHECK = /^Check 3 keywords · 12 checks · \$0\.0144$/;

  it("asks first from both Check buttons, and sends only what the card said", async () => {
    for (const at of ["/keywords", "/keywords?view=board"]) {
      const page = await open(at);
      const buttons = page.buttons().filter((b) => CHECK.test(page.name(b)));
      assert.equal(buttons.length, at === "/keywords" ? 2 : 1, at);
      for (let i = 0; i < buttons.length; i += 1) {
        await page.press(page.buttons().filter((b) => CHECK.test(page.name(b)))[i]);
        nothingSpent(`${at} button ${i}`);
        assert.ok(page.text(confirm(page)).includes("Total $0.0144"), "the card has the price");
        await page.press(page.button("Cancel", confirm(page)));
        nothingSpent(`${at} button ${i}, cancelled`);
      }
      await page.press(page.button(CHECK));
      assert.equal(page.name(yes(page)), "Run · $0.0144");
      await page.press(yes(page));
      const paid = calls.filter(spends);
      assert.equal(paid.length, 1, "one press, one run");
      assert.equal(paid[0].path, `${API}/track/runs`);
      assert.equal(paid[0].body.approvedTotal, TOTAL(3), "the price on the card, which the server checks");
      assert.deepEqual(paid[0].body.selection, { mode: "top", top: 50 });
      assert.deepEqual(paid[0].body.platforms, ["ai_mode", "ai_overview", "chatgpt", "gemini"], "Claude and Perplexity are never on by themselves");
      assert.equal(paid[0].body.recheck, false);
      assert.equal(address().pathname, BASE, "then the Overview follows it");
    }
  });

  it("checks one keyword on one platform when that's all that's chosen", async () => {
    const page = await open("/keywords");
    for (const name of [/^Google AI Mode/, /^Google AI Overviews/, /^Gemini/]) await page.press(page.button(name, page.all().find((f) => f.props["aria-label"] === "Platforms")!));
    await page.press(page.button(/^ChatGPT/, page.all().find((f) => f.props["aria-label"] === "Platforms")!));
    await page.type(page.all().find((f) => f.props["aria-label"] === "How many top keywords")!, "0");
    onlyRead("choosing");
    const last = calls.filter((c) => c.path === `${API}/track/estimate`).at(-1)!;
    assert.deepEqual([last.body.platforms, last.body.selection], [["chatgpt"], { mode: "top", top: 1 }], "never no platform, and never less than one keyword");
  });

  it("starts nothing again by itself when the price changed", async () => {
    const page = await open("/keywords", { refuses: true });
    await page.press(page.button(CHECK));
    await page.press(yes(page));
    assert.equal(calls.filter(spends).length, 1);
    assert.ok(page.text(confirm(page)).includes("The price changed. Nothing was spent."), "the card says why, and stays open");
    await page.settle();
    assert.equal(calls.filter(spends).length, 1, "and it isn't sent again");
  });

  it("can't be started while a price is being worked out, or without one", async () => {
    const page = await open("/keywords");
    const pressing = page.press(page.button("100"));
    // The new price hasn't come back yet.
    await Promise.resolve();
    await Promise.resolve();
    assert.ok(page.all().filter((f) => f.type === "button" && page.name(f) === "Check keywords").every((b) => b.props.disabled), "the Check buttons wait for the new price");
    assert.equal(page.buttons().filter((b) => CHECK.test(page.name(b))).length, 0);
    await pressing;
    assert.equal(page.buttons().filter((b) => CHECK.test(page.name(b))).length, 2);
  });

  it("asks before it stops, and before it sends what's left, at the price of what's left", async () => {
    for (const at of ["", "/results", "/keywords", "/competitors", "/pages"]) {
      let page = await open(at, { run: "running" });
      await page.press(page.button("Stop"));
      onlyRead(`${at}: Stop`);
      await page.press(yes(page));
      assert.deepEqual(calls.filter((c) => !onlyReads(c)).map((c) => [c.path, c.body]), [[`${API}/track/runs/run-2`, { action: "stop" }]], at);
      nothingSpent(`${at}: stopping`);

      page = await open(at, { run: "paused" });
      // One of the 15 was sent and may have been charged, so they aren't all "not sent yet", and Continue has to say so.
      assert.ok(page.text().includes("Paused — 15 checks left to send"), at);
      await page.press(page.button("Continue"));
      onlyRead(`${at}: Continue`);
      assert.match(page.text(confirm(page)), /1 of them may already have been charged and may still be running.*are sent again, which may charge for them twice/, at);
      assert.doesNotMatch(page.text(confirm(page)), /not charged/, at);
      assert.equal(page.name(yes(page)), "Send them · $0.018");
      await page.press(yes(page));
      assert.deepEqual(calls.filter(spends).map((c) => [c.path, c.body]), [[`${API}/track/runs/run-2`, { action: "continue", approvedRemaining: 0.018 }]], at);
    }
  });

  it("re-checks from the Overview only open Keywords", async () => {
    const page = await open("");
    const links = page.all().filter((f) => f.type === "a" && /^Re-check/.test(page.name(f)));
    assert.deepEqual(links.map((l) => l.props.href), [`${BASE}/keywords?kind=all&recheck=1`, `${BASE}/keywords?kind=changed`]);
    for (const link of links) {
      await open(String(link.props.href).replace(BASE, ""));
      onlyRead(String(link.props.href));
      const last = calls.filter((c) => c.path === `${API}/track/estimate`).at(-1)!;
      assert.ok(last.body.recheck === true || last.body.kind === "changed", "it's ready to be priced");
    }
  });
});

describe("counting a competitor's keywords", () => {
  it("asks first, and sends the price it showed", async () => {
    const page = await open("/keywords?target=rival.example", { counted: false });
    const count = page.button(/^Count its keywords · \$0\.0121$/);
    await page.press(count);
    nothingSpent("Count");
    await page.press(yes(page));
    const paid = calls.filter(spends);
    assert.equal(paid.length, 1);
    assert.deepEqual([paid[0].body.action, paid[0].body.target, paid[0].body.approvedCost], ["labs_count", "rival.example", 0.01212]);
  });
});

describe("Mentions", () => {
  it("runs a report only after its question: from Analyze, Enter, Re-run and the sample report's button", async () => {
    const brand = (page: Page) => page.all().find((f) => f.type === "input" && f.props.placeholder === "example brand")!;
    const starts: [string, boolean, (page: Page) => Promise<void>][] = [
      ["Analyze", true, (page) => page.press(page.button("Analyze"))],
      ["Enter", true, (page) => page.key(brand(page), "Enter")],
      ["Re-run", true, (page) => page.press(page.button("Re-run"))],
      ["Run a live analysis", false, (page) => page.press(page.button("Run a live analysis"))],
    ];
    for (const [name, report, start] of starts) {
      const page = await open("/mentions", { report });
      // Its own brand: a report the app already has opens for free instead.
      await page.type(brand(page), `brand for ${name}`);
      await start(page);
      onlyRead(name);
      assert.match(page.text(confirm(page)), /about \$1\.63–\$2\.03/, name);
      await page.press(page.button("Cancel", confirm(page)));
      onlyRead(`${name}, cancelled`);
      await start(page);
      await page.press(yes(page));
      assert.deepEqual(calls.filter(spends).map((c) => [c.path, c.body.domain, c.body.brand]), [[API, "example.com", `brand for ${name}`]], `${name}: once`);
    }
  });

  it("opens a report it already has for free, even after its question is accepted", async () => {
    for (const times of [1, 0]) {
      const page = await open("/mentions");
      await page.type(page.all().find((f) => f.props.placeholder === "example brand")!, "asked twice");
      await page.press(page.button("Analyze"));
      await page.press(yes(page));
      assert.equal(calls.filter(spends).length, times);
    }
  });

  it("never pays when it can't tell whether the report is saved, and asks again before another try", async () => {
    try {
      for (const exact of ["lost", "error", "error in a 200", "unavailable", "not JSON", "empty", "found, with no report"] as const) {
        const page = await open("/mentions", { exact }); // open() puts everything else back
        await page.type(page.all().find((f) => f.props.placeholder === "example brand")!, `not sure: ${exact}`);
        await page.press(page.button("Analyze"));
        await page.press(yes(page));
        assert.equal(calls.filter(spends).length, 0, `${exact}: paid requests`);
        assert.match(page.text(), /couldn't check whether you already have this report.*Nothing was charged/, exact);
        world.exact = "none";
        await page.press(page.button("Try again"));
        assert.equal(calls.filter(spends).length, 0, `${exact}: Try again asks first`);
        assert.match(page.text(confirm(page)), /about \$1\.63–\$2\.03/);
        await page.press(yes(page));
        assert.equal(calls.filter(spends).length, 1, `${exact}: then it's paid for once`);
      }
    } finally {
      world.exact = "none";
    }
  });

  it("sends the property shown when it was approved, even when another is picked before it's sent", async () => {
    try {
      const page = await open("/mentions");
      await page.type(page.all().find((f) => f.props.placeholder === "example brand")!, "picked another");
      world.onExact = () => pickProperty("sc-domain:other.example");
      await page.press(page.button("Analyze"));
      await page.press(yes(page));
      assert.ok(calls.some((c) => c.params.exact && c.params.property === "sc-domain:example.com"), "the saved report is looked for under it");
      assert.deepEqual(calls.filter(spends).map((c) => [c.path, c.body.property]), [[API, "sc-domain:example.com"]]);
    } finally {
      world.onExact = null;
      pickProperty("sc-domain:example.com");
    }
    const page = await open("/mentions?tab=compare");
    const field = page.all().find((f) => f.props["aria-label"] === "Competitor")!;
    await page.type(field, "shown-property.example");
    await page.key(page.all().find((f) => f.props["aria-label"] === "Competitor")!, "Enter");
    await page.press(page.button("Compare", page.all().find((f) => f.props["aria-label"] === "Compare AI visibility vs competitors")!));
    await page.press(yes(page));
    assert.deepEqual(calls.filter(spends).map((c) => [c.path, c.body.property]), [[`${API}/compare`, "sc-domain:example.com"]]);
  });

  it("opens other saved reports without running one", async () => {
    const page = await open("/mentions");
    const picker = page.all().find((f) => f.type === "select" && page.text(f).includes("mentions"))!;
    await page.type(picker, "report-1");
    onlyRead("another report");
    assert.ok(calls.some((c) => c.params.id === "report-1"));
  });

  it("gets every mention only after its question, at the price on the card", async () => {
    const page = await open("/mentions");
    await page.type(page.all().find((f) => f.type === "input" && f.props.type === "checkbox")!, "on");
    await page.press(page.button("500"));
    onlyRead("choosing");
    await page.press(page.button("Get every mention"));
    onlyRead("Get every mention");
    const plan = planMentions({ domain: "example.com", brand: "example", rows: 500, platforms: ["google", "chat_gpt"], locationName: "United States", languageCode: "en", brands: true, history: false });
    await page.press(yes(page));
    const paid = calls.filter(spends);
    assert.equal(paid.length, 1);
    assert.equal(paid[0].path, `${API}/mentions`);
    assert.deepEqual([paid[0].body.rows, paid[0].body.brands, paid[0].body.history, paid[0].body.approved], [500, true, false, plan.total]);
  });

  it("compares only after its question, and adding a competitor doesn't", async () => {
    const page = await open("/mentions?tab=compare");
    const field = () => page.all().find((f) => f.props["aria-label"] === "Competitor")!;
    await page.type(field(), "rival.example");
    await page.key(field(), "Enter");
    await page.type(field(), "other.example");
    await page.press(page.button("Add competitor"));
    await page.press(page.button("Remove other.example"));
    onlyRead("adding and removing");
    await page.press(page.button("Compare", page.all().find((f) => f.props["aria-label"] === "Compare AI visibility vs competitors")!));
    onlyRead("Compare");
    await page.press(yes(page));
    assert.deepEqual(calls.filter(spends).map((c) => [c.path, c.body.competitors]), [[`${API}/compare`, ["rival.example"]]]);
  });

  it("searches, changes the platform and opens a mention for free", async () => {
    const page = await open("/mentions?tab=prompts");
    await page.type(page.all().find((f) => f.props.id === "mentions-search")!, "tents");
    assert.ok(calls.some((c) => c.path === `${API}/track/mentions` && c.params.q === "tents"));
    assert.ok(page.text().includes("3 found for “tents” in what is saved on this computer. Nothing was spent."));
    await page.press(page.button("ChatGPT", page.all().find((f) => f.props["aria-label"] === "Source")!));
    await page.press(page.button(/^Is named-in-text/));
    assert.ok(page.all().some((f) => f.props["aria-label"] === "Mention details"));
    assert.ok(page.text().includes("Cites you at #1."));
    await page.press(page.button("Close"));
    assert.ok(!page.all().some((f) => f.props["aria-label"] === "Mention details"));
    onlyRead("all of it");
  });
});

describe("removing", () => {
  it("keywords asks first, from the table and the details panel", async () => {
    const page = await open("/keywords");
    await page.type(page.all().find((f) => f.props["aria-label"] === "Select Keyword 1")!, "on");
    await page.press(page.button("Remove 1"));
    onlyRead("Remove");
    await page.press(yes(page));
    assert.deepEqual(calls.filter((c) => !onlyReads(c)).map((c) => [c.body.action, c.body.keys]), [["remove", ["keyword 1"]]]);

    await open("/keywords").then(async (again) => {
      await again.press(again.button("Keyword 2"));
      onlyRead("picking one");
      await again.press(again.button("Remove from the set"));
      onlyRead("Remove from the set");
      await again.press(yes(again));
      assert.deepEqual(calls.filter((c) => !onlyReads(c)).map((c) => [c.body.action, c.body.keys]), [["remove", ["keyword 2"]]]);
    });
  });

  it("a competitor asks first, then shows your own site without asking to remove that too", async () => {
    const page = await open("/keywords?target=rival.example");
    await page.press(page.button(/^Remove rival\.example$/));
    onlyRead("Remove");
    assert.match(page.text(confirm(page)), /can't be undone/);
    await page.press(yes(page));
    assert.deepEqual(calls.filter((c) => !onlyReads(c)).map((c) => [c.body.action, c.body.target]), [["delete_set", "rival.example"]]);
    assert.equal(address().search, "");
    assert.ok(page.text().includes("Keywords for example.com"));
    assert.equal(question(page), null);
    assert.equal(page.all().filter((f) => f.type === "button" && /^Remove /.test(page.name(f))).length, 0, "your own site can't be removed");
  });

  it("opening a competitor, and adding one, only reads", async () => {
    const page = await open("");
    await page.press(page.button("Competitor"));
    const field = () => page.all().find((f) => f.props.id === "aivis-competitor")!;
    await page.type(field(), "not a site");
    await page.press(page.button("Open"));
    assert.equal(address().search, "", "it waits for a whole address");
    await page.type(field(), "https://www.new-rival.example/shop");
    await page.press(page.button("Open"));
    assert.equal(address().search, "?target=new-rival.example");
    await page.press(page.button("Your site, example.com"));
    assert.equal(address().search, "");
    onlyRead("competitors");
    assert.equal(world.run, "done");
  });
});
