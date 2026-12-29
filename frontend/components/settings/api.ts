"use client";

import { useEffect, useState } from "react";
import type {
  BackupConfig,
  BackupErrorCode,
  BackupOverview,
  BackupRecord,
  CleanupFilter,
  CleanupPreview,
  CleanupRunRequest,
  CleanupTargetDef,
  CreateBackupRequest,
  DestinationId,
  DriveStatus,
  ImportMode,
  JobState,
  RestoreResult,
  RestoreSource,
  RestoreStageRequest,
  SettingsApplyResult,
  SettingsImportPreview,
  SettingsInspectResult,
  SettingsSectionId,
  SettingsSelection,
  SettingsSource,
  StorageSummary,
  SupabaseMember,
  SupabasePlan,
  SupabaseStatus,
  TeamSettingsMeta,
} from "@/lib/backup/types";
import type { ChatGptPlanStatus, ClaudePlanStatus, PlanModel, PlanSourceId } from "@/lib/ai/plans/types";

/**
 * Typed calls for the Backup & restore, Storage & cleanup and Team & sync pages. Every
 * write sends JSON (the server refuses anything else from another site), and every failure
 * arrives as an ApiError carrying the server's `code`, so a page can switch on
 * "supabase_paused" or "bad_passphrase" instead of parsing messages.
 */

export class ApiError extends Error {
  readonly code: BackupErrorCode | string;
  readonly status: number;
  constructor(message: string, code: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      cache: "no-store",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("RanknestAI's local server did not answer. Try again in a moment.", "network", 0);
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* empty or non-JSON body */
  }
  if (!res.ok) {
    const j = (json ?? {}) as { error?: string; code?: string };
    throw new ApiError(j.error || `Request failed (${res.status}).`, j.code || "internal", res.status);
  }
  return json as T;
}

const q = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) s.set(k, v);
  const str = s.toString();
  return str ? `?${str}` : "";
};

/* ───────────── backup ───────────── */

