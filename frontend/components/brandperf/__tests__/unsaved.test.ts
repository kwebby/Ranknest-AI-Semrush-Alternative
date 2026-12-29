// A report that's paid for but couldn't be saved is never lost and never paid for again, and saving it
// is free. These tests use the real page, routes, job code and disk store (./live), and count the paid
// starts and the saved reports. The checks that they fail without each protection are in
// components/airesponses/__tests__/mutants.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import type { Page } from "@/components/aivis/__tests__/pageRunner";
import { pickProperty } from "@/components/airesponses/__tests__/stubs/property";
import { KEPT_MAX } from "@/lib/geo/brandperf-unsaved";
import { addRivals, analyze, ask, asked, cookie, fieldOf, forgetRuns, history, isRunning, keptFiles, keptFolder, later, limitsPass, live, openPage, paidStarts, posts, restartApp, slow, soon, tick } from "./live";

const API = "/api/geo/brand-performance";
const SITE = "sc-domain:example.com";
const BASE = { property: SITE, domain: "example.com", brand: "Example Outdoors", competitors: ["Peak Gear"], locationName: "United States", languageCode: "en" };
const start = async (over: Record<string, unknown> = {}) => (await ask("POST", `${API}/job`, { ...BASE, approved: true, ...over })).json;
const save = (id: string, property: unknown = SITE) => ask("POST", `${API}/save`, { id, property });
const statusOf = async (id: string, property = SITE) => (await ask("GET", `${API}/status`, { id, property })).json;
const listOf = async (property = SITE) => (await ask("GET", `${API}/running`, { property })).json.unsaved as { id: string; onDisk: boolean }[];
const lookup = (over: Record<string, unknown> = {}) => ask("GET", `${API}/job`, { property: SITE, domain: BASE.domain, brand: BASE.brand, ...over });

/** Runs one that can't be saved when it finishes. */
async function unsavedRun(insight = "Paid for", over: Record<string, unknown> = {}): Promise<string> {
  const { jobId } = await start(over);
  history.broken = true;
  paidStarts[paidStarts.length - 1].finish({ insight });
  await soon();
  history.broken = false;
  return jobId;
}
const counts = () => ({ paid: paidStarts.length, saved: history.rows.length });

