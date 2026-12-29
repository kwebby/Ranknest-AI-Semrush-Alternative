// The grid runner against a made-up DataForSEO (Live and queued) and an in-memory store: it saves the
// run before sending, keeps task ids the moment they're posted, collects by id or by tag, never sends a
// point twice, stops on a payment refusal without charging the rest, and after a restart carries on
// collecting queued work for free while Live work in flight is marked as maybe charged.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { CENTER, YOU, mapsResult } from "./fixtures";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-local-grid-"));
process.env.SEOFY_DATA_DIR = scratch;
after(() => rmSync(scratch, { recursive: true, force: true }));

const runner = await import("../runner");
const { isOwned } = await import("../../paid");
type Run = { id: string; businessId: string; kind: string; label: string; status: string; cost: number | null; data: any; note: string | null; summary: any; createdAt: string; finishedAt: string | null };

function memoryStore() {
  const runs = new Map<string, Run>();
  const writes: { id: string; snapshot: string }[] = [];
  let n = 0;
  return {
    runs,
    writes,
    startRun: async (businessId: string, kind: string, label: string, data: unknown) => {
      const run: Run = { id: `run-${++n}`, businessId, kind, label, status: "running", cost: null, data: JSON.parse(JSON.stringify(data)), note: null, summary: null, createdAt: new Date().toISOString(), finishedAt: null };
      runs.set(run.id, run);
      writes.push({ id: run.id, snapshot: JSON.stringify(run.data) });
      return { ...run } as never;
    },
    updateRun: async (id: string, patch: Record<string, unknown>) => {
      const run = runs.get(id);
      if (!run) return null;
      if (patch.data !== undefined) {
        run.data = JSON.parse(JSON.stringify(patch.data));
        writes.push({ id, snapshot: JSON.stringify(run.data) });
      }
      for (const k of ["cost", "note", "status", "summary"] as const) if (patch[k] !== undefined) (run as any)[k] = patch[k];
      if (patch.status && patch.status !== "running") run.finishedAt ??= new Date().toISOString();
      return { ...run } as never;
    },
    getRun: async (id: string) => (runs.has(id) ? ({ ...runs.get(id)! } as never) : null),
    runningRuns: async (kind: string) => [...runs.values()].filter((r) => r.kind === kind && r.status === "running").map((r) => ({ ...r, data: JSON.parse(JSON.stringify(r.data)) })) as never,
  };
}

const business = {
  id: "biz-1", property: "sc-domain:example.com", cid: YOU, placeId: null, name: "Bright Smile Dental", category: "Dentist", categories: ["Dentist"], address: null, city: "Austin", region: "TX",
  countryCode: "US", lat: CENTER.lat, lng: CENTER.lng, rating: 4.8, reviews: 312, phone: null, url: null, domain: "brightsmile.example", claimed: true, photos: 10, priceLevel: null,
  openNow: null, locationName: "United States", keywords: ["dentist"], watched: [], prompts: [], createdAt: "", updatedAt: "",
};

const coordOf = (payload: Record<string, unknown>) => String(payload.location_coordinate).split(",").map(Number);
const fast = { sleep: async () => undefined, pollMs: [0], directAfterMs: 60_000, giveUpMs: 3_600_000, now: () => Date.now() };

