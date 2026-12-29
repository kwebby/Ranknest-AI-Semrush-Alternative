/**
 * The shared contract for Backup & restore, Settings transfer, Storage & cleanup, and the
 * Google Drive / Supabase destinations. Every server module, API route and Settings page in
 * those features codes against the shapes in this file, so change them here first.
 *
 * Pure types and constants: safe to import from client and server.
 *
 * Formats
 * ───────
 * `.rnbackup`  A zip (fflate). Entry order is fixed:
 *                1. `manifest.json`        BackupManifest, always first so a reader can check
 *                                          compatibility without reading the whole archive
 *                2. `db/<table>.tsv`       one Postgres text-format COPY per table
 *                3. `files/<rel>/<path>`   the file areas in FILE_AREAS, `rel` as listed there
 *                4. `settings.rnsettings`  optional, a SettingsEnvelope (always encrypted)
 *                5. `checksums.json`       { "<entry path>": "<sha256 hex>" }, always last
 *              The database goes in as a LOGICAL export, never a copy of `pgdata`: it is 4×
 *              smaller, it leaves out the Google sign-in row, and it still restores after a
 *              future PGlite / Postgres major upgrade (a raw data directory would not).
 *
 * `.rnsettings` A JSON SettingsEnvelope. Anything that can unlock an account is encrypted
 *              with a passphrase (scrypt → AES-256-GCM); the summary stays readable so an
 *              import can preview what the file holds before asking for the passphrase.
 *
 * Never in either file: the Google sign-in
 * tokens (`gsc_store` key `tokens.json`, `seofy-data/tokens.json`), `seofy.user`, the
 * plaintext `seofy.apikeys` cache, the crawler install, and caches.
 */

/* ───────────────────────────── formats ───────────────────────────── */

export const BACKUP_EXT = ".rnbackup";
export const SETTINGS_EXT = ".rnsettings";
export const BACKUP_FORMAT = "ranknest-backup";
export const BACKUP_FORMAT_VERSION = 1;
export const SETTINGS_FORMAT = "ranknest-settings";
export const SETTINGS_FORMAT_VERSION = 1;

/** `gsc_store.key` of the Google sign-in row. Never leaves the machine. */
export const GOOGLE_TOKENS_KEY = "tokens.json";

/**
 * Folders under SEOFY_DATA_DIR that a full backup carries. On restore each one is replaced
 * wholesale (a backup without the folder restores it as empty), except `carry` files, which
 * are kept from THIS machine: the Google sign-in fallback file stays with the computer.
 */
export type FileAreaId = "carousel-images" | "carousel-files" | "thumb-files" | "x-assets" | "gsc-files" | "library";

export interface FileAreaDef {
  id: FileAreaId;
  label: string;
  /** Relative to SEOFY_DATA_DIR, forward slashes. */
  rel: string;
  /** File names (relative to `rel`) never written into a backup and kept on restore. */
  carry?: string[];
}

export const FILE_AREAS: FileAreaDef[] = [
  { id: "carousel-images", label: "Carousel images", rel: "carousel-images" },
  { id: "carousel-files", label: "Carousel uploads", rel: "carousel-files" },
  { id: "thumb-files", label: "Thumbnail images", rel: "thumb-files" },
  { id: "x-assets", label: "X Master files", rel: "x-master/assets" },
  // The saved site list and the sign-in it belongs to stay with this computer's sign-in, as files too
  // (lib/gsc/store): a backup never takes them, and a restore keeps this computer's, so another Google
  // account's list never comes back beside this one's sign-in when the database is down. The
  // database's copy is checked by lib/backup/dbImport (keepSitesOfThisSignIn).
  { id: "gsc-files", label: "Search Console files", rel: "seofy-data", carry: [GOOGLE_TOKENS_KEY, "sites.json", "sites-sign-in.json"] },
  // Generated reports, saved tables and uploads (lib/library). Mirrored by hand in
  // scripts/launcher/restore-swap.cjs FILE_AREA_RELS and lib/cleanup/files.ts FILE_STORES;
  // tests in lib/library and scripts fail when the lists drift apart.
  { id: "library", label: "Library files", rel: "library" },
];

/* ───────────────────────────── manifest ───────────────────────────── */

export type BackupTrigger = "manual" | "scheduled" | "before-cleanup";

export interface BackupColumn {
  name: string;
  /** `format_type(atttypid, atttypmod)`, e.g. "jsonb", "vector(1536)", "timestamp with time zone". */
  type: string;
}

