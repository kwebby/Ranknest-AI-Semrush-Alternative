/**
 * Runs a map grid scan: one Google Maps search per point. Server-only.
 *
 * Live: up to LIVE_CONCURRENCY searches at a time, each saved as it answers. A search in flight when
 * the app stops may have been charged: on the next start the run is marked interrupted and says so.
 *
 * Standard (queued): the points are tagged and saved, then sent 100 per task_post; the task ids are
 * saved the moment DataForSEO answers. Results are collected from tasks_ready (by id, or by tag when a
 * task_post's answer was lost) and fetched by id when they take long. Collecting is free, so a run cut
 * off by a stop carries on collecting when the app starts again. Points never sent are never sent by
 * themselves later: nothing paid runs unattended.
 *
 * The run's data (lib/local/store) holds every point's status, task id and result as it goes, so the
 * page polls one row. A request is only sent again by itself when it certainly wasn't charged.
 */

import { dfsLiveTask, type DfsLiveTask } from "@/lib/dataforseo/client";
import { MAX_TASKS_PER_POST, NO_RESULTS_CODE, PENDING_CODES, REAL_QUEUE_TRANSPORT, type DfsQueueTransport } from "@/lib/dataforseo/tasks";
import { recordLocalRun } from "../brain";
import { isOwned, own } from "../paid";
import * as realStore from "../store";
import type { LocalBusiness, LocalRun, LocalRunKind, Place } from "../types";
import { gridPoints, mapsPayload } from "./geometry";
import { rankAt, summaryOf } from "./metrics";
import { parseMaps } from "./parse";
import { GRID_ZOOM, type GridPointData, type GridQueue, type GridRunData, type GridShape, type SpotSummary } from "./types";

export const MAPS_PATHS = {
  live: "/serp/google/maps/live/advanced",
  taskPost: "/serp/google/maps/task_post",
  tasksReady: "/serp/google/maps/tasks_ready",
  taskGet: (id: string) => `/serp/google/maps/task_get/advanced/${encodeURIComponent(id)}`,
} as const;

export const LIVE_CONCURRENCY = 6;

type Store = Pick<typeof realStore, "startRun" | "updateRun" | "getRun" | "runningRuns">;

export interface GridDeps {
  live: (path: string, payload: Record<string, unknown>) => Promise<DfsLiveTask<unknown>>;
  queue: DfsQueueTransport;
  store: Store;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Waits between collection rounds; the last one repeats. */
  pollMs: number[];
  /** A posted task not listed in tasks_ready after this long is fetched by its id. */
  directAfterMs: number;
  /** A posted task still not finished after this long is given up on (DataForSEO keeps results 30 days). */
  giveUpMs: number;
  concurrency: number;
}

const REAL: GridDeps = {
  live: (path, payload) => dfsLiveTask(path, payload, { timeoutMs: 90_000 }),
  queue: REAL_QUEUE_TRANSPORT,
  store: realStore,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  pollMs: [4000, 6000, 10_000, 15_000],
  directAfterMs: 3 * 60_000,
  giveUpMs: 3 * 60 * 60_000,
  concurrency: LIVE_CONCURRENCY,
};

type Holder = { deps: Partial<GridDeps> | null; orders: Map<string, Promise<LocalRun<GridRunData>>>; resuming: Promise<void> | null; active: Set<string> };
const holder = ((globalThis as { __localGrid?: Holder }).__localGrid ??= { deps: null, orders: new Map(), resuming: null, active: new Set() });
// A holder kept from before this field existed (the dev server reloads modules, not globalThis).
holder.active ??= new Set();

/** One scan per business and keyword at a time: the key of the scans being started or run in this process. */
const scanKey = (businessId: string, keyword: string): string => `${businessId}\u0000${keyword.trim().toLowerCase()}`;

/** Tests swap the transport, store and clock; null puts the real ones back. */
export function setGridTestDeps(deps: Partial<GridDeps> | null): void {
  holder.deps = deps;
}
const deps = (): GridDeps => ({ ...REAL, ...(holder.deps ?? {}) });

