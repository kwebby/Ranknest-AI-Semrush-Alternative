/**
 * An AI visibility check: every prompt on every chosen engine, paid in the order
 * lib/local/paid.ts sets, then collected. Server-only.
 *
 * Standard: ChatGPT, Gemini and AI Mode go to DataForSEO's queue. Each task is marked "posting" with its
 * tag before the POST and gets its task id saved from the POST's answer, so a restart collects it for
 * free (tasks_ready lists it; a task the POST's answer never reached is found again by its tag).
 * Live (and Perplexity and Claude, which are always Live): a few calls at a time, each answer saved as it
 * arrives. A Live call the app stopped during is marked interrupted: it may have been charged.
 *
 * One worker per run, in this process (`own`). The page follows the run; opening it again after a
 * restart picks the collecting back up (`resume`), which costs nothing.
 */

import { randomUUID } from "node:crypto";
import { dfsLiveTask, type DfsLiveTask, type DfsPayload } from "@/lib/dataforseo/client";
import { NO_RESULTS_CODE, PENDING_CODES, REAL_QUEUE_TRANSPORT, type DfsQueueTransport } from "@/lib/dataforseo/tasks";
import { recordLocalRun } from "../brain";
import { refusedUncharged } from "../grid/runner";
import { identityOf, isOwned, once, own } from "../paid";
import * as realStore from "../store";
import type { LocalBusiness, LocalRun } from "../types";
import { aiSummary, analyse } from "./analyse";
import { answerPath, enginePayload, ENGINE_PATHS, isQueuedEngine, type QueuedEngine } from "./engines";
import { ignoreWords, type KnownBusiness } from "./match";
import { aiModeAnswer, emptyAnswer, llmAnswer, scraperAnswer } from "./parse";
import { ENGINE_LABEL, tagOf, taskKey, type AiAnswer, type AiEngine, type AiMode, type AiRunData, type AiTask } from "./types";

/** The store calls a check makes (an in-memory one in tests). */
export type AiStore = Pick<typeof realStore, "startRun" | "updateRun" | "getRun" | "runningRuns">;

export interface AiDeps {
  store: AiStore;
  transport: DfsQueueTransport;
  live: (path: string, payload: DfsPayload) => Promise<DfsLiveTask<unknown>>;
  sleep: (ms: number, wake: { wake?: () => void }) => Promise<void>;
  now: () => number;
  /** Waits between collecting rounds: the first few short (the queue is often quick), then the last one repeated. */
  pollMs: number[];
  /** A posted task not listed as ready after this long is asked for by its id. */
  staleMs: number;
  /** After this long, tasks still not back are given up as lost. */
  giveUpMs: number;
  /** Live calls at once. */
  concurrency: number;
  /** The places answers are matched against, for the summary (loaded when the run finishes). */
  known: (business: LocalBusiness) => Promise<KnownBusiness[]>;
}

const sleeper = (ms: number, w: { wake?: () => void }) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    w.wake = () => {
      clearTimeout(t);
      resolve();
    };
  });

export async function realDeps(): Promise<AiDeps> {
  const { knownFor } = await import("../gaps/sources");
  const { knownBusinesses } = await import("./analyse");
  return {
    store: realStore,
    transport: REAL_QUEUE_TRANSPORT,
    live: (path, payload) => dfsLiveTask<unknown>(path, payload, { timeoutMs: 120_000 }),
    sleep: sleeper,
    now: () => Date.now(),
    pollMs: [5_000, 10_000, 15_000, 30_000],
    staleMs: 10 * 60_000,
    giveUpMs: 90 * 60_000,
    concurrency: 4,
    known: async (b) => knownBusinesses((await knownFor(b)).places, b.cid),
  };
}

/** Workers of this process, by run: how to wake one early ("Check now"). */
type Started = { id: string | null; busy?: string };
type Holder = { workers: Map<string, { wake?: () => void }>; started: Map<string, Promise<Started>> };
const holder = ((globalThis as { __localAi?: Holder }).__localAi ??= { workers: new Map(), started: new Map() });

/** Collect now instead of at the next round (free). */
export function nudge(runId: string): boolean {
  const w = holder.workers.get(runId);
  w?.wake?.();
  return !!w;
}

export interface AiOrder {
  business: LocalBusiness;
  prompts: string[];
  engines: AiEngine[];
  mode: AiMode;
  where: AiRunData["where"];
  models: Partial<Record<AiEngine, string>>;
}