export interface BackupTableEntry {
  name: string;
  /** Non-generated columns, in COPY order. */
  columns: BackupColumn[];
  rows: number;
  /** Bytes of the TSV entry (uncompressed). */
  bytes: number;
  /** Archive entry path: "db/<name>.tsv". */
  file: string;
}

export interface BackupFileAreaEntry {
  id: FileAreaId;
  rel: string;
  files: number;
  bytes: number;
}

/** Per-tool breakdown shown in previews and the Supabase usage page ("largest items by tool"). */
export interface BackupAreaSummary {
  id: StorageAreaId;
  label: string;
  rows?: number;
  files?: number;
  bytes: number;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  /** uuid; also the Supabase folder name and part of the file name. */
  id: string;
  createdAt: string;
  appVersion: string;
  platform: string;
  trigger: BackupTrigger;
  label?: string;
  /**
   * BackupConfig.machineId of the computer that made it. Retention only ever prunes this
   * machine's backups from a destination another computer may share. Absent in older backups.
   */
  machineId?: string;
  db: { engine: "pglite"; pgVersion: string; tables: BackupTableEntry[]; bytes: number };
  files: { areas: BackupFileAreaEntry[]; bytes: number };
  settings: { included: boolean; sections: SettingsSectionId[] };
  /** Plain-language list of what the backup deliberately leaves out, shown before restore. */
  excluded: string[];
  areas: BackupAreaSummary[];
  /** Uncompressed payload bytes (db + files + settings). */
  totalBytes: number;
}

/** `RanknestAI-backup-2026-09-24-2130.rnbackup` — local time, sortable. */
export function backupFileName(createdAt: string | Date): string {
  const d = typeof createdAt === "string" ? new Date(createdAt) : createdAt;
  const p = (n: number) => String(n).padStart(2, "0");
  return `RanknestAI-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(
    d.getMinutes(),
  )}${BACKUP_EXT}`;
}

/* ───────────────────────────── destinations ───────────────────────────── */

export type DestinationId = "local" | "drive" | "supabase";

export const DESTINATION_LABELS: Record<DestinationId, string> = {
  local: "This computer",
  drive: "Google Drive",
  supabase: "Supabase",
};

/** One backup, wherever it lives. */
export interface BackupRecord {
  destination: DestinationId;
  /** local: file name inside the backups folder · drive: file id · supabase: backup id (folder). */
  ref: string;
  name: string;
  createdAt: string;
  sizeBytes: number;
  appVersion?: string;
  trigger?: BackupTrigger;
  settingsIncluded?: boolean;
  /** local only: absolute path, for "Show in folder" / "Save a copy…". */
  path?: string;
  /** The computer that made it (BackupManifest.machineId); absent when unknown. */
  machineId?: string;
}

export interface DestinationStatus {
  id: DestinationId;
  /** true when "Back up now" can send here without further setup. */
  ready: boolean;
  /** Machine-readable state; the per-destination status types below refine it. */
  state: string;
  message?: string;
  /**
   * Whether the backups already there can be listed and restored, which does not need write
   * access: a local folder that became read-only is `ready: false` (nothing new can be saved,
   * state "read_only") yet `listable: true`. Absent = same as `ready`.
   */
  listable?: boolean;
}

/**
 * Server-side adapter every destination implements (lib/backup/destinations/<id>.ts).
 * `upload` receives a finished `.rnbackup` on local disk; `download` writes one to `toPath`.
 * Both report progress in bytes and must honour `signal` (throw an AbortError when aborted).
 */
export interface BackupDestination {
  id: DestinationId;
  status(): Promise<DestinationStatus>;
  list(): Promise<BackupRecord[]>;
  upload(
    archivePath: string,
    manifest: BackupManifest,
    onProgress: (doneBytes: number, totalBytes: number) => void,
    signal: AbortSignal,
  ): Promise<{ ref: string }>;
  download(
    ref: string,
    toPath: string,
    onProgress: (doneBytes: number, totalBytes: number) => void,
    signal: AbortSignal,
  ): Promise<void>;
  remove(ref: string): Promise<void>;
}

/**
 * Error with a code the UI turns into a named state instead of a generic failure.
 * Destinations throw these; API routes return `{ error: message, code }`.
 */
