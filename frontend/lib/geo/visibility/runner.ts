/**
 * The AI Visibility tracking job: plan a run (which keywords, which platforms, what is skipped and
 * what it costs), then send every check and collect every answer. Server-only.
 *
 * Queued platforms (AI Mode, AI Overviews, ChatGPT, Gemini) go out 100 tasks per task_post; the
 * job then polls each endpoint's tasks_ready and task_gets the ids that are this run's, parses the
 * answer and keeps the facts. Claude and Perplexity, when picked, are one LLM Responses answer
 * each, a few at a time. Everything is in PGlite (./store) as it happens, so:
 *
 *  - the page and AI chat's job_wait follow the same progress (the registry below is a mirror of
 *    the table, rebuilt from it after a restart);
 *  - a closed app or a restart resumes COLLECTING by itself (free: DataForSEO charges when a task
 *    is set and keeps results 30 days). Checks not sent yet are NOT sent by themselves after a
 *    restart: the run waits as "paused" until the user presses Continue — nothing paid runs
 *    unattended;
 *  - Stop cancels every check not sent yet (never charged) and keeps collecting the ones already
 *    paid for;
 *  - one task failing (DataForSEO's per-task code, an answer that cannot be read) fails that check
 *    only;
 *  - a request is only sent again by itself when it certainly wasn't charged (`refusedUncharged`). After
 *    anything else, such as no reply, a server error, or an empty or unreadable reply, it may have been.
 *    A queued check is looked for by its tag (free). Claude and Perplexity have nothing to look in, so
 *    theirs fails. Only the user's yes to a new price sends either one again.
 */

import { randomUUID } from "node:crypto";
import { brandFromDomain } from "@/lib/geo/aivis-demo";
import { NO_RESULTS_CODE, PENDING_CODES, REAL_QUEUE_TRANSPORT, type DfsQueueTransport } from "@/lib/dataforseo/tasks";
import { BUDGET_SLACK, estimateRun, unitPrice, type RunEstimate } from "./cost";
import { roundUsd, usd } from "@/lib/dataforseo/prices";
import { applyFilter, impressionsChanged, selectKeywords } from "./keywords";
import { noAnswer, parseLlmAnswer, whoOf, type Who } from "./parse";
import { QUEUED, isQueued, keywordLanguage, languageSupported } from "./platforms";
import { stateOf, summarize } from "./report";
import * as store from "./store";
import type { KeywordFilter, RunSummary, Selection, SkippedCheck, VisKeyword, VisPlatform, VisQueue, VisRun, VisSet } from "./types";
import { PLATFORM_LABEL } from "./types";
import { recordCheckFanout } from "@/lib/geo/fanout/record";
import { recordCheckMention } from "@/lib/geo/mentions/local";
import { answersFrom, batchPool, batchProgress } from "./batch";
import { recordFindings } from "./findings";

/* ───────────────────────────── dependencies (stubbed in tests) ───────────────────────────── */

export interface LlmAnswerLike {
  answer?: string;
  sources?: { url?: string; title?: string }[];
  cost?: number | null;
  /** The searches the model ran (`fan_out_queries`): kept in CheckFacts `f`, as ChatGPT's are. */
  fanOut?: string[];
}

export interface RunnerDeps {
  transport: DfsQueueTransport;
  /** One LLM Responses answer (lib/dataforseo/llm.ts llmResponse). */
  answer(provider: "claude" | "perplexity", opts: { model: string; prompt: string; webSearch: boolean }): Promise<LlmAnswerLike>;
  /** The supported language codes of a queued platform (null = unknown, nothing skipped). */
  languages(platform: VisPlatform): Promise<Set<string> | null>;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Between collection rounds: Priority finishes within 5 minutes, Standard within 45. */
  pollMs: Record<VisQueue, number>;
  /** After this long without showing in tasks_ready, a posted task is fetched by id. */
  staleMs: Record<VisQueue, number>;
  /** After this long, a POST lost before its task id was saved (and never seen again) is given up. */
  lostMs: Record<VisQueue, number>;
}

const realDeps = async (): Promise<RunnerDeps> => {
  const { llmResponse } = await import("@/lib/dataforseo/llm");
  // A stubbed-DataForSEO dev server shortens the poll; never in production.
  const fast = process.env.NODE_ENV !== "production" ? Number(process.env.RANKNEST_AIVIS_POLL_MS) || 0 : 0;
  return {
    transport: REAL_QUEUE_TRANSPORT,
    answer: (provider, opts) => llmResponse(provider, { model: opts.model, prompt: opts.prompt, webSearch: opts.webSearch }),
    languages: (p) => (isQueued(p) ? QUEUED[p].languages() : Promise.resolve(null)),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    pollMs: fast ? { priority: fast, standard: fast } : { priority: 15_000, standard: 30_000 },
    staleMs: { priority: 8 * 60_000, standard: 50 * 60_000 },
    lostMs: { priority: 20 * 60_000, standard: 90 * 60_000 },
  };
};

/** Claude and Perplexity answers on their way to being saved, by run, platform and keyword. Shared like the jobs, so every copy of this module sees the same ones. */
interface Answers {
  /** Asked, with no answer yet. */
  asking: Set<string>;
  /** Paid for, until they're saved. */
  unsaved: Map<string, LlmAnswerLike>;
  /** Being saved now. */
  saving: Map<string, Promise<void>>;
  /** How many times saving one has failed. Asking has its own count (`attempts`). */
  saveErrors: Map<string, number>;
}

/** A Continue that hasn't finished starting. Stop marks it, and it then sends nothing. */
interface Continuing {
  stopped: boolean;
  done: Promise<VisRun | null>;
}

type G = typeof globalThis & {
  __rnAivisDeps?: Partial<RunnerDeps> | null;
  __rnAivisJobs?: Map<string, JobMirror>;
  __rnAivisResumed?: boolean;
  __rnAivisAnswers?: Answers;
  __rnAivisContinuing?: Map<string, Continuing>;
};
const g = globalThis as G;

