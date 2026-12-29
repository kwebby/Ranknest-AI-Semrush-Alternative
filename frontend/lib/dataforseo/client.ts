/**
 * DataForSEO v3 transport — the one place every research tool (domain, backlinks,
 * keywords, SERP) talks to the provider.
 *
 * Credentials come from the user's env file via envValue(), never process.env
 * directly, so a key pasted into Settings → API Keys works without a restart.
 * When they are missing every research service falls back to its demo dataset
 * instead of throwing, which is why hasDataForSeoCredentials() is exported
 * separately from the request helpers.
 *
 * Error strings matter: callers match /not_configured/ on the message to decide
 * between HTTP 409 (tell the user to add keys) and 502 (upstream failure).
 *
 * Every request ends at its own timeout or at the AI chat run's Stop, whichever comes
 * first (lib/ai/agent/signal: a tool's call carries the run's signal as ambient state, so
 * the research services in between need not pass it). Without that, Stop only ended the
 * chat's wait while a multi-request lookup went on spending credits. Outside a run there
 * is no ambient signal and only the timeout applies.
 *
 * Server-only.
 */

import { signalWith } from "@/lib/ai/agent/signal";
import { envValue } from "@/lib/env-file";

const DFS_BASE = "https://api.dataforseo.com/v3";

/** A DataForSEO task payload — one object per task, we only ever send one. */
export type DfsPayload = Record<string, unknown>;

/** DataForSEO filter triplets, e.g. ["keyword_info.search_volume", ">", 10]. */
export type DfsFilter = (string | number | boolean | DfsFilter)[];

type DfsTask<T> = {
  status_code?: number;
  status_message?: string;
  result?: T[] | null;
};

type DfsEnvelope<T> = {
  status_code?: number;
  status_message?: string;
  tasks?: DfsTask<T>[];
};

/** Has the user supplied DataForSEO credentials? Drives every demo-data fallback. */
export async function hasDataForSeoCredentials(): Promise<boolean> {
  const username = await envValue("DATAFORSEO_USERNAME");
  const password = await envValue("DATAFORSEO_PASSWORD");
  return !!(username && password);
}

export async function authHeader(): Promise<string> {
  const username = await envValue("DATAFORSEO_USERNAME");
  const password = await envValue("DATAFORSEO_PASSWORD");
  if (!username || !password) throw new Error("dataforseo_not_configured");
  return "Basic " + Buffer.from(`${username}:${password}`).toString("base64");
}

/**
 * POST one live task and return its FIRST result object.
 *
 * Two success codes exist: 20000 ("ok") and 20100 ("task created") — live
 * endpoints answer with 20100 while still carrying the payload, so both pass.
 * Task-level codes >= 40000 are errors even when the envelope says ok.
 */
export async function dfsPost<T>(path: string, payload: DfsPayload, opts?: { timeoutMs?: number }): Promise<T> {
  const res = await fetch(`${DFS_BASE}${path}`, {
    method: "POST",
    headers: { Authorization: await authHeader(), "Content-Type": "application/json" },
    body: JSON.stringify([payload]),
    signal: signalWith(AbortSignal.timeout(opts?.timeoutMs ?? 60_000)),
  });
  if (!res.ok) throw new Error(`dataforseo ${res.status}: ${(await res.text()).slice(0, 300)}`);

  const json = (await res.json()) as DfsEnvelope<T>;
  if (json.status_code && json.status_code !== 20000 && json.status_code !== 20100) {
    throw new Error(`dataforseo ${json.status_code}: ${json.status_message ?? "error"}`);
  }
  const task = json.tasks?.[0];
  if (!task) throw new Error("dataforseo: empty task list");
  if (task.status_code && task.status_code >= 40000) {
    throw new Error(`dataforseo task ${task.status_code}: ${task.status_message ?? "error"}`);
  }
  const result = task.result?.[0];
  if (result == null) throw new Error("dataforseo: empty result");
  return result;
}