export type BackupErrorCode =
  | "busy"
  | "not_found"
  | "incompatible"
  | "corrupt"
  | "bad_passphrase"
  | "passphrase_required"
  | "disk_full"
  | "canceled"
  | "drive_not_connected"
  | "drive_needs_scope"
  | "drive_api_disabled"
  | "drive_quota"
  | "supabase_not_configured"
  | "supabase_signed_out"
  | "supabase_needs_setup"
  | "supabase_paused"
  | "supabase_unreachable"
  | "supabase_restricted"
  | "supabase_quota"
  | "forbidden"
  | "internal";

/* ───────────────────────────── jobs ───────────────────────────── */

/** Long operations run as in-memory jobs the UI polls (GET /api/backup/jobs/<id>). */
export type JobKind = "backup" | "restore-inspect" | "restore-stage" | "cleanup" | "compact";
export type JobStatus = "running" | "done" | "error" | "canceled";

export interface JobState<R = unknown> {
  id: string;
  kind: JobKind;
  status: JobStatus;
  /** Present-tense copy for the progress line: "Exporting the database…". */
  phase: string;
  /** 0–100, or null while the step has no measurable size. */
  pct: number | null;
  startedAt: string;
  finishedAt?: string;
  cancelable: boolean;
  result?: R;
  error?: string;
  errorCode?: BackupErrorCode;
}

/* ───────────────────────────── backup API ───────────────────────────── */

export interface SettingsSelection {
  sections: SettingsSectionId[];
  /** Only for `api_keys`: which providers. Omitted = all providers that have a value. */
  providers?: ApiKeyProvider[];
  /** Required whenever a secret section is selected; min length 10. */
  passphrase?: string;
  /** localStorage entries the renderer collected for client-side sections (see CLIENT_PREF_PREFIXES). */
  client?: Record<string, string>;
  label?: string;
}

/** POST /api/backup → { jobId } (409 { error, code: "busy", jobId } while another heavy job runs). */
export interface CreateBackupRequest {
  destinations: DestinationId[];
  trigger?: BackupTrigger;
  label?: string;
  /** Fold an encrypted settings file into the backup. */
  settings?: SettingsSelection;
}

export interface DeliveryResult {
  destination: DestinationId;
  ok: boolean;
  ref?: string;
  error?: string;
  errorCode?: BackupErrorCode;
}

export interface CreateBackupResult {
  manifest: BackupManifest;
  archiveBytes: number;
  delivered: DeliveryResult[];
}

/** Where a restore reads its archive from. `upload` refs come from POST /api/backup/upload. */
export type RestoreSource =
  | { kind: "path"; path: string }
  | { kind: "local"; ref: string }
  | { kind: "upload"; ref: string }
  | { kind: "drive"; ref: string }
  | { kind: "supabase"; ref: string };

/** Result of the `restore-inspect` job: manifest read, nothing changed yet. */
export interface RestoreInspectResult {
  /** Opaque handle for the downloaded/located archive; pass it to /api/backup/restore/stage. */
  token: string;
  manifest: BackupManifest;
  archiveBytes: number;
  compatible: boolean;
  /** Why it cannot be restored, in plain language, when `compatible` is false. */
  problems: string[];
}

/** POST /api/backup/restore/stage body. */
export interface RestoreStageRequest {
  token: string;
  /** Restore the encrypted settings inside the backup too. */
  settings?: { passphrase: string };
}

/** Result of the `restore-stage` job: everything is built next to the live data, nothing swapped. */
export interface RestoreStageResult {
  stagingId: string;
  backupCreatedAt: string;
  /** What the restart will replace, for the final confirmation. */
  replaces: { label: string; detail: string }[];
  /** Plain-language things the user should know before restarting (e.g. Google must reconnect). */
  warnings?: string[];
}

/**
 * Written by the launcher after it swaps the staged data in (scripts/launcher/restore-swap.cjs),
 * read once by the app: GET /api/backup/restore/result, then DELETE to dismiss.
 * File: <SEOFY_DATA_DIR>/.restore-result.json
 */
export interface RestoreResult {
  ok: boolean;
  at: string;
  backupCreatedAt?: string;
  /** Folder name (relative to SEOFY_DATA_DIR) holding the data that was replaced. */
  safetyDir?: string;
  error?: string;
}

/**
 * The staging plan the server writes and the launcher carries out on the next launch.
 * File: <SEOFY_DATA_DIR>/.backup-work/restore-<stagingId>/restore-plan.json
 */
