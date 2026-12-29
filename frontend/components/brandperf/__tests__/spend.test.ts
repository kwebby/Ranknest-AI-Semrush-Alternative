// A Brand Performance report may only start from Analyze (or Enter in Domain or Brand), "run a live
// analysis" and Re-run, and never while one is running. All but Re-run open a saved report of the same
// thing for free. These tests open the real pages and watch every request: opening them, their views
// and saved reports, and pressing everything else, never start one. The checks that these tests fail
// without each protection are in components/airesponses/__tests__/mutants.mjs.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { address, type Fiber, type Page } from "@/components/aivis/__tests__/pageRunner";
import { calls, gate, spends } from "@/components/airesponses/__tests__/server";
import { dialogOf, nothingDeleted, nothingSpent, onlyRead, open, placeholder, pressEverything, yes } from "@/components/airesponses/__tests__/pages";
import { pageQuestion, pickView, readPageTools, runExport } from "@/components/v2/shell/pageTools";
import { readTabs, visit } from "@/components/v2/shell/tabStore";

const BASE = "/geo/brand-performance";
const JOB = "/api/geo/brand-performance/job";
const ADDRESSES = ["", "?view=position", "?view=saved", "?saved=brand-1", "?domain=rival.example&brand=Rival&run=1"];
const REPORT = `${BASE}/brand-2`;

const domain = (page: Page) => placeholder(page, "example.com");
const brand = (page: Page) => placeholder(page, "example brand");
const rival = (page: Page) => placeholder(page, "add competitor brand");
const paid = () => calls.filter(spends);
const lookups = () => calls.filter((c) => c.method === "GET" && c.path === JOB);

/** The controls that start a report with no question, as they always have. */
const starts = (f: Fiber): boolean => {
  if (["example.com", "example brand"].includes(String(f.props.placeholder ?? ""))) return true;
  return f.type === "button" && f.children.some((c) => /^\s*(Analyze|Analyzing…|Re-run|run a live analysis)$/.test(c.text ?? ""));
};

describe("opening Brand Performance", () => {
  it("only reads the saved reports and what's running, at every address", async () => {
    for (const at of ADDRESSES)
      for (const narrow of [false, true]) {
        const page = await open(BASE + at, { narrow, found: true });
        onlyRead(at);
        assert.deepEqual(calls.map((c) => [c.path, c.params]).sort(), [["/api/geo/brand-performance/running", { property: "sc-domain:example.com" }], ["/api/history", { tool: "brandperf" }]], "it doesn't even look for a report");
        assert.ok(domain(page));
      }
  });

  it("only reads when a saved report opens by itself, and its views make no request at all", async () => {
    for (const at of ["", "?view=position", "?view=priorities"])
      for (const narrow of [false, true]) {
        const page = await open(REPORT + at, { narrow });
        for (const view of readPageTools().views.map((v) => v.value)) {
          pickView(view);
          await page.settle();
        }
        runExport();
        assert.ok(pageQuestion()?.includes("Example Outdoors"));
        assert.deepEqual(calls, []);
      }
    const gone = await open(`${BASE}/gone`);
    assert.ok(gone.text().includes("This report doesn’t exist or was cleared."));
    assert.deepEqual(calls, []);
  });

  it("names a saved report's tab", async () => {
    visit(REPORT, "");
    await open(REPORT);
    assert.equal(readTabs().tabs.find((t) => t.href === REPORT)?.title, "Example Outdoors, Nov 28");
    visit(`${BASE}/gone`, "");
    await open(`${BASE}/gone`);
    assert.equal(readTabs().tabs.find((t) => t.href === `${BASE}/gone`)?.title, "Report not found");
  });
});