describe("Live scans", () => {
  it("sends each point once, at most 6 at a time, saves as answers come, and summarises", async () => {
    const store = memoryStore();
    let flying = 0, most = 0;
    const sent: string[] = [];
    runner.setGridTestDeps({
      ...fast,
      store: store as never,
      live: async (pathname, payload) => {
        assert.equal(pathname, "/serp/google/maps/live/advanced");
        sent.push(String(payload.location_coordinate));
        flying++;
        most = Math.max(most, flying);
        await new Promise((r) => setTimeout(r, 2));
        flying--;
        const [lat, lng] = coordOf(payload);
        return { statusCode: 20000, statusMessage: "Ok.", cost: 0.002, result: mapsResult(lat, lng) };
      },
    });
    const { run, finished } = await runner.startGridRun({ business, keyword: "dentist", size: 5, radiusKm: 3, shape: "square", queue: "live", languageCode: "en", approved: 0.05 });
    assert.equal(store.writes[0].id, run.id, "the run is written before anything is sent");
    assert.equal(JSON.parse(store.writes[0].snapshot).points.every((p: { status: string }) => p.status === "pending"), true);
    assert.ok(isOwned(run.id), "a worker owns it while it runs");
    await finished;
    assert.ok(!isOwned(run.id));
    const saved = store.runs.get(run.id)!;
    assert.equal(sent.length, 25);
    assert.equal(new Set(sent).size, 25, "no point is sent twice");
    assert.ok(most <= runner.LIVE_CONCURRENCY && most > 1, `at most ${runner.LIVE_CONCURRENCY} in flight (saw ${most})`);
    assert.equal(saved.status, "done");
    assert.equal(saved.cost, 0.05);
    assert.ok(saved.data.points.every((p: { status: string; cids: string[] }) => p.status === "done" && p.cids.length === 20));
    assert.equal(saved.summary.points, 25);
    assert.equal(saved.summary.keyword, "dentist");
    assert.ok(saved.summary.solv > 0 && saved.summary.solv <= 1);
    assert.ok(saved.data.places["22222222222222222222"], "competitors' places are kept");
    assert.equal(saved.data.places[YOU].name, "Bright Smile Dental");
    assert.equal("keywords" in saved.data.places[YOU], false, "only the place's fields, not the business's");
    assert.ok(store.writes.length > 3, "saved as answers came, not only at the end");
  });

  it("stops sending on a payment refusal and charges nothing for the rest", async () => {
    const store = memoryStore();
    let calls = 0;
    runner.setGridTestDeps({
      ...fast,
      concurrency: 1,
      store: store as never,
      live: async (_p, payload) => {
        calls++;
        if (calls === 3) throw new Error("dataforseo 402: Payment Required");
        const [lat, lng] = coordOf(payload);
        return { statusCode: 20000, statusMessage: "Ok.", cost: 0.002, result: mapsResult(lat, lng) };
      },
    });
    const { run, finished } = await runner.startGridRun({ business, keyword: "dentist", size: 3, radiusKm: 1, shape: "circle", queue: "live", languageCode: "en", approved: 0.02 });
    await finished;
    const saved = store.runs.get(run.id)!;
    assert.equal(calls, 3);
    const by = (s: string) => saved.data.points.filter((p: { status: string }) => p.status === s).length;
    assert.equal(by("done"), 2);
    assert.equal(by("skipped"), 7);
    assert.match(String(saved.note), /payment required/i);
    assert.match(String(saved.note), /nothing was charged/i);
    assert.equal(saved.status, "done", "what came back is kept");
  });

  it("marks a point that failed in flight as maybe charged, and a task error as failed", async () => {
    const store = memoryStore();
    let calls = 0;
    runner.setGridTestDeps({
      ...fast,
      concurrency: 1,
      store: store as never,
      live: async (_p, payload) => {
        calls++;
        if (calls === 1) throw new Error("The operation was aborted due to timeout");
        if (calls === 2) return { statusCode: 40501, statusMessage: "Invalid Field: 'keyword'.", cost: 0, result: [] };
        if (calls === 3) return { statusCode: 40102, statusMessage: "No Search Results.", cost: 0.002, result: [] };
        const [lat, lng] = coordOf(payload);
        return { statusCode: 20000, statusMessage: "Ok.", cost: 0.002, result: mapsResult(lat, lng) };
      },
    });
    const { run, finished } = await runner.startGridRun({ business, keyword: "dentist", size: 3, radiusKm: 1, shape: "square", queue: "live", languageCode: "en", approved: 0.02 });
    await finished;
    const pts = store.runs.get(run.id)!.data.points;
    assert.equal(pts[0].status, "failed");
    assert.match(pts[0].note, /may have been charged/);
    assert.equal(pts[1].status, "failed");
    assert.match(pts[1].note, /40501/);
    assert.equal(pts[2].status, "done", "no results is an answer: found nowhere");
    assert.deepEqual(pts[2].cids, []);
    assert.equal(store.runs.get(run.id)!.summary.points, 7, "failed points count for nobody");
  });
});

