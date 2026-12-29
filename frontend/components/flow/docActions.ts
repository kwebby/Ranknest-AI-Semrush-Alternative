import { messageIn } from "./ask";
import type { Depth, FactReport, JobState, ResearchDigest } from "./types";

/**
 * The document actions an AI Flow document offers outside its own canvas — the Planner's
 * document overlay (components/planner/DocOverlay.tsx) edits a flow node through them.
 *
 * They are the same calls FlowApp makes (research and fact-check jobs on /api/flow/job,
 * polled to completion; exports through /api/flow/export) lifted into plain functions, so a
 * second surface does not re-implement the job protocol. FlowApp keeps its own private copy
 * of the jobs for now; its exports come through exportDocument too.
 *
 * Differences from FlowApp's inline versions, all deliberate:
 *  - `pollJob` stops on a 404 (the in-memory job registry is gone — the app restarted) and
 *    after a hard time limit. FlowApp's loop polls a lost job forever.
 *  - A few failed polls in a row are tolerated before giving up, so a sleeping laptop or a
 *    network blip does not throw away a three-minute research run.
 *  - Failures throw with a plain reason instead of returning silently, so the caller can
 *    tell the user what happened.
 *  - The PDF is printed from a sandboxed frame on this page, never a window of the app's own
 *    origin that the export is written into: the document's words and links can come from
 *    pages a research run read, and nothing in it may run as the app (printHtml).
 *
 * Client-only (fetch, window, document).
 */

const JSON_HEADERS = { "Content-Type": "application/json" };

/** How often a job is polled, and how long before it is given up on. */
const POLL_MS = 1800;
const POLL_LIMIT_MS = 15 * 60_000;
/** Consecutive unreadable polls tolerated before the job counts as lost. */
const POLL_MISSES = 5;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

/**
 * Start a background job on /api/flow/job. Resolves to its id; throws when it did not start, with the
 * server's own words. Without any, it's "could_not_start", or a "no_…" or "bad_…" code, which the
 * caller words itself. Never another code: the user would be shown it.
 */
export async function startFlowJob(body: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  const res = await fetch("/api/flow/job", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
    signal,
  });
  const json = (await res.json().catch(() => null)) as { jobId?: string; error?: string } | null;
  if (!res.ok || !json?.jobId) throw new Error(messageIn(json) ?? (/^(?:no|bad)_\w+$/.test(json?.error ?? "") ? json!.error! : "could_not_start"));
  return json.jobId;
}

/**
 * Poll a background job until it is done or failed, reporting each state on the way.
 * Never throws: a lost, timed-out or cancelled job resolves as `{ status: "error" }`.
 */
export async function pollJob<T>(
  jobId: string,
  onState?: (state: JobState<T>) => void,
  {
    signal,
    intervalMs = POLL_MS,
    timeoutMs = POLL_LIMIT_MS,
  }: { signal?: AbortSignal; intervalMs?: number; timeoutMs?: number } = {},
): Promise<JobState<T>> {
  const deadline = Date.now() + timeoutMs;
  let misses = 0;
  for (;;) {
    await sleep(intervalMs, signal);
    if (signal?.aborted) return { status: "error", error: "cancelled" };

    let state: JobState<T> | null = null;
    try {
      const res = await fetch(`/api/flow/job?jobId=${encodeURIComponent(jobId)}`, { cache: "no-store", signal });
      // The job registry lives in memory: a 404 means the server restarted and the job is gone.
      if (res.status === 404) return { status: "error", error: "lost job" };
      state = (await res.json().catch(() => null)) as JobState<T> | null;
    } catch {
      if (signal?.aborted) return { status: "error", error: "cancelled" };
      state = null;
    }

    if (!state || typeof state.status !== "string") {
      if (++misses >= POLL_MISSES) return { status: "error", error: "lost job" };
    } else {
      misses = 0;
      if (state.status === "error") return state;
      onState?.(state);
      if (state.status === "done") return state;
    }
    if (Date.now() > deadline) return { status: "error", error: "timed out" };
  }
}

interface JobOptions {
  property: string | null;
  /** The flow node the result is for — round-trips through the job untouched. */
  nodeId?: string | null;
  /** The job's current phase ("Reading the top results…"), as it changes. */
  onPhase?: (phase: string) => void;
  signal?: AbortSignal;
}

