// Leaving Brand Performance during a run must never lead to paying for it twice. These tests open the
// real page in front of the real routes and job code (./live), leave it and come back in every way, and
// count the paid starts and the saved reports. Coming back only ever reads. The checks that they fail
// without each protection are in components/airesponses/__tests__/mutants.mjs.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Page } from "@/components/aivis/__tests__/pageRunner";
import { pickProperty } from "@/components/airesponses/__tests__/stubs/property";
import { startBrandPerfJob } from "@/lib/geo/brandperf-jobs";
import { MAX_RIVALS } from "../model";
import { addRivals, analyze, ask, asked, brandOf, cookie, domainOf, fieldOf, forgetRuns, history, isRunning, later, live, openPage, paidStarts, posts, reset, restartApp, rivalsOf, slow, soon, tick } from "./live";

const API = "/api/geo/brand-performance";
const KEY = "rn.brandperf.run:example.com";

/** Fills the form in with choices of its own, and presses Analyze. The analysis is still going. */
async function startOwn(page: Page, rivals = ["Peak Gear", "Trail Review"]): Promise<void> {
  await page.type(fieldOf(page, "example brand"), "Example Outdoors");
  await addRivals(page, rivals);
  await analyze(page);
  assert.ok(isRunning(page));
}
const formOf = (page: Page) => [domainOf(page), brandOf(page), rivalsOf(page)];
const OWN = ["example.com", "Example Outdoors", ["Peak Gear", "Trail Review"]];
/** Forgets the requests so far, so the next check is only about what comes after. */
const fromNow = () => void (asked.length = 0);
const onlyRead = (what: string) => assert.deepEqual(posts(), [], what);
const once = (what: string) => assert.deepEqual([paidStarts.length, history.rows.length], [1, 1], `${what}: one payment and one saved report`);
const finishFirst = async (insight = "The one report") => {
  paidStarts[0].finish({ insight });
  await soon();
};

