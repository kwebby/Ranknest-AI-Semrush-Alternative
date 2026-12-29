// The server must never run, or charge for, the same Brand Performance analysis twice at once. These
// tests use the real routes and job code (./live) and count the paid starts. The analyses only end when
// a test ends them. The checks that they fail without each protection are in
// components/airesponses/__tests__/mutants.mjs.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { brandPerfChoices, getBrandPerfJob, startBrandPerfJob } from "@/lib/geo/brandperf-jobs";
import { brandPerfCalls } from "@/lib/geo/brandperf-price";
import { MAX_RIVALS } from "../model";
import { ask, asked, cookie, history, later, live, paidStarts, reset, restartApp, soon } from "./live";

const API = "/api/geo/brand-performance";
const BASE = { property: "sc-domain:example.com", domain: "example.com", brand: "Example Outdoors", competitors: ["Peak Gear", "Trail Review"], locationName: "United States", languageCode: "en" };
const start = async (over: Record<string, unknown> = {}) => (await ask("POST", `${API}/job`, { ...BASE, approved: true, ...over })).json;
const statusOf = (id: string, property?: string) => ask("GET", `${API}/status`, { id, property });

live("Brand Performance jobs", () => {
  describe("what makes two analyses the same", () => {
    it("is exactly what the analysis uses", async () => {
      // The real analysis (lib/geo/brandperf.ts), with DataForSEO's answers made up and no AI model.
      const { brandPerformance } = await import("@/lib/geo/brandperf");
      Object.assign(process.env, { DATAFORSEO_USERNAME: "made-up", DATAFORSEO_PASSWORD: "made-up" });
      const ours = globalThis.fetch;
      const inputs = [
        BASE,
        { domain: " HTTPS://www.Example.com/tents ", brand: "  Example Outdoors ", competitors: [" Peak Gear", "", "  ", "trail REVIEW ", "C", "D", "E"], locationName: "Canada", languageCode: "fr" },
        { domain: "sc-domain:my-shop.example", brand: " ", competitors: ["B", "my shop", "A", "b", " MY SHOP "] },
      { domain: "example.com", brand: "Trail", competitors: ["trail", "TRAIL "] },
        { domain: "example.com", competitors: [] },
        { domain: "example.com", competitors: [" "], locationName: "", languageCode: "" },
      ];
      try {
        for (const opts of inputs) {
          const sent: { path: string; payload: Record<string, any> }[] = [];
          globalThis.fetch = (async (input: string | URL, init?: { body?: string }) => {
            const url = new URL(String(input));
            assert.equal(url.origin, "https://api.dataforseo.com", "nothing else is asked, and this answer is made up");
            sent.push({ path: url.pathname, payload: (JSON.parse(init?.body ?? "[]") as Record<string, any>[])[0] });
            return new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{}] }] }), { status: 200, headers: { "content-type": "application/json" } });
          }) as typeof fetch;
          const report = await brandPerformance(opts);
          const choices = brandPerfChoices(opts);
          const cross = sent.find((s) => s.path.includes("cross_aggregated_metrics"))!.payload;
          assert.deepEqual(
            { targets: cross.targets.map((t: { aggregation_key: string }) => t.aggregation_key), location: cross.location_name, language: cross.language_code },
            { targets: [choices.brand, ...choices.competitors], location: choices.locationName, language: choices.languageCode },
            `the names, their order and their case (${JSON.stringify(opts)})`,
          );
          assert.deepEqual([report.domain, report.brand, report.locationName, report.languageCode], [choices.domain, choices.brand, choices.locationName, choices.languageCode]);
          assert.ok(sent.some((s) => JSON.stringify(s.payload.target ?? "").includes(`"domain":"${choices.domain}"`)), "the site");
          assert.deepEqual(brandPerfCalls(choices.competitors.length, false), { low: sent.length, high: sent.length }, "and what the price says");
          assert.equal(sent.some((s) => s.path.includes("/aggregated_metrics") && JSON.stringify(s.payload.target) === JSON.stringify([{ keyword: choices.brand }]) && s.payload.platform === "chat_gpt"), choices.competitors.length === 0, "it only finds its own when there are none");
        }
      } finally {
        globalThis.fetch = ours;
        for (const key of ["DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) delete process.env[key];
      }
    });

    it("is the Brain and every choice: changing any one of them is another analysis, saved under its own", async () => {
      const changes: [string, Record<string, unknown>][] = [
        ["the Brain", { property: "sc-domain:other.example" }],
        ["no property", { property: "" }],
        ["a folder's own Brain", { property: "https://example.com/shop/" }],
        ["the domain", { domain: "shop.example.com" }],
        ["the brand", { brand: "Example" }],
        ["the brand's case", { brand: "example outdoors" }],
        ["the country", { locationName: "Canada" }],
        ["the country's case", { locationName: "united states" }],
        ["the language", { languageCode: "de" }],
        ["a competitor", { competitors: ["Peak Gear", "Camp Notes"] }],
        ["one more competitor", { competitors: ["Peak Gear", "Trail Review", "Camp Notes"] }],
        ["one fewer", { competitors: ["Peak Gear"] }],
        ["their order", { competitors: ["Trail Review", "Peak Gear"] }],
        ["their case", { competitors: ["peak gear", "Trail Review"] }],
        ["where one name ends and the next begins", { competitors: ["Peak Gear,Trail Review"] }],
        ["finding its own", { competitors: [] }],
      ];
      const first = await start();
      const ids = new Set([first.jobId]);
      for (const [what, over] of changes) {
        const other = await start(over);
        assert.equal(other.joined, false, what);
        assert.ok(!ids.has(other.jobId), `${what} has its own job`);
        ids.add(other.jobId);
        // And asking for that one again joins it, not the first.
        assert.deepEqual([(await start(over)).jobId, (await start()).jobId], [other.jobId, first.jobId], what);
      }
      assert.equal(paidStarts.length, changes.length + 1, "one payment each");
      for (const paid of paidStarts) paid.finish();
      await soon();
      const rows = history.rows;
      assert.equal(rows.length, changes.length + 1);
      for (const [what, over] of [["the first", {}], ...changes] as [string, Record<string, unknown>][]) {
        const id = what === "the first" ? first.jobId : [...ids][changes.findIndex(([name]) => name === what) + 1];
        const row = rows.find((r) => r.meta?.jobId === id)!;
        const wanted = { ...BASE, ...over };
        const brain = { "": "", "sc-domain:example.com": "example.com", "sc-domain:other.example": "other.example", "https://example.com/shop/": "example.com/shop" }[wanted.property as string];
        assert.deepEqual([row.scope, row.location, row.language, row.meta?.competitors], [brain, wanted.locationName, wanted.languageCode, wanted.competitors], `${what} is saved where it belongs, with its own competitors`);
      }
    });

    it("isn't how the same choices are written", async () => {
      const first = await start({ competitors: ["A", "B", "C", "D"] });
      const written: [string, Record<string, unknown>][] = [
        ["the domain as an address", { domain: "https://www.EXAMPLE.com/tents?x=1" }],
        ["spaces", { domain: " example.com ", brand: "  Example Outdoors ", competitors: [" A", "B ", "", "  ", "C", "D"] }],
        ["a fifth competitor, which is never used", { competitors: ["A", "B", "C", "D", "E"] }],
        ["a competitor named twice, or the brand itself, which are never used", { competitors: ["A", "a", "example OUTDOORS", "B", " B ", "C", "D"] }],
        ["the usual country and language left out", { locationName: undefined, languageCode: undefined }],
        ["another address for the same Brain", { property: "https://www.example.com/" }],
      ];
      for (const [what, over] of written) {
        const again = await start({ competitors: ["A", "B", "C", "D"], ...over });
        assert.deepEqual([again.jobId, again.joined], [first.jobId, true], what);
      }
      assert.equal(paidStarts.length, 1);
      assert.equal(MAX_RIVALS, brandPerfChoices({ domain: "x.example", competitors: [..."ABCDEFGH"] }).competitors.length, "the form takes as many as are used");

      const plain = await start({ brand: undefined, competitors: undefined });
      assert.equal((await start({ brand: "example", competitors: [] })).jobId, plain.jobId, "the brand it works out from the domain");
      assert.equal(paidStarts.length, 2);
    });
  });

  describe("the same analysis at the same time", () => {
    it("is started and paid for once, however many ask at once", async () => {
      for (const unlessSaved of [undefined, true]) {
        reset();
        const answers = await Promise.all(Array.from({ length: 8 }, () => start({ unlessSaved })));
        assert.equal(paidStarts.length, 1, `unlessSaved ${unlessSaved}`);
        assert.equal(new Set(answers.map((a) => a.jobId)).size, 1);
        assert.deepEqual(answers.map((a) => a.joined).sort(), [false, ...Array(7).fill(true)]);
        paidStarts[0].progress("Analyzing sentiment", 2);
        assert.equal((await statusOf(answers[5].jobId, BASE.property)).json.phase, "Analyzing sentiment");
        paidStarts[0].finish({ insight: "The only one" });
        await soon();
        for (const { jobId } of answers) assert.equal((await statusOf(jobId, BASE.property)).json.report.insight, "The only one");
        assert.equal(history.rows.length, 1, "one saved report");
      }
    });

    it("is joined until its report has been saved, then found", async () => {
      const { jobId } = await start();
      const save = later();
      history.saving = save.wait;
      paidStarts[0].finish();
      await soon();
      // Finished and being saved: nobody can find the report yet, so it must still be joined.
      assert.equal((await statusOf(jobId)).json.status, "running");
      assert.equal((await ask("GET", `${API}/job`, { property: BASE.property, domain: BASE.domain, brand: BASE.brand, location: BASE.locationName, language: BASE.languageCode })).json.found, false);
      for (const unlessSaved of [true, undefined]) assert.deepEqual([(await start({ unlessSaved })).jobId, paidStarts.length], [jobId, 1]);
      save.go();
      await soon();
      assert.equal((await statusOf(jobId)).json.status, "done");
      const found = await start({ unlessSaved: true });
      assert.deepEqual([found.found, found.id, found.competitors, found.jobId, paidStarts.length], [true, history.rows[0].id, BASE.competitors, undefined, 1]);
    });

    it("starts again once it has ended, as before: a new Re-run, or another try after it failed", async () => {
      const first = await start();
      paidStarts[0].finish();
      await soon();
      const second = await start();
      assert.deepEqual([second.joined, second.jobId === first.jobId, paidStarts.length], [false, false, 2], "Re-run");

      // Someone joins, then it fails. Both hear that, and nothing starts by itself.
      assert.equal((await start()).jobId, second.jobId);
      paidStarts[1].fail("DataForSEO is down");
      await soon();
      assert.deepEqual((await statusOf(second.jobId)).json.error, "DataForSEO is down");
      assert.equal(paidStarts.length, 2);
      // Two people try again at once: one more payment, not two.
      const [a, b] = await Promise.all([start(), start()]);
      assert.deepEqual([a.jobId === b.jobId, a.jobId !== second.jobId, paidStarts.length], [true, true, 3]);
    });

    it("is never joined once it has failed, even for a moment", async () => {
      const { jobId } = await start();
      paidStarts[0].fail("no");
      await soon();
      const next = await start({ unlessSaved: true });
      assert.deepEqual([next.joined, next.jobId === jobId, paidStarts.length], [false, false, 2]);
    });
  });

  describe("a run that finishes while Analyze looks for a saved report", () => {
    it("before its request: the saved report is opened, not paid for again", async () => {
      const first = await start();
      // The page looks just before the run ends, and only asks to start one just after.
      assert.equal((await ask("GET", `${API}/job`, { property: BASE.property, domain: BASE.domain, brand: BASE.brand })).json.found, false);
      paidStarts[0].finish();
      await soon();
      const analyze = await start({ unlessSaved: true });
      assert.deepEqual([analyze.found, analyze.jobId, paidStarts.length], [true, undefined, 1]);
      assert.equal(history.rows[0].meta?.jobId, first.jobId);
    });

    it("during its request: it looks again", async () => {
      const look = later();
      history.looking = look.wait;
      // Nothing is running or saved when it starts looking …
      const analyze = start({ unlessSaved: true });
      await soon();
      // … then another tab runs the same one, and it ends, before that look has answered.
      await start();
      history.looking = null;
      paidStarts[0].finish();
      await soon();
      look.go();
      const answer = await analyze;
      assert.deepEqual([answer.found, answer.jobId, paidStarts.length, history.rows.length], [true, undefined, 1, 1]);
    });

    it("is joined if it's still going after the look", async () => {
      const look = later();
      history.looking = look.wait;
      const analyze = start({ unlessSaved: true });
      await soon();
      const other = await start();
      look.go();
      const answer = await analyze;
      assert.deepEqual([answer.jobId, answer.joined, paidStarts.length], [other.jobId, true, 1]);
    });

    it("looks again when one with other competitors finishes, because Analyze would open that one too", async () => {
      const look = later();
      history.looking = look.wait;
      const analyze = start({ unlessSaved: true });
      await soon();
      // Two with other competitors start, and the older one is the last to finish.
      await start({ competitors: ["Camp Notes"] });
      history.looking = null;
      await start({ competitors: ["Ridge Supply"] });
      paidStarts[1].finish();
      await soon();
      paidStarts[0].finish({ insight: "Camp Notes" });
      await soon();
      look.go();
      const answer = await analyze;
      assert.deepEqual([answer.found, answer.report.insight, paidStarts.length], [true, "Camp Notes", 2]);
    });

    it("looks again when an older one finishes last, after the newer one's report was deleted", async () => {
      await start({ competitors: ["Camp Notes"] });
      await start({ competitors: ["Ridge Supply"] });
      paidStarts[1].finish();
      await soon();
      history.rows.length = 0;
      const look = later();
      history.looking = look.wait;
      const analyze = start({ unlessSaved: true });
      await soon();
      paidStarts[0].finish({ insight: "Camp Notes" });
      await soon();
      history.looking = null;
      look.go();
      const answer = await analyze;
      assert.deepEqual([answer.found, answer.report?.insight, paidStarts.length], [true, "Camp Notes", 2]);
    });

    it("starts one when there's nothing saved, and Re-run never looks", async () => {
      assert.equal((await start({ unlessSaved: true })).joined, false);
      paidStarts[0].finish();
      await soon();
      history.looks = [];
      const again = await start();
      assert.deepEqual([again.found, again.joined, paidStarts.length, history.looks], [undefined, false, 2, []]);
    });
  });

  describe("who started it", () => {
    const CHAT = { tag: "AI chat", meta: { via: "ai-chat", conversationId: "c1" } };
    const opts = { domain: BASE.domain, brand: BASE.brand, competitors: BASE.competitors, locationName: BASE.locationName, languageCode: BASE.languageCode };

    it("decides its label, and joining it changes nothing: the page's", async () => {
      const { jobId } = await start();
      assert.equal(startBrandPerfJob(opts, { scope: "example.com", via: CHAT }), jobId);
      paidStarts[0].finish();
      await soon();
      assert.deepEqual([paidStarts.length, history.rows.length], [1, 1]);
      assert.doesNotMatch(history.rows[0].subtitle ?? "", /AI chat/);
      assert.deepEqual(history.rows[0].meta, { jobId, competitors: BASE.competitors });
    });

    it("decides its label, and joining it changes nothing: AI chat's", async () => {
      const jobId = startBrandPerfJob(opts, { scope: "example.com", via: CHAT });
      assert.deepEqual([(await start()).jobId, (await start()).joined], [jobId, true]);
      paidStarts[0].finish();
      await soon();
      assert.deepEqual([paidStarts.length, history.rows.length, history.rows[0].scope], [1, 1, "example.com"]);
      assert.match(history.rows[0].subtitle ?? "", / · AI chat$/);
      assert.deepEqual(history.rows[0].meta, { via: "ai-chat", conversationId: "c1", jobId, competitors: BASE.competitors });
      assert.equal(getBrandPerfJob(jobId)?.reportId, history.rows[0].id);
    });
  });

  describe("the free reads", () => {
    it("only ever show a property its own Brain's jobs, newest first, and never start one", async () => {
      const mine = await start();
      const other = await start({ property: "sc-domain:other.example" });
      const newer = await start({ competitors: [] });
      const list = async (property?: string) => (await ask("GET", `${API}/running`, { property })).json.jobs.map((j: { id: string }) => j.id);
      assert.deepEqual(await list("sc-domain:example.com"), [newer.jobId, mine.jobId]);
      assert.deepEqual(await list("https://other.example/"), [other.jobId]);
      assert.deepEqual(await list(""), []);
      const [job] = (await ask("GET", `${API}/running`, { property: "sc-domain:other.example" })).json.jobs;
      assert.deepEqual(job.choices, { domain: BASE.domain, brand: BASE.brand, competitors: BASE.competitors, locationName: BASE.locationName, languageCode: BASE.languageCode });

      assert.deepEqual([(await statusOf(mine.jobId, "sc-domain:other.example")).json.error, (await statusOf(mine.jobId, "")).code], ["other_property", 404]);
      assert.equal((await statusOf(mine.jobId, "http://example.com/")).json.status, "running");
      assert.equal((await statusOf(mine.jobId)).json.status, "running", "as before, without a property");
      paidStarts[0].finish();
      await soon();
      assert.deepEqual(await list("sc-domain:example.com"), [newer.jobId], "a finished one isn't running");
      assert.equal(paidStarts.length, 3);
    });

    it("use the property the page names, not the cookie, which may still be another's", async () => {
      cookie.value = "sc-domain:other.example";
      const named = await start();
      assert.deepEqual((await ask("GET", `${API}/running`, { property: BASE.property })).json.jobs.map((j: { id: string }) => j.id), [named.jobId]);
      // An older page names none, so it's the cookie's, as before.
      const older = await start({ property: undefined });
      assert.notEqual(older.jobId, named.jobId);
      assert.deepEqual((await ask("GET", `${API}/running`, { property: "" })).json.jobs, [], "no property selected isn't the cookie's, which has one running");
      assert.deepEqual((await ask("GET", `${API}/running`)).json.jobs.map((j: { id: string }) => j.id), [older.jobId]);
      for (const paid of paidStarts) paid.finish();
      await soon();
      assert.deepEqual(history.rows.map((r) => r.scope).sort(), ["example.com", "other.example"]);
    });

    it("find a job's own saved report after the app restarts, and nobody else's", async () => {
      const first = await start();
      paidStarts[0].finish({ insight: "The first" });
      await soon();
      // The same thing again with other competitors: it's newer, and it's what Analyze would open.
      await start({ competitors: ["Camp Notes"] });
      paidStarts[1].finish({ insight: "The second" });
      await soon();
      const unfinished = await start({ competitors: [] });
      restartApp();
      const { json } = await statusOf(first.jobId, BASE.property);
      assert.deepEqual([json.status, json.report.insight, json.competitors, json.reportId], ["done", "The first", BASE.competitors, history.rows[1].id]);
      assert.ok(json.savedAt);
      assert.deepEqual([(await statusOf(first.jobId, "sc-domain:other.example")).code, (await statusOf(unfinished.jobId)).json.error, (await statusOf("")).json.error], [404, "unknown_job", "unknown_job"]);
      assert.equal(paidStarts.length, 3);
    });

    it("say which competitors a saved report used, or that nobody knows", async () => {
      const look = async () => (await ask("GET", `${API}/job`, { property: BASE.property, domain: BASE.domain, brand: BASE.brand })).json.competitors;
      await start({ competitors: [] });
      paidStarts[0].finish();
      await soon();
      assert.deepEqual(await look(), [], "it found its own");
      for (const meta of [null, {}, { via: "ai-chat" }, { competitors: "Peak Gear" }, { competitors: [1] }]) {
        history.rows[0].meta = meta;
        assert.equal(await look(), null, JSON.stringify(meta));
      }
    });

    it("aside, a request with no domain starts nothing", async () => {
      assert.equal((await ask("POST", `${API}/job`, { ...BASE, domain: "  " })).code, 400);
      assert.deepEqual([paidStarts.length, asked.length], [0, 1]);
    });
  });
});
