/**
 * DataForSEO's queued mode — task_post → tasks_ready → task_get — for bulk work that would cost
 * 3x as much on Live and needs no answer within seconds (AI Visibility's keyword × platform runs).
 *
 * client.ts dfsPost sends ONE task and returns its first result, which is right for Live and wrong
 * here: a task_post carries up to 100 tasks and every one of them succeeds, fails or is charged on
 * its own. So each call below returns the per-task envelope (id, code, message, cost, tag), never
 * a single result, and the caller decides what a 40000-range code on one task means for the run.
 *
 * Billing, from DataForSEO's pricing pages: a queued task is charged when it is SET (the cost is
 * on the task_post answer); "Retrieving the results of a queued task is also free". The docs'
 * own task_get samples disagree (some show a cost), so task_get's cost is returned too and the
 * run adds both — whatever DataForSEO reports is what the user is told they paid.
 *
 * No ambient Stop signal on purpose: these run inside a background job that outlives any request
 * or chat turn (Stop on the job is the job's own flag, checked between calls). Each call has its
 * own timeout.
 *
 * Server-only.
 */

import { authHeader } from "./client";
import type { DfsPayload } from "./client";

const DFS_BASE = "https://api.dataforseo.com/v3";

/** DataForSEO refuses the tasks past 100 in one POST (error 40006). */
export const MAX_TASKS_PER_POST = 100;

/** One task as a task_post / task_get / tasks_ready answer reports it. */
export interface DfsTaskEnvelope<T = unknown> {
  id: string;
  statusCode: number;
  statusMessage: string;
  /** USD charged for this task by this call (0 when free). */
  cost: number;
  /** The `tag` the task was posted with (echoed in `data`), when there is one. */
  tag: string | null;
  result: T[] | null;
}

/** A tasks_ready row: a finished task not collected yet. */
export interface DfsReadyTask {
  id: string;
  tag: string | null;
  datePosted: string | null;
}

/** Task codes that mean "not finished yet": come back later, it is neither done nor failed. */
export const PENDING_CODES = new Set([40601, 40602]);
/** "No Search Results." — the query ran and found nothing: an empty answer, not a failure. */
export const NO_RESULTS_CODE = 40102;

type RawTask = {
  id?: string;
  status_code?: number;
  status_message?: string;
  cost?: number;
  data?: { tag?: string } | null;
  result?: unknown[] | null;
};

type RawEnvelope = { status_code?: number; status_message?: string; tasks?: RawTask[] };

const toEnvelope = <T>(task: RawTask): DfsTaskEnvelope<T> => ({
  id: String(task.id ?? ""),
  statusCode: Number(task.status_code) || 0,
  statusMessage: String(task.status_message ?? ""),
  cost: Number(task.cost) || 0,
  tag: typeof task.data?.tag === "string" ? task.data.tag : null,
  result: Array.isArray(task.result) ? (task.result as T[]) : null,
});

/** The account-level answer: anything but 20000/20100 means no task in the call ran. */
function checkEnvelope(json: RawEnvelope): void {
  if (json.status_code && json.status_code !== 20000 && json.status_code !== 20100) {
    throw new Error(`dataforseo ${json.status_code}: ${json.status_message ?? "error"}`);
  }
}

async function call(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 60_000): Promise<RawEnvelope> {
  const res = await fetch(`${DFS_BASE}${path}`, {
    method,
    headers: { Authorization: await authHeader(), ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`dataforseo ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as RawEnvelope;
  checkEnvelope(json);
  return json;
}

/**
 * POST up to 100 tasks to `<base>/task_post` and return one envelope per task, in the order sent
 * (DataForSEO answers in order; the `tag` each payload carries is the cross-check). A thrown error
 * means the whole call failed and nothing was set — nothing was charged either.
 */
export async function dfsTaskPost(path: string, payloads: DfsPayload[]): Promise<DfsTaskEnvelope[]> {
  if (!payloads.length) return [];
  if (payloads.length > MAX_TASKS_PER_POST) throw new Error(`dataforseo: at most ${MAX_TASKS_PER_POST} tasks per task_post`);
  const json = await call("POST", path, payloads);
  return (json.tasks ?? []).map((t) => toEnvelope(t));
}

/** GET `<base>/tasks_ready`: the finished tasks of this endpoint not collected yet (DataForSEO lists up to 1,000). */
export async function dfsTasksReady(path: string): Promise<DfsReadyTask[]> {
  const json = await call("GET", path, undefined, 30_000);
  const out: DfsReadyTask[] = [];
  for (const task of json.tasks ?? []) {
    for (const row of (task.result ?? []) as { id?: string; tag?: string; date_posted?: string }[]) {
      if (row?.id) out.push({ id: String(row.id), tag: typeof row.tag === "string" ? row.tag : null, datePosted: row.date_posted ?? null });
    }
  }
  return out;
}

/** GET `<base>/task_get/advanced/<id>`: the task's envelope with its result (null while it is still queued). */
export async function dfsTaskGet<T = unknown>(path: string): Promise<DfsTaskEnvelope<T>> {
  const json = await call("GET", path, undefined, 60_000);
  const task = json.tasks?.[0];
  if (!task) throw new Error("dataforseo: empty task list");
  return toEnvelope<T>(task);
}

/** GET /appendix/user_data → the account's balance in USD (free). */
export async function dfsBalance(): Promise<number> {
  const json = await call("GET", "/appendix/user_data", undefined, 20_000);
  const result = json.tasks?.[0]?.result?.[0] as { money?: { balance?: number } } | undefined;
  const balance = Number(result?.money?.balance);
  if (!Number.isFinite(balance)) throw new Error("dataforseo: no balance in user_data");
  return balance;
}

/** The transport a queued run uses — the real one here, a simulated DataForSEO in tests. */
export interface DfsQueueTransport {
  post(path: string, payloads: DfsPayload[]): Promise<DfsTaskEnvelope[]>;
  ready(path: string): Promise<DfsReadyTask[]>;
  get(path: string): Promise<DfsTaskEnvelope>;
}

export const REAL_QUEUE_TRANSPORT: DfsQueueTransport = { post: dfsTaskPost, ready: dfsTasksReady, get: dfsTaskGet };