/** Tests swap the network, the clock and the waits. Inert in production. */
export function setRunnerTestDeps(deps: Partial<RunnerDeps> | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("setRunnerTestDeps is not available in production");
  g.__rnAivisDeps = deps;
}

async function deps(): Promise<RunnerDeps> {
  const base = await realDeps();
  const over = process.env.NODE_ENV !== "production" ? g.__rnAivisDeps : null;
  return over ? { ...base, ...over } : base;
}

/* ───────────────────────────── the in-memory mirror job_wait and the page read ───────────────────────────── */

export interface JobMirror {
  id: string;
  scope: string;
  target: string;
  status: "running" | "done" | "error";
  runStatus: VisRun["status"];
  phase: string;
  done: number;
  total: number;
  error?: string;
  /** The user pressed Stop (or the chat's tool did on their word). */
  stop: boolean;
  /** Send checks not sent yet; false after a restart until the user presses Continue. */
  allowPost: boolean;
  driving: boolean;
  /** For job_wait's answer (its finish is synchronous): the run's facts as of the last refresh. */
  cost?: number;
  estimate?: number;
  keywordCount?: number;
  platforms?: VisPlatform[];
  pending?: number;
  summary?: RunSummary;
  /** Failed POSTs in a row (an outage): the run pauses after MAX_POST_ERRORS. */
  postErrors?: number;
  /** One of those may have been charged. */
  postUnclear?: boolean;
  /** Claude and Perplexity requests in a row that may have been charged but gave no answer. */
  unclearAnswers?: number;
  paymentErrors?: number;
  /** A resumed run: the first tasks_ready sweep settles checks a lost POST left "posting". */
  sweepPosting?: boolean;
}

const jobs = (): Map<string, JobMirror> => (g.__rnAivisJobs ??= new Map());

export function getAivisJob(id: string): JobMirror | null {
  return jobs().get(id) ?? null;
}

const fmt = (n: number) => n.toLocaleString("en-US");

function phaseOf(run: VisRun, counts: Record<string, number>): string {
  const sent = (counts.posted ?? 0) + (counts.done ?? 0) + (counts.failed ?? 0);
  const back = (counts.done ?? 0) + (counts.failed ?? 0);
  const total = run.total;
  if (run.status === "paused") return `Paused: ${fmt((counts.pending ?? 0) + (counts.unconfirmed ?? 0))} checks ${counts.unconfirmed ? `left to send (${fmt(counts.unconfirmed)} may already have been charged)` : "not sent yet"}`;
  if (run.status === "stopping") return `Stopped: collecting the ${fmt(counts.posted ?? 0)} checks already paid for`;
  if ((counts.pending ?? 0) > 0 || (counts.posting ?? 0) > 0) return `Sending checks: ${fmt(sent)} of ${fmt(total)} sent, ${fmt(back)} back`;
  return `${fmt(back)} of ${fmt(total)} checks back`;
}

async function refreshMirror(id: string): Promise<VisRun | null> {
  const run = await store.getRun(id);
  if (!run) return null;
  const counts = await store.runCounts(id);
  const mirror = jobs().get(id);
  if (mirror) {
    mirror.runStatus = run.status;
    mirror.status = run.status === "error" ? "error" : run.status === "done" || run.status === "stopped" || run.status === "paused" ? "done" : "running";
    mirror.phase = phaseOf(run, counts);
    mirror.done = run.done;
    mirror.total = run.total;
    mirror.error = run.error ?? undefined;
    mirror.cost = run.cost;
    mirror.estimate = run.estimate;
    mirror.keywordCount = run.keywordCount;
    mirror.platforms = run.platforms;
    mirror.pending = (counts.pending ?? 0) + (counts.unconfirmed ?? 0);
  }
  return run;
}

/* ───────────────────────────── planning ───────────────────────────── */

export interface RunPlan {
  keywords: VisKeyword[];
  checks: store.NewCheck[];
  skipped: SkippedCheck[];
  skippedByPlatform: Partial<Record<VisPlatform, number>>;
  estimate: RunEstimate;
  /** A language every keyword of a platform is skipped for (the market's own). */
  unsupported: { platform: VisPlatform; language: string }[];
  /** Over the user's filters, for the chosen platforms: checked on each that answers them · still to do (./batch). */
  progress: { checked: number; toGo: number; unanswered: number };
  /** Next batch: keywords not sent to a platform that already has their result there (not charged). */
  alreadyByPlatform: Partial<Record<VisPlatform, number>>;
}

/**
 * Which checks a run will send, which it skips (a language the platform does not answer in —
 * skipped, never charged, listed) and what it costs. Pure apart from the language lists.
 */
