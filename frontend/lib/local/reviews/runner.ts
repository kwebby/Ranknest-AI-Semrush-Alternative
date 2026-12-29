/**
 * A review pull: one DataForSEO Google Reviews task per business, sent in one task_post, then collected from
 * tasks_ready → task_get. Server-only. Google Reviews is queued only (there's no Live).
 *
 *  - The run is written before anything is sent, with every target "posting" under its own tag.
 *  - Task ids are saved the moment DataForSEO gives them. DataForSEO charges when a task is set, keeps results 30
 *    days and collecting is free, so a pull cut off by a restart is collected again by itself (`resumePulls`).
 *  - A target is never sent twice by itself. A POST DataForSEO refused outright cost nothing and fails the
 *    target; a POST whose answer never came is looked for by its tag in tasks_ready, and after a while reads as
 *    "may have been charged". Only the user's next approved order sends anything again.
 */

import { randomUUID } from "node:crypto";
import { NO_RESULTS_CODE, PENDING_CODES, REAL_QUEUE_TRANSPORT, type DfsQueueTransport } from "@/lib/dataforseo/tasks";
import { roundUsd } from "@/lib/dataforseo/prices";
import { recordLocalRun } from "../brain";
import { isOwned, own } from "../paid";
import { getBusiness, getRun, listRuns, runningRuns, startRun, updateRun } from "../store";
import type { LocalRun } from "../types";
import { mergeRuns, type PullRun } from "./merge";
import type { OrderTarget } from "./order";
import { resultOf } from "./parse";
import { summaryOf } from "./stats";
import type { PullData, PullTarget, Queue, ReviewsSummary } from "./types";

export const REVIEWS_PATHS = {
  taskPost: "/business_data/google/reviews/task_post",
  tasksReady: "/business_data/google/reviews/tasks_ready",
  // Google Reviews has no "advanced" result: task_get/{id}.
  taskGet: (id: string) => `/business_data/google/reviews/task_get/${encodeURIComponent(id)}`,
} as const;

export interface ReviewDeps {
  transport: DfsQueueTransport;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Waits between collection rounds: quick at first (Priority can be back in a minute), then steady. */
  pollMs: Record<Queue, number[]>;
  /** After this long without showing in tasks_ready, a posted task is fetched by its id. */
  staleMs: Record<Queue, number>;
  /** After this long, a target whose POST answer never came and that never showed up reads as "may have been charged". */
  lostMs: Record<Queue, number>;
  /** A posted task not back after this long is given up (DataForSEO keeps results 30 days, but finishes within 45 minutes). */
  giveUpMs: number;
}

const REAL: ReviewDeps = {
  transport: REAL_QUEUE_TRANSPORT,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  pollMs: { priority: [3_000, 5_000, 10_000, 15_000], standard: [3_000, 5_000, 10_000, 20_000, 30_000] },
  staleMs: { priority: 8 * 60_000, standard: 50 * 60_000 },
  lostMs: { priority: 20 * 60_000, standard: 90 * 60_000 },
  giveUpMs: 3 * 24 * 3_600_000,
};

type G = typeof globalThis & { __rnReviewDeps?: Partial<ReviewDeps> | null; __rnReviewStarting?: { n: number }; __rnReviewBusy?: Map<string, string> };
const g = globalThis as G;
/** Pulls between writing their run and owning it: a resume then must not adopt the new run as a stopped one. */
const starting = (g.__rnReviewStarting ??= { n: 0 });
/**
 * Reviews being bought right now, "<business>|<cid>" → the run buying them ("" while it starts). A business's
 * reviews are bought by one pull at a time, so a second order can't pay for the same ones again.
 */
const busy = (g.__rnReviewBusy ??= new Map<string, string>());
const busyKey = (businessId: string, cid: string): string => `${businessId}|${cid}`;
/** Frees what a run was buying, once it's settled (or its collector stopped: the next resume claims it again). */
const free = (runId: string): void => {
  for (const [k, v] of busy) if (v === runId) busy.delete(k);
};

/** Tests swap the network, the clock and the waits. Inert in production. */
export function setReviewTestDeps(deps: Partial<ReviewDeps> | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("setReviewTestDeps is not available in production");
  g.__rnReviewDeps = deps;
}

const deps = (): ReviewDeps => {
  const over = process.env.NODE_ENV !== "production" ? g.__rnReviewDeps : null;
  return over ? { ...REAL, ...over } : REAL;
};

/* ───────────────────────────── sending ───────────────────────────── */

