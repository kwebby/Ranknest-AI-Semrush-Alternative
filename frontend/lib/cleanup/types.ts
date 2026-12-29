/**
 * Internal shapes shared by the cleanup targets. The public contract (CleanupFilter,
 * CleanupPreview, CleanupRunResult…) lives in lib/backup/types.ts.
 *
 * A target works in two halves: `select` finds exactly what a filter matches, measured from
 * the real rows and files, and returns a Selection whose `apply` deletes those matches and
 * nothing else. Preview shows a selection; a run makes a fresh one and applies it — the same
 * code both times, which is what keeps the preview's count honest.
 *
 * Server-only.
 */

import type { CleanupTargetId } from "@/lib/backup/types";
import type { Pg } from "@/lib/db/pg";
import type { PropertyScope } from "./property";

export interface Match {
  id: string;
  label: string;
  /** ISO — the date the filter compared. */
  date?: string;
  bytes: number;
  tool?: string;
}

export interface StepControl {
  /** Throws BackupError("canceled") once Cancel was pressed. Called between items. */
  check(): void;
  progress(done: number, total: number): void;
}

export interface Removed {
  count: number;
  bytes: number;
}

export interface Selection {
  target: CleanupTargetId;
  /** Newest first. */
  matches: Match[];
  /** Everything a run would free: the matched rows' share plus files only they used. */
  bytes: number;
  notes: string[];
  apply(step: StepControl): Promise<Removed>;
}

export interface SelectEnv {
  db: Pg | null;
  property: PropertyScope;
  /** Only items last touched before this instant; null = any date. */
  before: Date | null;
  /** History tool ids; null = every tool. */
  tools: string[] | null;
  /** CleanupFilter.ids: only these items (safety_copies honours it; parseFilter refuses it elsewhere). */
  ids?: Set<string> | null;
  /** Local backup refs a run must never delete (the one it just made). */
  protectBackupRefs: Set<string>;
  /** Job id of the cleanup doing the selecting, when there is one. */
  jobId: string | null;
  now: number;
}

export type Selector = (env: SelectEnv) => Promise<Selection>;