export interface RestorePlan {
  version: 1;
  stagingId: string;
  createdAt: string;
  backupCreatedAt: string;
  backupAppVersion: string;
  items: {
    /** Target, relative to SEOFY_DATA_DIR ("pgdata", "x-master/assets", ".env.local"). */
    rel: string;
    /** Source, relative to the staging folder. */
    staged: string;
    kind: "dir" | "file";
    /** Files (relative to `rel`) copied back from the replaced folder after the swap. */
    carry?: string[];
  }[];
}

/* ───────────────────────────── backup config ───────────────────────────── */

export interface BackupRunLog {
  at: string;
  trigger: BackupTrigger;
  ok: boolean;
  archiveBytes?: number;
  destinations: { id: DestinationId; ok: boolean; error?: string }[];
  error?: string;
}

/**
 * <SEOFY_DATA_DIR>/backup-config.json — per machine, never inside a backup (restoring someone
 * else's backup must not start uploading from this computer on their schedule).
 */
export interface BackupConfig {
  version: 1;
  /** Random id for this computer, made once. Tags its backups; never copied into a backup. */
  machineId?: string;
  local: {
    /** null = <SEOFY_DATA_DIR>/backups. */
    dir: string | null;
    keep: number;
  };
  drive: { folderId: string | null; keep: number };
  supabase: { keep: number };
  schedule: {
    enabled: boolean;
    frequency: "daily" | "weekly";
    destinations: DestinationId[];
    /** When every scheduled destination last got a backup (the oldest of lastRunBy); null when one never has. */
    lastRunAt: string | null;
    /** Per destination: the last backup (scheduled or manual) that reached it. */
    lastRunBy?: Partial<Record<DestinationId, string>>;
    /**
     * Per destination: its scheduled attempts that failed since a backup last reached it — how
     * many, the newest one (lastAt, with its error) and when they began (since). Server-owned and
     * kept here rather than read back from `history`, which every manual and "Back up first" run
     * shares and which holds only 20 entries. Cleared when a backup reaches the destination.
     */
    failures?: Partial<Record<DestinationId, { count: number; lastAt: string; since: string; error?: string }>>;
  };
  /** Newest first, at most 20. */
  history: BackupRunLog[];
}

export const DEFAULT_BACKUP_CONFIG: BackupConfig = {
  version: 1,
  local: { dir: null, keep: 5 },
  drive: { folderId: null, keep: 7 },
  supabase: { keep: 3 },
  schedule: { enabled: false, frequency: "weekly", destinations: ["local"], lastRunAt: null },
  history: [],
};

/** GET /api/backup → overview for the Backup & restore page. */
export interface BackupOverview {
  config: BackupConfig;
  destinations: DestinationStatus[];
  /** The heavy job running right now, so a page opened mid-run can pick it up. */
  activeJob: JobState | null;
  appVersion: string;
  /**
   * The schedule as the scheduler sees it (lib/backup/scheduler.ts), so the page never has to
   * guess from lastRunAt. Absent when the schedule is off.
   *   nextRunAt  When the next scheduled backup is due: the earliest of each scheduled
   *              destination's next attempt (its period, or its retry after a failure), never
   *              in the past. The hourly check starts it within the hour after that. null when
   *              nothing is scheduled.
   *   retrying   Failing destinations the backup at nextRunAt is a retry for.
   *   failing    Scheduled destinations whose scheduled attempts have failed since the last
   *              backup that reached them: the newest error and when the failures began. They
   *              are retried after 6 h, then 12 h, 24 h and so on, never less often than once
   *              per period, and only they are retried.
   */
  schedule?: {
    nextRunAt: string | null;
    retrying: DestinationId[];
    failing: { id: DestinationId; error: string; since: string }[];
  };
}

/* ───────────────────────────── settings transfer ───────────────────────────── */

export type SettingsSectionId =
  | "api_keys"
  | "ai_prefs"
  | "brand_voice"
  | "x_master"
  | "audit_defaults"
  | "app_prefs"
  | "supabase";

export type ApiKeyProvider = "openrouter" | "openai" | "dataforseo" | "google_cloud" | "google_oauth" | "bing" | "google_maps" | "x_api";

export const API_KEY_PROVIDERS: { id: ApiKeyProvider; label: string; envKeys: string[] }[] = [
  { id: "openrouter", label: "OpenRouter", envKeys: ["OPENROUTER_API_KEY"] },
  { id: "openai", label: "OpenAI", envKeys: ["OPENAI_API_KEY"] },
  { id: "dataforseo", label: "DataForSEO", envKeys: ["DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"] },
  { id: "google_cloud", label: "Google API key (YouTube)", envKeys: ["GOOGLE_API_KEY"] },
  { id: "google_oauth", label: "Google OAuth client", envKeys: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] },
  { id: "bing", label: "Bing Webmaster Tools", envKeys: ["BING_WEBMASTER_API_KEY"] },
  { id: "google_maps", label: "Google Maps Platform", envKeys: ["GOOGLE_MAPS_API_KEY"] },
  { id: "x_api", label: "X API", envKeys: ["X_BEARER_TOKEN"] },
];

