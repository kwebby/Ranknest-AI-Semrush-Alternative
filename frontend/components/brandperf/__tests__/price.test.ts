// A new Brand Performance analysis is only ever paid for after the price question, from Analyze and from
// Re-run. Joining one that's running or isn't saved yet, or opening a saved one, is free and asks nothing.
// These tests use the real page, routes and job code (./live), and count the paid starts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ask, fieldOf, history, isRunning, live, openPage, paidStarts, posts, priceAsked, soon, tick } from "./live";

const API = "/api/geo/brand-performance";
const SITE = "sc-domain:example.com";
const BASE = { property: SITE, domain: "example.com", brand: "Example Outdoors", competitors: ["Peak Gear"], locationName: "United States", languageCode: "en" };
const start = async (over: Record<string, unknown> = {}) => (await ask("POST", `${API}/job`, { ...BASE, ...over })).json;
const approvedPosts = () => posts().filter((p) => p.body?.approved === true).length;

live("Brand Performance's price question", () => {
  describe("on the server", () => {
    it("starts nothing without a yes, from Analyze or Re-run, however often it's asked", async () => {
      for (const over of [{}, { unlessSaved: true }, {}, { unlessSaved: true }]) {
        const json = await start(over);
        assert.deepEqual([json.ask, json.jobId, json.found], ["price", undefined, undefined], JSON.stringify(over));
      }
      assert.equal(paidStarts.length, 0);
      assert.deepEqual([(await start({ unlessSaved: true, approved: true })).joined, paidStarts.length], [false, 1]);
    });

    it("joins a running one, or one that isn't saved yet, without asking", async () => {
      const first = await start({ approved: true });
      for (const over of [{}, { unlessSaved: true }]) {
        const json = await start(over);
        assert.deepEqual([json.jobId, json.joined, json.ask], [first.jobId, true, undefined]);
      }
      history.broken = true;
      paidStarts[0].finish({ insight: "Not saved yet" });
      await soon();
      history.broken = false;
      for (const over of [{}, { unlessSaved: true }]) assert.deepEqual([(await start(over)).jobId, (await start(over)).ask], [first.jobId, undefined]);
      assert.equal(paidStarts.length, 1);
    });

    it("opens a saved one for Analyze without asking, and a yes is only for its own request", async () => {
      await start({ approved: true });
      paidStarts[0].finish({ insight: "Saved" });
      await soon();
      const found = await start({ unlessSaved: true });
      assert.deepEqual([found.found, found.report?.insight, found.ask], [true, "Saved", undefined]);
      // Re-run, another property and other choices each need their own yes.
      for (const over of [{}, { property: "sc-domain:other.example" }, { competitors: ["Camp Notes"] }]) assert.equal((await start(over)).ask, "price", JSON.stringify(over));
      assert.equal(paidStarts.length, 1);
    });
  });

  describe("on the page", () => {
    it("Analyze asks the price for the selected site first; Cancel pays nothing; a yes starts exactly one", async () => {
      const page = await openPage();
      await page.type(fieldOf(page, "example brand"), "Example Outdoors");
      await page.press(page.button("Analyze"));
      assert.ok(priceAsked(page));
      const question = page.text(page.dialog()!);
      assert.match(question, /Example Outdoors \(.*example\.com\), United States, finding its own competitors\. There’s no saved report of this yet\. A new one uses 15–19 DataForSEO calls, and 3 calls to your AI model if one is set up, and is saved for .*example\.com\./);
      assert.deepEqual([paidStarts.length, isRunning(page)], [0, false]);
      await page.press(page.button("Cancel"));
      assert.deepEqual([paidStarts.length, isRunning(page), !!page.dialog(), approvedPosts()], [0, false, false, 0]);

      await page.press(page.button("Analyze"));
      await page.press(page.button("Run it"));
      assert.ok(isRunning(page));
      assert.deepEqual([paidStarts.length, approvedPosts()], [1, 1]);
    });

    it("Re-run asks too; opening the saved report asks nothing", async () => {
      const page = await openPage();
      await page.type(fieldOf(page, "example brand"), "Example Outdoors");
      await page.press(page.button("Analyze"));
      await page.press(page.button("Run it"));
      paidStarts[0].finish({ insight: "The first report" });
      await soon();
      await tick([page]);
      assert.ok(page.text().includes("The first report"));

      // Analyze for the same thing opens it, free.
      await page.press(page.button("Analyze"));
      assert.deepEqual([!!page.dialog(), paidStarts.length], [false, 1]);
      assert.ok(page.text().includes("The first report"));

      await page.press(page.button("Re-run"));
      assert.ok(priceAsked(page));
      assert.match(page.text(page.dialog()!), /Re-run doesn’t reuse a saved report\. A new one uses 15–19 DataForSEO calls/);
      await page.press(page.button("Cancel"));
      assert.deepEqual([paidStarts.length, isRunning(page)], [1, false]);
      await page.press(page.button("Re-run"));
      await page.press(page.button("Run it"));
      assert.deepEqual([paidStarts.length, isRunning(page), approvedPosts()], [2, true, 2]);
    });
  });
});