export async function planRun(input: {
  keywords: VisKeyword[];
  filter: KeywordFilter;
  selection: Selection;
  kind: "all" | "changed";
  platforms: VisPlatform[];
  queue: VisQueue;
  languageCode: string;
  labsKeywords?: number;
  /** The model each answer platform will ask (its price range), from models.ts answerModels. */
  models?: Record<string, string>;
  /** Leave out keywords already checked on every chosen platform that answers them (./batch): the next batch. */
  skipChecked?: boolean;
}, d?: Pick<RunnerDeps, "languages">): Promise<RunPlan> {
  const dd = d ?? (await deps());
  const filter: KeywordFilter = input.kind === "changed" ? { ...input.filter, changedOnly: true } : input.filter;
  // The language lists first: "already checked" counts only the platforms that answer a keyword.
  const lists = new Map<VisPlatform, Set<string> | null>();
  for (const platform of input.platforms) lists.set(platform, await dd.languages(platform).catch(() => null));
  const answers = answersFrom(lists, input.languageCode);
  const pool = batchPool(input.keywords, input.platforms, answers, { recheck: !input.skipChecked, kind: input.kind });
  let keywords = selectKeywords(pool, filter, input.selection);
  if (input.kind === "changed") keywords = keywords.filter(impressionsChanged);
  const checks: store.NewCheck[] = [];
  const skipped: SkippedCheck[] = [];
  const skippedByPlatform: Partial<Record<VisPlatform, number>> = {};
  const alreadyByPlatform: Partial<Record<VisPlatform, number>> = {};
  const unsupported: RunPlan["unsupported"] = [];
  // The next batch asks each keyword only on the platforms without its result.
  const perPlatform = !!input.skipChecked && input.kind !== "changed";
  for (const platform of input.platforms) {
    const langs = lists.get(platform) ?? null;
    const marketOk = languageSupported(input.languageCode, langs);
    if (!marketOk) unsupported.push({ platform, language: input.languageCode });
    for (const k of keywords) {
      if (perPlatform && k.checkedOn?.[platform]) {
        alreadyByPlatform[platform] = (alreadyByPlatform[platform] ?? 0) + 1;
        continue;
      }
      const lang = keywordLanguage(k.lang, input.languageCode);
      const ok = marketOk && languageSupported(lang, langs);
      if (ok) {
        checks.push({ platform, key: k.key, status: "pending" });
      } else {
        const reason = `${PLATFORM_LABEL[platform]} does not answer in ${lang}`;
        checks.push({ platform, key: k.key, status: "skipped", error: reason });
        skipped.push({ key: k.key, keyword: k.keyword, platform, reason });
        skippedByPlatform[platform] = (skippedByPlatform[platform] ?? 0) + 1;
      }
    }
  }
  const estimate = estimateRun({ keywords: keywords.length, platforms: input.platforms, queue: input.queue, skipped: skippedByPlatform, already: alreadyByPlatform, labsKeywords: input.labsKeywords, models: input.models as Partial<Record<VisPlatform, string>> });
  const progress = batchProgress(applyFilter(input.keywords, input.filter), input.platforms, answers);
  return { keywords, checks, skipped, skippedByPlatform, estimate, unsupported, progress, alreadyByPlatform };
}

/* ───────────────────────────── starting, stopping, continuing ───────────────────────────── */

export async function startRun(input: {
  set: VisSet;
  plan: RunPlan;
  platforms: VisPlatform[];
  queue: VisQueue;
  locationName: string;
  languageCode: string;
  kind: "all" | "changed";
  models?: Record<string, string>;
  /** The approved total, when it is not the plan's own (it included a Labs keyword list). */
  approvedTotal?: number;
  extraCost?: number;
}): Promise<string> {
  const brand = input.set.brand || brandFromDomain(input.set.target);
  // Throws store.RunActiveError when the set already has an active run (a unique index decides).
  const id = await store.createRun({
    setId: input.set.id,
    scope: input.set.scope,
    target: input.set.target,
    brand,
    queue: input.queue,
    platforms: input.platforms,
    locationName: input.locationName,
    languageCode: input.languageCode,
    kind: input.kind,
    keywordCount: input.plan.keywords.length,
    estimate: input.approvedTotal ?? input.plan.estimate.total,
    extraCost: input.extraCost ?? 0,
    models: input.models ?? {},
    checks: input.plan.checks,
  });
  // Keywords are marked "checked at these impressions" when their answers come back (finish), not
  // here: a run stopped half-way must leave the unsent ones for "re-check what changed".
  jobs().set(id, { id, scope: input.set.scope, target: input.set.target, status: "running", runStatus: "posting", phase: "Starting", done: 0, total: input.plan.checks.filter((c) => c.status === "pending").length, stop: false, allowPost: true, driving: false });
  bounded();
  void drive(id);
  return id;
}

/** Stop a run: nothing more is sent; what is already paid for is still collected. */
export async function stopRun(id: string): Promise<VisRun | null> {
  // Marked before anything is awaited, so a Continue that's starting sends nothing. This waits for it to
  // finish, so it can't change the run back afterwards.
  const continuing = g.__rnAivisContinuing?.get(id);
  if (continuing) {
    continuing.stopped = true;
    const starting = jobs().get(id);
    if (starting) {
      starting.stop = true;
      starting.allowPost = false;
    }
    await continuing.done.catch(() => undefined);
  }
  const run = await store.getRun(id);
  if (!run) return null;
  if (run.status === "done" || run.status === "stopped") return run;
  const mirror = jobs().get(id) ?? adopt(run, false);
  // The flag first: a driver between reading a batch and marking it posting sees it (and markPosting
  // only moves rows still pending, so a batch cancelled underneath it is never sent).
  mirror.stop = true;
  mirror.allowPost = false;
  await store.cancelPending(id);
  await store.setRunStatus(id, "stopping");
  void drive(id);
  return refreshMirror(id);
}

/**
 * What Continue would send, priced: the checks not sent yet (and the unconfirmed ones) at the run's
 * prices — flat for the queued platforms, the model's high end for Claude / Perplexity.
 */
export async function remainingPrice(id: string): Promise<{ checks: number; total: number; byPlatform: Partial<Record<VisPlatform, number>> }> {
  const row = await store.getRunRow(id);
  if (!row) return { checks: 0, total: 0, byPlatform: {} };
  const pending = await store.pendingByPlatform(id);
  let checks = 0;
  let total = 0;
  for (const [platform, n] of Object.entries(pending) as [VisPlatform, number][]) {
    checks += n;
    total += n * (await worstPerCheck(row, platform));
  }
  return { checks, total: roundUsd(total), byPlatform: pending };
}

/**
 * Continue a paused run (the user's click on a card that showed `remainingPrice`): send what was
 * not sent yet, unconfirmed checks included. When the budget guard paused it, the approved total
 * grows by what the user just approved. `approvedRemaining` must match the server's own price.
 *
 * Continuing twice at once is one Continue: the second joins the first, so it can't send again what
 * the first just sent. Nothing is awaited between the check and the start.
 */
export function continueRun(id: string, approvedRemaining?: number): Promise<VisRun | null> {
  const continuing = (g.__rnAivisContinuing ??= new Map<string, Continuing>());
  const started = continuing.get(id);
  if (started) return started.done;
  const now: Continuing = { stopped: false, done: Promise.resolve(null) };
  now.done = continueOnce(id, approvedRemaining, now).finally(() => continuing.delete(id));
  continuing.set(id, now);
  return now.done;
}