export interface SettingsSectionDef {
  id: SettingsSectionId;
  label: string;
  description: string;
  /** Secret sections force a passphrase. */
  secret: boolean;
  defaultOn: boolean;
  /** Where the values live: .env.local / DB ("server"), localStorage ("client"), or both. */
  where: "server" | "client" | "both";
}

export const SETTINGS_SECTIONS: SettingsSectionDef[] = [
  { id: "api_keys", label: "API keys", description: "Your keys for each provider you tick.", secret: true, defaultOn: true, where: "server" },
  { id: "ai_prefs", label: "AI model & chat preferences", description: "Provider, model, embedding model and chat toggles.", secret: false, defaultOn: true, where: "both" },
  { id: "brand_voice", label: "Brand Voice", description: "Voice, colours, fonts and word lists for every property.", secret: false, defaultOn: true, where: "server" },
  { id: "x_master", label: "X Master settings", description: "Profile settings, voice and colours — not indexed posts.", secret: false, defaultOn: true, where: "server" },
  { id: "audit_defaults", label: "Audit & crawler defaults", description: "Saved audit configuration for each site.", secret: false, defaultOn: true, where: "client" },
  { id: "app_prefs", label: "App preferences", description: "Theme, sidebar and board preferences.", secret: false, defaultOn: true, where: "client" },
  { id: "supabase", label: "Supabase project", description: "Project URL and public (anon) key — never your password.", secret: true, defaultOn: false, where: "server" },
];

/**
 * localStorage key prefixes per client-side section. A key is exported when it starts with
 * one of these AND is not in CLIENT_PREF_NEVER. It is the single source of truth, checked
 * against every localStorage call in components/ and lib/ (2026-09-24):
 *
 *   ai_prefs        seofy.chat.{brainMemory,websearch,kb,system,avatar,model}  (AiChatView, MiniChatPanel)
 *   audit_defaults  ranknest:audit-config:<domain>                             (AuditConfigPanel)
 *   app_prefs       seofy.theme, ranknest.sidebar.mini (seofy.sidebar.float before v2), seofy.planner.{view,pen,highlighter,
 *                   stickerTab,stickerRecent}, seofy.rss.{view,collapsed}, seofy.shapeLibrary.tab,
 *                   ranknest.brain.{hiddenKinds,legend}
 *
 * Left out on purpose — state about THIS machine's data, not a preference, so carrying it
 * across would be wrong: `seofy.property` (a property the other machine may not have),
 * `seofy.onboarded`, and `ranknest.brain.backfillDismissedAt`
 * (a count of this Brain's pending items), which is why the Brain entries are exact keys
 * rather than a `ranknest.brain.` prefix.
 */
export const CLIENT_PREF_PREFIXES: Record<"ai_prefs" | "audit_defaults" | "app_prefs", string[]> = {
  ai_prefs: ["seofy.chat."],
  audit_defaults: ["ranknest:audit-config:"],
  app_prefs: [
    "seofy.theme",
    "ranknest.sidebar.",
    "seofy.sidebar.",
    "seofy.planner.",
    "seofy.rss.",
    "seofy.shapeLibrary.",
    "ranknest.brain.hiddenKinds",
    "ranknest.brain.legend",
  ],
};

/** Never exported, whatever a prefix says. */
export const CLIENT_PREF_NEVER = ["seofy.apikeys", "seofy.user"];

/**
 * The localStorage entries that belong to the chosen client-side sections. Run it in the
 * renderer before anything leaves the page, and again on the server (never trust the input).
 */
export function pickClientPrefs(all: Record<string, string>, sections: SettingsSectionId[]): Record<string, string> {
  const out: Record<string, string> = {};
  const prefixes = sections.flatMap((id) =>
    id === "ai_prefs" || id === "audit_defaults" || id === "app_prefs" ? CLIENT_PREF_PREFIXES[id] : [],
  );
  for (const [k, v] of Object.entries(all)) {
    if (CLIENT_PREF_NEVER.includes(k)) continue;
    if (prefixes.some((p) => k === p || k.startsWith(p))) out[k] = v;
  }
  return out;
}

