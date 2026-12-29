/**
 * Storage & cleanup: validate a request, preview it, run it as a job.
 *
 * A preview and a run use the same selector (lib/cleanup/db-targets, disk-targets), so the
 * count and size the user confirms are computed by the code that then deletes. A run selects
 * again when it reaches each filter — a backup made first, or an earlier filter, can change
 * what matches — and deletes only what that fresh selection found.
 *
 * Order of a run: optional local backup (abort everything if it fails) → each filter in the
 * order given, Cancel honoured between items → optional compaction of the tables the run
 * changed (not cancelable: VACUUM cannot be interrupted part-way; see ./compact) → once the
 * job has settled, whatever happened in it, the "Back up first" snapshot rule.
 *
 * "Current property" is the header picker's, read from its cookie by the route. A page that
 * counted for one property must never delete for another (the user can switch the header
 * while the page stays open), so a filter carries the siteUrl it was counted for and
 * checkProperty refuses the request when the cookie has moved on.
 *
 * Server-only.
 */

import { BackupError, getJob, isAbort, startJob, type JobContext } from "@/lib/backup/jobs";
import type {
  CleanupFilter,
  CleanupPreview,
  CleanupRunRequest,
  CleanupRunResult,
  CleanupTargetId,
  JobState,
} from "@/lib/backup/types";
import { pg } from "@/lib/db/pg";
import { DB_SELECTORS, lastRemoved } from "./db-targets";
import { DISK_SELECTORS } from "./disk-targets";
import { compactDatabase, compactTables, planCompaction, tableChanges, type CompactOutcome, type TableChange } from "./compact";
import type { CurrentProperty } from "./property";
import { invalidateStorageSummary } from "./storage";
import { isCleanupTargetId, isHistoryTool, targetDef } from "./targets";
import type { Selection, SelectEnv, StepControl } from "./types";

/** A request the server refuses before doing anything (400). */
export class CleanupRequestError extends Error {
  readonly code = "invalid_request";
}

/** A filter counted for another property than the header's cookie names now (409). */
export class PropertyChangedError extends Error {
  readonly code = "property_changed";
  constructor(
    message: string,
    readonly current: CurrentProperty,
  ) {
    super(message);
  }
}

const MAX_FILTERS = 20;

/**
 * Targets whose selector honours CleanupFilter.ids (SelectEnv.ids). old_backups needs them to
 * delete a backup another computer made in a shared folder: that is only ever done by name.
 */
const filterTargetsById = (target: CleanupTargetId): boolean => target === "safety_copies" || target === "old_backups";

/** Check and normalise one filter. Unknown fields are dropped; a bad value is refused, not guessed. */
export function parseFilter(input: unknown): CleanupFilter {
  if (!input || typeof input !== "object") throw new CleanupRequestError("A cleanup filter must be an object.");
  const raw = input as Record<string, unknown>;
  if (!isCleanupTargetId(raw.target)) throw new CleanupRequestError(`Unknown cleanup target: ${String(raw.target)}`);
  const out: CleanupFilter = { target: raw.target };
  if (raw.tools !== undefined && raw.tools !== null) {
    if (!Array.isArray(raw.tools) || !raw.tools.every(isHistoryTool)) {
      throw new CleanupRequestError("tools must be a list of history tool ids.");
    }
    out.tools = [...new Set(raw.tools as string[])];
  }
  if (raw.before !== undefined && raw.before !== null && raw.before !== "") {
    if (typeof raw.before !== "string" || !Number.isFinite(Date.parse(raw.before))) {
      throw new CleanupRequestError("before must be an ISO date.");
    }
    out.before = new Date(raw.before).toISOString();
  }
  if (raw.property !== undefined && raw.property !== null) {
    if (raw.property !== "current" && raw.property !== "all") throw new CleanupRequestError('property must be "current" or "all".');
    out.property = raw.property;
  }
  if (raw.ids !== undefined && raw.ids !== null) {
    // Refused rather than ignored where a target can't narrow by id, and when empty: either would
    // turn "delete these" into "delete everything the other filters match".
    if (!filterTargetsById(out.target)) throw new CleanupRequestError(`${out.target} can't be narrowed to single items.`);
    if (!Array.isArray(raw.ids) || !raw.ids.length || raw.ids.length > 200 || !raw.ids.every((id) => typeof id === "string" && id && id.length <= 300)) {
      throw new CleanupRequestError("ids must be a non-empty list of item ids from a preview.");
    }
    out.ids = [...new Set(raw.ids as string[])];
  }
  if (raw.siteUrl !== undefined) {
    if (raw.siteUrl !== null && (typeof raw.siteUrl !== "string" || raw.siteUrl.length > 300)) {
      throw new CleanupRequestError("siteUrl must be the header's property, or null when none is picked.");
    }
    out.siteUrl = typeof raw.siteUrl === "string" && raw.siteUrl.trim() ? raw.siteUrl.trim() : null;
  }
  return out;
}