async function continueOnce(id: string, approvedRemaining: number | undefined, now: Continuing): Promise<VisRun | null> {
  const run = await store.getRun(id);
  if (!run || run.status !== "paused") return run;
  const remaining = await remainingPrice(id);
  if (approvedRemaining != null && Math.abs(approvedRemaining - remaining.total) > 0.000001) {
    throw new ContinuePriceChanged(remaining.total);
  }
  await lookAgain(run, await deps());
  // Stopped while it looked: nothing more is sent.
  const still = await store.getRun(id);
  if (now.stopped || still?.status !== "paused") return still;
  const mirror = jobs().get(id) ?? adopt(run, false);
  // What is still to send must fit under the approved total again (the guard measures against it).
  const needed = roundUsd(run.cost + remaining.total);
  if (needed > run.estimate) await store.setRunEstimate(id, needed);
  else await store.clearRunError(id);
  if (now.stopped) return store.getRun(id);
  await store.resendUnconfirmed(id);
  // Nothing is awaited between this check and allowing it to send. A Stop after this turns that off at once.
  if (now.stopped) return store.getRun(id);
  mirror.allowPost = true;
  mirror.stop = false;
  mirror.postErrors = 0;
  mirror.postUnclear = false;
  mirror.unclearAnswers = 0;
  await store.setRunStatus(id, "posting");
  void drive(id);
  return refreshMirror(id);
}

/**
 * One last look (free) before checks that may already have been charged are sent again: any that
 * finished since are collected instead. Their tags are only cleared after it. If it can't look, it
 * throws, and nothing is sent. Claude and Perplexity have no list to look in.
 */
async function lookAgain(run: VisRun, d: RunnerDeps): Promise<void> {
  for (const platform of run.platforms) {
    if (!isQueued(platform)) continue;
    const byTag = new Map((await store.inFlight(run.id, platform)).filter((c) => c.status === "unconfirmed" && c.tag).map((c) => [c.tag!, c.key]));
    if (!byTag.size) continue;
    let ready: { id: string; tag: string | null }[];
    try {
      ready = await d.transport.ready(QUEUED[platform as keyof typeof QUEUED].paths.tasksReady);
    } catch {
      throw new LookAgainFailed();
    }
    const found = new Map<string, string>();
    for (const r of ready) {
      const key = r.tag ? byTag.get(r.tag) : undefined;
      if (key && !found.has(key)) found.set(key, r.id);
    }
    await store.markPosted(run.id, platform, [...found].map(([key, taskId]) => ({ key, taskId, cost: 0 })));
  }
}

/** Checks that may already have been charged couldn't be looked for, so nothing was sent. */
export class LookAgainFailed extends Error {
  constructor() {
    super("look_failed");
  }
}

export class ContinuePriceChanged extends Error {
  constructor(public total: number) {
    super("price_changed");
  }
}

function adopt(run: VisRun, allowPost: boolean): JobMirror {
  const mirror: JobMirror = { id: run.id, scope: run.scope, target: run.target, status: "running", runStatus: run.status, phase: "Resuming", done: run.done, total: run.total, stop: run.status === "stopping", allowPost, driving: false };
  jobs().set(run.id, mirror);
  bounded();
  return mirror;
}

function bounded(): void {
  const map = jobs();
  if (map.size <= 200) return;
  for (const [id, j] of map) {
    if (map.size <= 150) break;
    if (!j.driving && j.status !== "running") map.delete(id);
  }
}

/**
 * After a restart: every run the app was in the middle of resumes COLLECTING (free) — paused and
 * refused runs too, while they have checks out at DataForSEO. Runs that still had checks to send
 * wait as "paused" for the user. Safe to call often; runs once.
 */
export async function resumeRuns(opts: { force?: boolean } = {}): Promise<string[]> {
  if (g.__rnAivisResumed && !opts.force) return [];
  g.__rnAivisResumed = true;
  let ids: string[];
  try {
    ids = await store.unfinishedRuns();
  } catch {
    // Not "none": what they paid for still has to be collected, so the next request looks again.
    g.__rnAivisResumed = false;
    return [];
  }
  for (const id of ids) {
    const run = await store.getRun(id);
    if (!run || jobs().get(id)?.driving) continue;
    const counts = await store.runCounts(id);
    if (run.status === "posting" && (counts.pending ?? 0) > 0) await store.setRunStatus(id, "paused");
    const mirror = adopt((await store.getRun(id))!, false);
    // The checks of a POST the closed app never heard back about: one tasks_ready sweep (by tag)
    // decides, then they read as unconfirmed rather than holding the run for 90 minutes.
    mirror.sweepPosting = true;
    void drive(id);
  }
  return ids;
}

/**
 * Forget the in-memory mirror (tests: what an app restart does). `answers` also forgets the Claude and
 * Perplexity answers that were asked for or not saved yet, as a restart does.
 */
export function forgetJobsForTest(opts: { answers?: boolean } = {}): void {
  jobs().clear();
  g.__rnAivisResumed = false;
  if (opts.answers) g.__rnAivisAnswers = undefined;
}

/* ───────────────────────────── the loop ───────────────────────────── */

/** A login DataForSEO refuses: nothing more can be sent, but posted tasks can still be collected. */
const LOGIN_REFUSED = /not_configured|dataforseo 401|dataforseo 403/i;
/** "Payment required", for the whole call (HTTP 402 or task code 402xx in the envelope). */
const PAYMENT_REFUSED = /dataforseo (402|402\d\d)\b|payment required/i;
/** After this many failed POSTs in a row (an outage), the run pauses and says so. */
const MAX_POST_ERRORS = 5;
/** Whole calls refused for payment in a row before the run pauses (each costs nothing). */
const MAX_PAYMENT_ERRORS = 4;
/** How many times a request that certainly wasn't charged is sent. */
const MAX_REFUSALS = 3;
/** How many times a paid answer is saved before its check fails. */
const MAX_SAVES = 5;
const attempts = new Map<string, number>();
const answers = (): Answers => (g.__rnAivisAnswers ??= { asking: new Set(), unsaved: new Map(), saving: new Map(), saveErrors: new Map() });
const answerKey = (run: string, platform: VisPlatform, key: string): string => `${run}:${platform}:${key}`;