live("Brand Performance reports that aren't saved yet", () => {
  describe("a report that couldn't be saved", () => {
    it("is shown as finished but not saved, and kept on disk", async () => {
      const id = await unsavedRun();
      const status = await statusOf(id);
      assert.deepEqual([status.status, status.report.insight, status.reportId, status.unsaved], ["done", "Paid for", undefined, { id, onDisk: true }]);
      assert.deepEqual(keptFiles(), [`${id}.json`]);
      assert.deepEqual(counts(), { paid: 1, saved: 0 });
    });

    it("is kept before it's first saved, and not any longer than it has to be", async () => {
      const { jobId } = await start();
      const saving = later();
      history.saving = saving.wait;
      paidStarts[0].finish();
      await soon();
      assert.deepEqual(keptFiles(), [`${jobId}.json`], "the app could close during this save");
      assert.deepEqual(await listOf(), [], "its first save is still going, so it isn't offered yet");
      saving.go();
      await soon();
      assert.deepEqual([keptFiles(), await listOf(), counts()], [[], [], { paid: 1, saved: 1 }]);
    });

    it("answers the same request for free while it waits, whoever asks: Analyze, Re-run, or many at once", async () => {
      const id = await unsavedRun();
      const found = (await lookup()).json;
      assert.deepEqual([found.found, found.id, found.report.insight, found.unsaved, found.competitors], [true, null, "Paid for", { id, onDisk: true }, ["Peak Gear"]]);
      const answers = await Promise.all([start(), start({ unlessSaved: true }), start(), start({ unlessSaved: true })]);
      assert.deepEqual(answers.map((a) => [a.jobId, a.joined]), Array(4).fill([id, true]));
      assert.deepEqual(counts(), { paid: 1, saved: 0 });
    });

    it("is opened by Analyze with other competitors too, as a saved one is, but other choices on purpose are another run", async () => {
      const id = await unsavedRun();
      const analyze = await start({ competitors: ["Camp Notes"], unlessSaved: true });
      assert.deepEqual([analyze.found, analyze.unsaved.id, analyze.competitors], [true, id, ["Peak Gear"]]);
      assert.equal(paidStarts.length, 1);
      assert.equal((await start({ competitors: ["Camp Notes"] })).joined, false);
      assert.equal(paidStarts.length, 2);
    });

    it("only opens if it's newer than the saved one", async () => {
      await unsavedRun("The kept one");
      const row = { tool: "brandperf", query: "example.com::example outdoors::united states::en", scope: "example.com", data: { report: { ...(await lookup()).json.report, insight: "Saved" } }, meta: null };
      const add = (createdAt: string) => void (history.rows = [{ ...row, id: "saved-x", title: "", subtitle: "", location: "", language: "", engine: null, createdAt }]);
      add("2020-01-01T00:00:00.000Z");
      assert.equal((await lookup()).json.report.insight, "The kept one");
      add("2090-01-01T00:00:00.000Z");
      assert.equal((await lookup()).json.report.insight, "Saved");
    });
  });

  describe("saving it again", () => {
    it("is free, saves exactly what the first save would have, and stops keeping it", async () => {
      const id = await unsavedRun();
      const { json } = await save(id);
      assert.deepEqual(counts(), { paid: 1, saved: 1 });
      const [row] = history.rows;
      assert.deepEqual([row.id, row.scope, row.meta, row.title], [json.reportId, "example.com", { jobId: id, competitors: ["Peak Gear"] }, "Example Outdoors — Brand Performance"]);
      assert.deepEqual([keptFiles(), await listOf()], [[], []]);
      const status = await statusOf(id);
      assert.deepEqual([status.reportId, status.unsaved], [row.id, undefined]);
      // Analyze opens the saved one now, and Re-run pays for a new one, as always.
      assert.equal((await start({ unlessSaved: true })).id, row.id);
      assert.equal(paidStarts.length, 1);
      assert.equal((await start()).joined, false);
      assert.equal(paidStarts.length, 2);
    });

    it("keeps it, and can be tried again, when it fails again", async () => {
      const id = await unsavedRun();
      history.broken = true;
      const failed = await save(id);
      assert.deepEqual([failed.code, failed.json.error], [500, "save_failed"]);
      assert.match(failed.json.message, /It couldn’t be saved\. It’s still being kept, and nothing was charged\. Please try again\./);
      assert.deepEqual([keptFiles().length, (await start()).jobId, counts()], [1, id, { paid: 1, saved: 0 }]);
      history.broken = false;
      assert.equal((await save(id)).code, 200);
      assert.deepEqual(counts(), { paid: 1, saved: 1 });
    });

    it("never saves it twice when an earlier save worked but said it failed", async () => {
      const { jobId } = await start();
      history.broken = "after";
      paidStarts[0].finish();
      await soon();
      history.broken = false;
      assert.deepEqual([(await statusOf(jobId)).unsaved?.id, counts()], [jobId, { paid: 1, saved: 1 }], "nobody can tell that it worked");
      const saves = history.saves;
      const { json } = await save(jobId);
      assert.deepEqual([json.reportId, history.rows.length, history.saves - saves], [history.rows[0].id, 1, 0], "it finds that report, and saves nothing");
      assert.deepEqual(keptFiles(), []);
    });

    it("never saves it twice when several save it at once", async () => {
      const id = await unsavedRun();
      const saves = history.saves;
      const slow = later();
      history.saving = slow.wait;
      const all = Promise.all(Array.from({ length: 5 }, () => save(id)));
      await soon();
      slow.go();
      const answers = await all;
      assert.deepEqual(answers.map((a) => a.json.reportId), Array(5).fill(history.rows[0].id));
      assert.deepEqual([history.saves - saves, counts()], [1, { paid: 1, saved: 1 }]);
      // And once it's saved, saving it again still finds the same one.
      assert.equal((await save(id)).json.reportId, history.rows[0].id);
      assert.deepEqual([history.saves - saves, counts()], [1, { paid: 1, saved: 1 }]);
    });

    it("never saves it twice when the first save is only slow", async () => {
      const { jobId } = await start();
      const slow = later();
      history.saving = slow.wait;
      paidStarts[0].finish({ insight: "Slow to save" });
      await soon();
      assert.equal((await statusOf(jobId)).status, "running");
      await limitsPass();
      const status = await statusOf(jobId);
      assert.deepEqual([status.status, status.report.insight, status.unsaved.id], ["done", "Slow to save", jobId], "it's shown, because it's paid for");
      assert.equal((await start()).jobId, jobId);

      // Saving it now waits for the first save, and doesn't start another.
      const again = save(jobId);
      await soon();
      await limitsPass();
      const answer = await again;
      assert.deepEqual([answer.code, answer.json.error, history.saves], [409, "still_saving", 1]);
      slow.go();
      await soon();
      assert.deepEqual([history.saves, counts(), keptFiles(), (await statusOf(jobId)).reportId], [1, { paid: 1, saved: 1 }, [], history.rows[0].id]);
      assert.equal((await save(jobId)).json.reportId, history.rows[0].id);
      assert.equal(history.saves, 1);
    });

    it("saves nothing when it can't tell whether an earlier save worked", async () => {
      const id = await unsavedRun();
      const saves = history.saves;
      history.unreadable = () => true;
      const { code, json } = await save(id);
      assert.deepEqual([code, json.error, history.saves - saves, keptFiles().length], [503, "saved_unavailable", 0, 1]);
      assert.match(json.message, /couldn’t check whether it’s already saved\. It’s still being kept, and nothing was charged/);
      history.unreadable = null;
      assert.equal((await save(id)).code, 200);
      assert.deepEqual(counts(), { paid: 1, saved: 1 });
    });

    it("is only for the property the report belongs to, and nobody else sees it", async () => {
      const id = await unsavedRun();
      for (const other of ["sc-domain:other.example", "", "https://example.com/shop/"]) {
        assert.deepEqual([(await save(id, other)).json.error, await listOf(other), (await statusOf(id, other)).error], ["other_property", [], "other_property"], other);
        assert.deepEqual((await lookup({ property: other })).json, { found: false }, other);
      }
      assert.deepEqual([(await save(id, "sc-domain:not-mine.example")).json.error, (await save(id, 7)).json.error], ["unknown_property", "unknown_property"], "sites the account doesn't have");
      assert.deepEqual([keptFiles().length, history.rows.length], [1, 0]);
      // Another address of the same Brain is the same property's.
      assert.equal((await save(id, "https://www.example.com/")).code, 200);
      assert.deepEqual(counts(), { paid: 1, saved: 1 });
    });

    it("needs a report that's waiting", async () => {
      for (const id of ["nope", "../../etc/passwd", "00000000-0000-4000-8000-000000000000", 7, undefined]) assert.equal((await ask("POST", `${API}/save`, { id, property: SITE })).json.error, "not_kept", String(id));
      assert.deepEqual(counts(), { paid: 0, saved: 0 });
    });
  });

  describe("after the app restarts", () => {
    it("is still there, free, and can be saved once", async () => {
      const id = await unsavedRun("From before");
      restartApp();
      assert.deepEqual((await listOf()).map((r) => [r.id, r.onDisk]), [[id, true]]);
      assert.deepEqual(await listOf("sc-domain:other.example"), []);
      const status = await statusOf(id);
      assert.deepEqual([status.status, status.report.insight, status.competitors, status.unsaved.id], ["done", "From before", ["Peak Gear"], id]);
      for (const over of [{}, { unlessSaved: true }]) assert.equal((await start(over)).jobId, id);
      assert.deepEqual(counts(), { paid: 1, saved: 0 });
      assert.equal((await save(id)).code, 200);
      restartApp();
      assert.deepEqual([await listOf(), counts(), keptFiles()], [[], { paid: 1, saved: 1 }, []]);
    });

    it("isn't saved again when the app closed just after a save that worked", async () => {
      const { jobId } = await start();
      history.broken = "after";
      paidStarts[0].finish();
      await soon();
      history.broken = false;
      restartApp();
      assert.equal((await save(jobId)).json.reportId, history.rows[0].id);
      assert.deepEqual([counts(), keptFiles()], [{ paid: 1, saved: 1 }, []]);
    });

    it("leaves files it can't read alone, and counts them as taking up room", async () => {
      const id = await unsavedRun();
      const other = "11111111-1111-4111-8111-111111111111";
      fs.writeFileSync(path.join(keptFolder(), `${other}.json`), "{ half a rep");
      fs.writeFileSync(path.join(keptFolder(), `${other}.json.part`), "{");
      fs.writeFileSync(path.join(keptFolder(), "notes.txt"), "mine");
      // A report kept under another job's name isn't that job's.
      const copy = "22222222-2222-4222-8222-222222222222";
      fs.copyFileSync(path.join(keptFolder(), `${id}.json`), path.join(keptFolder(), `${copy}.json`));
      const before = keptFiles();
      restartApp();
      assert.deepEqual((await listOf()).map((r) => r.id), [id]);
      const { keptCount } = await import("@/lib/geo/brandperf-unsaved");
      assert.equal(keptCount(), 3);
      assert.equal((await save(id)).code, 200);
      assert.deepEqual(keptFiles(), before.filter((name) => name !== `${id}.json`));
    });
  });

  describe("when the disk can't be used", () => {
    it("still keeps the report while the app is open, says so, and writes it as soon as it can", async () => {
      fs.mkdirSync(keptFolder(), { recursive: true });
      const { jobId } = await start();
      fs.chmodSync(keptFolder(), 0o500);
      history.broken = true;
      paidStarts[0].finish();
      await soon();
      assert.deepEqual([(await statusOf(jobId)).unsaved, keptFiles()], [{ id: jobId, onDisk: false }, []]);
      assert.deepEqual([(await start()).jobId, counts()], [jobId, { paid: 1, saved: 0 }], "and it's never paid for again");
      fs.chmodSync(keptFolder(), 0o700);
      history.broken = false;
      assert.equal((await save(jobId)).code, 200);
      assert.deepEqual([counts(), keptFiles()], [{ paid: 1, saved: 1 }, []]);
    });

    it("starts nothing when it can't tell what's being kept", async () => {
      fs.mkdirSync(keptFolder(), { recursive: true });
      fs.chmodSync(keptFolder(), 0o000);
      for (const over of [{}, { unlessSaved: true }, { unlessSaved: true, approved: true }]) {
        const { code, json } = await ask("POST", `${API}/job`, { ...BASE, ...over });
        assert.deepEqual([code, json.error, json.jobId], [503, "saved_unavailable", undefined], JSON.stringify(over));
        assert.match(json.message, /nothing was started or charged\. Please try again/);
      }
      assert.deepEqual([(await lookup()).code, (await ask("GET", `${API}/running`, { property: SITE })).code, (await ask("GET", `${API}/status`, { id: "x", property: SITE })).json.status], [503, 503, "unknown"]);
      assert.equal(paidStarts.length, 0);
      fs.chmodSync(keptFolder(), 0o700);
      assert.equal((await start()).joined, false);
      assert.equal(paidStarts.length, 1);
    });
  });

  it("there's a limit: with no room to keep another, nothing new starts, and none is thrown away", async () => {
    const ids: string[] = [];
    for (let i = 0; i < KEPT_MAX; i += 1) ids.push(await unsavedRun(`Report ${i}`, { brand: `Brand ${i}` }));
    // With a yes too: the price question doesn't make room.
    for (const over of [{ brand: "One more" }, { brand: "One more", unlessSaved: true }, { brand: "One more", approved: true }]) {
      const { code, json } = await ask("POST", `${API}/job`, { ...BASE, ...over });
      assert.deepEqual([code, json.error], [409, "unsaved_full"]);
      assert.match(json.message, /Reports you’ve paid for are waiting to be saved, and there’s only room for 20\. Nothing was started or charged\. Save them first\./);
    }
    assert.deepEqual([paidStarts.length, keptFiles().length], [KEPT_MAX, KEPT_MAX]);
    assert.deepEqual((await listOf()).map((r) => r.id).sort(), [...ids].sort());
    assert.equal((await start({ brand: "Brand 3" })).jobId, ids[3], "the same one is still free");
    // Ones that are still running need room as well.
    await save(ids[0]);
    assert.equal((await start({ brand: "One more" })).joined, false);
    assert.equal((await ask("POST", `${API}/job`, { ...BASE, brand: "Two more" })).code, 409);
    assert.equal(paidStarts.length, KEPT_MAX + 1);
  });

  describe("on the page", () => {
    const section = (page: Page) => page.all().find((f) => f.props["aria-label"] === "Reports that aren’t saved yet");
    const fromNow = () => void (asked.length = 0);

    it("says it isn't saved, and saves it for free with one press", async () => {
      // The page names its property on every read, whatever the cookie says.
      cookie.value = "sc-domain:other.example";
      const page = await openPage();
      await page.type(fieldOf(page, "example brand"), "Example Outdoors");
      await addRivals(page, ["Peak Gear"]);
      await analyze(page);
      history.broken = true;
      paidStarts[0].finish({ insight: "Paid for" });
      await soon();
      await tick([page]);
      assert.ok(page.text().includes("Paid for"));
      assert.match(page.text(), /Not saved yet/);
      assert.ok(!page.text().includes("Fresh analysis"));
      assert.throws(() => page.button(/^Permalink/));
      assert.match(page.text(section(page)), /You’ve already paid for this report\. Saving is free\.Example Outdoors \(example\.com\), United States, against Peak Gear/);

      fromNow();
      await page.press(page.button(/^Save Example Outdoors/));
      assert.match(page.text(section(page)), /It couldn’t be saved\. It’s still being kept, and nothing was charged\. Please try again\./);
      history.broken = false;
      await page.press(page.button(/^Save Example Outdoors/));
      assert.deepEqual(posts().map((p) => [p.path, p.body]), Array(2).fill([`${API}/save`, { id: posts()[0].body?.id, property: SITE }]));
      assert.ok(!section(page));
      assert.ok(page.text().includes("Fresh analysis"));
      assert.ok(page.all().some((f) => f.type === "a" && f.props.href === `/geo/brand-performance/${history.rows[0].id}`), "it has its link now");
      assert.deepEqual(counts(), { paid: 1, saved: 1 });
    });

    it("is offered when the page is opened again, even in another browser after a restart, and opens for free", async () => {
      await unsavedRun("Paid for before");
      restartApp();
      forgetRuns();
      fromNow();
      const page = await openPage();
      assert.ok(section(page));
      assert.ok(page.text().includes("Sample report."), "it doesn't replace what the page opens on");
      await page.press(page.button(/^Open Example Outdoors/));
      assert.ok(page.text().includes("Paid for before"));
      assert.match(page.text(), /Not saved yet/);
      // Pressing Analyze for the same thing is free too.
      await analyze(page);
      assert.ok(page.text().includes("Paid for before"));
      assert.deepEqual([posts(), counts()], [[], { paid: 1, saved: 0 }]);
    });

    it("is only offered for its own property, and its answer never reaches another's page", async () => {
      await unsavedRun();
      const page = await openPage();
      // It's saved, but the page only hears much later.
      const answer = later();
      Object.assign(slow, { wait: answer.wait, picks: (a: { path: string }) => a.path === `${API}/save` });
      await page.press(page.button(/^Save Example Outdoors/));
      assert.match(page.text(section(page)), /Saving…/);
      pickProperty("other.example");
      await page.settle();
      assert.ok(!section(page));
      answer.go();
      await page.settle();
      assert.ok(!section(page) && page.text().includes("Sample report."));
      pickProperty("example.com");
      await page.settle();
      assert.ok(!section(page), "it's saved now");
      assert.deepEqual(counts(), { paid: 1, saved: 1 });
    });

    it("can't be opened over a run, and says when it's only kept while the app is open", async () => {
      fs.mkdirSync(keptFolder(), { recursive: true });
      const first = await start();
      fs.chmodSync(keptFolder(), 0o500);
      history.broken = true;
      paidStarts[0].finish();
      await soon();
      const page = await openPage();
      assert.match(page.text(section(page)), /It couldn’t be written to disk, so save it before you close RanknestAI\./);
      await page.type(fieldOf(page, "example brand"), "Something else");
      await analyze(page);
      assert.ok(isRunning(page));
      const open = page.all().find((f) => f.type === "button" && String(f.props["aria-label"]).startsWith("Open Example Outdoors"));
      assert.equal(open?.props.disabled, true);
      assert.ok(first.jobId);
    });
  });
});
