// The internal-links job: it's only done once its save has ended, or taken too long, and it says exactly
// what was saved. So its page, AI chat and a scheduled crawl all show their own crawl, never another of
// the same site, and never say it was saved when it wasn't. Each save waits until the test ends it.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import type { Pg } from "@/lib/db/pg";
import type { IlBuiltMap } from "@/lib/internal-links/build";
import { SAVE_LIMIT_MS, findRunningAnalysis, getJob, startAnalysis } from "@/lib/internal-links/jobs";
import { saveRun } from "@/lib/internal-links/store";
import { setToolServiceOverrides } from "@/lib/ai/tools/services";
import { runTool } from "@/lib/ai/tools/registry";
import type { ToolContext, ToolResult } from "@/lib/ai/tools/types";
import { runScheduledTask } from "@/lib/schedule/tasks";
import type { ScheduleRecord } from "@/lib/schedule/types";
import { crawls, recorded } from "./fakes/crawl";
import { empty, ours, query } from "./fakes/db";
import { use } from "./fakes/pg";
import { account } from "./fakes/service";
import * as saved from "../saved/route";
import * as status from "../status/route";

const MINE = "sc-domain:mine.example";
const OTHER = "sc-domain:other.example";

/** A crawl told apart from the others by its number of orphans. */
const mapWith = (orphans: number, property = MINE): IlBuiltMap =>
  ({
    property,
    generatedAt: "2026-12-01T09:00:00.000Z",
    pages: [],
    edges: [],
    suggestions: [],
    stats: { pages: 100, indexedPages: 90, contextualLinks: 300, orphans, avgInlinks: 3, opportunities: 7, weakPages: 2 },
  }) as unknown as IlBuiltMap;

interface Status {
  status: string;
  phase: string;
  done: number;
  total: number;
  error: string | null;
  map: IlBuiltMap | null;
  runId: string | null;
  saved: string;
}

