// Saved Brand Performance reports, and ones that are paid for but not saved yet, on a REAL History (PGlite
// and its temporary store) and a real folder, all in this run's own temporary data folder. Before anyone
// pays, "nothing is saved" must be true, not a database error. Each DataForSEO request is made up and
// counted: one report makes 14 (it names its competitor, and no AI model is set up).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { bufferDelete, bufferInsert, bufferList } from "@/lib/history/buffer";
import { findHistoryEntry, saveHistory } from "@/lib/history/store";
import type { PendingHistoryRow } from "@/lib/history/types";
import { demoBrandPerfReport } from "@/lib/geo/brandperf-demo";
import { getTrackedBrandPerfJob, joinableBrandPerfJob, saveBrandPerfJob, startBrandPerfJob } from "@/lib/geo/brandperf-jobs";
import { SavedUnavailable, savedByJob, savedElsewhere, savedReports, savedReportsOfSite } from "@/lib/geo/brandperf-saved";
import { ingestBacklog } from "@/lib/brain/ingest";

const { pg } = await import("@/lib/db/pg");
const db = (await pg())!;
assert.ok(db, "PGlite should start in the temporary folder");

const G = globalThis as unknown as { __seofyPg?: unknown; __seofyBuf?: { prepare: (sql: string) => unknown }; __seofyBrandPerfJobs?: unknown; __rnBrandPerfKept?: unknown };
/** The real database, whatever a test does to the app's. */
const query = db.query.bind(db) as (...args: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
const connect = db.connect.bind(db);
/** What a test does with each statement the app sends, alone or on a connection of its own. `run` sends it. */
type Meddle = (sql: string, run: () => Promise<unknown>) => Promise<unknown>;
let meddle: Meddle | null = null;
const setMeddle = (next: Meddle | null) => void (meddle = next);
const sent = (sql: string, run: () => Promise<unknown>) => (meddle ? meddle(sql, run) : run());
Object.assign(db, {
  query: (sql: string, params?: unknown[]) => sent(sql, () => query(sql, params)),
  connect: async () => {
    const conn = await connect();
    return { query: (sql: string, params?: unknown[]) => sent(sql, () => conn.query(sql, params)), release: () => conn.release() };
  },
});
const SAVES = /^\s*INSERT INTO history\b/;
const down: Meddle = async () => {
  throw new Error("the database is down");
};
/** Writing a row fails, but reading works. */
const cantWrite: Meddle = async (sql, run) => {
  if (SAVES.test(sql)) throw new Error("the disk is full");
  return run();
};

const KEY = "shop.test::trail::united states::en";
const HERE = "shop.test";
const reportWith = (insight: string, over: Record<string, unknown> = {}) => ({ ...demoBrandPerfReport("shop.test", "Trail", "United States", "en", "2026-11-24T09:00:00.000Z"), demo: false, insight, ...over });
let made = 0;
const row = (insight: string, over: Partial<PendingHistoryRow> = {}): PendingHistoryRow => ({
  id: `kept-${++made}`, tool: "brandperf", query: KEY, engine: null, location: "United States", language: "en", title: "Trail", subtitle: null,
  data: JSON.stringify({ report: reportWith(insight) }), createdAt: new Date(Date.UTC(2026, 10, 1) + made * 60_000).toISOString(), dedupe: false, scope: HERE, meta: null, ...over,
});
/** Writes a row as History does. */
const insert = (r: PendingHistoryRow) =>
  query(
    "INSERT INTO history (id, tool, query, engine, location, language, title, subtitle, data, created_at, scope, meta) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb) ON CONFLICT (id) DO NOTHING",
    [r.id, r.tool, r.query, r.engine, r.location, r.language, r.title, r.subtitle, r.data, r.createdAt, r.scope, r.meta],
  );
const insights = async (found: ReturnType<typeof savedReports>) => (await found).map((saved) => saved.report.insight);
const rowsInDb = async () => Number((await query("SELECT COUNT(*) AS n FROM history WHERE tool = 'brandperf'")).rows[0].n);

/** Saving hands a report to the Brain on a timer, so wait until that's done before anything is cleared. */
async function brainDone(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (let i = 0; i < 200 && ingestBacklog() > 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
}
const keptFolder = () => path.join(String(process.env.SEOFY_DATA_DIR), "brandperf-unsaved");
const restart = () => {
  delete G.__seofyBrandPerfJobs;
  delete G.__rnBrandPerfKept;
};

describe("Brand Performance's saved and kept reports", () => {
  beforeEach(() => setMeddle(null));
  afterEach(async () => {
    setMeddle(null);
    await brainDone();
    for (const waiting of bufferList()) bufferDelete(waiting.id);
    for (const table of ["history", "brain_edges", "brain_nodes"]) await query(`DELETE FROM ${table}`);
    restart();
    if (fs.existsSync(keptFolder())) for (const name of fs.readdirSync(keptFolder())) fs.unlinkSync(path.join(keptFolder(), name));
  });
  after(() => db.end());

  describe("looking for saved reports", () => {
    it("finds only this Brain's, newest first, and passes over ones it can't read", async () => {
      for (const r of [
        row("Ours, older"), row("Ours"), row("Another property's", { scope: "other.test" }), row("Nobody's", { scope: "" }), row("A folder's", { scope: "shop.test/blog" }),
        row("Another brand", { query: "shop.test::other::united states::en" }), row("Another tool's", { tool: "aivis" }),
        row("", { data: "{}" }), row("", { data: JSON.stringify({ report: reportWith("A sample", { demo: true }) }) }), row("", { data: JSON.stringify({ report: { brand: "Old" } }) }),
      ])
        await insert(r);
      assert.deepEqual(await insights(savedReports(KEY, HERE, 5)), ["Ours", "Ours, older"]);
      assert.deepEqual(await insights(savedReports(KEY, "sc-domain:shop.test")), ["Ours"], "however its property is written");
      assert.deepEqual([await insights(savedReports(KEY, "other.test")), await insights(savedReports(KEY, "")), await insights(savedReports(KEY, "new.test"))], [["Another property's"], ["Nobody's"], []]);
      assert.deepEqual([await savedElsewhere(KEY, HERE), await savedElsewhere("shop.test::other::united states::en", HERE), await savedElsewhere("shop.test::other::united states::en", "new.test")], [true, false, true]);
    });

    it("finds a site's reports in one Brain, whatever the brand, but not a similar site's", async () => {
      for (const r of [row("Trail"), row("Other brand", { query: "shop.test::other::canada::fr" }), row("Not ours", { scope: "other.test" }), row("Longer", { query: "shop.test.evil::trail::x::en" }), row("Wildcard", { query: "shopXtest::trail::x::en" })]) await insert(r);
      assert.deepEqual(await insights(savedReportsOfSite("shop.test", HERE, 9)), ["Other brand", "Trail"]);
      assert.deepEqual(await insights(savedReportsOfSite("%", HERE, 9)), []);
    });

    it("finds the report a job saved, with its Brain", async () => {
      await insert(row("The job's", { meta: JSON.stringify({ jobId: "job-1", competitors: ["Peak Gear"] }), scope: "other.test" }));
      await insert(row("Another job's", { meta: JSON.stringify({ jobId: "job-2" }) }));
      const found = await savedByJob("job-1");
      assert.deepEqual([found?.report.insight, found?.scope, found?.meta], ["The job's", "other.test", { jobId: "job-1", competitors: ["Peak Gear"] }]);
      assert.deepEqual([await savedByJob("job-3"), await savedByJob("")], [null, null]);
    });

    it("finds one that's still waiting to go into the database", async () => {
      setMeddle(cantWrite);
      await insert(row("In the database"));
      bufferInsert(row("Still waiting", { meta: JSON.stringify({ jobId: "job-9" }) }));
      bufferInsert(row("Another property's, still waiting", { scope: "other.test" }));
      assert.deepEqual(await insights(savedReports(KEY, HERE, 5)), ["Still waiting", "In the database"]);
      assert.equal((await savedByJob("job-9"))?.report.insight, "Still waiting");
      assert.equal(await savedElsewhere(KEY, HERE), true);
      assert.deepEqual(await insights(savedReportsOfSite("shop.test", "other.test")), ["Another property's, still waiting"]);
    });

    it("finds one that moves into the database while it's looking", async () => {
      const moving = row("Moving");
      bufferInsert(moving);
      let moved = false;
      setMeddle(async (sql, run) => {
        if (SAVES.test(sql)) throw new Error("busy");
        const answer = await run();
        // Right after the database has answered without it, it's written there and stops waiting.
        if (/FROM history/.test(sql) && !moved) {
          moved = true;
          await insert(moving);
          bufferDelete(moving.id);
        }
        return answer;
      });
      assert.deepEqual(await insights(savedReports(KEY, HERE)), ["Moving"]);
      assert.equal(moved, true);
    });

    it("never says there's none when it can't tell, although History's own lookup does", async () => {
      await insert(row("Ours", { meta: JSON.stringify({ jobId: "job-1" }) }));
      const looks = [() => savedReports(KEY, HERE), () => savedReportsOfSite("shop.test", HERE), () => savedElsewhere(KEY, "new.test"), () => savedByJob("job-1")];
      setMeddle(down);
      assert.equal(await findHistoryEntry("brandperf", KEY), null, "this is how people were charged again");
      for (const look of looks) await assert.rejects(look(), SavedUnavailable);
      setMeddle(null);

      const open = G.__seofyPg;
      G.__seofyPg = null;
      try {
        for (const look of looks) await assert.rejects(look(), SavedUnavailable, "the database didn't open");
      } finally {
        G.__seofyPg = open;
      }
      const buffer = G.__seofyBuf;
      G.__seofyBuf = { prepare: () => { throw new Error("the temporary store can't be read"); } };
      try {
        for (const look of looks) await assert.rejects(look(), SavedUnavailable, "the temporary store can't be read");
      } finally {
        G.__seofyBuf = buffer;
      }
      for (const look of looks) await look();
    });
  });

  describe("a paid report that can't be saved", () => {
    const LOGIN = { DATAFORSEO_USERNAME: "made-up", DATAFORSEO_PASSWORD: "made-up" };
    const refuse = (async (input: RequestInfo | URL) => {
      throw new Error(`unexpected request: ${String(input)}`);
    }) as typeof fetch;
    const PER_REPORT = 14;
    let paid = 0;
    before(() => void Object.assign(process.env, LOGIN));
    beforeEach(() => {
      paid = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        assert.match(String(input), /^https:\/\/api\.dataforseo\.com\//, "nothing else is asked, and this answer is made up");
        paid += 1;
        return new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{}] }] }), { status: 200 });
      }) as typeof fetch;
    });
    afterEach(() => void (globalThis.fetch = refuse));
    after(() => {
      for (const key of Object.keys(LOGIN)) delete process.env[key];
    });

    const OPTS = { domain: "shop.test", brand: "Trail", competitors: ["Peak Gear"] };
    const finished = async (id: string) => {
      for (let i = 0; i < 400 && getTrackedBrandPerfJob(id)?.status === "running"; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      const job = getTrackedBrandPerfJob(id)!;
      assert.equal(job.status, "done", job.error);
      return job;
    };
    /** Neither the database nor the temporary store can be written. `written`: the database did write it, but said it didn't. */
    async function failingSaves<T>(work: () => Promise<T>, written = false): Promise<T> {
      bufferList(); // It's opened the first time it's used.
      const buffer = G.__seofyBuf!;
      G.__seofyBuf = { prepare: (sql) => { if (/INSERT/.test(sql)) throw new Error("the disk is full"); return buffer.prepare(sql); } };
      let writing = false;
      setMeddle(async (sql, run) => {
        if (SAVES.test(sql)) {
          if (!written) throw new Error("the disk is full");
          writing = true;
        }
        const answer = await run();
        if (writing && /^\s*COMMIT\b/.test(sql)) {
          writing = false;
          throw new Error("the database's answer was lost");
        }
        return answer;
      });
      try {
        return await work();
      } finally {
        G.__seofyBuf = buffer;
        setMeddle(null);
      }
    }

    it("is saved the usual way when it can be, and nothing is kept", async () => {
      const job = await finished(startBrandPerfJob(OPTS, { scope: HERE }));
      assert.deepEqual([paid, await rowsInDb(), fs.readdirSync(keptFolder())], [PER_REPORT, 1, []]);
      assert.equal((await savedReports(KEY, HERE))[0].id, job.reportId);
      assert.deepEqual((await savedByJob(job.id))?.meta, { jobId: job.id, competitors: ["Peak Gear"] });
    });

    it("goes to the temporary store when only the database fails, as before, and is found there", async () => {
      setMeddle(cantWrite);
      const job = await finished(startBrandPerfJob(OPTS, { scope: HERE }));
      assert.equal((await savedReports(KEY, HERE))[0].id, job.reportId);
      setMeddle(null);
      assert.deepEqual([(await savedReports(KEY, HERE))[0].id, await rowsInDb(), paid], [job.reportId, 1, PER_REPORT]);
    });

    it("survives a restart, is never paid for again, and is saved once, for free", async () => {
      const id = startBrandPerfJob(OPTS, { scope: HERE });
      const job = await failingSaves(() => finished(id));
      assert.deepEqual([job.reportId, await rowsInDb(), paid], [undefined, 0, PER_REPORT]);
      restart();
      assert.equal(joinableBrandPerfJob(OPTS, HERE)?.id, id);
      assert.equal(joinableBrandPerfJob(OPTS, "other.test"), null);
      for (const opts of [OPTS, { ...OPTS, competitors: [" Peak Gear ", "peak gear", "Trail"] }]) assert.equal(startBrandPerfJob(opts, { scope: HERE }), id);
      await assert.rejects(saveBrandPerfJob(id, "other.test"), /other_property/);
      await assert.rejects(failingSaves(() => saveBrandPerfJob(id, HERE)), /disk is full/);
      const saved = await Promise.all([1, 2, 3].map(() => saveBrandPerfJob(id, HERE)));
      assert.deepEqual([new Set(saved).size, await rowsInDb(), paid], [1, 1, PER_REPORT]);
      assert.deepEqual([(await savedReports(KEY, HERE))[0].id, joinableBrandPerfJob(OPTS, HERE), fs.readdirSync(keptFolder())], [saved[0], null, []]);
      restart();
      assert.equal(await saveBrandPerfJob(id, HERE), saved[0], "saving it again finds the same one");
      await assert.rejects(saveBrandPerfJob(id, "other.test"), /not_kept/, "another property isn't told about it");
      assert.deepEqual([await rowsInDb(), paid], [1, PER_REPORT]);
    });

    it("is saved once when the first save worked but said it failed, even after a restart", async () => {
      for (const closed of [false, true]) {
        const id = startBrandPerfJob({ ...OPTS, brand: `Trail ${closed}` }, { scope: HERE });
        await failingSaves(() => finished(id), true);
        const before = await rowsInDb();
        if (closed) restart();
        // It can't look for it, so it doesn't save it either.
        setMeddle(down);
        await assert.rejects(saveBrandPerfJob(id, HERE), SavedUnavailable);
        setMeddle(null);
        assert.equal(fs.readdirSync(keptFolder()).length, 1);
        assert.equal(await saveBrandPerfJob(id, HERE), (await savedByJob(id))?.id);
        assert.deepEqual([await rowsInDb(), fs.readdirSync(keptFolder())], [before, []]);
      }
      assert.deepEqual([await rowsInDb(), paid], [2, 2 * PER_REPORT]);
    });

    it("leaves nothing half-written behind, and only its owner can read the file", async () => {
      const id = startBrandPerfJob(OPTS, { scope: HERE });
      await failingSaves(() => finished(id));
      assert.deepEqual(fs.readdirSync(keptFolder()), [`${id}.json`]);
      assert.equal(fs.statSync(path.join(keptFolder(), `${id}.json`)).mode & 0o777, 0o600);
    });

    it("isn't kept when it's only the sample", async () => {
      for (const key of Object.keys(LOGIN)) delete process.env[key];
      try {
        const job = await finished(startBrandPerfJob(OPTS, { scope: HERE }));
        assert.equal(job.report?.demo, true);
        assert.deepEqual([paid, await rowsInDb(), joinableBrandPerfJob(OPTS, HERE)], [0, 0, null]);
      } finally {
        Object.assign(process.env, LOGIN);
      }
    });
  });

  it("uses a real History: what it saves is what History reads", async () => {
    const id = await saveHistory({ tool: "brandperf", query: KEY, data: { report: reportWith("Saved by History") }, dedupe: false, scope: HERE });
    assert.deepEqual([(await findHistoryEntry("brandperf", KEY, null, HERE))?.id, (await savedReports(KEY, HERE))[0].id], [id, id]);
  });
});