/** HTTP answers that refuse a request before any work. Others, such as 408 and 5xx, can come after it. */
const REFUSED_HTTP = new Set([400, 401, 402, 403, 404, 413, 429]);

/**
 * True only when a failed task_post certainly wasn't charged (the same rule as AI Visibility's runner): a login
 * that isn't set, an HTTP refusal, or DataForSEO refusing the whole call (40100, 402xx, and its other 4xxxx codes
 * apart from those about a result or progress). Anything else may have set the tasks.
 */
export function refusedUncharged(message: string): boolean {
  if (/^dataforseo_not_configured$/.test(message)) return true;
  const [, task, digits] = /^dataforseo (task )?(\d{5}|\d{3}):/.exec(message) ?? [];
  const code = Number(digits);
  if (!code) return false;
  if (code < 1000) return !task && REFUSED_HTTP.has(code);
  if (code === 40100 || (code >= 40200 && code < 40300)) return true;
  return !task && code >= 40000 && code < 50000 && code !== 40102 && code !== 40103 && !(code >= 40600 && code < 40700);
}

export function payloadOf(t: Pick<PullTarget, "cid" | "depth" | "tag">, data: Pick<PullData, "queue" | "locationName" | "languageCode">): Record<string, unknown> {
  return {
    cid: t.cid,
    location_name: data.locationName,
    language_code: data.languageCode,
    depth: t.depth,
    sort_by: "newest",
    priority: data.queue === "priority" ? 2 : 1,
    tag: t.tag,
  };
}

const costOf = (data: PullData): number => roundUsd(data.targets.reduce((s, t) => s + (t.cost || 0), 0));

async function save(id: string, data: PullData): Promise<void> {
  await updateRun<PullData>(id, { data, cost: costOf(data) });
}

/** Sends every "posting" target of a new run in one task_post, and saves what DataForSEO answered at once. */
async function post(id: string, data: PullData, d: ReviewDeps): Promise<void> {
  const sending = data.targets.filter((t) => t.status === "posting" && !t.taskId);
  if (!sending.length) return;
  let envelopes;
  try {
    envelopes = await d.transport.post(REVIEWS_PATHS.taskPost, sending.map((t) => payloadOf(t, data)));
  } catch (err) {
    const message = String((err as Error)?.message ?? err).slice(0, 300);
    if (refusedUncharged(message)) {
      for (const t of sending) {
        t.status = "failed";
        t.note = `DataForSEO refused it before doing anything (${message}). Nothing was charged.`;
      }
    } else {
      // The tasks may have been set: they stay "posting" under their tags, and tasks_ready shows them if so.
      for (const t of sending) t.note = `DataForSEO's answer didn't come back (${message}). Looking for it; it may have been charged.`;
    }
    await save(id, data);
    return;
  }
  const byTag = new Map(sending.map((t) => [t.tag, t]));
  const seen = new Set<PullTarget>();
  envelopes.forEach((env, i) => {
    const t = (env.tag && byTag.get(env.tag)) || sending[i];
    if (!t || seen.has(t)) return;
    seen.add(t);
    t.cost = roundUsd((t.cost || 0) + (env.cost || 0));
    if ((env.statusCode === 20100 || env.statusCode === 20000) && env.id) {
      t.taskId = env.id;
      t.status = "posted";
      t.note = null;
    } else if (env.statusCode >= 40200 && env.statusCode < 40300) {
      t.status = "failed";
      t.note = `DataForSEO refused it: ${env.statusMessage || "payment required"}. It wasn't charged.`;
    } else if (env.statusCode >= 40000 && env.statusCode < 50000) {
      t.status = "failed";
      t.note = `DataForSEO refused it: ${env.statusCode} ${env.statusMessage}`.trim();
    } else {
      t.note = `DataForSEO's answer was unclear (${env.statusCode} ${env.statusMessage}). Looking for it; it may have been charged.`.replace(/\s+\)/, ")");
    }
  });
  for (const t of sending) if (!seen.has(t)) t.note = "DataForSEO's answer didn't mention it. Looking for it; it may have been charged.";
  await save(id, data);
}

export interface PullInput {
  businessId: string;
  label: string;
  queue: Queue;
  locationName: string;
  languageCode: string;
  targets: readonly OrderTarget[];
}

/**
 * Claims the order's businesses and starts the pull, as one step: nothing is awaited between checking that none of
 * them is being bought (by a pull started here, or one the app stopped in the middle of and `resumePulls` claimed)
 * and marking them, so two orders at once can't both buy the same reviews. Returns the target already being bought
 * instead, when there is one; nothing is written or sent then.
 */