/** Every task with its tag, before the run is written: a tag carries a fresh id of its own, so it's unique from the start. */
export function newRunData(order: AiOrder, nonce: string = randomUUID()): AiRunData {
  const tasks: AiTask[] = [];
  order.prompts.forEach((_, p) => {
    for (const engine of order.engines) {
      const key = taskKey(p, engine);
      tasks.push({ key, prompt: p, engine, status: isQueuedEngine(engine) && order.mode === "standard" ? "posting" : "asking", tag: tagOf(nonce, key), cost: 0 });
    }
  });
  return { prompts: order.prompts, engines: order.engines, mode: order.mode, where: order.where, models: order.models, tasks };
}

/**
 * Starts the check (or joins the identical one running) and answers with its run id once the run is written.
 * `busy`: this business already has an AI check running (after a restart `once` knows nothing of it), so
 * nothing was started or bought. Checked right before the run is written.
 */
export async function startAi(order: AiOrder, given?: AiDeps): Promise<{ runId: string | null; joined: boolean; busy?: string }> {
  const identity = `local-ai:${identityOf({ b: order.business.id, p: order.prompts, e: [...order.engines].sort(), m: order.mode })}`;
  const { promise, joined } = once(identity, () => {
    let mark!: (s: Started) => void;
    holder.started.set(identity, new Promise<Started>((r) => (mark = r)));
    return (async () => {
      try {
        const deps = given ?? (await realDeps());
        const busy = (await deps.store.runningRuns<AiRunData>("ai")).find((r) => r.businessId === order.business.id);
        if (busy) return mark({ id: null, busy: busy.id });
        const data = newRunData(order);
        const label = `${order.prompts.length} prompt${order.prompts.length === 1 ? "" : "s"} × ${order.engines.map((e) => ENGINE_LABEL[e]).join(", ")}`.slice(0, 200);
        const run = await deps.store.startRun<AiRunData>(order.business.id, "ai", label, data);
        if (!run) return mark({ id: null });
        mark({ id: run.id });
        await work(run, order.business, deps);
      } finally {
        mark({ id: null });
        holder.started.delete(identity);
      }
    })();
  });
  promise.catch(() => undefined);
  const got = (await holder.started.get(identity)) ?? { id: null };
  return { runId: got.id, joined, ...(got.busy ? { busy: got.busy } : {}) };
}

const message = (err: unknown): string => String((err as Error)?.message ?? err).slice(0, 300);
const reported = (err: unknown): number => {
  const c = (err as { cost?: unknown })?.cost;
  return typeof c === "number" && Number.isFinite(c) ? c : 0;
};

/** An answer out of one task's reply, by engine. */
export function answerOf(engine: AiEngine, statusCode: number, result: unknown[] | null): AiAnswer {
  if (statusCode === NO_RESULTS_CODE) return emptyAnswer();
  if (engine === "ai_mode") return aiModeAnswer({ status_code: statusCode, result: result ?? [] });
  if (engine === "chatgpt" || engine === "gemini") return scraperAnswer({ result: result ?? [] });
  return llmAnswer(engine, (result ?? [])[0] ?? null);
}

/**
 * The run's worker: sends what's still to send (a fresh run), asks the Live ones, collects the queued
 * ones, then finishes. `resume`: the app restarted — nothing is sent again; Live calls that were in
 * flight are marked interrupted, and queued tasks are collected.
 */
export async function work(run: LocalRun<AiRunData>, business: LocalBusiness, d: AiDeps, opts: { resume?: boolean } = {}): Promise<void> {
  if (isOwned(run.id)) return;
  const release = own(run.id);
  const waker: { wake?: () => void } = {};
  holder.workers.set(run.id, waker);
  const data = run.data;
  const started = d.now();
  let chain: Promise<unknown> = Promise.resolve();
  const spent = () => Math.round(data.tasks.reduce((s, t) => s + (t.cost || 0), 0) * 1e6) / 1e6;
  const save = (extra: Parameters<AiStore["updateRun"]>[1] = {}) => {
    chain = chain.then(() => d.store.updateRun(run.id, { data, cost: spent(), ...extra })).catch(() => null);
    return chain;
  };
  try {
    if (opts.resume) {
      for (const t of data.tasks) {
        if (t.status === "asking") {
          t.status = "interrupted";
          t.error = "The app stopped while this was asked. It may have been charged.";
        }
      }
      await save();
    } else {
      await Promise.all([post(data, d, save), ask(data, d, save)]);
    }
    let round = 0;
    while (data.tasks.some((t) => t.status === "posted" || t.status === "posting")) {
      if (d.now() - started > d.giveUpMs) {
        for (const t of data.tasks) {
          if (t.status === "posted" || t.status === "posting") {
            t.error = t.taskId ? "Posted, but it never came back. It was charged when it was posted." : "It may have been posted, and charged, but it never came back.";
            t.status = "lost";
          }
        }
        await save();
        break;
      }
      await d.sleep(d.pollMs[Math.min(round, d.pollMs.length - 1)], waker);
      round += 1;
      for (const engine of data.engines) if (isQueuedEngine(engine)) await collect(data, engine, d, save, round);
    }
    await finish(data, business, d, save);
  } catch (err) {
    await save({ status: "failed", note: `The check stopped: ${message(err)}. Work already sent may have been charged.` });
  } finally {
    await chain;
    holder.workers.delete(run.id);
    release();
  }
  // The Brain remembers a finished check (lib/local/brain; a failed one is left out). Only with the app's own store.
  if (d.store === realStore) recordLocalRun(run.id);
}