/** HTTP answers that refuse a request before any work. Others, such as 408 and 5xx, can come after it. */
const REFUSED_HTTP = new Set([400, 401, 402, 403, 404, 413, 429]);

/**
 * True only when a failed request certainly wasn't charged, so it can be sent again by itself. It goes
 * by the code the error starts with, never by what the reply says: a 504 page can say anything.
 * DataForSEO's own codes: 40100 and 402xx refuse the login, payment or rate. Its other 4xxxx codes only
 * count for a whole call (then no task in it ran: lib/dataforseo/tasks.ts), and not when they're about a
 * task's result or progress (40102, 40103, 406xx). Nothing shows that a 5xxxx code means no task was made.
 */
export function refusedUncharged(message: string): boolean {
  if (/^dataforseo_not_configured$/.test(message)) return true; // it needs a login before it sends anything
  const [, task, digits] = /^dataforseo (task )?(\d{5}|\d{3}):/.exec(message) ?? [];
  const code = Number(digits);
  if (!code) return false;
  if (code < 1000) return !task && REFUSED_HTTP.has(code);
  if (code === 40100 || (code >= 40200 && code < 40300)) return true;
  return !task && code >= 40000 && code < 50000 && code !== 40102 && code !== 40103 && !(code >= 40600 && code < 40700);
}

/** A cost an error carries, when it has one. */
const costOf = (err: unknown): number => Math.max(0, Number((err as { cost?: unknown } | null)?.cost) || 0);

/** Stop sending, keep collecting, tell the user why; Continue sends the rest. */
async function pauseSending(id: string, mirror: JobMirror, message: string): Promise<void> {
  mirror.allowPost = false;
  await store.setRunStatus(id, "paused", { error: message });
}

/** Drive one run until nothing is left in flight. One driver per run at a time. */
export async function drive(id: string): Promise<void> {
  const mirror = jobs().get(id);
  if (!mirror || mirror.driving) return;
  mirror.driving = true;
  const d = await deps();
  try {
    for (;;) {
      const run = await store.getRunRow(id);
      if (!run || run.status === "done" || run.status === "stopped") return;
      if (mirror.stop && run.status !== "stopping") {
        await store.cancelPending(id);
        await store.setRunStatus(id, "stopping");
      }
      const who = whoOf(run.target, run.brand || brandFromDomain(run.target));
      const posting = mirror.allowPost && !mirror.stop && (run.status === "posting" || run.status === "running");

      // Collect first: after a restart or a Continue, a tasks_ready sweep adopts by tag what a lost
      // POST did set, before anything is sent again.
      for (const platform of run.platforms) {
        if (isQueued(platform)) await collect(run, platform, who, d, mirror);
        else await settleAnswers(run, platform, who);
      }
      mirror.sweepPosting = false;

      let postTrouble = false;
      if (posting) {
        for (const platform of run.platforms) {
          if (mirror.stop || !mirror.allowPost) break;
          if (isQueued(platform) && !(await postAll(run, platform, d, mirror))) postTrouble = true;
        }
        if (mirror.allowPost && !mirror.stop) await answerSome(run, who, d, mirror);
      }

      const counts = await store.runCounts(id);
      const inFlight = (counts.posting ?? 0) + (counts.posted ?? 0);
      const unsent = (counts.pending ?? 0) + (counts.unconfirmed ?? 0);
      const latest = (await store.getRun(id))!;
      const canPost = mirror.allowPost && !mirror.stop && (latest.status === "posting" || latest.status === "running");
      if (canPost && !(counts.pending ?? 0) && latest.status === "posting") await store.setRunStatus(id, "running");
      if (!inFlight && (!(counts.pending ?? 0) || !canPost)) {
        if (latest.status === "error") {
          // Refused or broken: nothing left out there to collect; the error stays for the user.
        } else if (unsent && latest.status !== "stopping") {
          // Unsent checks and no permission to send them (a restart, the budget, the balance, an
          // outage): wait for Continue. Unconfirmed ones are said so in the message.
          const why =
            latest.error ??
            ((counts.unconfirmed ?? 0) > 0
              ? `${fmt(counts.unconfirmed ?? 0)} check${counts.unconfirmed === 1 ? " was" : "s were"} in flight when the app closed or its reply was lost. ${counts.unconfirmed === 1 ? "It" : "They"} may already have been charged and may still be running. Continue looks once more (free), then sends again what it can't find, which may charge for it twice.`
              : null);
          await store.setRunStatus(id, "paused", why ? { error: why } : {});
        } else if (latest.status !== "paused") {
          await finish(id, latest.status === "stopping" ? "stopped" : "done");
        }
        await refreshMirror(id);
        return;
      }
      await refreshMirror(id);
      // Straight on while there is more to send; a poll interval between collection rounds, and
      // after a POST that failed, so an outage is not hammered.
      await d.sleep((counts.pending ?? 0) && canPost && !postTrouble ? 0 : d.pollMs[run.queue]);
    }
  } catch (err) {
    const message = String((err as Error)?.message ?? err).slice(0, 200);
    await store.setRunStatus(id, "error", { error: message }).catch(() => undefined);
    await refreshMirror(id).catch(() => undefined);
  } finally {
    mirror.driving = false;
  }
}

