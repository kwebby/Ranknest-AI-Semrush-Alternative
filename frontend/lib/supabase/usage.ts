/**
 * Usage numbers for the Team & sync page, from one call to the setup's `ranknest_usage()`
 * function (lib/supabase/setup.ts). It reads pg_database_size and storage.objects on the server,
 * which a member's anon-key session could not do directly, and reports members only. That scan
 * grows with every file in the project, so nothing but the usage meters waits on it: membership
 * checks use `ranknest_whoami()` (TeamProbe), and a usage call that fails only hides the meters.
 *
 * The limits come from the plan the user picked (SUPABASE_PLAN_LIMITS). At 90% of the
 * database limit the page warns: Supabase switches a database over its limit to read-only.
 *
 * Pure: safe to import anywhere.
 */

import {
  SUPABASE_PLAN_LIMITS,
  type BackupAreaSummary,
  type SupabasePlan,
  type SupabaseUsage,
} from "@/lib/backup/types";

/** What `ranknest_whoami()` returns: whether the setup ran, the bucket exists, and who the caller is. */
export interface TeamProbe {
  version: number;
  member: boolean;
  admin: boolean;
  bucket: boolean;
}

/** What `ranknest_usage()` returns: the probe plus byte counts, which are present for members only. */
export interface UsageProbe extends TeamProbe {
  db_bytes?: number | string | null;
  storage_bytes?: number | string | null;
  bucket_bytes?: number | string | null;
  bucket_objects?: number | string | null;
  my_bytes?: number | string | null;
}

export const NEAR_LIMIT = 0.9;

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

export function isTeamProbe(v: unknown): v is TeamProbe {
  const p = v as TeamProbe | null;
  return !!p && typeof p === "object" && typeof p.member === "boolean" && typeof p.bucket === "boolean";
}

export function isUsageProbe(v: unknown): v is UsageProbe {
  return isTeamProbe(v);
}

export function buildUsage(probe: UsageProbe, plan: SupabasePlan, latestBackupAreas?: BackupAreaSummary[]): SupabaseUsage {
  const limits = SUPABASE_PLAN_LIMITS[plan] ?? SUPABASE_PLAN_LIMITS.free;
  const dbBytes = num(probe.db_bytes);
  const storageBytes = num(probe.storage_bytes);
  return {
    dbBytes,
    storageBytes,
    bucketBytes: num(probe.bucket_bytes),
    bucketObjects: num(probe.bucket_objects),
    myBackupsBytes: num(probe.my_bytes),
    plan,
    limits: { dbBytes: limits.dbBytes, storageBytes: limits.storageBytes, fileBytes: limits.fileBytes },
    dbNearLimit: limits.dbBytes != null && dbBytes >= NEAR_LIMIT * limits.dbBytes,
    storageNearLimit: limits.storageBytes != null && storageBytes >= NEAR_LIMIT * limits.storageBytes,
    ...(latestBackupAreas?.length ? { latestBackupAreas } : {}),
    checkedAt: new Date().toISOString(),
  };
}