/** Env keys the `supabase` section may carry. Password, e-mail and access token never travel. */
export const SUPABASE_SHARED_ENV_KEYS = ["SUPABASE_URL", "SUPABASE_ANON_KEY"];

export interface SettingsSummarySection {
  id: SettingsSectionId;
  label: string;
  /** Count of keys / profiles / entries. */
  items: number;
  secret: boolean;
  /** e.g. "OpenRouter, DataForSEO" or "3 properties". Never a value. */
  detail?: string;
}

export interface SettingsEnvelope {
  format: typeof SETTINGS_FORMAT;
  formatVersion: number;
  createdAt: string;
  appVersion: string;
  label?: string;
  summary: SettingsSummarySection[];
  encrypted: boolean;
  kdf?: { name: "scrypt"; N: number; r: number; p: number; salt: string };
  cipher?: { name: "aes-256-gcm"; iv: string; tag: string };
  /** base64 ciphertext when encrypted; otherwise the JSON text of a SettingsPayload. */
  payload: string;
}

export interface SettingsPayload {
  /**
   * The sections the file was made with, including ones that turned out empty. Older or
   * hand-made files may omit it; readers then derive the sections from the content.
   */
  sections?: SettingsSectionId[];
  /** .env.local values, only keys belonging to the selected sections. */
  env: Record<string, string>;
  /** localStorage entries, only keys belonging to the selected client sections. */
  client: Record<string, string>;
  /** Rows as stored, keyed by property. Shape owned by lib/brand/store.ts. */
  brandVoice?: Record<string, unknown>[];
  /** x_profiles settings columns only (no samples, posts or chats). */
  xMaster?: Record<string, unknown>[];
}

export type ImportMode = "merge" | "replace" | "skip";

/** Where an import reads from. `team` = the file an admin published to Supabase. */
export type SettingsSource = { kind: "path"; path: string } | { kind: "upload"; ref: string } | { kind: "team" };

/** POST /api/settings-transfer/inspect → readable without the passphrase. */
export interface SettingsInspectResult {
  token: string;
  createdAt: string;
  appVersion: string;
  label?: string;
  encrypted: boolean;
  summary: SettingsSummarySection[];
}

export interface SettingsPreviewItem {
  key: string;
  label: string;
  /** Against this machine: nothing set, identical, or different. */
  current: "empty" | "same" | "different";
  /**
   * Whether Merge would write anything to this item. Computed by the same rules apply runs, so
   * a "different" row whose empty parts Merge fills (word lists, X voice…) is true, and an
   * "empty" item Merge would leave alone is false. Count these, not `current`, under Merge.
   */
  mergeChanges?: boolean;
}

/** POST /api/settings-transfer/preview → after the passphrase, before anything is written. */
export interface SettingsImportPreview {
  sections: {
    id: SettingsSectionId;
    label: string;
    items: SettingsPreviewItem[];
    defaultMode: ImportMode;
  }[];
}

/** POST /api/settings-transfer/apply → the renderer then writes `client` into localStorage. */
export interface SettingsApplyResult {
  /**
   * `changed` = .env.local keys and database rows whose value actually changed, plus the
   * entries in `client` whose value differs from the localStorage the renderer sent at preview
   * (a merge already leaves out keys that were set then).
   */
  applied: { id: SettingsSectionId; changed: number }[];
  client: { section: SettingsSectionId; mode: "merge" | "replace"; entries: Record<string, string> }[];
  /** Values for the API-keys form cache (seofy.apikeys), keyed by the form's field names. */
  apiKeysForForm?: Record<string, string>;
}

/* ───────────────────────────── storage & cleanup ───────────────────────────── */

export type StorageAreaId =
  | "history"
  | "gsc"
  | "kb"
  | "brain"
  | "chat"
  | "flows"
  | "planner"
  | "carousels"
  | "thumbs"
  | "x_master"
  | "trends"
  | "brand"
  | "library"
  | "other_db"
  | "db_overhead"
  | "safety_copies"
  | "backups"
  | "crawler"
  | "caches"
  | "temp";

export const STORAGE_AREA_LABELS: Record<StorageAreaId, string> = {
  history: "Tool history",
  gsc: "Search Console data",
  kb: "Knowledge base",
  brain: "Brain",
  chat: "AI chat memory",
  flows: "AI Flow",
  planner: "Planner",
  carousels: "Carousels",
  thumbs: "Thumbnails",
  x_master: "X Master",
  trends: "Trends & RSS",
  brand: "Brand Voice",
  library: "Library",
  other_db: "Other data",
  db_overhead: "Database engine",
  safety_copies: "Safety copies",
  backups: "Backups on this computer",
  crawler: "Advanced crawler",
  caches: "Caches",
  temp: "Temporary files",
};

