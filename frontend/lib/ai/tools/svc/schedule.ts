/**
 * The app services the "schedule" tools and the schedule ticker (lib/schedule/ticker) call —
 * spread into the one services() table (../services.ts) so tests can stub them with
 * setToolServiceOverrides like every other service. Each entry is the very function the matching
 * page or route calls, in-process: the schedules store (Settings → Schedules & reminders and its
 * /api/schedules routes write through it), and for each schedulable kind the job its own page
 * starts — the Internal Links page's analysis, the Backup page's backup job, and the llms.txt
 * pipeline its daily refresh already runs (generate + save, never the AI summary). Audits and the
 * Search Console sync use the entries already in the table (startAuditJob, syncProperty).
 *
 * Imported when called: the backup and llms.txt modules stay out of every chat request that never
 * schedules anything. Server-only.
 */

export const SCHEDULE_SERVICES = {
  // the schedules store (lib/schedule/store)
  scheduleCreate: async (...args: Parameters<typeof import("@/lib/schedule/store").createSchedule>) =>
    (await import("@/lib/schedule/store")).createSchedule(...args),
  scheduleList: async (...args: Parameters<typeof import("@/lib/schedule/store").listSchedules>) =>
    (await import("@/lib/schedule/store")).listSchedules(...args),
  scheduleGet: async (...args: Parameters<typeof import("@/lib/schedule/store").getSchedule>) =>
    (await import("@/lib/schedule/store")).getSchedule(...args),
  scheduleFindSame: async (...args: Parameters<typeof import("@/lib/schedule/store").findSameSchedule>) =>
    (await import("@/lib/schedule/store")).findSameSchedule(...args),
  scheduleUpdate: async (...args: Parameters<typeof import("@/lib/schedule/store").updateSchedule>) =>
    (await import("@/lib/schedule/store")).updateSchedule(...args),
  scheduleDelete: async (...args: Parameters<typeof import("@/lib/schedule/store").deleteSchedules>) =>
    (await import("@/lib/schedule/store")).deleteSchedules(...args),
  /** A reminder on a planner note (planner_add / planner_update `remind_at`, remind_me). */
  scheduleAddReminder: async (...args: Parameters<typeof import("@/lib/schedule/store").addReminder>) =>
    (await import("@/lib/schedule/store")).addReminder(...args),
  scheduleRemindersForItem: async (...args: Parameters<typeof import("@/lib/schedule/store").remindersForItem>) =>
    (await import("@/lib/schedule/store")).remindersForItem(...args),
  scheduleClearReminders: async (...args: Parameters<typeof import("@/lib/schedule/store").clearRemindersForItem>) =>
    (await import("@/lib/schedule/store")).clearRemindersForItem(...args),

  // what a scheduled run starts (lib/schedule/tasks)
  /** The Internal Links page's analysis (POST /api/internal-links/job). */
  scheduleStartInternalLinks: async (...args: Parameters<typeof import("@/lib/internal-links/jobs").startAnalysis>) =>
    (await import("@/lib/internal-links/jobs")).startAnalysis(...args),
  scheduleFindInternalLinks: async (...args: Parameters<typeof import("@/lib/internal-links/jobs").findRunningAnalysis>) =>
    (await import("@/lib/internal-links/jobs")).findRunningAnalysis(...args),
  /** The Backup page's backup job (POST /api/backup); throws BackupError("busy") while another runs. */
  scheduleStartBackup: async (...args: Parameters<typeof import("@/lib/backup/create").startBackupJob>) =>
    (await import("@/lib/backup/create")).startBackupJob(...args),
  scheduleBackupJob: async (...args: Parameters<typeof import("@/lib/backup/jobs").getJob>) =>
    (await import("@/lib/backup/jobs")).getJob(...args),
  /** The llms.txt pipeline its daily refresh runs (lib/llms/scheduler): read the pages, build, save. */
  scheduleGenerateLlms: async (...args: Parameters<typeof import("@/lib/llms/generate").generateLlmsDoc>) =>
    (await import("@/lib/llms/generate")).generateLlmsDoc(...args),
  scheduleSaveLlms: async (...args: Parameters<typeof import("@/lib/llms/store").saveLlmsDoc>) =>
    (await import("@/lib/llms/store")).saveLlmsDoc(...args),
};