export function beginPull(input: PullInput): { clash: OrderTarget } | { started: Promise<LocalRun<PullData> | null> } {
  const clash = input.targets.find((t) => busy.has(busyKey(input.businessId, t.cid)));
  if (clash) return { clash };
  const keys = [...new Set(input.targets.map((t) => busyKey(input.businessId, t.cid)))];
  for (const k of keys) busy.set(k, "");
  const started = launch(input, keys).catch((err) => {
    for (const k of keys) if (busy.get(k) === "") busy.delete(k);
    throw err;
  });
  return { started };
}

/** `beginPull` for callers that don't need to tell a clash apart: null when the reviews are being bought already. */
export async function startPull(input: PullInput): Promise<LocalRun<PullData> | null> {
  const begun = beginPull(input);
  return "clash" in begun ? null : begun.started;
}

/**
 * Writes the run, sends the tasks, saves their ids, and collects in the background. Resolves once DataForSEO has
 * answered the POST (or the POST failed), with the run as saved. `keys` were claimed by `beginPull`.
 */
async function launch(input: PullInput, keys: readonly string[]): Promise<LocalRun<PullData> | null> {
  const d = deps();
  const at = new Date(d.now()).toISOString();
  const data: PullData = {
    version: 1,
    queue: input.queue,
    locationName: input.locationName,
    languageCode: input.languageCode,
    targets: input.targets.map((t) => ({
      cid: t.cid,
      name: t.name,
      own: t.own,
      depth: t.depth,
      mode: t.mode,
      tag: `rnrv:${randomUUID()}`,
      taskId: null,
      status: "posting",
      postedAt: at,
      cost: 0,
      note: null,
      info: null,
      reviews: [],
      collectedAt: null,
    })),
  };
  starting.n++;
  let run: LocalRun<PullData> | null;
  let release: () => void;
  try {
    run = await startRun<PullData>(input.businessId, "reviews", input.label, data);
    if (!run) {
      for (const k of keys) busy.delete(k);
      return null;
    }
    release = own(run.id);
    for (const k of keys) busy.set(k, run.id);
  } finally {
    starting.n--;
  }
  const id = run.id;
  try {
    await post(run.id, data, d);
  } catch {
    // A save that failed after sending: the collector reads the run again and carries on from what was kept.
  }
  void collect(id)
    .catch(() => undefined)
    .finally(() => {
      free(id);
      release();
    });
  return getRun<PullData>(id);
}

/* ───────────────────────────── collecting ───────────────────────────── */

const flying = (t: PullTarget): boolean => t.status === "posting" || t.status === "posted";

/** Collects one posted task by its id. True when something changed. */
async function fetchOne(t: PullTarget, d: ReviewDeps): Promise<boolean> {
  if (!t.taskId) return false;
  try {
    const env = await d.transport.get(REVIEWS_PATHS.taskGet(t.taskId));
    if (env.cost) t.cost = roundUsd((t.cost || 0) + env.cost);
    if (PENDING_CODES.has(env.statusCode)) return !!env.cost;
    if (env.statusCode === 20000 || env.statusCode === NO_RESULTS_CODE) {
      const parsed = env.statusCode === 20000 && env.result?.[0] ? resultOf(env.result[0]) : null;
      t.info = parsed?.info ?? null;
      t.reviews = parsed?.reviews ?? [];
      t.status = "done";
      t.note = parsed ? null : "Google showed no reviews for it.";
      t.collectedAt = new Date(d.now()).toISOString();
      return true;
    }
    t.status = "failed";
    t.note = `DataForSEO couldn't finish it: ${env.statusCode} ${env.statusMessage}`.trim();
    return true;
  } catch {
    // Collecting is free and results are kept 30 days: a failed GET is tried again next round.
    return false;
  }
}