live("leaving Brand Performance", () => {
  describe("leaving during a run and coming back", () => {
    it("finds the run, its exact choices and how far it is, then shows its report, and only reads", async () => {
      const first = await openPage();
      await startOwn(first);
      first.close();
      paidStarts[0].progress("Analyzing sentiment", 2);
      fromNow();

      const page = await openPage();
      assert.ok(isRunning(page));
      assert.deepEqual(formOf(page), OWN, "its choices are back, so nobody has to type them again");
      assert.match(page.text(), /Analyzing sentiment.*40%/);
      assert.match(page.text(), /Example Outdoors \(example\.com\), United States, against Peak Gear, Trail Review\./);
      assert.throws(() => page.button("Analyze"), "it can't be started from here while it's running");
      paidStarts[0].progress("Synthesizing insights", 3);
      await tick([page]);
      assert.match(page.text(), /Synthesizing insights.*60%/);
      await finishFirst();
      await tick([page]);
      assert.ok(!isRunning(page));
      assert.ok(page.text().includes("The one report"));
      assert.match(page.text(), /Competitors: Peak Gear, Trail Review/);
      onlyRead("coming back");
      once("coming back");

      // Once it's been shown, it isn't followed again.
      page.close();
      assert.ok((await openPage()).text().includes("Sample report."));
      onlyRead("after it's been shown");
    });

    it("shows the report if it finished while the page was closed, with its choices in the form", async () => {
      const first = await openPage();
      await startOwn(first);
      first.close();
      await finishFirst("Finished while away");
      fromNow();
      // The closed page doesn't check any more, so it can't take the report as shown.
      await tick([]);
      assert.deepEqual(asked, []);
      const page = await openPage();
      assert.ok(page.text().includes("Finished while away"));
      assert.deepEqual(formOf(page), OWN);
      onlyRead("coming back");
      once("coming back");
    });

    it("says that it failed while away, and only starts again when asked", async () => {
      const first = await openPage();
      await startOwn(first);
      first.close();
      paidStarts[0].fail("DataForSEO is down");
      await soon();
      fromNow();
      const page = await openPage();
      assert.ok(page.text().includes("Analysis failed: DataForSEO is down."));
      assert.deepEqual(formOf(page), OWN);
      onlyRead("coming back");
      await analyze(page);
      // The price question's request, then the yes: only the yes pays.
      assert.deepEqual([posts().length, posts().filter((p) => p.body?.approved).length, paidStarts.length], [2, 1, 2]);
    });

    it("never pays twice however often someone leaves, comes back and presses Analyze", async () => {
      let page = await openPage();
      await startOwn(page);
      for (let i = 0; i < 3; i += 1) {
        page.close();
        page = await openPage();
        assert.ok(isRunning(page));
      }
      // After 3 minutes the page stops waiting, and Analyze works again.
      await tick([page], 120);
      assert.ok(page.text().includes("It’s still running"));
      fromNow();
      await analyze(page);
      assert.deepEqual([posts().length, paidStarts.length], [1, 1], "it asked the server, which joined the run");
      assert.ok(page.text().includes("This analysis was already running, so a second one wasn’t started."));
      await finishFirst();
      await tick([page]);
      assert.ok(page.text().includes("The one report"));
      once("Analyze again");
    });

    it("works when the page is left before the server has answered", async () => {
      const answer = later();
      Object.assign(slow, { wait: answer.wait, picks: (a: { method: string; body?: { approved?: unknown } }) => a.method === "POST" && a.body?.approved === true });
      const first = await openPage();
      await startOwn(first);
      assert.equal(paidStarts.length, 1);
      first.close();
      forgetRuns();

      // Already back: it's found through the server's list.
      const page = await openPage();
      assert.ok(isRunning(page));
      assert.deepEqual(formOf(page), OWN);
      answer.go();
      await tick([page]);
      await finishFirst();
      await tick([page]);
      assert.ok(page.text().includes("The one report"));
      once("left before the answer");
    });

    it("picks up a run whose start was still being sent when the page opened again", async () => {
      const looked = later();
      // After the yes, the page looks for a saved report once more before it sends the start. That look is slow.
      let looks = 0;
      Object.assign(slow, { wait: looked.wait, picks: (a: { method: string; path: string }) => a.method === "GET" && a.path === `${API}/job` && ++looks === 2 });
      const first = await openPage();
      await first.type(fieldOf(first, "example brand"), "Example Outdoors");
      await analyze(first);
      first.close();
      const page = await openPage();
      assert.equal(paidStarts.length, 0, "not sent yet");
      assert.ok(page.text().includes("Sample report."));
      slow.wait = null;
      looked.go();
      await page.settle();
      await page.settle();
      assert.equal(paidStarts.length, 1, "they did press Analyze");
      assert.ok(isRunning(page));
      assert.equal(brandOf(page), "Example Outdoors");
      await finishFirst();
      await tick([page]);
      once("started while leaving");
    });

    it("goes on checking when a check fails, and never takes that for an answer", async () => {
      const page = await openPage();
      await startOwn(page);
      const real = globalThis.fetch;
      globalThis.fetch = (async () => {
        throw new Error("the app is busy");
      }) as typeof fetch;
      await tick([page], 3);
      globalThis.fetch = real;
      assert.ok(isRunning(page));
      await finishFirst();
      await tick([page]);
      assert.ok(page.text().includes("The one report"));
      once("a failed check");
    });
  });

  describe("more than one tab", () => {
    it("shows the same run and the same report in both, even when the second browser remembers nothing", async () => {
      const one = await openPage();
      await startOwn(one);
      const kept = window.localStorage.getItem(KEY);
      forgetRuns();
      fromNow();
      const two = await openPage();
      assert.ok(isRunning(two));
      assert.deepEqual(formOf(two), OWN);
      onlyRead("the second tab");
      assert.equal(window.localStorage.getItem(KEY), kept, "it remembers the same run");
      paidStarts[0].progress("Building report", 5);
      await tick([one, two]);
      for (const page of [one, two]) assert.match(page.text(), /Building report.*100%/);
      await finishFirst();
      await tick([one, two]);
      for (const page of [one, two]) assert.ok(page.text().includes("The one report"));
      once("two tabs");
    });

    it("pays once when both press Analyze for the same thing at once", async () => {
      const [one, two] = [await openPage(), await openPage()];
      for (const page of [one, two]) await page.type(fieldOf(page, "example brand"), "Example Outdoors");
      await Promise.all([one.press(one.button("Analyze")), two.press(two.button("Analyze"))]);
      // Each is asked the price, and both say yes at the same moment.
      await Promise.all([one, two].map((page) => page.press(page.button("Run it"))));
      assert.equal(posts().filter((p) => p.body?.approved).length, 2);
      for (const page of [one, two]) assert.ok(isRunning(page));
      await finishFirst();
      await tick([one, two]);
      for (const page of [one, two]) assert.ok(page.text().includes("The one report"));
      once("both tabs");
    });

    it("shows a run another window has just started, but never over a report or something typed", async () => {
      const idle = await openPage();
      const typing = await openPage();
      await typing.type(fieldOf(typing, "example brand"), "Something else");
      const { json } = await ask("POST", `${API}/job`, { approved: true, property: "sc-domain:example.com", domain: "example.com", brand: "Example Outdoors", competitors: ["Peak Gear"] });
      const told = () => {
        const newValue = JSON.stringify({ id: json.jobId, choices: json.choices });
        window.localStorage.setItem(KEY, newValue);
        window.dispatchEvent({ type: "storage", key: KEY, newValue } as unknown as Event);
      };
      told();
      await idle.settle();
      await typing.settle();
      assert.ok(isRunning(idle));
      assert.deepEqual(rivalsOf(idle), ["Peak Gear"]);
      assert.ok(!isRunning(typing));
      assert.equal(brandOf(typing), "Something else");
      await finishFirst();
      await tick([idle, typing]);
      assert.ok(idle.text().includes("The one report"));

      // A second run elsewhere doesn't replace the report on screen.
      await ask("POST", `${API}/job`, { approved: true, property: "sc-domain:example.com", domain: "example.com", brand: "Example Outdoors", competitors: ["Camp Notes"] });
      told();
      await idle.settle();
      assert.ok(idle.text().includes("The one report") && !isRunning(idle));
    });
  });

  describe("which run is followed", () => {
    it("is only ever the selected property's, even while the cookie still says the one before", async () => {
      const page = await openPage();
      await startOwn(page);
      cookie.value = "sc-domain:example.com";
      fromNow();
      pickProperty("other.example");
      await page.settle();
      assert.ok(!isRunning(page), "the other property has none");
      assert.deepEqual(formOf(page), ["other.example", ...OWN.slice(1)], "what they typed stays, as before");
      assert.ok(page.text().includes("Sample report."));
      assert.deepEqual(asked.filter((a) => a.path === `${API}/running`).map((a) => a.params.property), ["sc-domain:other.example"]);
      await tick([page], 2);
      assert.ok(!isRunning(page), "it isn't checked from here any more");

      pickProperty("example.com");
      await page.settle();
      assert.ok(isRunning(page), "and it's still going when they come back to it");
      await finishFirst();
      await tick([page]);
      assert.ok(page.text().includes("The one report"));
      onlyRead("picking properties");
      once("picking properties");
      assert.equal(history.rows[0].scope, "example.com");
    });

    it("puts each property's own form back, but keeps what someone typed", async () => {
      const first = await openPage();
      await startOwn(first);
      first.close();
      const page = await openPage();
      assert.deepEqual(formOf(page), OWN);
      pickProperty("other.example");
      await page.settle();
      assert.deepEqual(formOf(page), ["other.example", "other", []], "a run's choices don't move to another property");
      await page.type(fieldOf(page, "example brand"), "Typed");
      pickProperty("example.com");
      await page.settle();
      assert.equal(brandOf(page), "Typed");
      assert.ok(!isRunning(page), "its choices aren't the ones typed");
      assert.equal(paidStarts.length, 1);
    });

    it("is saved in, and started for, the property that was selected when it was asked for", async () => {
      const looked = later();
      // The look after the yes is slow, so the start is sent after another property is picked.
      let looks = 0;
      Object.assign(slow, { wait: looked.wait, picks: (a: { method: string; path: string }) => a.method === "GET" && a.path === `${API}/job` && ++looks === 2 });
      const page = await openPage();
      await analyze(page);
      cookie.value = "sc-domain:other.example";
      pickProperty("other.example");
      await page.settle();
      slow.wait = null;
      looked.go();
      await page.settle();
      assert.deepEqual(posts().filter((p) => p.body?.approved).map((p) => [p.body?.property, p.body?.domain]), [["sc-domain:example.com", "example.com"]]);
      assert.ok(!isRunning(page), "it isn't shown on the other property");
      await finishFirst();
      assert.equal(history.rows[0].scope, "example.com");
      pickProperty("example.com");
      await page.settle();
      assert.ok(page.text().includes("The one report"));
      once("switched during the look");
    });

    it("never puts a run's choices over something typed, and then only follows exactly what was typed", async () => {
      await ask("POST", `${API}/job`, { approved: true, property: "sc-domain:example.com", domain: "example.com", brand: "Example Outdoors", competitors: ["Peak Gear"] });
      for (const [typed, follows] of [["Example Outdoors", true], ["example outdoors", false], ["Rival", false]] as const) {
        const list = later();
        Object.assign(slow, { wait: list.wait, picks: (a: { path: string }) => a.path === `${API}/running` });
        forgetRuns();
        const page = await openPage();
        await page.type(fieldOf(page, "example brand"), typed);
        await addRivals(page, ["Peak Gear"]);
        list.go();
        slow.wait = null;
        await page.settle();
        assert.equal(isRunning(page), follows, typed);
        assert.deepEqual(formOf(page), ["example.com", typed, ["Peak Gear"]]);
        page.close();
      }
      // A competitor that isn't added yet is something typed, too.
      const list = later();
      Object.assign(slow, { wait: list.wait, picks: (a: { path: string }) => a.path === `${API}/running` });
      forgetRuns();
      const page = await openPage();
      await page.type(fieldOf(page, "add competitor brand"), "Half a na");
      list.go();
      slow.wait = null;
      await page.settle();
      assert.deepEqual([isRunning(page), fieldOf(page, "add competitor brand").props.value, rivalsOf(page)], [false, "Half a na", []]);
      assert.equal(paidStarts.length, 1);
    });

    it("is the one this browser started, not a newer one, and never one this form can't ask for", async () => {
      const page = await openPage();
      await startOwn(page);
      page.close();
      const chat = { scope: "example.com", via: { tag: "AI chat", meta: { via: "ai-chat" } } };
      startBrandPerfJob({ domain: "example.com", brand: "Newer" }, chat);
      const back = await openPage();
      assert.equal(brandOf(back), "Example Outdoors");
      back.close();

      reset();
      startBrandPerfJob({ domain: "example.com", brand: "Older" }, chat);
      startBrandPerfJob({ domain: "example.com", brand: "Newest" }, chat);
      startBrandPerfJob({ domain: "example.com", brand: "German", languageCode: "de" }, chat);
      const found = await openPage();
      assert.deepEqual([isRunning(found), brandOf(found)], [true, "Newest"]);
      onlyRead("opening the page");
    });

    it("isn't decided by a broken or someone else's memory", async () => {
      for (const bad of ["{", "null", "7", '{"id":"x"}', '{"id":7,"choices":{"domain":"a","brand":"a","competitors":[],"locationName":"a","languageCode":"en"}}', '{"id":"x","choices":{"domain":"a","brand":"a","competitors":[7],"locationName":"a","languageCode":"en"}}']) {
        window.localStorage.setItem(KEY, bad);
        const page = await openPage();
        assert.ok(page.text().includes("Sample report.") && !page.text().includes("isn’t running any more"), bad);
        page.close();
      }
      // A run of another property, kept under this one.
      const { json } = await ask("POST", `${API}/job`, { approved: true, property: "sc-domain:other.example", domain: "other.example" });
      window.localStorage.setItem(KEY, JSON.stringify({ id: json.jobId, choices: json.choices }));
      fromNow();
      const page = await openPage();
      assert.deepEqual([isRunning(page), domainOf(page), window.localStorage.getItem(KEY)], [false, "example.com", null]);
      onlyRead("someone else's");
    });
  });

  describe("when the app has restarted", () => {
    it("says so, never starts it again, and keeps saying so until it's dismissed", async () => {
      const first = await openPage();
      await startOwn(first);
      first.close();
      restartApp();
      fromNow();
      for (let i = 0; i < 2; i += 1) {
        const page = await openPage();
        assert.match(page.text(), /Example Outdoors \(example\.com\), United States, against Peak Gear, Trail Review: this analysis isn’t running any more, and no saved report from it was found\. The app probably restarted\. It may already have cost money, and it hasn’t been started again\./);
        assert.ok(!isRunning(page));
        assert.deepEqual(formOf(page), OWN);
        page.close();
      }
      const page = await openPage();
      await page.press(page.button("Saved reports", page.all().find((f) => page.text(f).includes("isn’t running any more") && f.type === "div")!));
      assert.ok(page.text().includes("isn’t running any more"), "it stays while they check");
      await page.press(page.button("Dismiss"));
      assert.ok(!page.text().includes("isn’t running any more"));
      page.close();
      assert.ok(!(await openPage()).text().includes("isn’t running any more"));
      onlyRead("after a restart");
      assert.equal(paidStarts.length, 1);
    });

    it("says so on a page that's still open, instead of saying to try again", async () => {
      const page = await openPage();
      await startOwn(page);
      restartApp();
      fromNow();
      await tick([page]);
      assert.ok(page.text().includes("this analysis isn’t running any more"));
      assert.ok(!page.text().includes("Try again"));
      assert.ok(!isRunning(page));
      await tick([page], 3);
      onlyRead("a page that's still open");

      // They can still choose to run it again, which starts exactly one.
      await analyze(page);
      assert.deepEqual([posts().length, posts().filter((p) => p.body?.approved).length, paidStarts.length], [2, 1, 2]);
      assert.ok(isRunning(page) && !page.text().includes("isn’t running any more"));
    });

    it("shows the run's own report if it was saved first, not a newer one with other competitors", async () => {
      const first = await openPage();
      await startOwn(first);
      first.close();
      await finishFirst("From before the restart");
      await ask("POST", `${API}/job`, { approved: true, property: "sc-domain:example.com", domain: "example.com", brand: "Example Outdoors", competitors: ["Camp Notes"] });
      paidStarts[1].finish({ insight: "A newer one" });
      await soon();
      restartApp();
      fromNow();
      const page = await openPage();
      assert.ok(page.text().includes("From before the restart") && !page.text().includes("A newer one"));
      assert.match(page.text(), /Saved ·.*Competitors: Peak Gear, Trail Review/);
      onlyRead("after a restart");
    });
  });

  describe("a saved report with other competitors", () => {
    const save = async (competitors: string[] | null) => {
      await ask("POST", `${API}/job`, { approved: true, property: "sc-domain:example.com", domain: "example.com", competitors: competitors ?? [] });
      paidStarts[0].finish({ insight: "The saved one" });
      await soon();
      if (!competitors) history.rows[0].meta = null;
      fromNow();
    };
    const RUN = "Run with these competitors";

    it("opens free, says what it used, and only runs a new one after asking", async () => {
      await save(["Peak Gear"]);
      const page = await openPage();
      await addRivals(page, ["Camp Notes", "Trail Review"]);
      await analyze(page);
      assert.ok(page.text().includes("The saved one"));
      assert.match(page.text(), /Competitors: Peak Gear/);
      assert.ok(page.text().includes("This report used Peak Gear. You chose Camp Notes, Trail Review. A new analysis costs money, so it asks first."));
      onlyRead("Analyze opens it free, as before");

      await page.press(page.button(RUN));
      assert.match(page.text(page.dialog()!), /example \(example\.com\), United States, against Camp Notes, Trail Review\. The saved report stays as it is\. A new one uses 14–16 DataForSEO calls, and 3 calls to your AI model if one is set up, and is saved for example\.com\./);
      assert.equal(page.name(page.buttons(page.dialog()!)[0]), "Cancel");
      onlyRead("the question");
      await page.press(page.button("Cancel", page.dialog()!));
      onlyRead("cancelled");
      assert.ok(!page.dialog());

      await page.press(page.button(RUN));
      await page.press(page.button("Run it", page.dialog()!));
      assert.deepEqual(posts().map((p) => [p.body?.competitors, p.body?.unlessSaved]), [[["Camp Notes", "Trail Review"], false]]);
      assert.equal(paidStarts.length, 2);
      paidStarts[1].finish({ insight: "The new one" });
      await soon();
      await tick([page]);
      assert.ok(page.text().includes("The new one"));
      assert.match(page.text(), /Competitors: Camp Notes, Trail Review/);
      assert.throws(() => page.button(RUN));
      assert.equal(history.rows.length, 2, "the old one is kept");
    });

    it("says so whenever the choice differs, but not for their order or case", async () => {
      const cases: [string[] | null, string[], RegExp | null][] = [
        [["Peak Gear", "Camp Notes"], ["camp notes", "PEAK GEAR"], null],
        [["Peak Gear"], [], /This report used Peak Gear\. You left competitors empty, so a new analysis finds its own\./],
        [[], ["Peak Gear"], /This report found its own competitors\. You chose Peak Gear\./],
        [[], [], null],
        [["Peak Gear"], ["Peak Gear", "Camp Notes"], /You chose Peak Gear, Camp Notes\./],
        [null, ["Peak Gear"], /It isn’t known which competitors this saved report used, because it was saved before the app kept them\. You chose Peak Gear\./],
        [null, [], null],
      ];
      for (const [used, chosen, notice] of cases) {
        reset();
        await save(used);
        const page = await openPage();
        await addRivals(page, chosen);
        await analyze(page);
        const what = JSON.stringify([used, chosen]);
        assert.ok(page.text().includes("The saved one"), what);
        assert.ok(page.text().includes(`Competitors: ${used ? (used.length ? used.join(", ") : "found automatically") : "not known"}`), what);
        if (notice) assert.match(page.text(), notice, what);
        else assert.ok(!page.text().includes("A new analysis costs money"), what);
        onlyRead(what);
        page.close();
      }
    });

    it("is only about the report's own brand, site and country", async () => {
      await save(["Peak Gear"]);
      const page = await openPage();
      await analyze(page);
      assert.ok(page.button("Run and find competitors"));
      await page.type(fieldOf(page, "example brand"), "Another brand");
      assert.throws(() => page.button("Run and find competitors"), "the form is about something else now");
    });

    it("never starts a second one from its question while one is running", async () => {
      await save(["Peak Gear"]);
      const page = await openPage();
      await addRivals(page, ["Camp Notes"]);
      await analyze(page);
      // Another tab is already running exactly this.
      await ask("POST", `${API}/job`, { approved: true, property: "sc-domain:example.com", domain: "example.com", brand: "example", competitors: ["Camp Notes"] });
      await page.press(page.button(RUN));
      const yes = page.button("Run it", page.dialog()!);
      await Promise.all([page.press(yes), page.press(yes).catch(() => undefined)]);
      assert.equal(paidStarts.length, 2, "the one that was saved, and the one that's running");
      assert.ok(page.text().includes("a second one wasn’t started"));
    });

    it("is asked for with as many competitors as the form takes: every one of them is used", async () => {
      const page = await openPage();
      const names = Array.from({ length: MAX_RIVALS }, (_, i) => `Rival ${i}`);
      await addRivals(page, names);
      assert.throws(() => fieldOf(page, "add competitor brand"), "there's nowhere to type one that wouldn't be used");
      assert.ok(page.text().includes(`${MAX_RIVALS} of ${MAX_RIVALS}`));
      await analyze(page);
      await finishFirst();
      assert.deepEqual(history.rows[0].meta?.competitors, names);
    });
  });
});
