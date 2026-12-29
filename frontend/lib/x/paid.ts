/**
 * X Master's paid work: nothing is paid for twice, and nothing that's been paid for is lost.
 *
 * Every X Master action that can cost money (an AI, an image, X data, embeddings) runs as a job
 * here, on the server. So it doesn't matter whether its page is still open, or how many windows ask.
 *
 * - **The same request joins the job that's already running.** It's found or started with no `await` in
 *   between, so two requests at the same moment can't both start one.
 * - **What's bought is kept.** Before each paid step, the job is written to disk. If that can't be done,
 *   nothing is bought, because the result couldn't be kept. What comes back is then written too. If the
 *   job fails after that, asking again uses what was bought, and only pays for what's still missing.
 * - **Results wait to be taken.** A finished result stays until a page says it has it (`taken`), through
 *   leaving, reloading and restarting. Asking again gives that result, for free.
 * - **If it might have been paid for, it says so.** When the app closes during a paid step, nobody can know
 *   whether it was charged. The next request says that and buys nothing. Asking again after that does.
 * - **If it can't check, it doesn't pay.** When the kept jobs can't be read, nothing starts.
 * - **The price question comes first** (`price`). A request that would pay is answered with the price and
 *   a one-time approval instead. Only the same request with that approval, at that price, pays. Joining a
 *   running job, or getting a result that's already made, never needs one.
 *
 * Each job is one file in SEOFY_DATA_DIR/x-master/paid. Its name starts with its request, so a damaged file
 * still says which request it was for. Results nobody has taken are never removed to make room. When
 * there's no room for more, nothing new starts.
 *
 * Server-only.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { embedForIndex } from "@/lib/ai/embeddings";
import type { Charged } from "@/lib/ai/image-charge";
import { isPlanError, planErrorBody, planErrorStatus } from "@/lib/ai/plans";
import { xAssetsDir } from "./assets";
import { UUID_RE } from "./http";
import type { Scrubber } from "./scrub";

export type PaidKind =
  | "write" | "picture" | "read" | "preview" | "ideas" | "posts" | "source" | "samples" | "publish" | "chat" | "account";

/** What a route answers. */
export interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** What a job's work pays with. */
export interface Pay {
  /**
   * Buys something, once. If it was bought before this job stopped, this gives that instead. The result
   * must be JSON. Anything that can fail without needing to buy again belongs outside.
   */
  buy<T>(step: string, run: () => Promise<T>): Promise<T>;
  /** embedForIndex, once for each set of texts. */
  embed: (texts: string[]) => ReturnType<typeof embedForIndex>;
}

export type Work = (pay: Pay) => Promise<Answer>;

interface Kept {
  v: 1;
  id: string;
  key: string;
  property: string;
  kind: PaidKind;
  /** The request itself, so it can be finished after a restart. */
  input: unknown;
  /** What it's called on the page. */
  label: string;
  /** Where its result goes, in the page's own words. */
  place: string | null;
  state: "running" | "done" | "stopped";
  startedAt: number;
  endedAt: number | null;
  /** The step that's being bought right now. After a restart, it may have been charged. */
  paying: string | null;
  steps: Record<string, unknown>;
  answer: Answer | null;
  /** Why it stopped. */
  problem: string | null;
  /** When a page said it has the result. It's then only kept to answer a repeat (REPEAT). */
  takenAt: number | null;
}

interface Job extends Kept {
  running: Promise<Outcome> | null;
  /** Requests still waiting for its answer, and when the last one was answered. */
  waiting: number;
  answeredAt: number;
  /** One write at a time, so an older one can't land last. */
  writes: Promise<unknown>;
  bytes: number;
}

export type Outcome = {
  id: string | null;
  /** When it finished. */
  at: number | null;
} & ({ ok: true; answer: Answer } | { ok: false; error: unknown; kept: boolean; unsure?: boolean });

/** How a request got its answer. Only "new" can have paid for anything. */
export type Got = Outcome & { how: "new" | "joined" | "earlier" | "refused" };

