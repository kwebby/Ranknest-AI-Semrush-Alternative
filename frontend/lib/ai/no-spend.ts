/**
 * Work that runs with nobody there to ask: a scheduled task, the /api/cron refresh, the Brain's
 * catch-ups fired as a side effect of opening a page. House rule: nothing paid runs unattended —
 * a step that spends asks first, and an unattended step has nobody to ask.
 *
 * `withoutSpend(fn)` marks everything `fn` starts (awaited or not: timers, queued promises and
 * background jobs it kicks off inherit the mark through AsyncLocalStorage) so the metered calls
 * that check `spendHeld()` hold back. Embeddings do (lib/ai/embeddings embedMany answers null, as
 * with no key), so pages, memories and run summaries written meanwhile are kept for keyword search
 * and get their vectors from a backfill the user asks for. Callers that know they are
 * unattended also say so explicitly (KbSyncOptions.keywordOnly, BrainEvent.keywordOnly); this is
 * the backstop for the paths nobody thought of.
 *
 * On globalThis: Next evaluates a module once per route bundle, and a per-bundle store would not
 * see the mark set by another bundle's copy.
 *
 * Server-only.
 */

import { AsyncLocalStorage } from "node:async_hooks";

type NoSpendGlobal = typeof globalThis & { __rnNoSpend?: AsyncLocalStorage<true> };
const g = globalThis as NoSpendGlobal;
const store = (): AsyncLocalStorage<true> => (g.__rnNoSpend ??= new AsyncLocalStorage<true>());

/** Run `fn` with metered calls held back (see the module comment). */
export function withoutSpend<T>(fn: () => T): T {
  return store().run(true, fn);
}

/** True inside withoutSpend: an embeddings call must not be made. */
export function spendHeld(): boolean {
  return store().getStore() === true;
}