/** One collection round. Returns the run as saved, or null when it's gone or no longer running. */
async function collectOnce(id: string, d: ReviewDeps): Promise<LocalRun<PullData> | null> {
  const run = await getRun<PullData>(id);
  if (!run || run.status !== "running" || !Array.isArray(run.data?.targets)) return null;
  const data = run.data;
  let changed = false;
  let ready: { id: string; tag: string | null }[] = [];
  let swept = false;
  try {
    ready = await d.transport.ready(REVIEWS_PATHS.tasksReady);
    swept = true;
  } catch {
    ready = [];
  }
  const handled = new Set<PullTarget>();
  for (const r of ready) {
    let t = data.targets.find((x) => x.taskId === r.id && flying(x));
    if (!t && r.tag) {
      // A POST whose answer never came: its tag was saved, its task id wasn't.
      t = data.targets.find((x) => x.tag === r.tag && x.status === "posting" && !x.taskId);
      if (t) {
        t.taskId = r.id;
        t.status = "posted";
        t.note = null;
        changed = true;
      }
    }
    if (!t || handled.has(t)) continue;
    handled.add(t);
    if (await fetchOne(t, d)) changed = true;
  }
  const now = d.now();
  for (const t of data.targets) {
    if (handled.has(t) || !flying(t)) continue;
    const age = now - Date.parse(t.postedAt);
    if (t.status === "posted" && age >= d.giveUpMs) {
      t.status = "failed";
      t.note = "DataForSEO hadn't finished it after 3 days. It was charged when it was sent.";
      changed = true;
    } else if (t.status === "posted" && age >= d.staleMs[data.queue]) {
      // tasks_ready lists a task for 3 days and only until someone collects it: ask for it by id.
      if (await fetchOne(t, d)) changed = true;
    } else if (t.status === "posting" && swept && age >= d.lostMs[data.queue]) {
      t.status = "unconfirmed";
      t.note = "DataForSEO never confirmed this request and it never showed up. It may have been charged; pull it again if its reviews are missing.";
      changed = true;
    }
  }
  if (changed) await save(id, data);
  return { ...run, data };
}

/** The summary for the overview, from every pull of the business merged. */
export async function summaryFor(businessId: string, fresh?: PullRun & { id: string }): Promise<ReviewsSummary> {
  const business = await getBusiness(businessId);
  const runs: PullRun[] = fresh ? [fresh] : [];
  for (const r of await listRuns(businessId, "reviews")) {
    if (r.id === fresh?.id) continue;
    const full = await getRun<PullData>(r.id);
    if (full && Array.isArray(full.data?.targets)) runs.push({ createdAt: full.createdAt, data: full.data });
  }
  const own = mergeRuns(runs, business?.cid ?? "").find((s) => s.own);
  if (!own) return { count: 0, average: business?.rating ?? null, responseRate: null, perMonth: null };
  return summaryOf(own, deps().now());
}

async function finish(run: LocalRun<PullData>): Promise<void> {
  const data = run.data;
  const done = data.targets.filter((t) => t.status === "done");
  const notes = data.targets.filter((t) => t.status !== "done" && t.note).map((t) => `${t.own ? "Your reviews" : t.name}: ${t.note}`);
  const summary = await summaryFor(run.businessId, { id: run.id, createdAt: run.createdAt, data }).catch(() => null);
  await updateRun<PullData>(run.id, {
    data,
    cost: costOf(data),
    status: done.length ? "done" : "failed",
    note: notes.length ? notes.join(" ") : null,
    summary: summary ? { ...summary } : null,
  });
  // The Brain remembers a finished pull (lib/local/brain; a failed one is left out).
  if (done.length) recordLocalRun(run.id);
}

/** Collects a run until every target is settled, then finishes it. One collector per run (see `own`). */
export async function collect(id: string): Promise<void> {
  const d = deps();
  for (let round = 0; ; round++) {
    const run = await getRun<PullData>(id);
    if (!run || run.status !== "running" || !Array.isArray(run.data?.targets)) return;
    if (!run.data.targets.some(flying)) return finish(run);
    const waits = d.pollMs[run.data.queue] ?? d.pollMs.standard;
    await d.sleep(waits[Math.min(round, waits.length - 1)]);
    const after = await collectOnce(id, d);
    if (!after) return;
    if (!after.data.targets.some(flying)) return finish(after);
  }
}

/**
 * Pulls still marked running with nobody collecting them (the app stopped): collect them again. Free: they were
 * paid for when they were sent. Nothing new is sent.
 */
export async function resumePulls(): Promise<void> {
  const runs = await runningRuns<PullData>("reviews");
  // Their businesses are being bought: claim them first, so an order can't buy them again (see `beginPull`).
  for (const run of runs) {
    for (const t of Array.isArray(run.data?.targets) ? run.data.targets : []) {
      const k = busyKey(run.businessId, t.cid);
      if (flying(t) && !busy.has(k)) busy.set(k, run.id);
    }
  }
  for (const run of runs) {
    // No await between the checks and `own`, so two pages asking at once can't start two collectors, and a pull
    // being started right now isn't taken for one the app stopped (the next look resumes anything left).
    if (starting.n > 0) return;
    if (isOwned(run.id)) continue;
    const release = own(run.id);
    void collect(run.id)
      .catch(() => undefined)
      .finally(() => {
        free(run.id);
        release();
      });
  }
}
