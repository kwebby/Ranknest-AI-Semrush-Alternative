/**
 * The app services the "app" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process.
 *
 * app_status reads what Settings → System status (GET /api/diagnostics), Settings → API keys
 * (GET /api/settings/env's `present` map), Properties, Backup & restore, Storage & cleanup, the
 * Knowledge Base and Brand Voice pages read. Every entry answers with booleans, names, counts and
 * dates — never a key's value, a token or the data folder's path. The sidecar's /health and the
 * Brand Voice lookup are the shared ones already in the table (sidecarAvailable, getBrain).
 *
 * Imported when called (except the light ones) so loading the tool registry does not load the
 * backup, storage and Search Console stacks.
 *
 * Server-only.
 */

import { presentKeys } from "@/lib/env-keys";
import { envValue } from "@/lib/env-file";
import { readCrawlerStatus } from "@/lib/diagnostics/crawler";

/** Where text AI runs, by name: a key's provider, or the user's plan and whether it can run now. */
export interface AppAiSource {
  provider: "openrouter" | "openai" | "chatgpt" | "claude";
  /** AI_MODEL as saved (a model id or a plan's "default"), or null when none is chosen. */
  model: string | null;
  /** Set when the source is a plan: its label, and why it cannot run when it cannot (plain words). */
  plan?: { label: string; ready: boolean; message?: string };
}

export const APP_SERVICES = {
  /** The embedded database answers a query (GET /api/diagnostics' check). */
  appDatabaseOk: async (): Promise<boolean> => {
    const db = await (await import("@/lib/db/pg")).pg().catch(() => null);
    if (!db) return false;
    return db
      .query("SELECT 1")
      .then(() => true)
      .catch(() => false);
  },

  /** What the launcher last wrote about the advanced crawler's setup (crawler-status.json). */
  appCrawlerStatus: async () => readCrawlerStatus(),

  /** Settings → API keys' `present` map: which provider keys are set. Booleans only. */
  appKeysPresent: presentKeys,

  /** AI_PROVIDER / AI_MODEL by name, and a plan's readiness (cheap by contract: no model call). */
  appAiSource: async (): Promise<AppAiSource> => {
    const { getPlan, isPlanSource, PLAN_SOURCE_LABELS } = await import("@/lib/ai/plans");
    const raw = await envValue("AI_PROVIDER");
    const model = (await envValue("AI_MODEL")) || null;
    if (isPlanSource(raw)) {
      const state = await getPlan(raw)
        .readiness()
        .catch(() => ({ ready: false as const, message: "" }));
      return {
        provider: raw,
        model,
        plan: { label: PLAN_SOURCE_LABELS[raw], ready: state.ready, ...(!state.ready && state.message ? { message: state.message } : {}) },
      };
    }
    // As lib/ai/provider reads it: anything that is not openai or a plan is OpenRouter.
    return { provider: raw === "openai" ? "openai" : "openrouter", model };
  },

  /**
   * Google, without a network call: is an OAuth client set up, and did the saved sign-in grant
   * Analytics (the scope lib/ga/report checks). Only booleans leave; the token never does.
   */
  appGoogleAccess: async (): Promise<{ configured: boolean; analytics: boolean }> => {
    const { liveConfigured, readTokens } = await import("@/lib/gsc/store");
    const [configured, tokens] = await Promise.all([liveConfigured().catch(() => false), readTokens().catch(() => null)]);
    return { configured, analytics: (tokens?.scope ?? "").includes("/auth/analytics") };
  },

  /** The header picker's property list (cached a minute; the last saved list when Google is unreachable). */
  appListProperties: async () => (await import("@/lib/gsc/service")).listProperties(),

  /** When this property's Search Console data was last synced (the 28-day dataset), or null. */
  appLastSync: async (siteUrl: string): Promise<string | null> =>
    ((await (await import("@/lib/gsc/store")).readDataset(siteUrl)) ?? null)?.generatedAt ?? null,

  /** Backup & restore's config (schedule, per-destination last runs, the run log). */
  appBackupConfig: async () => (await import("@/lib/backup/config")).readBackupConfig(),
  /** What the Backup page shows for the schedule: next run and failing destinations. */
  appScheduleOverview: async (...args: Parameters<typeof import("@/lib/backup/scheduler").scheduleOverview>) =>
    (await import("@/lib/backup/scheduler")).scheduleOverview(...args),

  /** Storage & cleanup's summary (cached a minute): total, areas, free disk. */
  appStorageSummary: async () => (await import("@/lib/cleanup/storage")).storageSummary(),

  /** The Knowledge Base page's numbers for one property. */
  appKbStats: async (property: string) => (await import("@/lib/kb/store")).getKbStats(property),

  /** The running app's version (the launcher's, or the newest changelog entry on a dev server). */
  appVersion: async (): Promise<string> => (await import("@/lib/backup/paths")).appVersion(),
  /** The newest What's New entry. */
  appLatestRelease: async (): Promise<{ version: string; date: string; title: string } | null> => {
    const latest = (await import("@/lib/changelog")).RELEASES[0];
    return latest ? { version: latest.version, date: latest.date, title: latest.title } : null;
  },
};
