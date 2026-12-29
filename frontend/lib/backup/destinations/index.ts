/**
 * The destination registry. Each destination lives in its own module and exports one
 * BackupDestination (see lib/backup/types.ts). Server-only.
 */

import type { BackupDestination, DestinationId } from "../types";
import { localDestination } from "./local";
import { driveDestination } from "./drive";
import { supabaseDestination } from "./supabase";

const ALL: Record<DestinationId, BackupDestination> = {
  local: localDestination,
  drive: driveDestination,
  supabase: supabaseDestination,
};

export function getDestination(id: DestinationId): BackupDestination {
  const dest = ALL[id];
  if (!dest) throw new Error(`Unknown backup destination: ${id}`);
  return dest;
}

export function allDestinations(): BackupDestination[] {
  return [ALL.local, ALL.drive, ALL.supabase];
}

export function isDestinationId(value: unknown): value is DestinationId {
  return value === "local" || value === "drive" || value === "supabase";
}