describe("the internal-links job", () => {
  let db: Pg;
  /** Saves waiting for the test. */
  let waiting: { end(): void; fail(message: string): void }[] = [];
  let hold = false;
  let logged: string[] = [];

  before(async () => {
    await empty();
    db = {
      query: (text: string, params?: unknown[]) =>
        hold && /INSERT INTO il_runs/.test(text)
          ? new Promise((resolve, reject) => waiting.push({ end: () => resolve(query(text, params)), fail: (message) => reject(new Error(message)) }))
          : query(text, params),
    } as unknown as Pg;
    mock.method(console, "error", (...args: unknown[]) => ours(logged)(...args));
  });
  // Ends everything the test started, and it runs after one that failed too. Otherwise a crawl, a held
  // save or its time limit could outlast it, and a schedule could follow the job for hours.
  afterEach(async () => {
    hold = false;
    for (const crawl of crawls) crawl.fail("the test is over");
    for (const save of waiting.splice(0)) save.fail("the test is over");
    mock.timers.reset();
    await turns();
    forgetJobs();
  });
  /** A failed test can leave a job running. The next would join it, and a wait for it would never end. */
  const forgetJobs = () => (globalThis as typeof globalThis & { __seofyIlJobs?: Map<string, unknown> }).__seofyIlJobs?.clear();
  /** Saves are put in order by time, and two close together can have the same one. */
  const aMoment = () => new Promise((r) => setTimeout(r, 5));
  after(() => {
    forgetJobs();
    setToolServiceOverrides(null);
    mock.timers.reset();
    mock.restoreAll();
  });
  beforeEach(async () => {
    mock.timers.reset();
    forgetJobs();
    use(async () => db);
    hold = false;
    await empty();
    await saveRun(MINE, "gsc", mapWith(1)); // an older crawl, which must never pass for a new one
    await query("UPDATE il_runs SET created_at = now() - interval '1 hour'");
    hold = true;
    waiting = [];
    logged = [];
    crawls.length = 0;
    recorded.length = 0;
    Object.assign(account, { sites: [MINE, OTHER], unchecked: false });
    setToolServiceOverrides({ sleep: async () => void (await new Promise((r) => setImmediate(r))), pollMs: 1 } as never);
  });

  /** Waits for something to happen, with no timers. */
  async function until(what: string, happened: () => unknown) {
    for (let i = 0; i < 5000; i++) {
      if (happened()) return;
      await new Promise((r) => setImmediate(r));
    }
    assert.fail(`never happened: ${what}`);
  }
  const turns = async (n = 50) => {
    for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
  };

  const ask = async (id: string) => (await (await status.GET(new NextRequest(`http://localhost:7171/api/internal-links/status?id=${id}`))).json()) as Status;
  /** What a reload shows: the crawl in the address, or the site's latest without one. */
  async function reload(at: { id: string } | { property: string }) {
    const res = await saved.GET(new NextRequest(`http://localhost:7171/api/internal-links/saved?${new URLSearchParams(at)}`));
    assert.equal(res.status, 200);
    return ((await res.json()) as { map: IlBuiltMap | null }).map?.stats.orphans ?? null;
  }

  /** Starts a crawl that finds this many orphans, and ends the crawling. Its save is left waiting. */
  async function crawled(orphans: number, property = MINE): Promise<string> {
    const id = startAnalysis(property, "sitemap");
    const before = waiting.length;
    crawls[crawls.length - 1].finish(mapWith(orphans, property));
    await until("the save starts", () => waiting.length > before);
    return id;
  }
  const isDone = (id: string) => until("the job is done", () => getJob(id)?.status === "done");

  const chat = (siteUrl = MINE): ToolContext =>
    ({ siteUrl, property: siteUrl.replace("sc-domain:", ""), demo: false, scope: siteUrl.replace("sc-domain:", ""), conversationId: "c", runId: "r" }) as ToolContext;
  /** For 5 seconds at most (its shortest), so a job that never ends fails its test and not the whole run. */
  const wait = (id: string, ctx = chat()) => runTool("job_wait", { job_id: id, kind: "internal_links", max_wait_sec: 5 }, ctx);
  const read = (args: object, ctx = chat()) => runTool("internal_links", args as Record<string, unknown>, ctx);
  const words = (r: ToolResult) => `${r.summary.headline}. ${r.summary.note ?? ""}`;
  const linkTo = (id: string | null | undefined) => `/seo/internal-links?tab=overview&run=${id}`;
  /** Every way of saying it was saved. "NOT be saved", "whether it was saved isn't known" and "don't say it was saved" aren't. */
  const claimsSaved = /(^|[.;] )It was saved|, now saved|the analysis saved/;

  /* ── the save ── */

  it("slow | stays running while its save does, and is done with that run's id", async () => {
    const id = await crawled(5);
    await turns();
    const during = await ask(id);
    assert.deepEqual([during.status, during.map, during.runId, during.saved], ["running", null, null, "unknown"]);
    assert.equal(findRunningAnalysis(MINE)?.id, id, "still joined, not started again");
    waiting[0].end();
    await isDone(id);
    const now = await ask(id);
    assert.equal(now.saved, "yes");
    assert.ok(now.runId);
    assert.equal(now.map?.stats.orphans, 5);
    assert.equal(findRunningAnalysis(MINE), null);
    assert.equal(await reload({ id: now.runId! }), 5, "a reload shows it");
    assert.deepEqual(recorded, [{ property: MINE, runId: now.runId }], "the Brain has it once, as that run");
  });

  it("progress | the save is a step of its own, with nothing counted", async () => {
    const id = startAnalysis(MINE, "sitemap");
    crawls[0].progress("Crawling pages (links + content)", 10, 10);
    const crawling = await ask(id);
    assert.deepEqual([crawling.phase, crawling.done, crawling.total], ["Crawling pages (links + content)", 10, 10]);
    crawls[0].finish(mapWith(5));
    await until("the save starts", () => waiting.length);
    const saving = await ask(id);
    assert.deepEqual([saving.phase, saving.done, saving.total], ["Saving", 0, 0]);
    waiting[0].end();
    await isDone(id);
  });

  it("failed | keeps the result, and says it wasn't saved", async () => {
    const id = await crawled(5);
    waiting[0].fail("disk full at /home/alex/pgdata");
    await isDone(id);
    const now = await ask(id);
    assert.deepEqual([now.saved, now.runId, now.error, now.map?.stats.orphans], ["no", null, null, 5]);
    assert.equal(logged.length, 1, "it's logged");
    assert.ok(!JSON.stringify(now).includes("pgdata"), "never sent");
    assert.equal(await reload({ property: MINE }), 1, "a reload has only the older one");
  });

  it("no database | keeps the result, and says it wasn't saved", async () => {
    use(async () => null);
    const id = startAnalysis(MINE, "sitemap");
    crawls[0].finish(mapWith(5));
    await isDone(id);
    const now = await ask(id);
    assert.deepEqual([now.saved, now.runId, now.map?.stats.orphans], ["no", null, 5]);
  });

  it("stuck | is done after the limit, with its result, and doesn't say either way", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const id = await crawled(5);
    mock.timers.tick(SAVE_LIMIT_MS - 1);
    await turns();
    assert.equal((await ask(id)).status, "running");
    mock.timers.tick(1);
    await isDone(id);
    const now = await ask(id);
    assert.deepEqual([now.saved, now.runId, now.map?.stats.orphans], ["unknown", null, 5]);
    assert.equal(findRunningAnalysis(MINE), null, "a new crawl can start");
    assert.equal(await reload({ property: MINE }), 1);
  });

  for (const [how, end, expected] of [
    ["saves after all", (w: (typeof waiting)[number]) => w.end(), "yes"],
    ["fails after all", (w: (typeof waiting)[number]) => w.fail("gone"), "no"],
  ] as const) {
    it(`late | a save past the limit that ${how} updates the same job`, async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const id = await crawled(5);
      mock.timers.tick(SAVE_LIMIT_MS);
      await isDone(id);
      assert.equal((await ask(id)).saved, "unknown");
      end(waiting[0]);
      await until("the job knows", () => getJob(id)?.saved !== "unknown");
      const now = await ask(id);
      assert.deepEqual([now.status, now.saved, now.map?.stats.orphans], ["done", expected, 5]);
      assert.equal(!!now.runId, expected === "yes");
      assert.equal(await reload(now.runId ? { id: now.runId } : { property: MINE }), expected === "yes" ? 5 : 1);
      assert.equal(recorded.length, 1, "the Brain has it once");
    });
  }

  it("two crawls | of one site each have their own id, whichever ends first", async () => {
    const first = startAnalysis(MINE, "sitemap");
    const second = startAnalysis(MINE, "gsc");
    const [a, b] = [...crawls];
    b.finish(mapWith(22));
    await until("the second's save starts", () => waiting.length === 1);
    waiting[0].end();
    await isDone(second);
    await aMoment();
    a.finish(mapWith(11));
    await until("the first's save starts", () => waiting.length === 2);
    waiting[1].end();
    await isDone(first);
    const [one, two] = [await ask(first), await ask(second)];
    assert.notEqual(one.runId, two.runId);
    assert.deepEqual([await reload({ id: one.runId! }), await reload({ id: two.runId! })], [11, 22]);
    assert.equal(await reload({ property: MINE }), 11, "so the newest isn't the second's");
  });

  it("a failed crawl | saves nothing, and says so as before", async () => {
    const id = startAnalysis(MINE, "sitemap");
    crawls[0].fail("Sitemap: could not load URLs");
    await until("it ends", () => getJob(id)?.status === "error");
    const now = await ask(id);
    assert.deepEqual([now.error, now.map, now.runId, now.saved, waiting.length], ["Sitemap: could not load URLs", null, null, "unknown", 0]);
  });

  it("old callers | get everything they did, and two new fields", async () => {
    const id = await crawled(5);
    waiting[0].end();
    await isDone(id);
    assert.deepEqual(Object.keys(await ask(id)).sort(), ["done", "error", "map", "phase", "runId", "saved", "status", "total"]);
    assert.equal((await status.GET(new NextRequest("http://localhost:7171/api/internal-links/status?id=nope"))).status, 404);
  });

  /* ── AI chat ── */

  it("AI chat | waits for the save, then links to that crawl and reads it", async () => {
    const id = await crawled(5);
    let polls = 0;
    setToolServiceOverrides({
      sleep: async () => {
        if (++polls === 3) waiting[0].end();
        await new Promise((r) => setImmediate(r));
      },
      pollMs: 1,
    } as never);
    const done = await wait(id);
    assert.ok(polls >= 3, "it waited");
    const runId = getJob(id)!.runId;
    assert.deepEqual(done.raw, { jobId: id, runId, saved: "yes" });
    assert.equal(done.summary.link?.href, linkTo(runId));
    assert.match(words(done), claimsSaved);
    const mine = await read({ job_id: id });
    assert.match(mine.summary.headline, / 5 orphans /);
    assert.equal(mine.summary.link?.href, linkTo(runId));
  });

  it("AI chat | never says a crawl was saved when it wasn't, and still reads it", async () => {
    const id = await crawled(5);
    waiting[0].fail("gone");
    const done = await wait(id);
    assert.deepEqual(done.raw, { jobId: id, runId: null, saved: "no" });
    assert.match(words(done), /could NOT be saved/);
    const mine = await read({ job_id: id });
    assert.match(mine.summary.headline, / 5 orphans /, "not the older one");
    assert.match(words(mine), /could NOT be saved/);
    for (const r of [done, mine]) {
      assert.doesNotMatch(words(r), claimsSaved);
      assert.equal(r.summary.link, undefined, "there's nothing to open");
    }
  });

  it("AI chat | doesn't say either way while it isn't known, and knows when asked again", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const id = await crawled(5);
    mock.timers.tick(SAVE_LIMIT_MS);
    const done = await wait(id);
    const mine = await read({ job_id: id });
    assert.deepEqual(done.raw, { jobId: id, runId: null, saved: "unknown" });
    for (const r of [done, mine]) {
      assert.match(words(r), /isn't known yet, so don't say it was/);
      assert.doesNotMatch(words(r), claimsSaved);
      assert.equal(r.summary.link, undefined);
    }
    waiting[0].end();
    await until("the job knows", () => getJob(id)?.saved === "yes");
    assert.equal((await wait(id)).summary.link?.href, linkTo(getJob(id)!.runId));
  });

  it("AI chat | reads its own crawl when another of the same site is newer", async () => {
    const mine = startAnalysis(MINE, "sitemap");
    const other = startAnalysis(MINE, "gsc");
    const [a, b] = [...crawls];
    a.finish(mapWith(11));
    await until("its save starts", () => waiting.length === 1);
    waiting[0].end();
    await isDone(mine);
    await aMoment();
    b.finish(mapWith(22));
    await until("the other's save starts", () => waiting.length === 2);
    waiting[1].end();
    await isDone(other);
    const runId = getJob(mine)!.runId;
    assert.equal((await wait(mine)).summary.link?.href, linkTo(runId));
    const own = await read({ job_id: mine });
    assert.match(own.summary.headline, / 11 orphans /);
    assert.equal(own.summary.link?.href, linkTo(runId));
    assert.match((await read({})).summary.headline, / 22 orphans /, "with no job, it's the site's latest, as before");
  });

  it("AI chat | never reads another site's crawl, or a job that's gone or still running", async () => {
    const id = await crawled(5);
    assert.match((await read({ job_id: id })).summary.headline, /hasn't finished/);
    waiting[0].end();
    await isDone(id);
    for (const r of [await read({ job_id: id }, chat(OTHER)), await read({ job_id: "gone" })]) {
      assert.match(r.summary.headline, /^No internal-links crawl with that id for this site/);
      assert.doesNotMatch(JSON.stringify(r), /orphans/);
    }
  });

  /* ── a scheduled crawl ── */

  const scheduled = { id: "s", property: MINE, scope: "mine.example", kind: "internal_links", params: { source: "sitemap" } } as unknown as ScheduleRecord;
  for (const [what, end, says, opens] of [
    ["saved", (w: (typeof waiting)[number]) => w.end(), /opportunities$/, (id: string) => linkTo(getJob(id)!.runId)],
    ["not saved", (w: (typeof waiting)[number]) => w.fail("gone"), /it couldn't be saved$/, () => "/seo/internal-links"],
  ] as const) {
    it(`a schedule | waits for the save, and a crawl that was ${what} says so`, async () => {
      const outcome = runScheduledTask(scheduled);
      await until("it starts", () => crawls.length === 1);
      const id = findRunningAnalysis(MINE)!.id;
      crawls[0].finish(mapWith(5));
      await until("the save starts", () => waiting.length === 1);
      let ended = false;
      void outcome.then(() => (ended = true));
      await turns();
      assert.equal(ended, false, "still waiting for the save");
      end(waiting[0]);
      const result = await outcome;
      assert.equal(result.status, "done");
      assert.match(result.summary, says);
      assert.equal(result.href, opens(id));
    });
  }
});