/** Posts the queued tasks, up to 100 per engine per POST, and saves each task id as it comes back. */
async function post(data: AiRunData, d: AiDeps, save: () => Promise<unknown>): Promise<void> {
  for (const engine of data.engines) {
    if (!isQueuedEngine(engine)) continue;
    const waiting = data.tasks.filter((t) => t.engine === engine && t.status === "posting" && !t.taskId);
    for (let i = 0; i < waiting.length; i += 100) {
      const batch = waiting.slice(i, i + 100);
      const payloads = batch.map((t) => enginePayload(engine, data.prompts[t.prompt], data.where, { queued: true, tag: t.tag }));
      // When it was sent, saved first: after a restart, a task with no task id and no postedAt was never sent.
      const sentAt = new Date(d.now()).toISOString();
      for (const t of batch) t.postedAt = sentAt;
      await save();
      let envelopes;
      try {
        envelopes = await d.transport.post(ENGINE_PATHS[engine].taskPost, payloads);
      } catch (err) {
        const why = message(err);
        if (refusedUncharged(why)) {
          // DataForSEO refused the whole call (login, balance, a bad request): nothing was set or charged.
          for (const t of batch) {
            t.status = "failed";
            t.error = `DataForSEO refused it (${why.slice(0, 120)}). Nothing was charged for it.`;
          }
        } else {
          // A timeout, a dropped connection or a server error: DataForSEO may have set (and charged) the tasks
          // anyway. They stay open under their tags, so tasks_ready still finds them; after the waiting limit
          // they're given up as "may have been charged" (collect).
          for (const t of batch) t.error = `The answer to sending it was lost (${why.slice(0, 120)}). It's collected if DataForSEO took it.`;
        }
        await save();
        continue;
      }
      const now = new Date(d.now()).toISOString();
      batch.forEach((t, j) => {
        const env = envelopes.find((e) => e.tag === t.tag) ?? envelopes[j];
        if (!env) return;
        t.cost += env.cost || 0;
        if (env.id && (env.statusCode === 20100 || env.statusCode === 20000)) {
          t.status = "posted";
          t.taskId = env.id;
          t.postedAt = now;
          delete t.error;
        } else {
          t.status = "failed";
          t.error = `DataForSEO refused it: ${env.statusMessage || env.statusCode}`;
        }
      });
      await save();
    }
  }
}

/** Asks the Live ones, a few at a time, saving each answer as it arrives. */
async function ask(data: AiRunData, d: AiDeps, save: () => Promise<unknown>): Promise<void> {
  const queue = data.tasks.filter((t) => t.status === "asking");
  const one = async (t: AiTask) => {
    try {
      const prompt = data.prompts[t.prompt];
      const engine = t.engine;
      const path = isQueuedEngine(engine) ? ENGINE_PATHS[engine as QueuedEngine].live : answerPath(engine as "perplexity" | "claude");
      const task = await d.live(path, enginePayload(engine, prompt, data.where, { queued: false, tag: t.tag, model: data.models[engine] }));
      t.cost += task.cost ?? 0;
      if (task.statusCode >= 40000 && task.statusCode !== NO_RESULTS_CODE) {
        t.status = "failed";
        t.error = `DataForSEO: ${task.statusMessage || task.statusCode}`;
      } else {
        t.answer = answerOf(engine, task.statusCode, task.result);
        t.status = "done";
      }
    } catch (err) {
      t.cost += reported(err);
      t.status = "failed";
      t.error = `${message(err)}. It may have been charged.`;
    }
    await save();
  };
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(d.concurrency, queue.length) }, async () => {
      while (next < queue.length) await one(queue[next++]);
    }),
  );
}

