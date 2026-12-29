/**
 * Supabase as a backup destination: the member's own project, their own `users/<uid>/` folder in
 * the `ranknest-backups` bucket. The work lives in lib/supabase/backups.ts (parts, checksums,
 * resume); this is the adapter the backup, restore and retention code see.
 *
 * Server-only.
 */

import type { BackupDestination } from "../types";
import { downloadBackup, listRemoteBackups, removeBackup, uploadBackup } from "@/lib/supabase/backups";
import { getTeamStatus } from "@/lib/supabase/status";

export const supabaseDestination: BackupDestination = {
  id: "supabase",
  async status() {
    const s = await getTeamStatus();
    return { id: "supabase", ready: s.state === "ready", state: s.state, ...(s.message ? { message: s.message } : {}) };
  },
  async list() {
    return (await listRemoteBackups()).map((b) => b.record);
  },
  upload: uploadBackup,
  download: downloadBackup,
  remove: removeBackup,
};
