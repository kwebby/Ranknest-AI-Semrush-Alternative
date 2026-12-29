// Only the selected property's reports ever open, and nothing is paid for when it can't be told what
// there already is. These tests use the real page, routes and job code (./live), and count the paid
// starts. The checks that they fail without each protection are in
// components/airesponses/__tests__/mutants.mjs. The real database reads are in lib/geo/__tests__/kept.test.ts.
import assert from "node:assert/strict";
import { createElement } from "react";
import { describe, it } from "node:test";
import { Page, setWide } from "@/components/aivis/__tests__/pageRunner";
import { pickProperty } from "@/components/airesponses/__tests__/stubs/property";
import { pickView } from "@/components/v2/shell/pageTools";
import { comparable, opensHere, readSaved } from "../model";
import { SavedReportView } from "../SavedReportView";
import { addRivals, analyze, ask, asked, fieldOf, history, isRunning, later, live, openPage, paidStarts, posts, restartApp, sites, slow, soon, tick } from "./live";

const API = "/api/geo/brand-performance";
const HERE = "sc-domain:example.com";
const THERE = "sc-domain:other.example";
const BASE = { property: HERE, domain: "example.com", brand: "Example Outdoors", competitors: ["Peak Gear"], locationName: "United States", languageCode: "en" };
/** A start request. It says yes to the price unless `approved: false` is given. */
const start = async (over: Record<string, unknown> = {}) => ask("POST", `${API}/job`, { ...BASE, approved: true, ...over });
const lookup = (property: unknown) => ask("GET", `${API}/job`, { property, domain: BASE.domain, brand: BASE.brand });
const fromNow = () => void (asked.length = 0);

/** A report saved for a property ("" for none), as a run would save it. */
async function saved(property: string, insight: string, over: Record<string, unknown> = {}) {
  await start({ property, ...over });
  paidStarts[paidStarts.length - 1].finish({ insight });
  await soon();
  paidStarts.length = 0;
  restartApp();
  return history.rows[0];
}
const UNCHECKED = /RanknestAI couldn’t check the reports you already have, so nothing was started or charged\. Please try again\./;

