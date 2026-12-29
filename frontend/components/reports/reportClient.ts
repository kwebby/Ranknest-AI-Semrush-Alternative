"use client";

/**
 * What the report sheet and the CSV button share: JSON requests the way every write in the app
 * makes them (same origin, Content-Type: application/json — refuseCrossSite turns away anything
 * else), plain words for a failed answer, and opening a file outside the app window.
 */

/** A Library item, as the report routes hand it to onDone (the contract with the audits UI). */
export interface ReportLibraryItem {
  id: string;
  seq: number;
  url: string;
  title: string;
}

export class ReportRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Plain words for statuses whose body says nothing useful. */
function fallbackMessage(status: number): string {
  if (status === 404) return "That audit is no longer saved. Run it again to make a report.";
  if (status === 403) return "RanknestAI refused that request. Reload the page and try again.";
  if (status === 413) return "That request was too large.";
  if (status >= 500) return "Something went wrong on this computer. Try again in a moment.";
  return "That didn't work. Try again.";
}

export async function reportFetch<T>(url: string, init: { method?: "GET" | "POST" | "DELETE"; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const method = init.method ?? "GET";
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      cache: "no-store",
      signal: init.signal,
      headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(init.body ?? {}),
    });
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") throw err;
    throw new ReportRequestError(0, "network", "RanknestAI's server is not answering. Check that the app is running, then try again.");
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string; message?: string }) | null;
  if (!res.ok) {
    throw new ReportRequestError(res.status, body?.error ?? "failed", body?.message || fallbackMessage(res.status));
  }
  return body as T;
}

/** Open a Library file or a report link in a new tab. */
export function openOutside(path: string): void {
  const url = new URL(path, window.location.origin).toString();
  window.open(url, "_blank", "noopener,noreferrer");
}

/** "0:42", "1:05". */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