/** Which area a database table's bytes belong to. Unknown tables fall into "other_db". */
export function areaForTable(table: string): StorageAreaId {
  if (table === "history") return "history";
  // gsc_insights / gsc_seen (the dashboard's AI Insights and first-seen history) are Search Console data.
  if (table === "gsc_store" || table.startsWith("gsc_")) return "gsc";
  if (table.startsWith("kb_")) return "kb";
  if (table.startsWith("brain_")) return "brain";
  if (table === "chat_memories" || table === "chat_runs") return "chat";
  if (table === "flows") return "flows";
  // Schedules, reminders and the notifications they raise are the Planner's time side (v0.6).
  if (table === "planner_items" || table === "schedules" || table === "notifications") return "planner";
  if (table.startsWith("carousel")) return "carousels";
  if (table.startsWith("thumb_")) return "thumbs";
  if (table.startsWith("x_")) return "x_master";
  if (table === "trend_runs" || table.startsWith("rss_")) return "trends";
  if (table === "brand_brains") return "brand";
  if (table === "library_items") return "library";
  return "other_db";
}

/** Which area a FILE_AREAS folder's bytes belong to. */
export const FILE_AREA_STORAGE: Record<FileAreaId, StorageAreaId> = {
  "carousel-images": "carousels",
  "carousel-files": "carousels",
  "thumb-files": "thumbs",
  "x-assets": "x_master",
  "gsc-files": "gsc",
  library: "library",
};

export interface StorageArea {
  id: StorageAreaId;
  label: string;
  bytes: number;
  rows?: number;
  files?: number;
  /** Whether Cleanup can give this space back. `db_overhead` is the fixed ~38 MB floor. */
  reclaimable: "yes" | "partly" | "no";
  note?: string;
}

/** GET /api/storage → the "This computer" card and the usage bar. */
export interface StorageSummary {
  dataDir: string;
  totalBytes: number;
  /** null when the volume could not be read. */
  disk: { freeBytes: number; totalBytes: number } | null;
  areas: StorageArea[];
  scannedAt: string;
}

export type CleanupTargetId =
  | "history"
  | "planner"
  | "flows"
  | "carousels"
  | "thumbs"
  | "x_posts"
  | "x_ideas"
  | "rss_items"
  | "gsc_cache"
  | "kb"
  | "brain"
  | "orphan_files"
  | "safety_copies"
  | "old_backups"
  | "temp";

export interface CleanupTargetDef {
  id: CleanupTargetId;
  label: string;
  area: StorageAreaId;
  /** Which filters apply. */
  byTool: boolean;
  byDate: boolean;
  byProperty: boolean;
  /** Copy for the confirm dialog: what deleting means for the user. */
  consequence: string;
}

export interface CleanupFilter {
  target: CleanupTargetId;
  /** history: tool ids (HistoryTool). Empty/omitted = all tools. */
  tools?: string[];
  /** Only items last touched before this ISO date. Omitted = any date. */
  before?: string;
  /** "current" = the header picker's property (read from the property cookie); "all" = every property. */
  property?: "current" | "all";
  /**
   * Only these items — ids from a preview's `sample` (e.g. deleting one safety copy). Applied on
   * top of the other filters; omitted = everything the other filters match.
   */
  ids?: string[];
  /**
   * The header picker's siteUrl as the page saw it (null = nothing picked). When present, preview
   * and run answer 409 { code: "property_changed" } if the property cookie now names another
   * property, so a count made for one property can never delete another's items.
   */
  siteUrl?: string | null;
}

export interface CleanupPreviewItem {
  id: string;
  label: string;
  date?: string;
  bytes?: number;
  tool?: string;
}

/** POST /api/cleanup/preview → counted from the real rows/files, never estimated. */
export interface CleanupPreview {
  target: CleanupTargetId;
  count: number;
  bytes: number;
  /** Up to 50 of the matching items, newest first. */
  sample: CleanupPreviewItem[];
  notes?: string[];
}

/** POST /api/cleanup/run → { jobId }. */
export interface CleanupRunRequest {
  filters: CleanupFilter[];
  /** Make a local backup (trigger "before-cleanup") first; abort the cleanup if it fails. */
  backupFirst: boolean;
  /** "vacuum" (default) frees space inside the database for reuse; "full" shrinks it on disk. */
  compact: "none" | "vacuum" | "full";
}