/** A made-up queue: tasks are ready after `readyAfter` tasks_ready calls; tags echo back. */
function fakeQueue(opts: { loseAnswer?: boolean; refuse?: string; taskCost?: number } = {}) {
  const tasks = new Map<string, { payload: Record<string, unknown>; tag: string | null; polls: number; collected: boolean }>();
  const posts: number[] = [];
  let id = 0;
  return {
    tasks,
    posts,
    post: async (pathname: string, payloads: Record<string, unknown>[]) => {
      assert.equal(pathname, "/serp/google/maps/task_post");
      assert.ok(payloads.length <= 100, "at most 100 tasks per task_post");
      if (opts.refuse) throw new Error(opts.refuse);
      posts.push(payloads.length);
      const out = payloads.map((payload) => {
        const taskId = `task-${++id}`;
        tasks.set(taskId, { payload, tag: (payload.tag as string) ?? null, polls: 0, collected: false });
        return { id: taskId, statusCode: 20100, statusMessage: "Task Created.", cost: opts.taskCost ?? 0.0006, tag: (payload.tag as string) ?? null, result: null };
      });
      if (opts.loseAnswer && posts.length === 1) throw new Error("fetch failed");
      return out;
    },
    ready: async () => {
      const out: { id: string; tag: string | null; datePosted: string | null }[] = [];
      for (const [taskId, t] of tasks) if (!t.collected && ++t.polls >= 2) out.push({ id: taskId, tag: t.tag, datePosted: null });
      // someone else's task is listed too
      out.push({ id: "not-ours", tag: "other:tool", datePosted: null });
      return out;
    },
    get: async (pathname: string) => {
      const taskId = decodeURIComponent(pathname.split("/").pop()!);
      assert.ok(pathname.startsWith("/serp/google/maps/task_get/advanced/"));
      assert.notEqual(taskId, "not-ours", "only this run's tasks are collected");
      const t = tasks.get(taskId)!;
      t.collected = true;
      const [lat, lng] = coordOf(t.payload);
      return { id: taskId, statusCode: 20000, statusMessage: "Ok.", cost: 0, tag: t.tag, result: mapsResult(lat, lng) };
    },
  };
}

describe("Standard (queued) scans", () => {
  it("posts ≤100 per call, saves task ids at once, collects every point", async () => {
    const store = memoryStore();
    const q = fakeQueue();
    runner.setGridTestDeps({ ...fast, store: store as never, queue: q as never });
    const { run, finished } = await runner.startGridRun({ business, keyword: "emergency dentist", size: 11, radiusKm: 5, shape: "square", queue: "standard", languageCode: "en", approved: 0.08 });
    await finished;
    assert.deepEqual(q.posts, [100, 21]);
    const saved = store.runs.get(run.id)!;
    assert.equal(saved.status, "done");
    assert.ok(saved.data.points.every((p: { status: string; taskId: string; tag: string }) => p.status === "done" && p.taskId && p.tag.startsWith(`rnlg:${run.id}:`)));
    assert.equal(saved.cost, Math.round(121 * 0.0006 * 1e6) / 1e6);
    // a save right after posting has every task id of the first batch, before any result
    const afterPost = store.writes.map((w) => JSON.parse(w.snapshot)).find((d) => d.points.filter((p: { taskId: string | null }) => p.taskId).length === 100);
    assert.ok(afterPost, "task ids are saved as soon as they're posted");
    assert.equal(afterPost.points.filter((p: { status: string }) => p.status === "done").length, 0);
  });

  it("finds tasks by tag when the task_post answer was lost, without posting them again", async () => {
    const store = memoryStore();
    const q = fakeQueue({ loseAnswer: true });
    runner.setGridTestDeps({ ...fast, store: store as never, queue: q as never });
    const { run, finished } = await runner.startGridRun({ business, keyword: "dentist", size: 5, radiusKm: 2, shape: "square", queue: "standard", languageCode: "en", approved: 0.02 });
    await finished;
    assert.equal(q.tasks.size, 25, "nothing was posted twice");
    const saved = store.runs.get(run.id)!;
    assert.ok(saved.data.points.every((p: { status: string }) => p.status === "done"));
  });

  it("a refused task_post charges nothing and sends nothing more", async () => {
    const store = memoryStore();
    const q = fakeQueue({ refuse: "dataforseo 40200: Payment Required." });
    runner.setGridTestDeps({ ...fast, store: store as never, queue: q as never });
    const { run, finished } = await runner.startGridRun({ business, keyword: "dentist", size: 3, radiusKm: 2, shape: "square", queue: "standard", languageCode: "en", approved: 0.01 });
    await finished;
    const saved = store.runs.get(run.id)!;
    assert.equal(saved.status, "failed");
    assert.ok(saved.data.points.every((p: { status: string }) => p.status === "skipped"));
    assert.match(String(saved.note), /payment required/i);
    assert.equal(saved.cost, 0);
  });
});