describe("starting a report", () => {
  it("looks for a saved one first, then sends one request, with what's in the form", async () => {
    const page = await open(BASE);
    await page.type(domain(page), "https://www.Shop.example/tents");
    await page.type(brand(page), "  Shop ");
    for (const name of ["Rival", "rival", " Other "]) {
      await page.type(rival(page), name);
      await page.key(rival(page), "Enter");
    }
    await page.type(rival(page), "Third");
    await page.key(rival(page), ",");
    onlyRead("filling the form in");
    await page.press(page.button("Analyze"));
    assert.deepEqual(lookups().map((c) => c.params), [{ domain: "shop.example", brand: "Shop", location: "United States", language: "en", property: "sc-domain:example.com" }]);
    assert.deepEqual(paid().map((c) => [c.path, c.body]), [[JOB, { domain: "shop.example", brand: "Shop", competitors: ["Rival", "Other", "Third"], locationName: "United States", languageCode: "en", property: "sc-domain:example.com", unlessSaved: true }]]);
    assert.ok(page.text().includes("Fresh analysis"));
    assert.ok(page.all().some((f) => f.type === "a" && f.props.href === REPORT && page.name(f).includes("Permalink")));
  });

  it("opens a saved report free, from everywhere but Re-run", async () => {
    const ways: [string, (page: Page) => Promise<void>][] = [
      ["Analyze", (page) => page.press(page.button("Analyze"))],
      ["run a live analysis", (page) => page.press(page.button("run a live analysis"))],
      ["Enter in Domain", (page) => page.key(domain(page), "Enter")],
      ["Enter in Brand", (page) => page.key(brand(page), "Enter")],
    ];
    for (const [name, start] of ways) {
      const page = await open(BASE, { found: true });
      await start(page);
      onlyRead(name);
      assert.equal(lookups().length, 1, name);
      assert.ok(page.text().includes("Saved ·"), name);
    }
  });

  it("always starts a new one from Re-run, once, without looking", async () => {
    const page = await open(BASE, { found: true });
    await page.press(page.button("Re-run"));
    assert.deepEqual([lookups().length, paid().length], [0, 1]);
    assert.equal(paid()[0].body.unlessSaved, false, "the server mustn't open the saved one either");
  });

  it("can't be pressed twice, and Enter does nothing while one is running", async () => {
    const page = await open(BASE);
    let finish = () => {};
    gate.wait = new Promise((done) => (finish = done));
    await page.press(page.button("Analyze"));
    assert.throws(() => page.button(/^Analy/));
    assert.throws(() => page.button("Re-run"));
    assert.throws(() => page.button("run a live analysis"));
    await page.key(domain(page), "Enter");
    await page.key(brand(page), "Enter");
    assert.equal(paid().length, 1);
    finish();
    gate.wait = null;
    await page.settle();
    assert.equal(paid().length, 1);
  });

  it("needs a domain", async () => {
    const page = await open(BASE);
    await page.type(domain(page), "  ");
    assert.throws(() => page.button("Analyze"));
    await page.key(domain(page), "Enter");
    await page.key(brand(page), "Enter");
    onlyRead("no domain");
  });

  it("never starts another when it fails, or when it's still running after the last check", async () => {
    let page = await open(BASE, { job: "error" });
    await page.press(page.button("Analyze"));
    assert.ok(page.text().includes("Analysis failed: brandperf_failed. Try again or adjust the brand/competitors."));
    assert.equal(paid().length, 1);

    page = await open(BASE, { job: "running" });
    await page.press(page.button("Analyze"));
    assert.equal(calls.filter((c) => c.path === "/api/geo/brand-performance/status").length, 120, "about 3 minutes, as before");
    assert.equal(paid().length, 1);
    assert.ok(page.text().includes("It’s still running"), "so it isn't run and paid for again");
    assert.ok(page.button("Analyze"));
  });

  it("takes as many competitors as the analysis uses, and no more", async () => {
    const page = await open(BASE);
    for (let i = 0; i < 4; i += 1) {
      await page.type(rival(page), `Rival ${i}`);
      await page.press(page.button("Add this competitor"));
    }
    assert.throws(() => rival(page));
    await page.press(page.button("Remove Rival 2"));
    assert.ok(rival(page));
    onlyRead("competitors");
  });
});