async function runJob<T>(body: Record<string, unknown>, { onPhase, signal }: JobOptions, fallback: string): Promise<T> {
  const jobId = await startFlowJob(body, signal);
  let lastPhase = "";
  const state = await pollJob<T>(
    jobId,
    (s) => {
      if (s.phase && s.phase !== lastPhase) {
        lastPhase = s.phase;
        onPhase?.(s.phase);
      }
    },
    { signal },
  );
  if (state.status === "done" && state.result) return state.result;
  throw new Error(state.error || fallback);
}

/**
 * SERP research for a target keyword — the digest the SEO panel scores a document against. `paid`: the
 * user agreed to the research card (components/flow/ResearchAsk); otherwise free web results only.
 */
export function runResearch(opts: JobOptions & { topic: string; depth: Depth; paid?: boolean }): Promise<ResearchDigest> {
  const { property, nodeId = null, topic, depth } = opts;
  return runJob<ResearchDigest>(
    { kind: "research", property, topic: topic.trim(), depth, nodeId, paid: opts.paid === true },
    opts,
    "research_failed",
  );
}

/** Claim-by-claim fact check of a document's markdown. */
export function runFactCheck(opts: JobOptions & { markdown: string }): Promise<FactReport> {
  const { property, nodeId = null, markdown } = opts;
  if (!markdown.trim()) return Promise.reject(new Error("no_markdown"));
  return runJob<FactReport>({ kind: "factcheck", property, markdown, nodeId }, opts, "factcheck_failed");
}

export type ExportFormat = "pdf" | "docx" | "md" | "html";

/** The file name AI Flow gives an export: the title slugged, 50 characters at most. */
export const exportFileName = (title: string | undefined, format: string): string =>
  (title || "content")
    .replace(/[^a-z0-9]+/gi, "-")
    .toLowerCase()
    .slice(0, 50) + (format === "docx" ? ".doc" : `.${format}`);

const PRINT_FRAME_ID = "rn-print-frame";

/**
 * Print `html` (the HTML export) through the print dialog, from a hidden frame on this page.
 * Written into a same-origin window (window.open("") + document.write, as this used to), a
 * handler or script slipped into the document would run as the app, with its API and the
 * its data. The frame is sandboxed without allow-scripts, so nothing in it runs at all;
 * allow-same-origin only lets this page call its print(), allow-modals lets the dialog open.
 * One frame at a time: the next print replaces it.
 */
function printHtml(html: string): Promise<void> {
  return new Promise((resolve, reject) => {
    document.getElementById(PRINT_FRAME_ID)?.remove();
    const frame = document.createElement("iframe");
    frame.id = PRINT_FRAME_ID;
    frame.setAttribute("sandbox", "allow-same-origin allow-modals");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    frame.addEventListener("load", () => {
      try {
        const win = frame.contentWindow;
        if (!win) throw new Error("print_frame_unavailable");
        win.focus();
        win.print();
        resolve();
      } catch (err) {
        reject(err);
      }
    }, { once: true });
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}

/**
 * Export a document as AI Flow does: PDF through the print dialog on the HTML export (printHtml),
 * every other format as a download.
 *
 * Resolves when the download has started (or the print dialog is up); throws when the export
 * request failed. An empty document exports nothing, like AI Flow.
 */
export async function exportDocument({
  markdown,
  title,
  format,
  image,
}: {
  markdown: string;
  title?: string;
  format: string;
  /** A social post's image (components/flow/PostImage): embedded, or zipped beside the Markdown. */
  image?: { url: string } | null;
}): Promise<void> {
  if (!markdown.trim()) return;
  const imageUrl = image?.url ?? undefined;

  if (format === "pdf") {
    const res = await fetch("/api/flow/export", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ markdown, format: "html", title, imageUrl }),
    });
    if (!res.ok) throw new Error("export_failed");
    await printHtml(await res.text());
    return;
  }

  const res = await fetch("/api/flow/export", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ markdown, format, title, imageUrl }),
  });
  if (!res.ok) throw new Error("export_failed");
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  // The server names the file when it is not the plain one (a post and its image come as a .zip).
  const named = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1];
  a.download = named && /\.zip$/i.test(named) ? named : exportFileName(title, format);
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking in the same tick can cancel the download in some Chromium builds.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