/** The started run of an order that's running now (route.ts joins identical orders with paid.once). */
export const ordersInFlight = holder.orders;

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * True only when a failed request certainly wasn't charged: refused before any work (the login, payment,
 * a bad request). It goes by the code the error starts with, never by what the reply says.
 */
export function refusedUncharged(message: string): boolean {
  if (message === "dataforseo_not_configured") return true;
  const [, task, digits] = /^dataforseo (task )?(\d{5}|\d{3}):/.exec(message) ?? [];
  const code = Number(digits);
  if (!code) return false;
  if (code < 1000) return !task && [400, 401, 402, 403, 404, 413, 429].includes(code);
  if (code === 40100 || (code >= 40200 && code < 40300)) return true;
  return !task && code >= 40000 && code < 50000 && code !== 40102 && code !== 40103 && !(code >= 40600 && code < 40700);
}

/** Refusals that will refuse every other point too: stop sending, say why. */
const STOPS_ALL = /^dataforseo_not_configured$|^dataforseo (task )?(401|402|40100|402\d\d)\b/;

const stopWords = (message: string): string =>
  /402|4020\d|4021\d/.test(message)
    ? "DataForSEO refused it: payment required. Top up your DataForSEO balance and scan again"
    : /401|40100|not_configured/.test(message)
      ? "DataForSEO refused the login. Check it in Settings → API keys and scan again"
      : `DataForSEO refused it (${message.slice(0, 120)})`;

interface Job {
  id: string;
  data: GridRunData;
  /** Writes the data (and cost) now, after any write already queued. */
  save: () => Promise<void>;
  release: () => void;
  misses: Map<string, number>;
  getErrors: Map<string, number>;
}

const costOf = (data: GridRunData): number => Math.round(data.points.reduce((s, p) => s + (p.cost || 0), 0) * 1e6) / 1e6;

function jobOf(id: string, data: GridRunData, d: GridDeps): Job {
  let chain: Promise<void> = Promise.resolve();
  let queued = false;
  const save = () => {
    if (queued) return chain;
    queued = true;
    chain = chain
      .then(async () => {
        queued = false;
        await d.store.updateRun(id, { data, cost: costOf(data) });
      })
      .catch(() => undefined);
    return chain;
  };
  return { id, data, save, release: own(id), misses: new Map(), getErrors: new Map() };
}

function merge(data: GridRunData, point: GridPointData, result: unknown): void {
  const { cids, places } = parseMaps(result);
  point.cids = cids;
  point.status = "done";
  point.note = null;
  for (const place of places) {
    const was = data.places[place.cid];
    // Keep the fullest copy: a later answer may lack a field an earlier one had.
    data.places[place.cid] = was ? { ...was, ...Object.fromEntries(Object.entries(place).filter(([, v]) => v !== null && !(Array.isArray(v) && !v.length))) } : place;
  }
}

/** Only the Place fields of a business: not its id, keywords or the rest. */
function placeOnly(business: LocalBusiness): Place {
  const { id: _i, property: _p, locationName: _l, keywords: _k, watched: _w, createdAt: _c, updatedAt: _u, ...place } = business;
  return place;
}

