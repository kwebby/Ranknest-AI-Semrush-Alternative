/**
 * The 60-second cache behind GET /api/team (lib/supabase/status.ts). Its own module so every
 * write path (config, setup, members, uploads, team settings) can drop it without importing
 * the status code. Lives on globalThis like the job table, so every route module shares it.
 *
 * Server-only.
 */

import type { SupabaseStatus } from "@/lib/backup/types";

export const STATUS_TTL_MS = 60_000;

interface StatusCache {
  entry: { key: string; at: number; value: SupabaseStatus } | null;
  pending: Map<string, Promise<SupabaseStatus>>;
  /** Bumped by every invalidation, so a check that started before it never writes back. */
  generation: number;
}

const g = globalThis as typeof globalThis & { __rnSupabaseStatus?: StatusCache };

export function statusCache(): StatusCache {
  if (!g.__rnSupabaseStatus) g.__rnSupabaseStatus = { entry: null, pending: new Map(), generation: 0 };
  return g.__rnSupabaseStatus;
}

export function invalidateTeamStatus(): void {
  const c = statusCache();
  c.entry = null;
  c.pending.clear();
  c.generation++;
}
