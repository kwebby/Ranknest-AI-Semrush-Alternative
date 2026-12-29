/**
 * Daily refresh for saved llms.txt files.
 *
 * IMPORTANT, and surfaced in the UI: the app runs on the user's own computer, so there is no always-on
 * server to run a real cron. The schedule fires while RanknestAI is open — on launch it
 * catches up anything that came due while the app was closed, then re-checks hourly. A
 * machine that never opens the app never refreshes.
 *
 * Runs are serialised: a site with 2,000 pages is a heavy crawl, and firing several at
 * once on launch would make the app feel broken.
 *
 * Unattended runs never spend: a file saved with AI summaries is rebuilt here WITHOUT them
 * (scheduledInput), from the pages' own titles and descriptions. Nobody is at the keyboard to
 * approve the AI model's calls, and the user's own Sync (or AI chat's llms_refresh, which asks)
 * is how a file gets its AI summaries back. The saved settings keep the user's choice.
 *
 * Server-only.
 */

import { getLlmsEntry, listLlmsSaved, llmsScope, saveLlmsDoc } from "./store";
import { generateLlmsDoc } from "./generate";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const store = globalThis as typeof globalThis & {
  __seofyLlmsSchedulerStarted?: boolean;
  __seofyLlmsSchedulerRunning?: boolean;
};

/** True when a daily-scheduled doc hasn't been regenerated in the last 24h. */
function isDue(daily: boolean, lastRunAt: string): boolean {
  if (!daily) return false;
  const last = Date.parse(lastRunAt || "");
  if (!Number.isFinite(last)) return true;
  return Date.now() - last >= DAY_MS;
}

/** What a scheduled rebuild runs: the saved settings with the AI model switched off. */
export function scheduledInput<T extends { useAi: boolean }>(input: T): T {
  return { ...input, useAi: false };
}

/**
 * Regenerate every saved doc whose daily schedule is due. Safe to call at any time;
 * overlapping calls are ignored.
 */
export async function runDueLlmsSchedules(
  // Tests pass their own generator; the app always builds with the real one.
  deps: { generate?: typeof generateLlmsDoc } = {},
): Promise<{ ran: string[]; failed: string[] }> {
  const generate = deps.generate ?? generateLlmsDoc;
  const ran: string[] = [];
  const failed: string[] = [];
  if (store.__seofyLlmsSchedulerRunning) return { ran, failed };
  store.__seofyLlmsSchedulerRunning = true;

  try {
    const saved = await listLlmsSaved();
    for (const card of saved) {
      if (!isDue(card.schedule.daily, card.schedule.lastRunAt)) continue;
      try {
        const entry = await getLlmsEntry(card.id);
        if (!entry?.record.input) continue;
        const { record } = entry;
        // Never the AI model: an unattended run may only do free work (see the header).
        const doc = await generate(scheduledInput(record.input));
        // No request, so no selected property: the refresh stays in the Brain of the property
        // it was built for, else the one its last run was filed in. Its history row is tagged
        // "daily refresh" — the user did not run it. The settings saved are the user's own
        // (AI summaries on, if they chose it), so their next Sync writes them again.
        await saveLlmsDoc(
          doc,
          record.input,
          { daily: true, lastRunAt: new Date().toISOString() },
          { scope: llmsScope(record.input, entry.scope), trigger: "schedule" },
        );
        ran.push(card.domain);
      } catch {
        // One failing domain must not stop the rest of the queue.
        failed.push(card.domain);
      }
    }
  } finally {
    store.__seofyLlmsSchedulerRunning = false;
  }
  return { ran, failed };
}

/**
 * Arm the scheduler once per server process. Called from the saved-files API route, which
 * the llms.txt screen hits on mount — so it arms the first time anyone opens the tool.
 */
export function ensureLlmsScheduler(): void {
  if (store.__seofyLlmsSchedulerStarted) return;
  store.__seofyLlmsSchedulerStarted = true;

  // Catch up shortly after boot rather than immediately — the first paint should not
  // compete with a crawl.
  setTimeout(() => void runDueLlmsSchedules(), 30_000);
  const timer = setInterval(() => void runDueLlmsSchedules(), HOUR_MS);
  // Never hold the process open for this.
  timer.unref?.();
}