/** Send every pending check of one queued platform, 100 per task_post. False when a POST failed. */
async function postAll(run: VisRun, platform: VisPlatform, d: RunnerDeps, mirror: JobMirror): Promise<boolean> {
  const spec = QUEUED[platform as keyof typeof QUEUED];
  for (;;) {
    if (mirror.stop || !mirror.allowPost) return true;
    const batch = await store.pendingChecks(run.id, platform, 100);
    if (!batch.length) return true;
    if (mirror.stop) return true;
    const tagged = batch.map((c) => ({ ...c, tag: `rnav:${run.id}:${platform}:${randomUUID().slice(0, 8)}` }));
    // Only rows still pending move to posting: a Stop that cancelled them in between wins.
    const moved = new Set(await store.markPosting(run.id, platform, tagged));
    const sending = tagged.filter((c) => moved.has(c.key));
    if (!sending.length) return true;
    let envelopes;
    try {
      envelopes = await d.transport.post(
        spec.paths.taskPost,
        sending.map((c) => spec.payload({ keyword: c.keyword, locationName: run.locationName, languageCode: run.languageCode, queue: run.queue, tag: c.tag })),
      );
    } catch (err) {
      const message = String((err as Error)?.message ?? err);
      const keys = sending.map((c) => c.key);
      // DataForSEO refused the whole call: nothing was set or charged, so the checks go back to
      // pending. Anything else (no answer, a 5xx, a reply that can't be read) is different: the
      // tasks may have been set, so they stay "posting" under their tags and tasks_ready finds them
      // — re-sending would pay twice.
      const refused = refusedUncharged(message);
      if (refused) await store.unmarkPosting(run.id, platform, keys);
      if (refused && PAYMENT_REFUSED.test(message)) {
        // Refused calls cost nothing; a few tries (a top-up may be landing) and then a clear pause.
        mirror.paymentErrors = (mirror.paymentErrors ?? 0) + 1;
        if (mirror.paymentErrors >= MAX_PAYMENT_ERRORS) {
          mirror.paymentErrors = 0;
          await pauseSending(run.id, mirror, "DataForSEO refused the checks: payment required. Top up your DataForSEO balance, then press Continue — nothing was charged for the checks not sent.");
        }
        return false;
      }
      if (refused && LOGIN_REFUSED.test(message)) {
        await pauseSending(run.id, mirror, "DataForSEO refused the login. Check the DataForSEO credentials in Settings → API Keys, then press Continue; checks already sent are still collected.");
        return false;
      }
      await postFailed(run.id, mirror, message, !refused);
      return false;
    }
    mirror.paymentErrors = 0;
    const byTag = new Map(sending.map((c) => [c.tag, c]));
    const posted: { key: string; taskId: string; cost: number }[] = [];
    const refusedForPayment: string[] = [];
    // Nothing clear about these: DataForSEO's own trouble (5xxxx), a task made with no id, or no answer.
    const unclear: string[] = [];
    let trouble = "";
    const seen = new Set<string>();
    for (let i = 0; i < envelopes.length; i++) {
      const env = envelopes[i];
      const check = (env.tag && byTag.get(env.tag)) || sending[i];
      if (!check || seen.has(check.key)) continue;
      seen.add(check.key);
      if ((env.statusCode === 20100 || env.statusCode === 20000) && env.id) posted.push({ key: check.key, taskId: env.id, cost: env.cost });
      else if (env.statusCode >= 40200 && env.statusCode < 40300) refusedForPayment.push(check.key);
      else if (env.statusCode >= 40000 && env.statusCode < 50000) await store.markFailed(run.id, platform, check.key, `${env.statusCode} ${env.statusMessage}`.trim(), env.cost);
      else {
        unclear.push(check.key);
        trouble ||= `${env.statusCode} ${env.statusMessage}`.trim();
        if (env.cost > 0) await store.noteCost(run.id, platform, check.key, env.cost);
      }
    }
    await store.markPosted(run.id, platform, posted);
    // Missing from the reply: it may have been set and charged, so it's looked for by its tag too.
    for (const c of sending) if (!seen.has(c.key)) unclear.push(c.key);
    if (!unclear.length) {
      mirror.postErrors = 0;
      mirror.postUnclear = false;
    }
    if (refusedForPayment.length) {
      // Per-task "payment required": not failures — they go back to pending, and Continue after a
      // top-up sends them.
      await store.unmarkPosting(run.id, platform, refusedForPayment);
      await pauseSending(run.id, mirror, `DataForSEO refused ${fmt(refusedForPayment.length)} checks: payment required. Top up your DataForSEO balance, then press Continue — they were not charged.`);
      return false;
    }
    // They stay "posting" under their tags, as they do when the whole reply is lost.
    if (unclear.length) {
      await postFailed(run.id, mirror, trouble || "its reply left some out", true);
      return false;
    }
  }
}

/** One more failed POST in a row. The run pauses when that's too many, and says what may have been charged. */
async function postFailed(id: string, mirror: JobMirror, message: string, unclear: boolean): Promise<void> {
  mirror.postErrors = (mirror.postErrors ?? 0) + 1;
  mirror.postUnclear ||= unclear;
  if (mirror.postErrors < MAX_POST_ERRORS) return;
  await pauseSending(
    id,
    mirror,
    mirror.postUnclear
      ? `DataForSEO did not clearly accept the checks ${MAX_POST_ERRORS} times in a row (${message.slice(0, 120)}). Some may already have been charged and may still be running. Continue looks for those once more (free), then sends again what it can't find, which may charge for it twice. Nothing was charged for the checks not sent.`
      : `DataForSEO did not accept the checks ${MAX_POST_ERRORS} times in a row (${message.slice(0, 120)}). Press Continue to try again; nothing was charged for the checks not sent.`,
  );
}

/**
 * What one more check of `platform` may cost: the flat price for a queued platform; for Claude /
 * Perplexity the model's quoted high end — or the dearest answer this run has actually been billed,
 * when that is more (DataForSEO bills the model's own price, and a model can cost far more than its
 * family's range).
 */
async function worstPerCheck(run: Pick<VisRun, "id" | "queue"> & { models: Record<string, string> }, platform: VisPlatform): Promise<number> {
  const quoted = unitPrice(platform, run.queue, run.models[platform]).price;
  if (platform !== "claude" && platform !== "perplexity") return quoted;
  return Math.max(quoted, await store.maxCheckCost(run.id, platform));
}

/**
 * Claude / Perplexity: a few LLM Responses answers per round, three at a time — each one only when
 * the run can afford its worst case: if what DataForSEO reported so far plus the answers about to be
 * sent (each at its model's high end) would pass BUDGET_SLACK × the approved total, the run pauses
 * and Continue asks again with the new price.
 *
 * Each one is marked as sent before it's asked, so after a restart it never looks unsent, and two
 * drivers can't both ask it. After MAX_POST_ERRORS unclear failures in a row, the run pauses.
 */