/** Same as dfsPost but returns EVERY result of the task (some endpoints page across results). */
export async function dfsPostAll<T>(path: string, payload: DfsPayload): Promise<T[]> {
  const res = await fetch(`${DFS_BASE}${path}`, {
    method: "POST",
    headers: { Authorization: await authHeader(), "Content-Type": "application/json" },
    body: JSON.stringify([payload]),
    signal: signalWith(AbortSignal.timeout(60_000)),
  });
  if (!res.ok) throw new Error(`dataforseo ${res.status}: ${(await res.text()).slice(0, 300)}`);

  const json = (await res.json()) as DfsEnvelope<T>;
  if (json.status_code && json.status_code !== 20000 && json.status_code !== 20100) {
    throw new Error(`dataforseo ${json.status_code}: ${json.status_message ?? "error"}`);
  }
  const task = json.tasks?.[0];
  if (!task) throw new Error("dataforseo: empty task list");
  if (task.status_code && task.status_code >= 40000) {
    throw new Error(`dataforseo task ${task.status_code}: ${task.status_message ?? "error"}`);
  }
  return task.result ?? [];
}

/** One live task as DataForSEO answered it: its status, what it cost, and its results. */
export type DfsLiveTask<T> = {
  statusCode: number;
  statusMessage: string;
  /** USD charged for the task, as DataForSEO reported it; null when the envelope left it out. */
  cost: number | null;
  result: T[];
};

/**
 * POST one live task and return the TASK, not just its first result — for callers that show the
 * real `cost` afterwards, or that read a task-level code as an answer rather than a failure (Google
 * AI Mode's 40102 "No Search Results" means it gave no answer). Transport and envelope errors still
 * throw as dfsPost's do.
 */
export async function dfsLiveTask<T>(path: string, payload: DfsPayload, opts?: { timeoutMs?: number }): Promise<DfsLiveTask<T>> {
  const res = await fetch(`${DFS_BASE}${path}`, {
    method: "POST",
    headers: { Authorization: await authHeader(), "Content-Type": "application/json" },
    body: JSON.stringify([payload]),
    signal: signalWith(AbortSignal.timeout(opts?.timeoutMs ?? 60_000)),
  });
  if (!res.ok) throw new Error(`dataforseo ${res.status}: ${(await res.text()).slice(0, 300)}`);

  const json = (await res.json()) as DfsEnvelope<T> & { tasks?: (DfsTask<T> & { cost?: number })[] };
  if (json.status_code && json.status_code !== 20000 && json.status_code !== 20100) {
    throw new Error(`dataforseo ${json.status_code}: ${json.status_message ?? "error"}`);
  }
  const task = json.tasks?.[0];
  if (!task) throw new Error("dataforseo: empty task list");
  return {
    statusCode: task.status_code ?? 20000,
    statusMessage: task.status_message ?? "",
    cost: typeof task.cost === "number" ? task.cost : null,
    result: task.result ?? [],
  };
}

/** GET a reference endpoint (locations, languages, …). Never throws on task codes. */
export async function dfsGet<T>(path: string): Promise<T[]> {
  const res = await fetch(`${DFS_BASE}${path}`, {
    headers: { Authorization: await authHeader() },
    signal: signalWith(AbortSignal.timeout(30_000)),
  });
  if (!res.ok) throw new Error(`dataforseo ${res.status}`);
  const json = (await res.json()) as DfsEnvelope<T>;
  return json.tasks?.[0]?.result ?? [];
}

/** DataForSEO rejects limits outside 1…1000. */
export function clampLimit(limit: number | undefined, fallback = 100): number {
  return Math.min(Math.max(limit ?? fallback, 1), 1000);
}

/* Spelling aliases — the codebase grew three names for each of these. */
export const dataForSeoPost = dfsPost;
export const dataforseoPost = dfsPost;
export const dataForSeoGet = dfsGet;
export const dataforseoGet = dfsGet;
export const dataForSeoConfigured = hasDataForSeoCredentials;
export const dataforseoConfigured = hasDataForSeoCredentials;