/** Whether a filter's matches depend on the header's property (it is narrowed to "current"). */
function readsCurrentProperty(filter: CleanupFilter): boolean {
  return targetDef(filter.target).byProperty && filter.property !== "all";
}

/**
 * Refuse filters counted for another property than the cookie names now. Only filters narrowed
 * to "current" are compared — for "all" and property-less targets the header changes nothing —
 * and only when the page sent the siteUrl it counted for.
 */
export function checkProperty(filters: CleanupFilter[], current: CurrentProperty, message: (now: string) => string): void {
  const now = current.siteUrl?.trim() || null;
  for (const f of filters) {
    if (f.siteUrl === undefined || !readsCurrentProperty(f)) continue;
    if ((f.siteUrl ?? null) !== now) throw new PropertyChangedError(message(current.label), current);
  }
}

export function parseRunRequest(input: unknown): CleanupRunRequest {
  if (!input || typeof input !== "object") throw new CleanupRequestError("The request body must be an object.");
  const raw = input as Record<string, unknown>;
  if (!Array.isArray(raw.filters) || !raw.filters.length) throw new CleanupRequestError("Choose at least one thing to clean up.");
  if (raw.filters.length > MAX_FILTERS) throw new CleanupRequestError(`At most ${MAX_FILTERS} filters per run.`);
  const compact = raw.compact ?? "vacuum";
  if (compact !== "none" && compact !== "vacuum" && compact !== "full") {
    throw new CleanupRequestError('compact must be "none", "vacuum" or "full".');
  }
  return { filters: raw.filters.map(parseFilter), backupFirst: raw.backupFirst !== false, compact };
}

/**
 * Compacting on its own is always "full" (Reclaim disk space). The old "vacuum" (plain VACUUM of
 * everything) is refused: it only marks space reusable while writing WAL the database keeps, so
 * it made the folder bigger. A cleanup compacts what it changed by itself.
 */
export function parseCompactMode(input: unknown): "full" {
  const mode = input && typeof input === "object" ? (input as { mode?: unknown }).mode : undefined;
  if (mode === "full") return "full";
  throw new CleanupRequestError('mode must be "full". A cleanup compacts the tables it cleaned by itself.');
}

async function envFor(
  filter: CleanupFilter,
  current: CurrentProperty,
  extra: { jobId: string | null; protectBackupRefs: Set<string> },
): Promise<SelectEnv> {
  const def = targetDef(filter.target);
  return {
    db: await pg(),
    // Omitted means the header picker's property: the smaller, safer reading.
    property: !def.byProperty || filter.property === "all" ? { all: true } : { all: false, current },
    before: def.byDate && filter.before ? new Date(filter.before) : null,
    tools: def.byTool && filter.tools?.length ? filter.tools : null,
    ids: filter.ids?.length ? new Set(filter.ids) : null,
    protectBackupRefs: extra.protectBackupRefs,
    jobId: extra.jobId,
    now: Date.now(),
  };
}

function selectorFor(target: CleanupTargetId): (env: SelectEnv) => Promise<Selection> {
  const sel = DB_SELECTORS[target] ?? (DISK_SELECTORS as Partial<Record<CleanupTargetId, (env: SelectEnv) => Promise<Selection>>>)[target];
  if (!sel) throw new CleanupRequestError(`Unknown cleanup target: ${target}`);
  return sel;
}