describe("looking at reports", () => {
  it("has the report first, and switching views, exporting and asking only read", async () => {
    for (const narrow of [false, true]) {
      const page = await open(BASE, { narrow });
      assert.deepEqual(readPageTools().views.map((v) => v.value), ["report", "position", "saved"]);
      assert.equal(readPageTools().view, "report");
      for (const view of ["position", "saved", "report"]) {
        pickView(view);
        await page.settle();
        assert.ok(page.all().some((f) => f.type === "table"), `${view} has its table`);
        onlyRead(view);
        assert.equal(readPageTools().canExport, view !== "saved");
        if (view !== "saved") runExport();
        assert.ok(pageQuestion());
      }
      onlyRead("the exports and the questions");
      await open(BASE + address().search, { narrow });
      onlyRead("its tab opened again");
    }
  });

  for (const at of [BASE, `${BASE}?view=position`, `${BASE}?view=saved`, REPORT, `${REPORT}?view=position`, `${REPORT}?view=priorities`])
    it(`pressing everything else never spends or deletes (${at})`, async () => {
      for (const narrow of [false, true]) {
        const found = await pressEverything(await open(at, { narrow, found: true }), `${at} ${narrow}`, starts);
        assert.ok(found.pressed > 12, `${found.pressed} pressed`);
        if (!at.startsWith(REPORT)) assert.ok(found.asked.has("Delete the report on Example Outdoors?"));
      }
    });

  it("opens each saved report on its own page, from a link", async () => {
    const page = await open(BASE);
    await page.press(page.button("History"));
    const links = () => page.all().filter((f) => f.type === "a" && String(f.props.href).startsWith(`${BASE}/brand-`)).map((f) => f.props.href);
    assert.deepEqual([...new Set(links())], [`${BASE}/brand-2`, `${BASE}/brand-1`]);
    pickView("saved");
    await page.settle();
    assert.ok(links().length >= 4);
    onlyRead("the lists");
  });
});

describe("deleting a saved report", () => {
  for (const [where, at] of [["the History menu", ""], ["the saved reports", "?view=saved"]])
    it(`asks first, and deletes only that one (${where})`, async () => {
      const page = await open(BASE + at, { narrow: true });
      const remove = async () => {
        if (!at) await page.press(page.button("History"));
        await page.press(page.buttons().filter((b) => page.name(b).startsWith("Delete the report on Example Outdoors"))[1]);
      };
      await remove();
      nothingDeleted("the question");
      assert.match(page.text(dialogOf(page)), /SoV 29\.4%.*can’t be undone, and running it again costs money/);
      assert.equal(page.name(page.buttons(dialogOf(page))[0]), "Cancel");
      await page.press(page.button("Cancel", dialogOf(page)));
      nothingDeleted("cancelled");
      await remove();
      await page.press(yes(page));
      assert.deepEqual(calls.filter((c) => c.method === "DELETE").map((c) => c.path), ["/api/history/brand-1"]);
      assert.ok(!page.dialog());
      nothingSpent("deleted");
      if (at) assert.equal(page.buttons().filter((b) => page.name(b).startsWith("Delete the report on")).length, 1, "it's gone from the list");
    });

  it("asks again from the details panel, and says when it couldn't", async () => {
    const page = await open(`${BASE}?view=saved`, { deletes: false });
    await page.press(page.button("Delete"));
    nothingDeleted("the question");
    await page.press(yes(page));
    assert.ok(page.text(dialogOf(page)).includes("It couldn’t be deleted. Please try again."));
    await page.press(page.button("Cancel", dialogOf(page)));
    assert.ok(page.text().includes("1.2k"), "it's still listed");
  });
});