live("Brand Performance, one property at a time", () => {
  describe("when it can't tell what there already is", () => {
    for (const [what, fails] of [
      ["the look for a saved report fails", (look: string) => look === "reports"],
      ["the look for another property's fails", (look: string) => look === "elsewhere"],
    ] as const)
      it(`starts nothing, and can be tried again (${what})`, async () => {
        await saved(THERE, "Theirs");
        history.unreadable = fails;
        for (let i = 0; i < 3; i += 1) {
          const { code, json } = await start({ unlessSaved: true, approved: false });
          assert.deepEqual([code, json.error, json.jobId, json.ask], [503, "saved_unavailable", undefined, undefined]);
          assert.match(json.message, UNCHECKED);
        }
        assert.equal(paidStarts.length, 0);
        history.unreadable = null;
        assert.equal((await start({ unlessSaved: true, approved: true })).json.joined, false);
        assert.equal(paidStarts.length, 1);
      });

    it("starts nothing when a later look fails, after another run finished during the first", async () => {
      const look = later();
      history.looking = look.wait;
      const analyze = start({ unlessSaved: true, approved: false });
      await soon();
      await start();
      history.looking = null;
      paidStarts[0].finish();
      await soon();
      // Only this look fails. If the one for another property's did too, it would hide this.
      history.unreadable = (what) => what === "reports";
      look.go();
      assert.equal((await analyze).code, 503);
      assert.equal(paidStarts.length, 1, "only the run that was already going");
    });

    it("says so when it's only asked to look, instead of saying there's none", async () => {
      await saved(HERE, "Ours");
      history.unreadable = () => true;
      const { code, json } = await lookup(HERE);
      assert.deepEqual([code, json.found, json.error], [503, undefined, "saved_unavailable"]);
      history.unreadable = null;
      assert.equal((await lookup(HERE)).json.found, true);
    });

    it("still joins a run for free, and Re-run, which never looks, still starts one", async () => {
      const first = (await start()).json;
      history.unreadable = () => true;
      assert.deepEqual([(await start({ unlessSaved: true })).json.jobId, paidStarts.length], [first.jobId, 1]);
      paidStarts[0].finish();
      await soon();
      assert.equal((await start()).json.joined, false);
      assert.equal(paidStarts.length, 2);
    });

    it("starts and reads nothing for a site the account doesn't have, or when its sites can't be checked", async () => {
      await saved(HERE, "Ours");
      const refused = async (property: unknown, down: boolean) => {
        sites.down = down;
        const answers = [await start({ property }), await start({ property, unlessSaved: true, approved: true }), await ask("POST", `${API}/save`, { id: "x", property })];
        if (typeof property === "string") answers.push(await lookup(property), await ask("GET", `${API}/running`, { property }));
        return [...new Set(answers.map((a) => `${a.code} ${a.json.error}`))];
      };
      assert.deepEqual(await refused("sc-domain:not-mine.example", false), ["404 unknown_property"]);
      assert.deepEqual(await refused(["sc-domain:example.com"], false), ["404 unknown_property"]);
      assert.deepEqual(await refused(HERE, true), ["503 sites_unavailable"]);
      assert.equal(paidStarts.length, 0);
    });

    it("says so on the page, puts back what was there, and asks for nothing else", async () => {
      const page = await openPage();
      const type = () => page.type(fieldOf(page, "example brand"), "Example Outdoors");
      const failures: [string, () => void][] = [
        ["the page's own look", () => (history.unreadable = () => true)],
        ["the sites can't be checked", () => (sites.down = true)],
      ];
      for (const [what, fail] of failures) {
        await type();
        fail();
        fromNow();
        await analyze(page);
        assert.match(page.text(), what.startsWith("the sites") ? /Not started.*couldn't check which sites your Google account has/ : UNCHECKED, what);
        assert.ok(page.text().includes("Sample report.") && !isRunning(page), what);
        assert.deepEqual(posts(), [], what);
        history.unreadable = null;
        sites.down = false;
      }

      // Its look works, but the server's doesn't.
      const real = globalThis.fetch;
      globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
        if (args[1]?.method === "POST") history.unreadable = () => true;
        return real(...args);
      }) as typeof fetch;
      await analyze(page);
      assert.match(page.text(), UNCHECKED);
      assert.ok(page.text().includes("Sample report."));
      // It can't reach the server at all.
      globalThis.fetch = (async () => {
        throw new Error("the app is busy");
      }) as typeof fetch;
      fromNow();
      await analyze(page);
      globalThis.fetch = real;
      assert.match(page.text(), UNCHECKED);
      assert.deepEqual([posts(), paidStarts.length], [[], 0]);

      // And the same button works once it can be checked.
      history.unreadable = null;
      await analyze(page);
      assert.ok(!UNCHECKED.test(page.text()));
      assert.deepEqual([isRunning(page), paidStarts.length], [true, 1]);
    });

    it("doesn't say a run is gone when it can't tell, and forgets nothing", async () => {
      const first = await openPage();
      await first.type(fieldOf(first, "example brand"), "Example Outdoors");
      await analyze(first);
      first.close();
      paidStarts[0].finish({ insight: "It was saved" });
      await soon();
      restartApp();
      history.unreadable = () => true;
      const page = await openPage();
      await tick([page], 120);
      assert.ok(!page.text().includes("isn’t running any more"));
      assert.match(page.text(), /Couldn’t check.*It may still be running, or already be saved, so check your saved reports before you run it again\./);
      page.close();
      history.unreadable = null;
      assert.ok((await openPage()).text().includes("It was saved"));
      assert.equal(paidStarts.length, 1);
    });

    it("doesn't say one is still running when only an earlier answer said so", async () => {
      const page = await openPage();
      await page.type(fieldOf(page, "example brand"), "Example Outdoors");
      await analyze(page);
      await tick([page], 3);
      assert.ok(isRunning(page));
      // It ends, and nothing can be read from then on.
      paidStarts[0].finish({ insight: "It was saved" });
      await soon();
      restartApp();
      history.unreadable = () => true;
      await tick([page], 120);
      assert.match(page.text(), /Couldn’t check.*It may still be running, or already be saved, so check your saved reports before you run it again\./);
      assert.ok(!page.text().includes("It’s still running"));
      assert.deepEqual([paidStarts.length, history.rows.length], [1, 1]);
    });
  });

  describe("another property's report of the same brand", () => {
    for (const [whose, property] of [["another property's", THERE], ["one that isn't filed under any property", ""], ["a folder's own property's", "https://example.com/shop/"]])
      it(`is never opened, and a new one is only paid for after a yes (${whose})`, async () => {
        const theirs = await saved(property, "Theirs");
        assert.deepEqual((await lookup(HERE)).json, { found: false });
        for (let i = 0; i < 2; i += 1) assert.deepEqual((await start({ unlessSaved: true, approved: false })).json, { ask: "other_property" });
        assert.equal(paidStarts.length, 0);

        const { json } = await start({ unlessSaved: true, approved: true });
        assert.deepEqual([json.joined, paidStarts.length], [false, 1]);
        // The yes was for that one run.
        assert.deepEqual((await start({ unlessSaved: true, brand: "Example Outdoors", locationName: "Canada" })).json.ask, undefined);
        paidStarts[0].finish({ insight: "Ours" });
        await soon();
        assert.deepEqual([(await lookup(HERE)).json.report.insight, (await lookup(property)).json.report.insight], ["Ours", "Theirs"]);
        assert.ok(history.rows.some((row) => row.id === theirs.id), "theirs is still there");
      });

    it("doesn't ask when this property has its own; when nobody has one, it only asks the price", async () => {
      await saved(THERE, "Theirs");
      await saved(HERE, "Ours");
      assert.equal((await start({ unlessSaved: true, approved: false })).json.report.insight, "Ours");
      assert.equal((await start({ unlessSaved: true, approved: false, brand: "Nobody's" })).json.ask, "price");
      assert.equal(paidStarts.length, 0);
      assert.equal((await start({ unlessSaved: true, brand: "Nobody's" })).json.joined, false);
      assert.equal(paidStarts.length, 1);
    });

    it("opens or joins for free if this property's appeared while the question was open", async () => {
      await saved(THERE, "Theirs");
      assert.equal((await start({ unlessSaved: true, approved: false })).json.ask, "other_property");
      const other = (await start()).json;
      assert.deepEqual([(await start({ unlessSaved: true, approved: true })).json.jobId, paidStarts.length], [other.jobId, 1]);
      paidStarts[0].finish({ insight: "Ours" });
      await soon();
      const answer = (await start({ unlessSaved: true, approved: true })).json;
      assert.deepEqual([answer.found, answer.report.insight, paidStarts.length], [true, "Ours", 1]);
    });

    it("asks on the page, with the price and the property, and only a yes starts one", async () => {
      await saved(THERE, "Theirs");
      const page = await openPage();
      await page.type(fieldOf(page, "example brand"), "Example Outdoors");
      await addRivals(page, ["Peak Gear", "example outdoors"]);
      fromNow();
      await analyze(page);
      const words = () => page.text(page.dialog()!);
      assert.match(words(), /Run a new analysis\?Example Outdoors \(example\.com\), United States, against Peak Gear\. There’s no saved report of this for the selected property\. A new one uses 14–15 DataForSEO calls, and 3 calls to your AI model if one is set up, and is saved for example\.com\./);
      assert.doesNotMatch(words(), /other\.example|Theirs/, "it doesn't say whose the other one is");
      assert.ok(page.text().includes("Sample report."), "what was on screen is still there");
      assert.equal(page.name(page.buttons(page.dialog()!)[0]), "Cancel");
      await page.press(page.button("Cancel", page.dialog()!));
      assert.deepEqual([!!page.dialog(), paidStarts.length], [false, 0]);

      await analyze(page);
      fromNow();
      const yes = page.button("Run it", page.dialog()!);
      await Promise.all([page.press(yes), page.press(yes).catch(() => undefined)]);
      assert.ok(isRunning(page));
      assert.equal(paidStarts.length, 1);
      assert.deepEqual(posts().map((p) => [p.body?.approved, p.body?.unlessSaved, p.body?.property]).at(0), [true, true, HERE]);
      paidStarts[0].finish({ insight: "Ours" });
      await soon();
      await tick([page]);
      assert.ok(page.text().includes("Ours") && !page.text().includes("Theirs"));
      assert.equal(history.rows[0].scope, "example.com");
    });

    it("never uses a yes for another property than the one it was asked for", async () => {
      await saved(THERE, "Theirs");
      fromNow();
      const page = await openPage();
      await page.type(fieldOf(page, "example brand"), "Example Outdoors");
      await analyze(page);
      const old = page.button("Run it", page.dialog()!).props.onClick as () => void;
      pickProperty("third.example");
      await page.settle();
      // The question is gone. Even its old button can't use the yes for this property.
      assert.ok(!page.dialog());
      old();
      await page.settle();
      assert.deepEqual([isRunning(page), paidStarts.length, posts().filter((p) => p.body?.approved)], [false, 0, []]);

      // The same for the question about other competitors.
      const ours = await saved(HERE, "Ours");
      pickProperty("example.com");
      await page.settle();
      await addRivals(page, ["Camp Notes"]);
      await analyze(page);
      assert.ok(page.text().includes("Ours"), ours.id);
      await page.press(page.button("Run with these competitors"));
      assert.ok(page.dialog());
      pickProperty("third.example");
      await page.settle();
      assert.deepEqual([!!page.dialog(), paidStarts.length], [false, 0]);
    });
  });

  describe("what's on the page", () => {
    it("is never another property's report: picking another property takes it off the screen", async () => {
      await saved(HERE, "Ours");
      const page = await openPage();
      await page.type(fieldOf(page, "example brand"), "Example Outdoors");
      await analyze(page);
      assert.ok(page.text().includes("Ours"));
      // The same site, but a folder with a Brain of its own.
      for (const other of ["other.example", "https://example.com/shop/"]) {
        pickProperty(other);
        await page.settle();
        assert.ok(!page.text().includes("Ours") && page.text().includes("Sample report."), other);
        pickProperty("example.com");
        await page.settle();
        await analyze(page);
        assert.ok(page.text().includes("Ours"));
      }
      assert.equal(paidStarts.length, 0);
    });

    it("isn't changed by an answer that comes back after another property was picked", async () => {
      await saved(HERE, "Ours");
      const page = await openPage();
      await page.type(fieldOf(page, "example brand"), "Example Outdoors");
      const answer = later();
      Object.assign(slow, { wait: answer.wait, picks: (a: { path: string }) => a.path === `${API}/job` });
      await analyze(page);
      pickProperty("other.example");
      await page.settle();
      slow.wait = null;
      answer.go();
      await page.settle();
      assert.ok(!page.text().includes("Ours") && page.text().includes("Sample report."));
      assert.equal(paidStarts.length, 0);
    });

    it("lists this property's reports, labels any with no property, and only counts the others", async () => {
      await saved(THERE, "Theirs", { brand: "Their brand" });
      const none = await saved("", "Nobody's", { brand: "No owner" });
      const ours = await saved(HERE, "Ours", { brand: "Our brand" });
      await saved("https://example.com/shop/", "The shop's", { brand: "Shop brand" });
      await saved("", "Nobody's newer", { brand: "Newest of all" });

      const page = await openPage();
      const link = page.all().find((f) => f.type === "a" && page.name(f).includes("Open your newest report"));
      assert.equal(link?.props.href, `/geo/brand-performance/${ours.id}`, "the banner only opens this property's own");
      const check = (text: string, where: string) => {
        assert.match(text, /Our brand/, where);
        assert.match(text, /No owner.*No property|No property.*No owner/, where);
        assert.doesNotMatch(text, /Their brand|Shop brand/, where);
        assert.match(text, /2 more reports are saved for other properties\. Select a property in the sidebar to see its reports\./, where);
      };
      await page.press(page.button("History"));
      check(page.text(page.all().find((f) => f.props.id === "bp-history")), "the History menu");
      await page.press(page.button("History"));
      pickView("saved");
      await page.settle();
      check(page.text(page.all().find((f) => f.props["aria-label"] === "Saved reports" && f.type === "section")), "the saved reports");

      pickProperty("other.example");
      await page.settle();
      assert.match(page.text(), /Their brand/);
      assert.doesNotMatch(page.text(), /Our brand/);
      // With no property selected, there's nobody to mix up, and every report can be reached.
      pickProperty(null);
      await page.settle();
      for (const brand of ["Their brand", "Our brand", "Shop brand", "No owner"]) assert.ok(page.text().includes(brand), brand);
      assert.ok(!page.text().includes("more reports are saved") && !page.text().includes("No property"));
      assert.ok(none.id);
    });

    it("has nothing in its lists until it's known which property is selected, and no link to open", async () => {
      await saved(HERE, "Ours", { brand: "Our brand" });
      const page = await openPage();
      pickProperty("example.com", true);
      await page.settle();
      pickView("saved");
      await page.settle();
      assert.ok(!page.text().includes("Our brand"));
      pickProperty("example.com");
      await page.settle();
      assert.ok(page.text().includes("Our brand"));
    });

    it("never charts two properties' reports together", () => {
      const row = (id: string, scope: string) => readSaved({ id, tool: "brandperf", query: "example.com::x::united states::en", title: "X — Brand Performance", subtitle: "SoV 30% · sentiment 70 · 10 mentions", createdAt: id, scope } as never);
      assert.deepEqual(comparable([row("3", "example.com"), row("2", "other.example"), row("1", "example.com")]).map((r) => r.id), ["1", "3"]);
      assert.deepEqual(comparable([row("2", "example.com"), row("1", "other.example")]), []);
    });
  });

  describe("a saved report's own page", () => {
    const open = async (scope: string, host: string | null, loading = false, sameProperty = false) => {
      pickProperty(host, loading);
      setWide(true);
      await start({ property: "" });
      paidStarts[paidStarts.length - 1].finish({ insight: "The report's insight" });
      await soon();
      const report = (history.rows[0].data as { report: never }).report;
      const page = new Page(createElement(SavedReportView, { scope, sameProperty, report, used: [], saved: "Saved report · Nov 28", tab: "Example" }));
      await page.settle();
      return page;
    };
    const shows = (page: Page) => page.text().includes("The report's insight");

    it("only shows while its own property is selected, and comes back when it is again", async () => {
      const page = await open("example.com", "example.com");
      assert.ok(shows(page));
      pickProperty("other.example");
      await page.settle();
      assert.ok(!shows(page));
      assert.match(page.text(), /This report was saved for example\.com, which isn’t the selected property\. Select it in the sidebar to open this report\./);
      pickProperty("example.com");
      await page.settle();
      assert.ok(shows(page));
      page.close();
    });

    it("always opens when it has no property, or none is selected", async () => {
      for (const [scope, host] of [["", "example.com"], ["example.com", null]] as const) {
        const page = await open(scope, host);
        assert.ok(shows(page), JSON.stringify([scope, host]));
        page.close();
      }
    });

    it("never flashes up for another property before it's known which one is selected", async () => {
      for (const same of [true, false]) {
        const page = await open("example.com", "other.example", true, same);
        assert.equal(shows(page), same);
        if (!same) assert.match(page.text(), /Checking the selected property…/);
        pickProperty("other.example");
        await page.settle();
        assert.ok(!shows(page));
        page.close();
      }
    });

    it("has one rule for what may open", () => {
      assert.deepEqual(
        [opensHere("a", "a"), opensHere("a", "b"), opensHere("", "b"), opensHere("a", ""), opensHere("", ""), opensHere("a/blog", "a")],
        [true, false, true, true, true, false],
      );
    });
  });
});