export interface Request_ {
  kind: PaidKind;
  property: string;
  /** Everything that makes this request different from another. Two with the same input are the same job. */
  input: unknown;
  /** What finishing it needs (lib/x/jobs/finish), if that's more than `input`. */
  finish?: unknown;
  label: string;
  place?: string | null;
  /** The request's own signal, which says when its page has gone. */
  signal?: AbortSignal | null;
  /**
   * What it costs, in words. With it, nothing is paid for without an approval of this very request at this
   * price (`approval`, from the answer that asked). Without it, the caller has asked already (AI chat's card).
   */
  price?: string | null;
  approval?: string | null;
  work: Work;
}

/* ------------------------------------------------------------------ the price question */

interface Approval {
  key: string;
  price: string;
  until: number;
}
/** How long an approval can wait to be used. */
const APPROVAL_MS = 15 * 60_000;
const ga = globalThis as typeof globalThis & { __rnXApprovals?: Map<string, Approval> };
/** Only in memory: after a restart, the question is asked again. */
const approvals = (): Map<string, Approval> => (ga.__rnXApprovals ??= new Map());

/** The answer to a request that would pay: the price, and an approval for this one request. */
function askFirst(key: string, price: string, changed: boolean): Got {
  const all = approvals();
  const id = randomUUID();
  all.set(id, { key, price, until: Date.now() + APPROVAL_MS });
  for (const [old] of all) if (all.size > 200) all.delete(old);
  const message = changed
    ? "The price has changed since you said yes, so nothing was started. Check the new price."
    : "This costs money, so it needs your yes first. Nothing has been started or spent.";
  return { ok: true, how: "refused", id: null, at: null, answer: { status: 409, body: { error: "approve", message, price, approval: id } } };
}

/* ------------------------------------------------------------------ limits */

/** Results that everything has already been saved from. They can go after a day, whether or not they were seen. */
const SAVED_ANYWAY: ReadonlySet<PaidKind> = new Set(["ideas", "posts", "source", "samples", "publish", "chat", "account"]);
/** Nothing on the page needs these answers, so they count as taken straight away. */
const TAKEN_AT_ONCE: ReadonlySet<PaidKind> = new Set(["samples", "publish", "chat", "account"]);
/** For this long, the same request again is a repeat (setup that was left and done again), not a new one. */
const REPEAT: Partial<Record<PaidKind, number>> = { samples: 3_600_000, account: 3_600_000 };
/** Only ever shown, never put anywhere. So every page can have it, until another one is asked for. */
const ONLY_SHOWN: ReadonlySet<PaidKind> = new Set(["preview"]);
const DAY = 86_400_000;
export const MAX_KEPT = 100;
export const MAX_BYTES = 50 * 1024 * 1024;
/** How long an answered request has to say it has the result, before another page can offer it. */
export const GRACE_MS = 30_000;

/* ------------------------------------------------------------------ what's kept */

interface Store {
  jobs: Map<string, Job>;
  loading: Promise<void> | null;
  /** Profiles being deleted. Nothing new starts for them. */
  closing: Set<string>;
}

const g = globalThis as typeof globalThis & { __rnXPaid?: Store };
const store = (): Store => (g.__rnXPaid ??= { jobs: new Map(), loading: null, closing: new Set() });

export const paidDir = (): string => join(xAssetsDir(), "..", "paid");

const FILE_RE = /^([0-9a-f]{64})\.([0-9a-f-]{36})\.json$/;
const fileOf = (job: Pick<Kept, "key" | "id">): string => join(paidDir(), `${job.key}.${job.id}.json`);

/** The same for the same values, whatever order their keys are in. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  ) ?? "";

export const hashOf = (value: unknown): string => createHash("sha256").update(typeof value === "string" ? value : stable(value)).digest("hex");

const keyOf = (r: Pick<Request_, "kind" | "property" | "input">): string => hashOf([r.kind, r.property.toLowerCase(), r.input]);

const size = (): number => [...store().jobs.values()].reduce((n, j) => n + j.bytes, 0);

/** Writes a job so that the file is always either the old one or the new one, and is really on the disk. */
function write(job: Job): Promise<void> {
  const { running: _r, waiting: _w, answeredAt: _a, writes: _q, bytes: _b, ...kept } = job;
  const text = JSON.stringify(kept satisfies Kept);
  job.bytes = Buffer.byteLength(text);
  const next = job.writes.catch(() => undefined).then(async () => {
    if (store().jobs.get(job.id) !== job) return;
    const file = fileOf(job);
    await mkdir(paidDir(), { recursive: true });
    const handle = await open(`${file}.tmp`, "w");
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(`${file}.tmp`, file);
  });
  job.writes = next;
  return next;
}