/** Builds and saves a new run, then works it in the background. The run is written before anything is sent. */
export async function startGridRun(input: {
  business: LocalBusiness;
  keyword: string;
  size: number;
  radiusKm: number;
  shape: GridShape;
  queue: GridQueue;
  languageCode: string;
  approved: number;
}): Promise<{ run: LocalRun<GridRunData>; finished: Promise<void> }> {
  const d = deps();
  const { business } = input;
  if (business.lat === null || business.lng === null) throw new Error("no_location");
  const center = { lat: business.lat, lng: business.lng };
  const data: GridRunData = {
    v: 1,
    keyword: input.keyword,
    size: input.size,
    radiusKm: input.radiusKm,
    shape: input.shape,
    queue: input.queue,
    zoom: GRID_ZOOM,
    languageCode: input.languageCode,
    center,
    cid: business.cid,
    points: gridPoints(center, input.size, input.radiusKm, input.shape).map((p) => ({ ...p, tag: null, taskId: null, status: "pending", cids: null, cost: 0, note: null, postedAt: null })),
    places: { [business.cid]: placeOnly(business) },
    approved: input.approved,
  };
  // A scan of this keyword still running (started here, or left by a restart and still collecting)
  // would be bought twice: refuse. The database answers first; from the check to the start there's
  // no await, so two quick orders can't both pass.
  const key = scanKey(business.id, input.keyword);
  const running = await d.store.runningRuns<GridRunData>("grid");
  if (holder.active.has(key) || running.some((r) => r.businessId === business.id && scanKey(r.businessId, r.label) === key)) throw new Error("already_running");
  holder.active.add(key);
  let run: LocalRun<GridRunData> | null;
  try {
    run = await d.store.startRun<GridRunData>(business.id, "grid", input.keyword, data);
  } catch (err) {
    holder.active.delete(key);
    throw err;
  }
  if (!run) {
    holder.active.delete(key);
    throw new Error("db_unavailable");
  }
  const id = run.id;
  const job = jobOf(id, data, d);
  const finished = (input.queue === "live" ? driveLive(job, d) : driveStandard(job, d))
    .catch(async (err) => {
      await d.store.updateRun(id, { data, cost: costOf(data), status: "failed", note: `The scan stopped: ${String((err as Error)?.message ?? err).slice(0, 200)}. Searches already sent may have been charged.` }).catch(() => undefined);
    })
    .finally(() => {
      job.release();
      holder.active.delete(key);
    });
  return { run, finished };
}

async function driveLive(job: Job, d: GridDeps): Promise<void> {
  const { data } = job;
  const queue = data.points.filter((p) => p.status === "pending");
  let next = 0;
  let halted: string | null = null;
  const worker = async () => {
    for (;;) {
      if (halted) return;
      const p = queue[next++];
      if (!p) return;
      p.status = "posting";
      p.postedAt = iso(d.now());
      void job.save();
      try {
        const task = await d.live(MAPS_PATHS.live, mapsPayload({ keyword: p.keyword ?? data.keyword, lat: p.lat, lng: p.lng, languageCode: data.languageCode, zoom: data.zoom }));
        p.cost = task.cost ?? 0;
        if (task.statusCode === 20000 || task.statusCode === 20100) merge(data, p, task.result);
        else if (task.statusCode === NO_RESULTS_CODE) merge(data, p, []);
        else if (task.statusCode === 40100 || (task.statusCode >= 40200 && task.statusCode < 40300)) {
          p.status = "pending";
          halted ??= stopWords(`dataforseo task ${task.statusCode}: ${task.statusMessage}`);
        } else {
          p.status = "failed";
          p.note = `DataForSEO: ${task.statusCode} ${task.statusMessage}`.trim();
        }
      } catch (err) {
        const message = String((err as Error)?.message ?? err);
        if (refusedUncharged(message) && STOPS_ALL.test(message)) {
          p.status = "pending";
          halted ??= stopWords(message);
        } else if (refusedUncharged(message)) {
          p.status = "skipped";
          p.note = `DataForSEO refused it (${message.slice(0, 120)}). Nothing was charged for it.`;
        } else {
          p.status = "failed";
          p.note = `${message.slice(0, 160)}. It may have been charged.`;
        }
      }
      void job.save();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, d.concurrency) }, worker));
  if (halted) for (const p of data.points) if (p.status === "pending") Object.assign(p, { status: "skipped", note: `Not sent: ${halted}. Nothing was charged for it.` });
  await finish(job, d, halted);
}