/** POST /api/cleanup/preview: exact count and size from the real rows and files, 50 newest items. */
export async function previewCleanup(filter: CleanupFilter, current: CurrentProperty): Promise<CleanupPreview> {
  const env = await envFor(filter, current, { jobId: null, protectBackupRefs: new Set() });
  const sel = await selectorFor(filter.target)(env);
  const preview: CleanupPreview = {
    target: filter.target,
    count: sel.matches.length,
    bytes: sel.bytes,
    sample: sel.matches.slice(0, 50).map((m) => ({
      id: m.id,
      label: m.label,
      ...(m.date ? { date: m.date } : {}),
      bytes: m.bytes,
      ...(m.tool ? { tool: m.tool } : {}),
    })),
  };
  if (sel.notes.length) preview.notes = sel.notes;
  return preview;
}

/**
 * After every cleanup job: apply the "Back up first" snapshot rule (lib/backup/retention). Each
 * cleanup run with Back up first leaves a full archive in the backups folder, and without this
 * they were only pruned when some later backup happened to go to this computer — on the page
 * meant to free space.
 *
 * pruneBeforeCleanupSnapshots does nothing while any backup, restore or cleanup job is running,
 * this one included, so it runs once the job has settled (its status is set a few microtasks
 * after `run` returns). If another job starts first, it skips; GET /api/backup runs the same
 * rule later. Never fails or delays the cleanup.
 */
function pruneSnapshotsAfter(jobId: string): void {
  const run = async () => {
    try {
      // Loaded here, like createBackup: retention pulls in every destination.
      const { pruneBeforeCleanupSnapshots } = await import("@/lib/backup/retention");
      if (await pruneBeforeCleanupSnapshots()) invalidateStorageSummary();
    } catch (err) {
      console.warn("[cleanup] pruning before-cleanup snapshots failed:", err instanceof Error ? err.message : String(err));
    }
  };
  let waited = 0;
  const tick = () => {
    if (getJob(jobId)?.status !== "running") void run();
    else if ((waited += 25) < 10_000) setTimeout(tick, 25);
  };
  setImmediate(tick);
}

/** A context for a sub-task (the backup) whose 0–100 maps onto [from, to] of this job. */
function scaled(ctx: JobContext, from: number, to: number): JobContext {
  const map = (p: number | null | undefined): number | null | undefined =>
    p === null || p === undefined ? p : from + ((to - from) * Math.max(0, Math.min(100, p))) / 100;
  return {
    id: ctx.id,
    signal: ctx.signal,
    phase: (text, pct) => ctx.phase(text, map(pct)),
    pct: (value) => ctx.pct(map(value) ?? null),
    check: () => ctx.check(),
    // The backup's own no-cancel window must not disable Cancel for the whole cleanup after it.
    lockCancel: () => undefined,
  };
}