describe("after a restart", () => {
  it("carries on collecting a queued scan for free, and marks Live in flight as maybe charged", async () => {
    const store = memoryStore();
    const q = fakeQueue();
    // A queued run cut off after posting: 4 points posted (with task ids), 1 never sent.
    await q.post("/serp/google/maps/task_post", [0, 1, 2, 3].map((i) => ({ keyword: "dentist", location_coordinate: `${CENTER.lat + i / 100},${CENTER.lng},14z`, tag: `rnlg:run-1:p${i}` })));
    const point = (i: number, extra: object) => ({ key: `p${i}`, row: 1, col: i + 1, ring: 1, lat: CENTER.lat + i / 100, lng: CENTER.lng, tag: null, taskId: null, status: "pending", cids: null, cost: 0, note: null, postedAt: null, ...extra });
    const queued = { v: 1, keyword: "dentist", size: 3, radiusKm: 1, shape: "square", queue: "standard", zoom: 14, languageCode: "en", center: CENTER, cid: YOU, places: {}, approved: 0.01,
      points: [0, 1, 2, 3].map((i) => point(i, { tag: `rnlg:run-1:p${i}`, taskId: `task-${i + 1}`, status: "posted", postedAt: new Date().toISOString() })).concat([point(4, {})]) };
    await store.startRun("biz-1", "grid", "dentist", queued);
    const live = { ...queued, queue: "live", points: [point(0, { status: "done", cids: [YOU] }), point(1, { status: "posting" }), point(2, {})] };
    await store.startRun("biz-1", "grid", "dentist", live);
    let sent = 0;
    runner.setGridTestDeps({ ...fast, store: store as never, queue: { ...q, post: async () => { sent++; return []; } } as never, live: async () => { sent++; throw new Error("must not send"); } });
    await runner.resumeGridRuns();
    // the queued one collects in the background
    for (let i = 0; i < 50 && store.runs.get("run-1")!.status === "running"; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(sent, 0, "nothing paid is sent after a restart");
    const a = store.runs.get("run-1")!;
    assert.equal(a.status, "done");
    assert.equal(a.data.points.filter((p: { status: string }) => p.status === "done").length, 4);
    assert.equal(a.data.points[4].status, "skipped");
    assert.match(String(a.note), /wasn't sent; nothing was charged/);
    const b = store.runs.get("run-2")!;
    assert.equal(b.status, "interrupted");
    assert.equal(b.data.points[1].status, "unconfirmed");
    assert.match(b.data.points[1].note, /may have been charged/);
    assert.equal(b.data.points[2].status, "skipped");
    assert.equal(b.summary.points, 1, "what came back is kept");
    runner.setGridTestDeps(null);
  });

  it("knows which failures certainly weren't charged", () => {
    assert.equal(runner.refusedUncharged("dataforseo 402: Payment Required"), true);
    assert.equal(runner.refusedUncharged("dataforseo task 40200: Payment Required."), true);
    assert.equal(runner.refusedUncharged("dataforseo 500: oops"), false);
    assert.equal(runner.refusedUncharged("fetch failed"), false);
    assert.equal(runner.refusedUncharged("dataforseo task 40102: No Search Results."), false);
    assert.equal(runner.refusedUncharged("dataforseo_not_configured"), true);
  });
});

describe("one scan of a keyword at a time", () => {
  const order = { business, keyword: "dentist", size: 3, radiusKm: 1, shape: "square" as const, queue: "live" as const, languageCode: "en", approved: 0.02 };
  const answer = async (_p: string, payload: Record<string, unknown>) => {
    const [lat, lng] = coordOf(payload);
    return { statusCode: 20000, statusMessage: "Ok.", cost: 0.002, result: mapsResult(lat, lng) };
  };

  it("refuses a second scan of a keyword while one runs here, allows another keyword, and allows it again after", async () => {
    const store = memoryStore();
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let sent = 0;
    runner.setGridTestDeps({ ...fast, concurrency: 1, store: store as never, live: async (p, payload) => { sent++; await gate; return answer(p, payload); } });
    const first = await runner.startGridRun(order);
    // Another size of the same keyword, typed differently: still the same keyword.
    await assert.rejects(runner.startGridRun({ ...order, keyword: " Dentist ", size: 5 }), /already_running/);
    assert.equal(store.runs.size, 1, "no run was written for it");
    const other = await runner.startGridRun({ ...order, keyword: "emergency dentist" });
    assert.equal(store.runs.size, 2);
    open();
    await first.finished;
    await other.finished;
    const sentBefore = sent;
    const again = await runner.startGridRun(order);
    await again.finished;
    assert.equal(store.runs.size, 3, "once it's finished, the keyword can be scanned again");
    assert.equal(sent - sentBefore, 9);
    runner.setGridTestDeps(null);
  });

  it("refuses while a scan a restart left is still running in the database, for that business only", async () => {
    const store = memoryStore();
    // Left by a restart: still running (collecting), owned by no worker that this process started.
    await store.startRun("biz-1", "grid", "Dentist", { points: [] });
    let sent = 0;
    runner.setGridTestDeps({ ...fast, store: store as never, live: async (p, payload) => { sent++; return answer(p, payload); } });
    await assert.rejects(runner.startGridRun(order), /already_running/);
    assert.equal(sent, 0, "nothing was sent");
    assert.equal(store.runs.size, 1);
    const elsewhere = await runner.startGridRun({ ...order, business: { ...business, id: "biz-2" } });
    await elsewhere.finished;
    store.runs.get("run-1")!.status = "done";
    const now = await runner.startGridRun(order);
    await now.finished;
    assert.equal(store.runs.get(now.run.id)!.status, "done");
    runner.setGridTestDeps(null);
  });
});

describe("spot checks", () => {
  it("searches every keyword at one place, saved before sending, with a spot summary", async () => {
    const store = memoryStore();
    const asked: { keyword: unknown; at: unknown }[] = [];
    runner.setGridTestDeps({
      ...fast,
      store: store as never,
      live: async (_p, payload) => {
        asked.push({ keyword: payload.keyword, at: payload.location_coordinate });
        const [lat, lng] = coordOf(payload);
        return { statusCode: 20000, statusMessage: "Ok.", cost: 0.002, result: mapsResult(lat, lng) };
      },
    });
    const { run, finished } = await runner.startSpotRun({ business, lat: CENTER.lat, lng: CENTER.lng, keywords: ["dentist", "emergency dentist", "kids dentist"], queue: "live", languageCode: "en", approved: 0.006 });
    assert.equal(store.runs.get(run.id)!.kind, "spot");
    assert.equal(JSON.parse(store.writes[0].snapshot).points.length, 3, "written before sending");
    await finished;
    const saved = store.runs.get(run.id)!;
    assert.deepEqual(asked.map((a) => a.keyword).sort(), ["dentist", "emergency dentist", "kids dentist"]);
    assert.ok(asked.every((a) => a.at === `${CENTER.lat},${CENTER.lng},14z`), "all from the one spot");
    assert.equal(saved.status, "done");
    assert.equal(saved.data.spot, true);
    assert.deepEqual(saved.data.points.map((p: { keyword: string }) => p.keyword), ["dentist", "emergency dentist", "kids dentist"]);
    assert.deepEqual(saved.summary, { lat: CENTER.lat, lng: CENTER.lng, keywords: 3, found: 3, top3: 3, top1: 3 });
    assert.equal(saved.cost, 0.006);
    runner.setGridTestDeps(null);
  });
});