/** For a write that mustn't stop the job. What it says is still in memory. */
const writeLater = (job: Job): Promise<void> =>
  write(job).catch((err: Error) => console.error("[x-master] couldn't keep a paid job on disk:", String(err?.message ?? err).slice(0, 200)));

async function forget(job: Job): Promise<void> {
  store().jobs.delete(job.id);
  await job.writes.catch(() => undefined);
  await unlink(fileOf(job)).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "ENOENT") console.error("[x-master] couldn't remove a finished paid job:", err.code ?? err.message);
  });
}

function revive(k: Kept, bytes: number): Job {
  return { ...k, running: null, waiting: 0, answeredAt: 0, writes: Promise.resolve(), bytes };
}

/**
 * Reads what was kept, once. If that fails, nothing is remembered as "nothing there": the next request
 * tries again, and until it works, nothing can be bought.
 */
function ready(): Promise<void> {
  const s = store();
  return (s.loading ??= load().catch((err: unknown) => {
    s.loading = null;
    throw err;
  }));
}

async function load(): Promise<void> {
  await mkdir(paidDir(), { recursive: true });
  const found = new Map<string, Job>();
  for (const name of await readdir(paidDir())) {
    const m = FILE_RE.exec(name);
    if (!m) continue;
    const [, key, id] = m;
    const text = await readFile(join(paidDir(), name), "utf8");
    let kept: Kept | null = null;
    try {
      const x = JSON.parse(text) as Kept;
      if (x?.v === 1 && x.id === id && x.key === key && typeof x.property === "string" && x.steps && typeof x.steps === "object") kept = x;
    } catch {
      /* damaged: see below */
    }
    if (!kept) {
      // Its name says which request it was for, so that one can't be bought again without saying so. The
      // file itself is kept.
      await rename(join(paidDir(), name), join(paidDir(), `${name}.damaged`));
      kept = {
        v: 1, id, key, property: "", kind: "write", input: null, label: "Earlier work", place: null, state: "stopped", startedAt: Date.now(),
        endedAt: Date.now(), paying: "unknown", steps: {}, answer: null, problem: "Its record was damaged.", takenAt: null,
      };
    }
    if (kept.state === "running") {
      kept = { ...kept, state: "stopped", endedAt: Date.now(), problem: CLOSED };
    }
    found.set(id, revive(kept, Buffer.byteLength(text)));
  }
  for (const [id, job] of found) store().jobs.set(id, job);
}

const CLOSED = "RanknestAI closed before it had finished.";

/** Old results with nothing left in them to lose. */
function tidy(): void {
  const now = Date.now();
  for (const job of store().jobs.values()) {
    if (job.running || job.state !== "done" || job.endedAt === null) continue;
    const repeat = REPEAT[job.kind] ?? 0;
    if (job.takenAt !== null ? now - job.endedAt >= repeat : SAVED_ANYWAY.has(job.kind) && now - job.endedAt > DAY) void forget(job);
  }
}

/* ------------------------------------------------------------------ doing a job */

/**
 * A problem the user can act on. Thrown, so anything already bought is kept. (An answer with an error in
 * it means there's nothing to keep.)
 */
export class PaidError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Whether whatever failed may still have been charged for (lib/ai/image-charge). "no" only when certain. */
    readonly charged: Charged = "no",
  ) {
    super(message);
  }
}

/**
 * Whether a paid step that failed may have been charged for anyway: its request may have reached the
 * provider before the answer was lost (a dropped connection, or a time limit). If so, it's never tried
 * again without saying so first.
 */
function mayHaveCharged(err: unknown): boolean {
  if (err instanceof PaidError) return err.charged !== "no";
  if (err instanceof CantKeep || err instanceof NeedsPaying || isPlanError(err)) return false;
  const name = (err as { name?: unknown } | null)?.name;
  return err instanceof TypeError || name === "AbortError" || name === "TimeoutError";
}

/** The job couldn't be written down first, so nothing was bought. */
class CantKeep extends Error {}
/** It's being finished for free, and needs something that was never bought. */
class NeedsPaying extends Error {}