/** POST /api/cleanup/run → the job. Throws BackupError("busy") while another heavy job runs. */
export function startCleanupJob(req: CleanupRunRequest, current: CurrentProperty): JobState<CleanupRunResult> {
  return startJob<CleanupRunResult>(
    "cleanup",
    async (ctx) => {
      const result: CleanupRunResult = { removed: [] };
      const protectBackupRefs = new Set<string>();
      // Update/delete counters per table before anything is deleted, so the compaction afterwards
      // rewrites only what this run changed.
      const db = req.compact === "vacuum" ? await pg() : null;
      const changesBefore = db ? await tableChanges(db) : null;
      try {
        let base = 0;
        if (req.backupFirst) {
          ctx.phase("Backing up before cleanup…", 0);
          let local: { ok: boolean; ref?: string; error?: string; errorCode?: string } | undefined;
          try {
            const { createBackup } = await import("@/lib/backup/create");
            const res = await createBackup({ destinations: ["local"], trigger: "before-cleanup" }, scaled(ctx, 0, 30));
            local = res.delivered.find((d) => d.destination === "local");
          } catch (err) {
            if (isAbort(err)) throw err;
            local = {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
              errorCode: err instanceof BackupError ? err.code : undefined,
            };
          }
          if (!local?.ok || !local.ref) {
            result.backup = { ok: false, error: local?.error ?? "The backup did not reach this computer." };
            throw new BackupError(
              local?.errorCode === "disk_full" ? "disk_full" : "internal",
              `The backup before cleanup failed, so nothing was deleted. ${result.backup.error}`,
            );
          }
          result.backup = { ok: true, ref: local.ref };
          protectBackupRefs.add(local.ref);
          base = 30;
        }

        const end = req.compact !== "none" ? 90 : 100;
        const span = (end - base) / req.filters.length;
        for (let i = 0; i < req.filters.length; i++) {
          const filter = req.filters[i];
          const def = targetDef(filter.target);
          const from = base + span * i;
          ctx.check();
          ctx.phase(`${def.label}: finding what matches…`, from);
          const env = await envFor(filter, current, { jobId: ctx.id, protectBackupRefs });
          const sel = await selectorFor(filter.target)(env);
          const step: StepControl = {
            check: () => ctx.check(),
            progress: (n, total) =>
              ctx.phase(`${def.label}: removing ${n.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}…`, from + (span * n) / Math.max(1, total)),
          };
          try {
            const removed = await sel.apply(step);
            result.removed.push({ target: filter.target, ...removed });
          } catch (err) {
            // A stopped job carries no result, so say in the job itself how far it got.
            const partial = lastRemoved.get(step);
            if (partial) result.removed.push({ target: filter.target, ...partial });
            const n = result.removed.reduce((s, r) => s + r.count, 0);
            const sofar = `${n.toLocaleString("en-US")} ${n === 1 ? "item was" : "items were"} removed before it stopped.`;
            if (isAbort(err)) {
              ctx.phase(`Canceled. ${sofar}`);
              throw err;
            }
            const message = err instanceof Error ? err.message : String(err);
            throw new BackupError(err instanceof BackupError ? err.code : "internal", `${message} ${sofar}`);
          }
        }

        const removedAny = result.removed.some((r) => r.count > 0);
        if (req.compact !== "none" && removedAny) {
          ctx.check();
          // VACUUM cannot be interrupted part-way; from here on Cancel would only mislead.
          ctx.lockCancel();
          if (req.compact === "full") {
            ctx.phase("Reclaiming disk space…", end);
            // The deletions stand whatever happens here, so a failed compaction is reported in the
            // result rather than turning the cleanup into an error.
            result.compact = await compactDatabase().catch(
              (err): CompactOutcome => ({
                mode: "full",
                beforeBytes: 0,
                afterBytes: 0,
                skipped: err instanceof Error ? err.message : String(err),
              }),
            );
          } else {
            // Can't tell which tables changed (the database stopped answering): leave it be.
            const plan = db
              ? await planCompaction(db, req.filters.map((f) => f.target), changesBefore).catch(() => [] as TableChange[])
              : [];
            if (plan.length) {
              // PGlite holds the event loop while it rebuilds an HNSW index, so this is the text
              // a poll that lands just before the pause shows for its whole length.
              const rebuilds = plan.some((t) => t.rewrite && t.hnsw);
              ctx.phase(
                rebuilds
                  ? "Rebuilding the search index of what was cleaned — RanknestAI pauses until it's done…"
                  : plan.some((t) => t.rewrite)
                    ? "Giving the freed space back to your disk…"
                    : "Tidying up the database…",
                end,
              );
              result.compact = await compactTables(plan);
            }
          }
        }
        return result;
      } finally {
        invalidateStorageSummary();
        pruneSnapshotsAfter(ctx.id);
      }
    },
    { cancelable: true, phase: req.backupFirst ? "Backing up before cleanup…" : "Starting cleanup…" },
  );
}

/** POST /api/cleanup/compact → the job (not cancelable): VACUUM FULL of the whole database. */
export function startCompactJob(mode: "full"): JobState<CompactOutcome> {
  return startJob<CompactOutcome>(
    "compact",
    async (ctx) => {
      ctx.lockCancel();
      ctx.phase("Reclaiming disk space…", null);
      try {
        return await compactDatabase();
      } finally {
        invalidateStorageSummary();
      }
    },
    { cancelable: false, phase: mode === "full" ? "Reclaiming disk space…" : "Compacting the database…" },
  );
}