export interface CleanupRunResult {
  removed: { target: CleanupTargetId; count: number; bytes: number }[];
  backup?: { ok: boolean; ref?: string; error?: string };
  compact?: { mode: "vacuum" | "full"; beforeBytes: number; afterBytes: number };
}

/* ───────────────────────────── Google Drive ───────────────────────────── */

export type DriveState = "not_connected" | "needs_scope" | "api_disabled" | "ready" | "error";

/** GET /api/backup/drive */
export interface DriveStatus {
  state: DriveState;
  account?: { email?: string; name?: string };
  quota?: { limitBytes: number | null; usageBytes: number; driveBytes?: number; trashBytes?: number };
  folder?: { id: string; name: string; url: string };
  /** When the Drive API is off in the user's Google Cloud project. */
  enableApiUrl?: string;
  /** URL that starts Google sign-in asking for Drive access (open in the system browser). */
  connectUrl?: string;
  message?: string;
}

export const DRIVE_FOLDER_NAME = "RanknestAI Backups";

/* ───────────────────────────── Supabase ───────────────────────────── */

export type SupabasePlan = "free" | "pro" | "team" | "enterprise";

export const SUPABASE_PLAN_LIMITS: Record<
  SupabasePlan,
  { label: string; dbBytes: number | null; storageBytes: number | null; fileBytes: number | null }
> = {
  free: { label: "Free", dbBytes: 500 * 1024 ** 2, storageBytes: 1024 ** 3, fileBytes: 50 * 1024 ** 2 },
  pro: { label: "Pro", dbBytes: 8 * 1024 ** 3, storageBytes: 100 * 1024 ** 3, fileBytes: 500 * 1024 ** 3 },
  team: { label: "Team", dbBytes: 8 * 1024 ** 3, storageBytes: 100 * 1024 ** 3, fileBytes: 500 * 1024 ** 3 },
  enterprise: { label: "Enterprise", dbBytes: null, storageBytes: null, fileBytes: null },
};

/** Bucket every RanknestAI object lives in. Paths: users/<uid>/<backupId>/…, team/…. */
export const SUPABASE_BUCKET = "ranknest-backups";
/** Backups are split into parts this size (standard uploads; Free caps a file at 50 MB). */
export const SUPABASE_PART_BYTES = 6 * 1024 * 1024;

export type SupabaseState =
  | "not_configured"
  | "signed_out"
  | "needs_setup"
  | "ready"
  | "paused"
  | "unreachable"
  | "restricted"
  | "error";

export interface SupabaseUsage {
  /** pg_database_size of the whole project database. */
  dbBytes: number;
  /** Every bucket in the project. */
  storageBytes: number;
  /** The RanknestAI bucket only. */
  bucketBytes: number;
  bucketObjects: number;
  /** This member's own backups. */
  myBackupsBytes: number;
  plan: SupabasePlan;
  limits: { dbBytes: number | null; storageBytes: number | null; fileBytes: number | null };
  /** Database at ≥ 90% of the plan limit: Supabase switches it to read-only at 100%. */
  dbNearLimit: boolean;
  storageNearLimit: boolean;
  /** Per-tool sizes from the newest backup's manifest ("largest items by tool"). */
  latestBackupAreas?: BackupAreaSummary[];
  checkedAt: string;
}

export interface SupabaseMember {
  userId: string;
  email: string;
  role: "admin" | "member";
  addedAt: string;
}

/** GET /api/team */
export interface SupabaseStatus {
  state: SupabaseState;
  config: {
    url: string | null;
    projectRef: string | null;
    email: string | null;
    hasAnonKey: boolean;
    hasPassword: boolean;
    hasAccessToken: boolean;
    plan: SupabasePlan;
  };
  user?: { id: string; email: string; role: "admin" | "member" | null };
  /** From the Management API when an access token is saved ("ACTIVE_HEALTHY", "INACTIVE", …). */
  projectStatus?: string;
  usage?: SupabaseUsage;
  dashboardUrl?: string;
  message?: string;
}

/** GET /api/team/settings — what the admin last published, without the payload. */
export interface TeamSettingsMeta {
  publishedAt: string;
  publishedBy: string;
  label?: string;
  summary: SettingsSummarySection[];
  bytes: number;
}

/* ───────────────────────────── helpers ───────────────────────────── */

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}