export const backupApi = {
  overview: () => call<BackupOverview>("GET", "/api/backup"),
  create: (req: CreateBackupRequest) => call<{ jobId: string }>("POST", "/api/backup", req),
  list: (destination: DestinationId) =>
    call<{ records: BackupRecord[] }>("GET", `/api/backup/list${q({ destination })}`),
  remove: (destination: DestinationId, ref: string) =>
    call<{ ok: true }>("DELETE", `/api/backup/list${q({ destination, ref })}`),
  updateConfig: (patch: DeepPartial<Omit<BackupConfig, "version" | "history">>) =>
    call<BackupConfig>("PUT", "/api/backup/config", patch),
  job: (id: string) => call<JobState>("GET", `/api/backup/jobs/${encodeURIComponent(id)}`),
  cancel: (id: string) => call<JobState>("POST", `/api/backup/jobs/${encodeURIComponent(id)}`, { action: "cancel" }),
  /** Streams the chosen file to the server. */
  upload: async (file: File): Promise<{ ref: string; name: string; bytes: number }> => {
    const res = await fetch(`/api/backup/upload${q({ name: file.name })}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "X-Ranknest-Upload": "1" },
      body: file,
    });
    const j = (await res.json().catch(() => ({}))) as { ref?: string; name?: string; bytes?: number; error?: string; code?: string };
    if (!res.ok || !j.ref) throw new ApiError(j.error || "Upload failed.", j.code || "internal", res.status);
    return { ref: j.ref, name: j.name ?? file.name, bytes: j.bytes ?? file.size };
  },
  /** Browser fallback download URL for a local backup or a built settings export. */
  downloadUrl: (kind: "local" | "export", ref: string) => `/api/backup/download${q({ kind, ref })}`,
  inspect: (source: RestoreSource) => call<{ jobId: string }>("POST", "/api/backup/restore/inspect", { source }),
  stage: (req: RestoreStageRequest) => call<{ jobId: string }>("POST", "/api/backup/restore/stage", req),
  discard: (ids: { token?: string; stagingId?: string }) => call<{ ok: true }>("POST", "/api/backup/restore/discard", ids),
  /**
   * `client`: restored localStorage preferences. `apiKeysForForm`: after a restore with
   * settings, the restored keys under the API-keys form's field names, for its seofy.apikeys
   * cache — otherwise that form keeps showing (and a Save writes back) the pre-restore keys.
   */
  restoreResult: () =>
    call<{ result: RestoreResult | null; client?: Record<string, string>; apiKeysForForm?: Record<string, string> }>(
      "GET",
      "/api/backup/restore/result",
    ),
  dismissRestoreResult: () => call<{ ok: true }>("DELETE", "/api/backup/restore/result"),
  drive: () => call<DriveStatus>("GET", "/api/backup/drive"),
};

/* ───────────── settings transfer ───────────── */

export const settingsApi = {
  export: (sel: SettingsSelection) =>
    call<{ ref: string; name: string; bytes: number; path: string; summary: SettingsInspectResult["summary"] }>(
      "POST",
      "/api/settings-transfer/export",
      sel,
    ),
  inspect: (source: SettingsSource) => call<SettingsInspectResult>("POST", "/api/settings-transfer/inspect", { source }),
  preview: (token: string, passphrase: string | undefined, clientKeys: Record<string, string>) =>
    call<SettingsImportPreview>("POST", "/api/settings-transfer/preview", { token, passphrase, clientKeys }),
  apply: (token: string, passphrase: string | undefined, choices: Partial<Record<SettingsSectionId, ImportMode>>) =>
    call<SettingsApplyResult>("POST", "/api/settings-transfer/apply", { token, passphrase, choices }),
};

/* ───────────── storage & cleanup ───────────── */

export const storageApi = {
  summary: (refresh = false) => call<StorageSummary>("GET", `/api/storage${refresh ? "?refresh=1" : ""}`),
  targets: () => call<{ targets: CleanupTargetDef[]; tools: { id: string; label: string }[] }>("GET", "/api/cleanup/targets"),
  preview: (filter: CleanupFilter) => call<CleanupPreview>("POST", "/api/cleanup/preview", filter),
  run: (req: CleanupRunRequest) => call<{ jobId: string }>("POST", "/api/cleanup/run", req),
  // The route refuses "vacuum" (400): a plain VACUUM could not show a benefit; cleanup runs tidy their own tables.
  compact: (mode: "full") => call<{ jobId: string }>("POST", "/api/cleanup/compact", { mode }),
};

/* ───────────── team & sync (Supabase) ───────────── */

export const teamApi = {
  status: (refresh = false) => call<SupabaseStatus>("GET", `/api/team${refresh ? "?refresh=1" : ""}`),
  saveConfig: (cfg: {
    url?: string;
    anonKey?: string;
    email?: string;
    password?: string;
    /** Blank keeps the saved token; null removes it. */
    accessToken?: string | null;
    plan?: SupabasePlan;
  }) => call<SupabaseStatus>("PUT", "/api/team/config", cfg),
  disconnect: () => call<{ ok: true }>("DELETE", "/api/team/config"),
  setupSql: () => call<{ sql: string }>("GET", "/api/team/setup"),
  runSetup: (connectionString: string) => call<SupabaseStatus>("POST", "/api/team/setup", { connectionString }),
  members: () => call<{ members: SupabaseMember[] }>("GET", "/api/team/members"),
  addMember: (email: string, role: "admin" | "member") =>
    call<{ members: SupabaseMember[] }>("POST", "/api/team/members", { email, role }),
  removeMember: (userId: string) => call<{ members: SupabaseMember[] }>("DELETE", `/api/team/members${q({ userId })}`),
  teamSettings: () => call<{ meta: TeamSettingsMeta | null }>("GET", "/api/team/settings"),
  publishSettings: (sel: SettingsSelection) => call<{ meta: TeamSettingsMeta }>("POST", "/api/team/settings", sel),
};

/* ───────────── where AI runs: API keys and the two plans ───────────── */

/**
 * The four places text AI can run. The two key sources are unchanged; "chatgpt" and "claude"
 * are "Use my ChatGPT plan" and "Use my Claude plan" (lib/ai/plans). Written to .env.local as
 * AI_PROVIDER by POST /api/settings/env, with AI_MODEL = the model (a plan's BARE id or "default").
 */
export type AiSourceId = "openrouter" | "openai" | PlanSourceId;

/**
 * Fired on `window` after the API Keys card saved keys to .env.local, so the "Where AI runs" card
 * reads which keys exist again (a key option then offers its models without a page reload).
 */
export const KEYS_SAVED_EVENT = "seofy:keys-saved";

/** GET /api/ai/plans. Never carries a token: words, the account e-mail and the short device code only. */
export interface PlansOverview {
  active: AiSourceId;
  chatgpt: ChatGptPlanStatus;
  claude: ClaudePlanStatus;
}

/** GET /api/settings/env: which keys exist (never their values) and the AI choice. */
export interface AiEnvState {
  present: Record<string, boolean>;
  provider: string;
  model: string;
}

/**
 * Like `call`, but the plan routes answer failures as `{ error: code, message }` or
 * `{ error: { code, message } }` (a PlanError), where `error` is a machine code and the sentence
 * to show is `message`. Every POST carries a JSON body — the server refuses anything else from
 * another site — so the bodyless actions send `{}`.
 */
async function planCall<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      cache: "no-store",
      headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
      body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch {
    throw new ApiError("RanknestAI's local server did not answer. Try again in a moment.", "network", 0);
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* empty or non-JSON body */
  }
  if (!res.ok) throw planApiError(json, res.status);
  return json as T;
}

/** The sentence and code of a failed plan call, whichever of the usual shapes it came in. */
export function planApiError(json: unknown, status: number): ApiError {
  const j = (json && typeof json === "object" ? json : {}) as {
    error?: unknown;
    message?: unknown;
    code?: unknown;
  };
  const nested = j.error && typeof j.error === "object" ? (j.error as { code?: unknown; message?: unknown }) : null;
  const flat = typeof j.error === "string" ? j.error.trim() : "";
  // "plan-limit" is a code; "You've reached your plan's usage limit." is a sentence.
  const flatIsSentence = /\s/.test(flat);
  const message =
    (typeof nested?.message === "string" && nested.message.trim()) ||
    (typeof j.message === "string" && j.message.trim()) ||
    (flatIsSentence ? flat : "") ||
    (status === 404
      ? "This part of RanknestAI's local server isn't available. Restart the app and try again."
      : `Request failed (${status}).`);
  const code =
    (typeof nested?.code === "string" && nested.code) ||
    (typeof j.code === "string" && j.code) ||
    (flat && !flatIsSentence ? flat : "") ||
    "internal";
  return new ApiError(message, code, status);
}

export const plansApi = {
  /** `refresh` looks for Claude Code on this Mac again (free: nothing is sent to a model). */
  status: (refresh = false) => planCall<PlansOverview>("GET", `/api/ai/plans${refresh ? "?refresh=1" : ""}`),
  /** Starts the ChatGPT sign-in; the answer's `pending` says what to show (and `url` what to open). */
  chatgptSignIn: (method: "browser" | "device") =>
    planCall<ChatGptPlanStatus>("POST", "/api/ai/plans/chatgpt/signin", { method }),
  chatgptCancel: () => planCall<ChatGptPlanStatus>("POST", "/api/ai/plans/chatgpt/cancel"),
  chatgptSignOut: () => planCall<{ revoked: boolean }>("POST", "/api/ai/plans/chatgpt/signout"),
  /** Opens Terminal running the user's own Claude Code, where they sign in on Anthropic's page. */
  claudeSignIn: () => planCall<{ opened: boolean; message?: string | null }>("POST", "/api/ai/plans/claude/signin"),
  /** Checks the Claude sign-in (may send one tiny request to the plan). */
  claudeCheck: () => planCall<ClaudePlanStatus>("POST", "/api/ai/plans/claude/check"),
  models: (source: PlanSourceId, refresh = false) =>
    planCall<{ models?: PlanModel[] }>("GET", `/api/ai/plans/${source}/models${refresh ? "?refresh=1" : ""}`).then(
      (j) => (Array.isArray(j?.models) ? j.models : []),
    ),
  /** The AI choice and which keys are saved (never their values). */
  env: () =>
    planCall<{ present?: Record<string, boolean>; ai?: { provider?: string; model?: string } }>(
      "GET",
      "/api/settings/env",
    ).then(
      (j): AiEnvState => ({
        present: j?.present ?? {},
        provider: j?.ai?.provider || "openrouter",
        model: j?.ai?.model || "",
      }),
    ),
  /** Where AI runs: AI_PROVIDER and AI_MODEL in .env.local. `model` must not be empty. */
  setSource: (provider: AiSourceId, model: string) =>
    planCall<{ ok?: boolean; written?: string[] }>("POST", "/api/settings/env", { aiProvider: provider, aiModel: model }),
};

/* ───────────── jobs ───────────── */

/**
 * Poll a job every `interval` ms until it finishes. Returns the latest state (null before the
 * first answer). Keeps polling through a navigation away and back as long as the id is the
 * same; a transient network error keeps the last state and retries.
 */
export function useJob<R = unknown>(jobId: string | null, interval = 600): JobState<R> | null {
  const [state, setState] = useState<JobState<R> | null>(null);

  useEffect(() => {
    if (!jobId) return;
    // `alive` goes false in the cleanup that runs before the effect for a new id, so a late answer
    // for the previous job can never land on this one.
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const s = (await backupApi.job(jobId)) as JobState<R>;
        if (!alive) return;
        setState(s);
        if (s.status !== "running") return;
      } catch (err) {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 404) {
          setState((prev) =>
            prev && prev.id === jobId ? prev : {
              id: jobId,
              kind: "backup",
              status: "error",
              phase: "",
              pct: null,
              startedAt: new Date().toISOString(),
              cancelable: false,
              error: "This job is no longer known — the app may have restarted.",
              errorCode: "not_found",
            },
          );
          return;
        }
      }
      timer = setTimeout(tick, interval);
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, interval]);

  // Derived rather than reset in the effect: with no id, or before the new id's first answer, the
  // previous job's state is not this job's.
  return state && state.id === jobId ? state : null;
}

/** Start a job-returning call and hand back its id (or throw the ApiError, e.g. "busy"). */
export async function startJob(start: () => Promise<{ jobId: string }>): Promise<string> {
  const { jobId } = await start();
  return jobId;
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/* ───────────── client-side preferences (localStorage) ───────────── */

/** Every localStorage entry, for settings export/preview. Wrapped: storage can throw. */
export function readLocalStorage(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k) out[k] = window.localStorage.getItem(k) ?? "";
    }
  } catch {
    /* private mode / blocked storage */
  }
  return out;
}

/** Write imported client entries. `merge` keeps keys already set on this machine. */
export function writeLocalStorage(entries: Record<string, string>, mode: "merge" | "replace"): number {
  let n = 0;
  try {
    for (const [k, v] of Object.entries(entries)) {
      if (mode === "merge" && window.localStorage.getItem(k) !== null) continue;
      window.localStorage.setItem(k, v);
      n++;
    }
  } catch {
    /* storage unavailable */
  }
  return n;
}