async function answerSome(run: VisRun & { models: Record<string, string> }, who: Who, d: RunnerDeps, mirror: JobMirror): Promise<void> {
  for (const platform of run.platforms) {
    if (platform !== "claude" && platform !== "perplexity") continue;
    const model = run.models[platform] ?? "";
    for (let round = 0; round < 4 && !mirror.stop && mirror.allowPost; round++) {
      // Until this run has seen what an answer really costs, one at a time; then up to three.
      const seen = await store.maxCheckCost(run.id, platform);
      const worst = await worstPerCheck(run, platform);
      // Never more at once than the unclear failures left before the run pauses.
      const batch = await store.pendingChecks(run.id, platform, Math.min(seen > 0 ? 3 : 1, Math.max(1, MAX_POST_ERRORS - (mirror.unclearAnswers ?? 0))));
      if (!batch.length) break;
      const spent = (await store.getRun(run.id))?.cost ?? 0;
      const ceiling = roundUsd(run.estimate * BUDGET_SLACK);
      const affordable = Math.max(0, Math.floor((ceiling - spent) / Math.max(worst, 0.000001) + 1e-9));
      if (affordable < 1) {
        await pauseSending(run.id, mirror, `This run reached its approved budget (${usd(spent)} reported of ${usd(run.estimate)} approved): the next ${PLATFORM_LABEL[platform]} answer could cost up to ${usd(worst)}. Continue asks again with the new price.`);
        return;
      }
      // Only rows still pending move, so only those are asked: a Stop, or another driver, that got there first wins.
      const marked = new Set(await store.markPosting(run.id, platform, batch.slice(0, affordable).map((c) => ({ key: c.key, tag: `rnav:${run.id}:${platform}:${randomUUID().slice(0, 8)}` }))));
      let trouble = "";
      await Promise.all(
        batch
          .filter((c) => marked.has(c.key))
          .map(async (c) => {
            trouble = (await askOne(run, platform, c, model, who, d, mirror)) ?? trouble;
          }),
      );
      if (trouble && (mirror.unclearAnswers ?? 0) >= MAX_POST_ERRORS && Object.keys(await store.pendingByPlatform(run.id)).length) {
        await pauseSending(run.id, mirror, `${PLATFORM_LABEL[platform]} gave no clear answer ${MAX_POST_ERRORS} times in a row (${trouble.slice(0, 120)}). Those checks may already have been charged, so they failed and Continue doesn't send them again. Press Continue to send the rest; nothing was charged for the checks not sent.`);
        return;
      }
    }
  }
}

/**
 * Ask one check, once. It's only asked again by itself when it certainly wasn't charged. Otherwise it
 * fails, with any known cost, and what went wrong is returned. Nothing here throws, so one check's
 * trouble can't end the run while others are still being answered. If its status can't be saved, it stays
 * "posting", and is never asked again by itself.
 */
async function askOne(run: VisRun, platform: "claude" | "perplexity", c: { key: string; keyword: string }, model: string, who: Who, d: RunnerDeps, mirror: JobMirror): Promise<string | null> {
  const id = answerKey(run.id, platform, c.key);
  const { asking, unsaved } = answers();
  if (asking.has(id)) return null;
  asking.add(id);
  try {
    // It's been paid for, so it's kept until it's saved: if saving fails, only the save is tried again.
    const answer = unsaved.get(id) ?? (await d.answer(platform, { model, prompt: c.keyword, webSearch: true }));
    unsaved.set(id, answer);
    mirror.unclearAnswers = 0;
    attempts.delete(id);
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    if (refusedUncharged(message)) {
      const n = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, n);
      await (n < MAX_REFUSALS ? store.unmarkPosting(run.id, platform, [c.key]) : store.markFailed(run.id, platform, c.key, message)).catch(() => undefined);
      return null;
    }
    mirror.unclearAnswers = (mirror.unclearAnswers ?? 0) + 1;
    await store.markFailed(run.id, platform, c.key, `It may already have been charged, so it wasn't sent again: ${message}`, costOf(err)).catch(() => undefined);
    return message;
  } finally {
    asking.delete(id);
  }
  await saveAnswer(run, platform, c.key, who);
  return null;
}

/** Save a paid answer. It never asks for another: saving has its own tries, and two saves at once are one. */
function saveAnswer(run: VisRun, platform: VisPlatform, key: string, who: Who): Promise<void> {
  const id = answerKey(run.id, platform, key);
  const { saving } = answers();
  const started = saving.get(id);
  if (started) return started;
  const now = saveOnce(run, platform, key, who).finally(() => saving.delete(id));
  saving.set(id, now);
  return now;
}

async function saveOnce(run: VisRun, platform: VisPlatform, key: string, who: Who): Promise<void> {
  const id = answerKey(run.id, platform, key);
  const { unsaved, saveErrors } = answers();
  const answer = unsaved.get(id);
  if (!answer) return;
  const cost = Number(answer.cost) || 0;
  try {
    const facts = parseLlmAnswer(answer, who);
    await store.saveResult(run.id, platform, key, facts, stateOf(facts), cost);
    unsaved.delete(id);
    saveErrors.delete(id);
    // The answer is saved. If these fail, the keyword checks bring them in later.
    if (facts.f?.length) await Promise.resolve(recordCheckFanout(run, platform, key, facts)).catch(() => undefined);
    await Promise.resolve(recordCheckMention(run, platform, key, facts)).catch(() => undefined);
  } catch (err) {
    const n = (saveErrors.get(id) ?? 0) + 1;
    saveErrors.set(id, n);
    if (n < MAX_SAVES) return;
    try {
      await store.markFailed(run.id, platform, key, `The answer was paid for, but couldn't be saved: ${String((err as Error)?.message ?? err)}`, cost);
    } catch {
      return; // nothing can be saved now, so the answer is kept for the next round
    }
    unsaved.delete(id);
    saveErrors.delete(id);
  }
}