/** One collecting round on one engine: what tasks_ready lists, then (rarely) what it doesn't by id. */
async function collect(data: AiRunData, engine: QueuedEngine, d: AiDeps, save: () => Promise<unknown>, round: number): Promise<void> {
  const open = data.tasks.filter((t) => t.engine === engine && (t.status === "posted" || t.status === "posting"));
  if (!open.length) return;
  const spec = ENGINE_PATHS[engine];
  const byId = new Map(open.filter((t) => t.taskId).map((t) => [t.taskId!, t]));
  const byTag = new Map(open.map((t) => [t.tag, t]));
  let ready: { id: string; tag: string | null }[] = [];
  try {
    ready = await d.transport.ready(spec.tasksReady);
  } catch {
    ready = [];
  }
  const fetchOne = async (t: AiTask, id: string) => {
    try {
      const env = await d.transport.get(spec.taskGet(id));
      if (PENDING_CODES.has(env.statusCode)) return;
      t.taskId = id;
      t.cost += env.cost || 0;
      if (env.statusCode === 20000 || env.statusCode === NO_RESULTS_CODE) {
        t.answer = answerOf(engine, env.statusCode, env.result);
        t.status = "done";
        delete t.error;
      } else {
        t.status = "failed";
        t.error = `DataForSEO: ${env.statusMessage || env.statusCode}`;
      }
    } catch {
      // Collecting is free: the next round tries again.
    }
  };
  const handled = new Set<string>();
  for (const r of ready) {
    const t = byId.get(r.id) ?? (r.tag ? byTag.get(r.tag) : undefined);
    if (!t || handled.has(t.key)) continue;
    handled.add(t.key);
    await fetchOne(t, r.id);
  }
  // "posting": the POST was sent but its answer was lost (or the app stopped before it came). Without a
  // postedAt it was never sent: nothing was charged. Otherwise it's waited for under its tag, and given up
  // only after the waiting limit, as "may have been charged".
  const now0 = d.now();
  for (const t of open) {
    if (t.status !== "posting" || handled.has(t.key)) continue;
    if (!t.postedAt) {
      t.status = "failed";
      t.error = "The app stopped before this was sent. Nothing was charged for it.";
    } else if (now0 - Date.parse(t.postedAt) > d.giveUpMs) {
      t.status = "lost";
      t.error = "It may have been posted, and charged, but it never showed up among DataForSEO's finished tasks.";
    }
  }
  // tasks_ready lists a task once and for up to 3 days: a long wait is asked for by id, a few per round.
  let direct = 0;
  const now = d.now();
  for (const t of open) {
    if (handled.has(t.key) || !t.taskId || !t.postedAt || t.status !== "posted") continue;
    if (now - Date.parse(t.postedAt) < d.staleMs && round % 4 !== 0) continue;
    if (direct++ >= 25) break;
    await fetchOne(t, t.taskId);
  }
  await save();
}

async function finish(data: AiRunData, business: LocalBusiness, d: AiDeps, save: (extra?: Parameters<AiStore["updateRun"]>[1]) => Promise<unknown>): Promise<void> {
  const known = await d.known(business).catch(() => []);
  const a = analyse(data, known, { name: business.name, domain: business.domain }, ignoreWords(business));
  const lost = data.tasks.filter((t) => t.status === "failed" || t.status === "interrupted" || t.status === "lost").length;
  const note = lost ? `${lost} of ${data.tasks.length} answers didn't come back${data.tasks.some((t) => t.status === "interrupted") ? " (the app stopped while some were asked: they may have been charged)" : ""}.` : null;
  if (a.answers || data.tasks.some((t) => t.status === "done")) await save({ status: "done", note, summary: aiSummary(a) });
  else await save({ status: "failed", note: note ?? "No engine answered." });
}

/**
 * After a restart: AI runs still marked running with no worker here get one back to collect what was
 * posted (free) and close what can't come back. Called when the page reads the runs.
 */
export async function resumeStale(load: (id: string) => Promise<LocalBusiness | null>, given?: AiDeps): Promise<void> {
  const stale = (await (given?.store ?? realStore).runningRuns<AiRunData>("ai")).filter((r) => !isOwned(r.id) && !holder.workers.has(r.id));
  if (!stale.length) return;
  const d = given ?? (await realDeps());
  for (const r of stale) {
    const business = await load(r.businessId);
    const run = await d.store.getRun<AiRunData>(r.id);
    if (!business || !run || !Array.isArray(run.data?.tasks)) {
      await d.store.updateRun(r.id, { status: "interrupted", note: "The app stopped while this ran. Work already sent may have been charged." });
      continue;
    }
    // Nothing open (the app stopped after the last answer, before the run was finished): `work` goes straight
    // to finishing it, with its summary. Otherwise it collects what's still queued, for free.
    void work(run, business, d, { resume: true }).catch(() => undefined);
  }
}