async function driveStandard(job: Job, d: GridDeps): Promise<void> {
  const { data } = job;
  let halted: string | null = null;
  let troubles = 0;
  for (;;) {
    const batch = data.points.filter((p) => p.status === "pending").slice(0, MAX_TASKS_PER_POST);
    if (!batch.length || halted) break;
    // Tags first, saved before sending: if the answer is lost, tasks_ready still finds them by tag.
    for (const p of batch) {
      p.tag = `rnlg:${job.id}:${p.key}`;
      p.status = "posting";
      p.postedAt = iso(d.now());
    }
    await job.save();
    let envelopes;
    try {
      envelopes = await d.queue.post(
        MAPS_PATHS.taskPost,
        batch.map((p) => mapsPayload({ keyword: p.keyword ?? data.keyword, lat: p.lat, lng: p.lng, languageCode: data.languageCode, zoom: data.zoom, tag: p.tag })),
      );
    } catch (err) {
      const message = String((err as Error)?.message ?? err);
      if (refusedUncharged(message)) {
        // The whole call was refused: nothing was set or charged.
        for (const p of batch) Object.assign(p, { status: "pending", tag: null, postedAt: null });
        halted = stopWords(message);
        break;
      }
      // No answer, or one that can't be read: the tasks may have been set. They stay "posting" under
      // their tags for the collection below to find; sending them again could pay twice.
      for (const p of batch) p.note = `The answer to sending it was lost (${message.slice(0, 100)}).`;
      if (++troubles >= 3) {
        halted = `DataForSEO didn't clearly accept the searches 3 times in a row (${message.slice(0, 100)})`;
        break;
      }
      await job.save();
      await d.sleep(d.pollMs[0] ?? 0);
      continue;
    }
    const byTag = new Map(batch.map((p) => [p.tag!, p]));
    const seen = new Set<string>();
    envelopes.forEach((env, i) => {
      const p = (env.tag && byTag.get(env.tag)) || batch[i];
      if (!p || seen.has(p.key)) return;
      seen.add(p.key);
      p.cost += env.cost || 0;
      if ((env.statusCode === 20100 || env.statusCode === 20000) && env.id) Object.assign(p, { taskId: env.id, status: "posted", note: null });
      else if (env.statusCode === 40100 || (env.statusCode >= 40200 && env.statusCode < 40300)) {
        Object.assign(p, { status: "pending", tag: null, postedAt: null });
        halted ??= stopWords(`dataforseo task ${env.statusCode}: ${env.statusMessage}`);
      } else if (env.statusCode >= 40000 && env.statusCode < 50000) Object.assign(p, { status: "failed", note: `DataForSEO: ${env.statusCode} ${env.statusMessage}`.trim() });
      // Anything else (5xxxx, a task with no id) stays "posting": it may have been set.
    });
    // Saved the moment DataForSEO answers, so collecting after a restart is free.
    await job.save();
  }
  if (halted) for (const p of data.points) if (p.status === "pending") Object.assign(p, { status: "skipped", note: `Not sent: ${halted}. Nothing was charged for it.` });
  await job.save();
  await collect(job, d);
  await finish(job, d, halted);
}