/**
 * For something the job can do without: if it failed, or was never bought, this is used instead. But
 * never when the job couldn't be written down. Then nothing more may be bought, and the user is told why.
 */
export const orElse = <T>(value: T) => (err: unknown): T => {
  if (err instanceof CantKeep) throw err;
  return value;
};

interface Packed {
  vectors: string[] | null;
  error?: string;
}
/** Vectors are big, so they're kept as the bytes of their numbers. */
const pack = (vectors: number[][] | null): string[] | null =>
  vectors && vectors.map((v) => Buffer.from(Float32Array.from(v).buffer).toString("base64"));
const unpack = (vectors: string[] | null): number[][] | null =>
  vectors && vectors.map((v) => {
    const b = Buffer.from(v, "base64");
    return [...new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))];
  });

function payFor(job: Job, canPay: boolean): Pay {
  const buy = async <T>(step: string, run: () => Promise<T>): Promise<T> => {
    if (Object.hasOwn(job.steps, step)) return job.steps[step] as T;
    if (!canPay) throw new NeedsPaying("Part of this was never made, so finishing it isn't free.");
    job.paying = step;
    try {
      await write(job);
    } catch (err) {
      job.paying = null;
      throw new CantKeep((err as NodeJS.ErrnoException).code ?? "disk");
    }
    let got: T;
    try {
      got = await run();
    } catch (err) {
      // The answer may have been lost after the charge. Then the job stays, saying so.
      job.paying = mayHaveCharged(err) ? step : null;
      throw err;
    }
    job.steps[step] = got === undefined ? null : got;
    job.paying = null;
    await writeLater(job);
    return got;
  };
  return {
    buy,
    async embed(texts) {
      const step = `embed ${hashOf(texts)}`;
      // Finishing for free: it's still found by its words.
      if (!canPay && !Object.hasOwn(job.steps, step)) return { vectors: null };
      const kept = await buy<Packed>(step, async () => {
        const { vectors, error } = await embedForIndex(texts, { xPosts: true });
        return { vectors: pack(vectors), ...(error ? { error } : {}) };
      });
      return { vectors: unpack(kept.vectors), ...(kept.error ? { error: kept.error } : {}) };
    },
  };
}

const whyOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 200);

async function run(job: Job, work: Work, canPay: boolean): Promise<Outcome> {
  const { id } = job;
  let outcome: Outcome;
  try {
    const answer = await work(payFor(job, canPay));
    if (answer.status < 400 && !answer.body.error && answer.body.ok !== false) {
      Object.assign(job, { state: "done", endedAt: Date.now(), answer, steps: {}, paying: null, problem: null } satisfies Partial<Job>);
      // Without a profile, no page could ever list it.
      if (TAKEN_AT_ONCE.has(job.kind) || !job.property) job.takenAt = job.endedAt;
      await writeLater(job);
    } else {
      // It says itself why there's nothing to keep.
      await forget(job);
    }
    outcome = { ok: true, id, at: job.endedAt, answer };
  } catch (error) {
    const kept = Object.keys(job.steps).length > 0;
    const unsure = !!job.paying;
    if (kept || unsure || error instanceof NeedsPaying) {
      Object.assign(job, { state: "stopped", endedAt: Date.now(), problem: whyOf(error) } satisfies Partial<Job>);
      await writeLater(job);
    } else await forget(job);
    outcome = { ok: false, id, at: null, error, kept, unsure };
  }
  job.running = null;
  job.answeredAt = Date.now();
  tidy();
  return outcome;
}

const refuse = (status: number, error: string, message: string): Got => ({ ok: true, how: "refused", id: null, at: null, answer: { status, body: { error, message } } });

/** Waits for a job, and knows when the page waiting for it has gone. */
async function wait(job: Job, running: Promise<Outcome>, signal: AbortSignal | null | undefined, how: Got["how"]): Promise<Got> {
  job.waiting += 1;
  let here = true;
  const leave = () => {
    if (!here) return;
    here = false;
    job.waiting -= 1;
  };
  if (signal?.aborted) leave();
  signal?.addEventListener("abort", leave, { once: true });
  try {
    return { ...(await running), how };
  } finally {
    signal?.removeEventListener("abort", leave);
    // A page that left can't have had the answer.
    if (!here && job.waiting === 0) job.answeredAt = 0;
    leave();
  }
}

