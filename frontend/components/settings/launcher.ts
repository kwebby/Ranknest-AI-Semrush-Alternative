/**
 * What the Settings pages ask of the launcher, through /api/launcher: the data folder, the log, the
 * optional crawler, and the restart that finishes a restore. See lib/launcher.ts.
 */

import type { CrawlerStatusInfo, LauncherStatus } from "@/lib/launcher";

export type { CrawlerStatusInfo, LauncherStatus };

async function ask<T>(init?: { body?: unknown; query?: string }): Promise<T> {
  const res = await fetch(`/api/launcher${init?.query ?? ""}`, {
    cache: "no-store",
    ...(init?.body === undefined
      ? {}
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }),
  });
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error || "RanknestAI didn't answer. Check that it's still running.");
  return json;
}

export const launcherStatus = () => ask<LauncherStatus>();
export const readLog = async () => (await ask<{ log: string }>({ query: "?log=1" })).log;
export const installCrawler = () => ask<{ started: boolean }>({ body: { action: "crawler-install" } });
export const removeCrawler = () => ask<{ freedBytes?: number }>({ body: { action: "crawler-remove" } });

/* ───────────────────────── the crawler's state, kept up to date ───────────────────────── */

const listeners = new Set<(status: CrawlerStatusInfo) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let last = "";

/** States in which the launcher is still working on it. */
export const CRAWLER_WORKING = new Set(["checking", "installing"]);

async function poll(): Promise<void> {
  timer = null;
  let next = 5000;
  try {
    const { crawler } = await launcherStatus();
    const seen = `${crawler.state}|${crawler.detail ?? ""}|${crawler.at ?? ""}`;
    if (seen !== last) {
      last = seen;
      for (const tell of [...listeners]) tell(crawler);
    }
    if (CRAWLER_WORKING.has(crawler.state)) next = 1500;
  } catch {
    /* restarting, or no launcher: asked again below */
  }
  if (listeners.size && !timer) timer = setTimeout(() => void poll(), next);
}

/** Calls `tell` with the crawler's state now and each time it changes. Returns the way to stop. */
export function onCrawlerStatus(tell: (status: CrawlerStatusInfo) => void): () => void {
  listeners.add(tell);
  last = "";
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void poll(), 0);
  return () => {
    listeners.delete(tell);
    if (!listeners.size && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

/* ───────────────────────── finishing a restore ───────────────────────── */

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Finish a prepared restore: the launcher stops the server, swaps the data in and starts it again.
 * Resolves once the new server answers. Throws when the restore can't be applied (nothing changed), or
 * when the server isn't back after two minutes.
 */
export async function restoreAndRestart(stagingId: string): Promise<void> {
  const before = (await launcherStatus()).runId;
  await ask({ body: { action: "restore", stagingId } });
  const until = Date.now() + 120_000;
  while (Date.now() < until) {
    await pause(700);
    const now = await launcherStatus().catch(() => null);
    if (now && now.runId !== before) return;
  }
  throw new Error("RanknestAI didn't start again. Look at the terminal it runs in.");
}
