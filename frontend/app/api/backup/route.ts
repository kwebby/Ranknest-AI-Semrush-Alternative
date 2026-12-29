/**
 * GET  /api/backup — the Backup & restore overview: config (with run history), each
 *      destination's status, the heavy job running right now, the app version, and the
 *      schedule as the scheduler sees it (next run, retries, failing destinations). Also arms
 *      the backup scheduler and clears .backup-work leftovers older than a day (never what a
 *      running job or an open restore holds), unfinished copies a day old in the local
 *      backups folder, and "Back up first" snapshots the snapshot rule no longer keeps.
 * POST /api/backup — CreateBackupRequest → { jobId }. 409 { code: "busy", jobId } while another
 *      backup, restore or cleanup runs.
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { readBackupConfig } from "@/lib/backup/config";
import { startBackupJob } from "@/lib/backup/create";
import { allDestinations } from "@/lib/backup/destinations";
import { sweepLocalLeftovers } from "@/lib/backup/destinations/local";
import { pruneStaleWork } from "@/lib/backup/files";
import { activeJob } from "@/lib/backup/jobs";
import { appVersion, workDir } from "@/lib/backup/paths";
import { pruneBeforeCleanupSnapshots } from "@/lib/backup/retention";
import { ensureBackupScheduler, scheduleOverview } from "@/lib/backup/scheduler";
import type { BackupDestination, BackupOverview, CreateBackupRequest, DestinationStatus } from "@/lib/backup/types";
import { fail, readJson } from "./_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A remote destination that does not answer must not hold the whole page. */
const STATUS_TIMEOUT_MS = 10_000;

async function statusOf(dest: BackupDestination): Promise<DestinationStatus> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      dest.status(),
      new Promise<DestinationStatus>((resolve) => {
        timer = setTimeout(
          () => resolve({ id: dest.id, ready: false, state: "error", message: "Did not answer in time. Try again in a moment." }),
          STATUS_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (err) {
    return { id: dest.id, ready: false, state: "error", message: (err as Error).message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function GET() {
  ensureBackupScheduler();
  void pruneStaleWork(workDir()).catch(() => undefined);
  void sweepLocalLeftovers().catch(() => undefined);
  void pruneBeforeCleanupSnapshots().catch(() => undefined);
  try {
    const [config, destinations] = await Promise.all([readBackupConfig(), Promise.all(allDestinations().map(statusOf))]);
    const schedule = scheduleOverview(config);
    const body: BackupOverview = {
      config,
      destinations,
      activeJob: activeJob(),
      appVersion: appVersion(),
      ...(schedule ? { schedule } : {}),
    };
    return NextResponse.json(body);
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  try {
    const body = await readJson(req);
    const job = startBackupJob(body as CreateBackupRequest);
    return NextResponse.json({ jobId: job.id });
  } catch (err) {
    return fail(err);
  }
}