/** Starts a paid job, joins the same one, or gives its result if it has already finished. */
export async function paidJob(r: Request_): Promise<Got> {
  try {
    await ready();
  } catch (err) {
    console.error("[x-master] couldn't read the kept paid jobs:", whyOf(err));
    return refuse(503, "unsure", "RanknestAI can't check what has already been made, so it didn't start anything or spend anything. Try again.");
  }

  // From here until the job is in the list, there's no `await`: nothing else can run in between.
  const s = store();
  tidy();
  const key = keyOf(r);
  const now = Date.now();
  const same = [...s.jobs.values()].filter((j) => j.key === key);
  const live = same.find((j) => j.running);
  if (live) return wait(live, live.running!, r.signal, "joined");
  const done = same.find((j) => j.state === "done" && j.answer && (j.takenAt === null || now - j.endedAt! < (REPEAT[j.kind] ?? 0)));
  if (done) {
    done.answeredAt = now;
    return { ok: true, how: "earlier", id: done.id, at: done.endedAt, answer: done.answer! };
  }
  if (s.closing.has(r.property)) return refuse(409, "closing", "This profile is being deleted, so nothing was started.");
  let job = same.find((j) => j.state === "stopped") ?? null;
  if (job?.paying) {
    // Nobody can know whether that step was charged. Say so once, and buy nothing.
    job.paying = null;
    const empty = !Object.keys(job.steps).length;
    if (empty) void forget(job);
    else void writeLater(job);
    const closed = job.problem === CLOSED;
    return refuse(
      409, "interrupted",
      `${closed ? "RanknestAI closed while this was being made" : "The last try ended without an answer after it was sent"}, so it may already have been charged. Nothing new was started.${empty ? "" : " What had already been paid for is kept."} To go on, ask for it again.`,
    );
  }
  if (!job && ([...s.jobs.values()].filter((j) => j.takenAt === null).length >= MAX_KEPT || size() >= MAX_BYTES)) {
    return refuse(409, "full", "X Master is already keeping as many finished results as it can, so it didn't start anything or spend anything. To make room, open each profile's pages, then use or dismiss what's waiting there.");
  }
  // It's about to pay (or, after a stop, to pay for what's missing). Only for this request, at this price.
  if (r.price != null) {
    const yes = r.approval ? approvals().get(r.approval) : undefined;
    if (!yes || yes.key !== key || yes.price !== r.price || yes.until < now) return askFirst(key, r.price, yes?.key === key);
    approvals().delete(r.approval!);
  }
  if (!job) {
    job = revive({
      v: 1, id: randomUUID(), key, property: r.property, kind: r.kind, input: r.finish ?? r.input, label: r.label.slice(0, 120), place: r.place?.slice(0, 500) ?? null,
      state: "running", startedAt: now, endedAt: null, paying: null, steps: {}, answer: null, problem: null, takenAt: null,
    }, 0);
    s.jobs.set(job.id, job);
  } else {
    // What it had bought is used, so only what's missing is paid for.
    Object.assign(job, { state: "running", problem: null, place: r.place?.slice(0, 500) ?? job.place } satisfies Partial<Job>);
  }
  job.running = run(job, r.work, true);
  return wait(job, job.running, r.signal, "new");
}

/* ------------------------------------------------------------------ for the pages */

/** A job as a page sees it. */
export interface PaidView {
  id: string;
  kind: PaidKind;
  label: string;
  place: string | null;
  state: Kept["state"];
  startedAt: number;
  endedAt: number | null;
  /** It can be opened: it's done, and no other page is waiting for it or has just had it. */
  ready: boolean;
  problem: string | null;
  /** It may have been charged, but there's nothing to show for it. */
  unsure: boolean;
  /** Something was bought, and is kept. */
  kept: boolean;
}

const isReady = (j: Job): boolean =>
  !j.running && j.state === "done" && (ONLY_SHOWN.has(j.kind) || (j.waiting === 0 && Date.now() - j.answeredAt >= GRACE_MS));