/** Collects every queued point of the job until none is waiting. */
async function collect(job: Job, d: GridDeps): Promise<void> {
  const { data } = job;
  for (let round = 0; ; round++) {
    const flying = data.points.filter((p) => p.status === "posted" || p.status === "posting");
    if (!flying.length) return;
    await d.sleep(d.pollMs[Math.min(round, d.pollMs.length - 1)] ?? 5000);
    let ready: { id: string; tag: string | null }[] = [];
    let swept = false;
    try {
      ready = await d.queue.ready(MAPS_PATHS.tasksReady);
      swept = true;
    } catch {
      ready = [];
    }
    const byId = new Map(flying.filter((p) => p.taskId).map((p) => [p.taskId!, p]));
    const byTag = new Map(flying.filter((p) => !p.taskId && p.tag).map((p) => [p.tag!, p]));
    const handled = new Set<string>();
    // Other runs' and other tools' tasks are listed too: only this run's are taken.
    for (const r of ready) {
      let p = byId.get(r.id);
      if (!p && r.tag) {
        p = byTag.get(r.tag);
        if (p) Object.assign(p, { taskId: r.id, status: "posted" });
      }
      if (!p || handled.has(p.key)) continue;
      handled.add(p.key);
      await fetchOne(job, p, d);
    }
    const now = d.now();
    let direct = 0;
    for (const p of flying) {
      if (handled.has(p.key)) continue;
      const age = p.postedAt ? now - Date.parse(p.postedAt) : Infinity;
      if (p.status === "posted" && p.taskId) {
        if (age >= d.giveUpMs) Object.assign(p, { status: "failed", note: "DataForSEO hadn't finished it after 3 hours. It was charged when it was sent." });
        else if (age >= d.directAfterMs && direct < 25) {
          direct++;
          await fetchOne(job, p, d);
        }
      } else if (p.status === "posting" && swept) {
        // Its task_post answer was lost and two sweeps haven't listed its tag.
        const misses = (job.misses.get(p.key) ?? 0) + 1;
        job.misses.set(p.key, misses);
        if (misses >= 2) Object.assign(p, { status: "unconfirmed", note: "It was sent, but DataForSEO's answer was lost and it isn't among the finished searches. It may have been charged." });
      }
    }
    await job.save();
  }
}

async function fetchOne(job: Job, p: GridPointData, d: GridDeps): Promise<void> {
  try {
    const env = await d.queue.get(MAPS_PATHS.taskGet(p.taskId!));
    if (PENDING_CODES.has(env.statusCode)) return;
    p.cost += env.cost || 0;
    if (env.statusCode === 20000) merge(job.data, p, env.result);
    else if (env.statusCode === NO_RESULTS_CODE) merge(job.data, p, []);
    else Object.assign(p, { status: "failed", note: `DataForSEO: ${env.statusCode} ${env.statusMessage}`.trim() });
  } catch (err) {
    const n = (job.getErrors.get(p.key) ?? 0) + 1;
    job.getErrors.set(p.key, n);
    if (n >= 5) Object.assign(p, { status: "failed", note: `Couldn't collect it: ${String((err as Error)?.message ?? err).slice(0, 120)}. It was charged when it was sent.` });
  }
}

function noteOf(data: GridRunData, halted: string | null): string | null {
  const count = (s: GridPointData["status"]) => data.points.filter((p) => p.status === s).length;
  const failed = count("failed"), unconfirmed = count("unconfirmed"), skipped = count("skipped");
  const parts: string[] = [];
  if (halted) parts.push(`${halted}.`);
  if (failed) parts.push(`${failed} point${failed === 1 ? "" : "s"} failed.`);
  if (unconfirmed) parts.push(`${unconfirmed} point${unconfirmed === 1 ? "" : "s"} may have been charged without a result.`);
  if (skipped) parts.push(`${skipped} point${skipped === 1 ? " wasn't" : "s weren't"} sent; nothing was charged for ${skipped === 1 ? "it" : "them"}.`);
  return parts.length ? parts.join(" ") : null;
}

async function finish(job: Job, d: GridDeps, halted: string | null, status?: "interrupted"): Promise<void> {
  const { data } = job;
  await job.save();
  const done = data.points.some((p) => p.status === "done");
  await d.store.updateRun(job.id, {
    data,
    cost: costOf(data),
    status: status ?? (done ? "done" : "failed"),
    note: noteOf(data, halted),
    summary: data.spot ? { ...spotSummaryOf(data) } : { ...summaryOf(data) },
  });
  // The Brain remembers a finished scan (lib/local/brain). Only with the app's own store: tests run on theirs.
  if (d.store === realStore) recordLocalRun(job.id);
}

/** A spot check's summary: how many of its keywords show the business there, in the top 3, at #1. */
export function spotSummaryOf(data: GridRunData): SpotSummary {
  let found = 0, top3 = 0, top1 = 0;
  for (const p of data.points) {
    const r = rankAt(p, data.cid);
    if (typeof r !== "number") continue;
    found++;
    if (r <= 3) top3++;
    if (r === 1) top1++;
  }
  return { lat: data.center.lat, lng: data.center.lng, keywords: data.points.length, found, top3, top1 };
}