/**
 * Claude and Perplexity checks marked as sent. A paid answer is saved (free, even when the run is
 * stopped or paused). One with no answer, and no request still out, was cut off by a restart: it may
 * have been charged, and there's no list to look for it in, so it waits for the user's yes.
 */
async function settleAnswers(run: VisRun, platform: VisPlatform, who: Who): Promise<void> {
  const { asking, unsaved } = answers();
  const lost: string[] = [];
  for (const c of await store.inFlight(run.id, platform)) {
    const id = answerKey(run.id, platform, c.key);
    if (unsaved.has(id)) await saveAnswer(run, platform, c.key, who);
    else if (c.status === "posting" && !asking.has(id)) lost.push(c.key);
  }
  await store.markUnconfirmed(run.id, platform, lost);
}

/**
 * Collect what is ready on one queued platform; fetch by id what tasks_ready never listed. A check
 * still "posting" with no task id (a POST whose answer never came) is adopted when its tag shows up;
 * after a sweep that did not list it (on a resume, or a sweep after the failed POST), it reads as
 * unconfirmed instead of holding the run: only finished tasks are listed, so it may still be running,
 * and may already have been charged. It keeps its tag, and is still collected if it's listed later.
 */
async function collect(run: VisRun, platform: VisPlatform, who: Who, d: RunnerDeps, mirror: JobMirror): Promise<void> {
  const spec = QUEUED[platform as keyof typeof QUEUED];
  const flying = await store.inFlight(run.id, platform);
  if (!flying.length) return;
  const byTask = new Map(flying.filter((c) => c.taskId && c.status === "posted").map((c) => [c.taskId!, c]));
  const byTag = new Map(flying.filter((c) => (c.status === "posting" || c.status === "unconfirmed") && c.tag).map((c) => [c.tag!, c]));
  let ready: { id: string; tag: string | null }[] = [];
  let swept = false;
  try {
    ready = await d.transport.ready(spec.paths.tasksReady);
    swept = true;
  } catch {
    ready = [];
  }
  const handled = new Set<string>();
  for (const r of ready) {
    let check = byTask.get(r.id);
    if (!check && r.tag) {
      // A POST whose answer never came: its task id was never saved, its tag was.
      check = byTag.get(r.tag);
      if (check) await store.markPosted(run.id, platform, [{ key: check.key, taskId: r.id, cost: 0 }]);
    }
    if (!check || handled.has(check.key)) continue;
    handled.add(check.key);
    await fetchOne(run, platform, check.key, r.id, who, d);
  }
  // tasks_ready lists only what nobody collected, up to 1,000: fetch long-waiting ones directly.
  const now = d.now();
  let direct = 0;
  const unconfirmed: string[] = [];
  for (const c of flying) {
    if (handled.has(c.key)) continue;
    const age = c.postedAt ? now - Date.parse(c.postedAt) : Infinity;
    if (c.status === "posted" && c.taskId && age >= d.staleMs[run.queue] && direct < 25) {
      direct++;
      await fetchOne(run, platform, c.key, c.taskId, who, d);
    } else if (c.status === "posting" && !c.taskId && swept) {
      // Seen in a sweep after the POST that carried it failed (or after a restart) and not listed.
      const lostKey = `lost:${run.id}:${platform}:${c.key}`;
      if (mirror.sweepPosting || attempts.get(lostKey)) unconfirmed.push(c.key);
      else attempts.set(lostKey, 1);
    }
  }
  await store.markUnconfirmed(run.id, platform, unconfirmed);
}

async function fetchOne(run: VisRun, platform: VisPlatform, key: string, taskId: string, who: Who, d: RunnerDeps): Promise<void> {
  const spec = QUEUED[platform as keyof typeof QUEUED];
  const attemptKey = `${run.id}:${platform}:${key}`;
  try {
    const env = await d.transport.get(spec.paths.taskGet(taskId));
    if (PENDING_CODES.has(env.statusCode)) return;
    if (env.statusCode === 20000) {
      let facts;
      try {
        facts = spec.parse({ status_code: env.statusCode, result: env.result }, who);
      } catch {
        facts = noAnswer();
      }
      await store.saveResult(run.id, platform, key, facts, stateOf(facts), env.cost);
      if (facts.f?.length) await recordCheckFanout(run, platform, key, facts);
      await recordCheckMention(run, platform, key, facts);
      return;
    }
    if (env.statusCode === NO_RESULTS_CODE) {
      await store.saveResult(run.id, platform, key, noAnswer(), stateOf(noAnswer()), env.cost);
      return;
    }
    await store.markFailed(run.id, platform, key, `${env.statusCode} ${env.statusMessage}`.trim(), env.cost);
  } catch (err) {
    const n = (attempts.get(attemptKey) ?? 0) + 1;
    attempts.set(attemptKey, n);
    if (n >= 5) await store.markFailed(run.id, platform, key, String((err as Error)?.message ?? err));
  }
}

/** Summarise, save, prune the oldest runs' check rows, and mark the run finished. */
async function finish(id: string, status: "done" | "stopped"): Promise<void> {
  const run = (await store.getRun(id))!;
  const summary = await buildSummary(run);
  await store.setRunStatus(id, status, { finished: true, summary });
  // "Checked at these impressions": only the keywords whose answers came back.
  await store.markChecked(run.setId, await store.answeredKeys(id)).catch(() => undefined);
  const mirror = jobs().get(id);
  if (mirror) mirror.summary = summary;
  await recordFindings(run.setId).catch(() => undefined);
  await store.pruneOldChecks(run.setId).catch(() => 0);
}

/** The run's summary from its stored facts (also for a run still in progress). */
export async function buildSummary(run: VisRun) {
  const [facts, checks] = await Promise.all([store.factsOfRun(run.id), store.compactChecks(run.id)]);
  return summarize({
    runId: run.id,
    at: run.createdAt,
    target: run.target,
    platforms: run.platforms,
    keywordCount: run.keywordCount,
    facts,
    statuses: checks,
    counts: { total: run.total, done: run.done, failed: run.failed, skipped: run.skipped, cost: run.cost },
  });
}