/** A profile's jobs that are running, stopped, or have a result nobody has taken. Throws if they can't be read. */
export async function paidJobs(property: string): Promise<PaidView[]> {
  await ready();
  tidy();
  return [...store().jobs.values()]
    .filter((j) => j.property === property && (j.running || j.takenAt === null))
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((j) => ({
      id: j.id, kind: j.kind, label: j.label, place: j.place, state: j.running ? ("running" as const) : j.state, startedAt: j.startedAt, endedAt: j.endedAt,
      ready: isReady(j), problem: j.problem, unsure: !j.running && !!j.paying, kept: Object.keys(j.steps).length > 0,
    }));
}

/**
 * Gives a page the result, if no other page has it. That page then has a while to say it's safe (`taken`).
 * If it never does, another page can open it. So two windows can't both put the same result in.
 */
export async function openPaid(property: string, id: string): Promise<Got | null> {
  const job = await own(property, id);
  // No `await` from here, so only one page is given it.
  if (!job || job.takenAt !== null || !isReady(job)) return null;
  job.answeredAt = Date.now();
  return { ok: true, how: "earlier", id, at: job.endedAt, answer: job.answer! };
}

/** The job, if it's this profile's. */
async function own(property: string, id: string): Promise<Job | null> {
  if (!UUID_RE.test(id)) return null;
  await ready();
  const job = store().jobs.get(id);
  return job && job.property === property ? job : null;
}

/** A page has the result safely. Asking for the same thing after this is a new request. */
export async function takePaid(property: string, id: string): Promise<boolean> {
  const job = await own(property, id);
  if (!job || job.running || job.state !== "done") return false;
  job.takenAt ??= Date.now();
  if (REPEAT[job.kind]) await writeLater(job);
  else await forget(job);
  return true;
}

/** The user doesn't want it. Never one that's running. */
export async function dropPaid(property: string, id: string): Promise<boolean> {
  const job = await own(property, id);
  if (!job || job.running) return false;
  await forget(job);
  return true;
}

/** Finishes a stopped job with only what it had already bought. It never pays for anything. */
export async function finishPaid(property: string, id: string, workFor: (kind: PaidKind, property: string, input: unknown) => Work | null): Promise<Got | null> {
  const job = await own(property, id);
  // No `await` from here until it's running.
  if (!job) return null;
  if (job.running) return wait(job, job.running, null, "joined");
  if (job.state === "done") return { ok: true, how: "earlier", id, at: job.endedAt, answer: job.answer! };
  const work = Object.keys(job.steps).length ? workFor(job.kind, property, job.input) : null;
  if (!work) return refuse(409, "nothing", "Nothing from this was kept, so there's nothing to finish.");
  Object.assign(job, { state: "running", problem: null } satisfies Partial<Job>);
  job.running = run(job, work, false);
  return wait(job, job.running, null, "earlier");
}

/**
 * Before a profile is deleted: nothing new can start for it. Null if something is still running, so what
 * that has bought isn't lost. Otherwise, what to call when the delete has ended, saying whether it worked.
 */
export async function closePaid(property: string): Promise<((deleted: boolean) => Promise<void>) | null> {
  await ready();
  const s = store();
  if (s.closing.has(property) || [...s.jobs.values()].some((j) => j.property === property && j.running)) return null;
  s.closing.add(property);
  return async (deleted) => {
    if (deleted) await Promise.all([...s.jobs.values()].filter((j) => j.property === property).map(forget));
    s.closing.delete(property);
  };
}

/** Whether anything is being bought or written for any profile right now. */
export async function paidRunning(): Promise<boolean> {
  await ready();
  return [...store().jobs.values()].some((j) => j.running);
}

/** Everything that's kept from finished and stopped jobs, to look through. */
export async function paidValues(): Promise<unknown[]> {
  await ready();
  return [...store().jobs.values()].map((j) => [j.input, j.steps, j.answer]);
}

/**
 * Takes something out of everything that's kept here (lib/x/removal). A result that was asked for with it
 * goes as a whole: it can't be asked for again. Returns how many results were changed or removed.
 */
export async function cleanPaid({ clean, is }: Pick<Scrubber, "clean" | "is">): Promise<number> {
  await ready();
  let n = 0;
  for (const job of [...store().jobs.values()]) {
    if (is(job.input) || clean(job.input, "own") !== job.input) {
      await forget(job);
      n++;
      continue;
    }
    const steps = clean(job.steps);
    const answer = clean(job.answer);
    const label = clean(job.label);
    if (steps === job.steps && answer === job.answer && label === job.label) continue;
    // The numbers made from a text (its embedding) say what it was about, so they go with it.
    job.steps = Object.fromEntries(Object.entries(steps).filter(([name]) => !name.startsWith("embed ")));
    Object.assign(job, { answer, label });
    await write(job);
    n++;
  }
  return n;
}