/** The run kinds this runner works. "spot" is a spot check (one place, many keywords). */
const KINDS = ["grid", "spot"] as const;

/**
 * Checks every keyword at one place: one Maps search per keyword, saved as a run of kind "spot" before
 * anything is sent, and worked like a grid scan (Live or queued, resumable).
 */
export async function startSpotRun(input: {
  business: LocalBusiness;
  lat: number;
  lng: number;
  keywords: string[];
  queue: GridQueue;
  languageCode: string;
  approved: number;
}): Promise<{ run: LocalRun<GridRunData>; finished: Promise<void> }> {
  const d = deps();
  const { business } = input;
  const at = { lat: Math.round(input.lat * 1e7) / 1e7, lng: Math.round(input.lng * 1e7) / 1e7 };
  const data: GridRunData = {
    v: 1,
    spot: true,
    keyword: "",
    size: 1,
    radiusKm: 0,
    shape: "square",
    queue: input.queue,
    zoom: GRID_ZOOM,
    languageCode: input.languageCode,
    center: at,
    cid: business.cid,
    points: input.keywords.map((keyword, i) => ({ key: `k${i + 1}`, row: 1, col: i + 1, ring: 0, ...at, keyword, tag: null, taskId: null, status: "pending", cids: null, cost: 0, note: null, postedAt: null })),
    places: { [business.cid]: placeOnly(business) },
    approved: input.approved,
  };
  const label = `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}`;
  const run = await d.store.startRun<GridRunData>(business.id, "spot" as LocalRunKind, label, data);
  if (!run) throw new Error("db_unavailable");
  const id = run.id;
  const job = jobOf(id, data, d);
  const finished = (input.queue === "live" ? driveLive(job, d) : driveStandard(job, d))
    .catch(async (err) => {
      await d.store.updateRun(id, { data, cost: costOf(data), status: "failed", note: `The check stopped: ${String((err as Error)?.message ?? err).slice(0, 200)}. Searches already sent may have been charged.` }).catch(() => undefined);
    })
    .finally(job.release);
  return { run, finished };
}

/**
 * After a restart: grid runs still marked running with no worker here. A queued run with searches
 * already at DataForSEO carries on collecting (free); points it never sent stay unsent. Anything else
 * (Live in flight, or nothing sent) is marked interrupted, keeping what came back. Safe to call often.
 */
export function resumeGridRuns(): Promise<void> {
  holder.resuming ??= (async () => {
    const d = deps();
    for (const run of (await Promise.all(KINDS.map((k) => d.store.runningRuns<GridRunData>(k as LocalRunKind)))).flat()) {
      if (isOwned(run.id)) continue;
      const data = run.data;
      if (!data || !Array.isArray(data.points)) {
        await d.store.updateRun(run.id, { status: "interrupted", note: "The app stopped while this scan started. Nothing came back." });
        continue;
      }
      const job = jobOf(run.id, data, d);
      for (const p of data.points) if (p.status === "pending") Object.assign(p, { status: "skipped", note: "Not sent: the app stopped first. Nothing was charged for it." });
      const queued = data.queue === "standard" && data.points.some((p) => p.status === "posted" || (p.status === "posting" && p.tag));
      if (queued) {
        void collect(job, d)
          .then(() => finish(job, d, null))
          .catch(() => undefined)
          .finally(job.release);
        continue;
      }
      for (const p of data.points) {
        if (p.status === "posting" || p.status === "posted") Object.assign(p, { status: "unconfirmed", note: "In flight when the app stopped. It may have been charged." });
      }
      await finish(job, d, "The app stopped while this scan ran", "interrupted").finally(job.release);
    }
  })().finally(() => {
    holder.resuming = null;
  });
  return holder.resuming;
}
