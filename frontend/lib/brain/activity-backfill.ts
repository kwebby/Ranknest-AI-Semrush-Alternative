/**
 * Bringing activity that never went through history into the Brain — once per process, in the
 * background, after the per-property split (./migrate) is done.
 *
 * History runs are backfilled by ./backfill on the user's request (they can be many and
 * heavy). X Master rows and the other tools' own tables are few and small, so they are folded
 * in quietly the first time the Brain is looked at; each source keeps its own brain_ingested
 * keys, so this is a no-op once everything is in.
 *
 * Server-only.
 */

import { withoutSpend } from "@/lib/ai/no-spend";
import { ensureScopesMigrated } from "./migrate";
import { brainPaused } from "./ingest";
import { backfillXActivity } from "./backfill-x";
import { backfillOtherActivity } from "./backfill-activity";

type ActivityGlobal = typeof globalThis & { __brainActivityBackfill?: Promise<void>; __brainLocalBackfill?: Promise<void> };
const g = globalThis as ActivityGlobal;

/**
 * Never while the user has paused remembering: a paused ingest marks each event handled, so
 * backfilling then would skip those rows for good. Tried again on the next Brain view instead.
 */
export async function ensureActivityBackfilled(): Promise<void> {
  if (!g.__brainActivityBackfill && (await brainPaused().catch(() => false))) return;
  // Fired by opening the Brain, with nobody asked: what it records is indexed for keyword search
  // only (lib/ai/no-spend), never embedded on the user's key.
  g.__brainActivityBackfill ??= withoutSpend(async () => {
    try {
      await ensureScopesMigrated();
      await backfillXActivity().catch((err) => console.warn("[brain] X Master backfill failed", err));
      await backfillOtherActivity().catch((err) => console.warn("[brain] activity backfill failed", err));
    } catch {
      g.__brainActivityBackfill = undefined;
    }
  });
  // The Local section's runs (lib/local/brain) joined later, so they have a mark of their own: a process
  // that had already folded everything above still folds these, once. Never while paused, as above.
  if (!g.__brainLocalBackfill && !(await brainPaused().catch(() => true))) {
    const before = g.__brainActivityBackfill;
    g.__brainLocalBackfill = before.then(() =>
      withoutSpend(async () => {
        try {
          const { backfillLocalActivity } = await import("@/lib/local/brain");
          await backfillLocalActivity();
        } catch (err) {
          console.warn("[brain] Local backfill failed", err);
          g.__brainLocalBackfill = undefined;
        }
      }),
    );
  }
  return g.__brainActivityBackfill;
}