/** Forgets answers in memory (sharedCheck) that have it. */
export async function cleanShared({ clean }: Pick<Scrubber, "clean">): Promise<void> {
  for (const [key, x] of [...(s2.__rnXShared ?? [])]) {
    const value = await (x.value as Promise<unknown>).catch(() => null);
    if (clean(value) !== value && s2.__rnXShared?.get(key) === x) s2.__rnXShared.delete(key);
  }
}

/** Where a page wants the result, from its request. */
export const placeOf = (req: Request): string | null => req.headers.get("x-rn-place");

/** What the page is told, with how it got it (`paid`). */
export function respond(got: Got): NextResponse {
  const paid = got.id ? { id: got.id, how: got.how, at: got.at } : undefined;
  if (got.ok) return NextResponse.json({ ...got.answer.body, ...(paid ? { paid } : {}) }, { status: got.answer.status });
  if (got.error instanceof CantKeep) {
    return NextResponse.json(
      { error: "cant_keep", message: `RanknestAI can't save to its data folder (${got.error.message}), so it didn't start this or spend anything. Free some disk space, then try again.` },
      { status: 507 },
    );
  }
  const rest = got.kept
    ? " What was already paid for is kept, and won't be paid for again."
    : got.unsure ? " It may already have been charged, so it won't be tried again without saying so." : "";
  const about = got.kept ? { paid } : {};
  if (got.error instanceof PaidError) {
    return NextResponse.json({ error: got.error.code, message: got.error.message + rest, ...about }, { status: got.error.status });
  }
  // A plan that can't answer (signed out, at its limit, Claude Code missing) is the user's to fix, so it
  // says so in its own words.
  if (isPlanError(got.error)) {
    const said = planErrorBody(got.error);
    return NextResponse.json({ ...said, ...("message" in said ? { message: `${said.message}${rest}` } : {}), ...about }, { status: planErrorStatus(got.error) });
  }
  console.error("[x-master]", got.error);
  return NextResponse.json(
    { error: got.kept ? "unsaved" : "failed", message: `RanknestAI couldn't finish that: ${whyOf(got.error).replace(/[.\s]*$/, "")}.${rest}`, ...about },
    { status: 500 },
  );
}

/* ------------------------------------------------------------------ small checks */

interface Shared {
  at: number;
  value: Promise<unknown>;
  ended: boolean;
}
const s2 = globalThis as typeof globalThis & { __rnXShared?: Map<string, Shared> };

/** What a check found less than `keepMs` ago, or is finding out now. Undefined when it would have to be made. */
export function sharedAnswer<T>(key: string, keepMs: number): Promise<T> | undefined {
  const have = s2.__rnXShared?.get(key);
  return have && (!have.ended || Date.now() - have.at < keepMs) ? (have.value as Promise<T>) : undefined;
}

/**
 * For a small paid check that has nothing to keep. The same one at the same time is made once, and its
 * answer is used again for `keepMs` if `worth` says so. `again` makes a new one, unless one is being made.
 * It's only in memory.
 */
export function sharedCheck<T>(key: string, keepMs: number, make: () => Promise<T>, worth: (value: T) => boolean = () => true, again = false): Promise<T> {
  const all = (s2.__rnXShared ??= new Map());
  const have = all.get(key);
  if (have && (!have.ended || (!again && Date.now() - have.at < keepMs))) return have.value as Promise<T>;
  const mine: Shared = { at: Date.now(), value: make(), ended: false };
  all.delete(key);
  all.set(key, mine);
  for (const [old, x] of all) if (all.size > 200 && x.ended) all.delete(old);
  const drop = () => void (all.get(key) === mine && all.delete(key));
  (mine.value as Promise<T>).then(
    (value) => {
      Object.assign(mine, { ended: true, at: Date.now() });
      if (!keepMs || !worth(value)) drop();
    },
    drop,
  );
  return mine.value as Promise<T>;
}
