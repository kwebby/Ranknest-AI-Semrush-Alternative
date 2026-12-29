/**
 * Google Drive as a backup destination.
 *
 * Sign-in: the existing Google connection (lib/gsc) plus the per-file `drive.file` scope,
 * asked for incrementally by "Connect Google Drive" (/api/gsc/auth/start?drive=1). This module
 * never touches the token store itself: the access token comes from getAccessToken() (which
 * refreshes it), the granted scopes and account e-mail from readTokens(). Neither is ever
 * logged or put into an error message.
 *
 * Layout in the user's Drive: one visible folder, "RanknestAI Backups", tagged with the
 * private appProperty `ranknest=folder`. `drive.file` only sees files this Google Cloud client
 * created, so the tag (not the name) is how a second computer signed in with the same client
 * finds the folder again. Every backup is one file tagged `ranknest=backup` plus the manifest
 * facts the list needs, so nothing ever parses a file name.
 *
 * Upload uses Drive's resumable protocol in 8 MiB chunks (Drive wants multiples of 256 KiB).
 * A dropped connection or a 5xx asks the session how much arrived (`bytes *\/total` → 308 +
 * Range) and carries on from there, up to 5 tries per chunk with backoff; an expired session
 * (404/410) starts a new one. The finished file is checked against Drive's md5 and size, and a
 * damaged copy is deleted rather than left looking like a good backup.
 *
 * Google's refusals become BackupError codes the UI can name: drive_not_connected (401, or the
 * refresh token died — a Cloud project left in "Testing" kills it after 7 days),
 * drive_needs_scope, drive_api_disabled (with the link to enable the API in the user's own
 * project) and drive_quota.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DRIVE_FILE_SCOPE, getAccessToken } from "@/lib/gsc/google";
import { liveConfigured, oauthConfig, readTokens } from "@/lib/gsc/store";
import { readBackupConfig, updateBackupConfig } from "../config";
import { BackupError } from "../jobs";
import {
  backupFileName,
  DRIVE_FOLDER_NAME,
  type BackupDestination,
  type BackupErrorCode,
  type BackupManifest,
  type BackupRecord,
  type BackupTrigger,
  type DestinationStatus,
  type DriveStatus,
} from "../types";

const GOOGLE_BASE = "https://www.googleapis.com";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const BACKUP_MIME = "application/octet-stream";
const FULL_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

/** Drive rejects a non-final chunk that is not a multiple of this. */
const QUANTUM = 256 * 1024;
export const DRIVE_CHUNK_BYTES = 32 * QUANTUM; // 8 MiB

const MAX_RETRIES = 5;
const MAX_SESSION_RESTARTS = 3;
const REQUEST_TIMEOUT_MS = 60_000;
/** One 8 MiB PUT; generous enough for a ~30 KB/s uplink. */
const CHUNK_TIMEOUT_MS = 5 * 60_000;
/** A download that receives nothing for this long is retried from where it stopped. */
const IDLE_TIMEOUT_MS = 60_000;
const STATUS_TTL_MS = 30_000;
/** The whole status check (about.get + folder lookup, retries included). */
const STATUS_DEADLINE_MS = 20_000;
const FOLDER_TTL_MS = 5 * 60_000;

const TAG_FOLDER = "folder";
const TAG_BACKUP = "backup";

const MSG = {
  noClient: "Add your Google OAuth client in Settings → API keys first, then connect Google Drive.",
  notConnected: "Connect Google Drive to keep backups in your Drive.",
  expired:
    "Your Google sign-in has expired. Connect Google Drive again. If this happens every week, set your OAuth consent screen's publishing status to “In production” in Google Cloud.",
  needsScope:
    "Google is connected, but not for Drive yet. Connect Google Drive and tick the Google Drive box on Google's screen.",
  apiDisabled:
    "The Google Drive API is turned off in your Google Cloud project. Enable it, wait a minute, then check again.",
  quota: "Your Google Drive is full. Free up space in Drive (and empty its trash), or back up somewhere else.",
  offline: "Couldn't reach Google Drive. Check your internet connection and try again.",
  busy: "Google Drive is busy right now. Try again in a few minutes.",
} as const;

/* ───────────────────────────── seams (tests) ───────────────────────────── */

interface DriveDeps {
  /** A usable access token (refreshed when close to expiry); null when Google isn't connected. */
  accessToken(): Promise<string | null>;
  /** Whether a Google sign-in is stored, which scopes it was granted, and its e-mail. */
  signIn(): Promise<{ connected: boolean; scope?: string; email?: string }>;
  retryBaseMs: number;
  chunkBytes: number;
}

const defaultDeps: DriveDeps = {
  accessToken: () => getAccessToken(),
  async signIn() {
    const tokens = await readTokens();
    return tokens ? { connected: true, scope: tokens.scope, email: tokens.email } : { connected: false };
  },
  retryBaseMs: 1000,
  chunkBytes: DRIVE_CHUNK_BYTES,
};

let deps: DriveDeps = defaultDeps;

/** Tests only (refused in production): a fake sign-in, faster backoff, smaller chunks. */
export function __setDriveTestDeps(over: Partial<DriveDeps> | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("Not available in production.");
  const next = over ? { ...defaultDeps, ...over } : defaultDeps;
  if (next.chunkBytes <= 0 || next.chunkBytes % QUANTUM) throw new Error("chunkBytes must be a multiple of 256 KiB");
  deps = next;
  resetDriveCaches();
}

/**
 * Google's hosts, unless a test server stands in. The override is ignored in production,
 * which is how the packaged server always runs (the shell sets NODE_ENV=production).
 */
function base(which: "api" | "upload"): string {
  const override =
    process.env.NODE_ENV !== "production"
      ? which === "api"
        ? process.env.RN_DRIVE_API_BASE
        : process.env.RN_DRIVE_UPLOAD_BASE
      : undefined;
  return (override || GOOGLE_BASE).replace(/\/+$/, "");
}
const filesUrl = () => `${base("api")}/drive/v3/files`;
const aboutUrl = () => `${base("api")}/drive/v3/about`;
const uploadUrl = () => `${base("upload")}/upload/drive/v3/files`;

/* ───────────────────────────── shared state ───────────────────────────── */

interface CachedStatus {
  key: string;
  at: number;
  value: DriveStatus;
}

interface DriveState {
  folder: { id: string; name: string; at: number } | null;
  folderPending: Promise<DriveFile | null> | null;
  status: CachedStatus | null;
}

// On globalThis because every route module gets its own copy of this file: an upload running
// in the backup job must invalidate the status the /api/backup/drive route cached.
const g = globalThis as typeof globalThis & { __rnDriveState?: DriveState };
function shared(): DriveState {
  if (!g.__rnDriveState) g.__rnDriveState = { folder: null, folderPending: null, status: null };
  return g.__rnDriveState;
}

export function resetDriveCaches(): void {
  g.__rnDriveState = { folder: null, folderPending: null, status: null };
}

/* ───────────────────────────── errors ───────────────────────────── */

/** A Drive failure: a BackupError the UI can name, plus what the retry loops need to know. */
export class DriveError extends BackupError {
  readonly status: number;
  readonly retryable: boolean;
  readonly enableApiUrl?: string;
  constructor(
    code: BackupErrorCode,
    message: string,
    opts: { status?: number; retryable?: boolean; enableApiUrl?: string } = {},
  ) {
    super(code, message);
    this.name = "DriveError";
    this.status = opts.status ?? 0;
    this.retryable = !!opts.retryable;
    this.enableApiUrl = opts.enableApiUrl;
  }
}

function canceled(): BackupError {
  return new BackupError("canceled", "Canceled.");
}

interface GoogleErrorBody {
  error?:
    | string
    | {
        code?: number;
        message?: string;
        status?: string;
        errors?: { reason?: string; message?: string }[];
        details?: {
          "@type"?: string;
          reason?: string;
          metadata?: Record<string, string>;
          links?: { url?: string }[];
        }[];
      };
}

/** Only Google's own consoles; this link is opened in the user's browser. */
function consoleUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && (u.hostname === "console.developers.google.com" || u.hostname === "console.cloud.google.com")
      ? u.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function enableUrlFor(project: string): string {
  return `https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=${encodeURIComponent(project)}`;
}

/**
 * Where the user turns the Drive API on: Google's own activation link from the error when
 * it sent one, else built from the project number (in the error, or the prefix of the OAuth
 * client id, which is `<project number>-….apps.googleusercontent.com`).
 */
async function enableApiUrl(err: Exclude<GoogleErrorBody["error"], string | undefined>, message: string): Promise<string> {
  for (const d of err.details ?? []) {
    const direct = consoleUrl(d.metadata?.activationUrl);
    if (direct) return direct;
    for (const link of d.links ?? []) {
      const url = consoleUrl(link.url);
      if (url) return url;
    }
    const consumer = /^projects\/(\d+)$/.exec(d.metadata?.consumer ?? "");
    if (consumer) return enableUrlFor(consumer[1]);
  }
  const inText = /project\s+(\d{5,})/i.exec(message);
  if (inText) return enableUrlFor(inText[1]);
  try {
    const fromClient = /^(\d{5,})-/.exec((await oauthConfig()).clientId);
    if (fromClient) return enableUrlFor(fromClient[1]);
  } catch {
    /* fall through to the generic link */
  }
  return "https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com";
}

/** Turn a non-2xx Drive answer into a DriveError. `what` names the call for the generic case. */
export async function driveErrorFrom(status: number, text: string, what: string): Promise<DriveError> {
  let parsed: GoogleErrorBody = {};
  try {
    parsed = JSON.parse(text) as GoogleErrorBody;
  } catch {
    /* not JSON (a proxy page, an empty body) */
  }
  const err = parsed.error && typeof parsed.error === "object" ? parsed.error : {};
  const reasons = [...(err.errors ?? []).map((e) => e.reason), ...(err.details ?? []).map((d) => d.reason)].filter(
    (r): r is string => !!r,
  );
  const has = (...wanted: string[]) => wanted.some((r) => reasons.includes(r));
  const message = String(err.message || (typeof parsed.error === "string" ? parsed.error : "") || text || "")
    .replace(/\s+/g, " ")
    .slice(0, 300);

  if (status === 401) return new DriveError("drive_not_connected", MSG.expired, { status });
  if (status === 403 || status === 400) {
    if (has("SERVICE_DISABLED", "accessNotConfigured") || /has not been used in project|API is disabled|it is disabled/i.test(message)) {
      return new DriveError("drive_api_disabled", MSG.apiDisabled, { status, enableApiUrl: await enableApiUrl(err, message) });
    }
    if (has("storageQuotaExceeded")) return new DriveError("drive_quota", MSG.quota, { status });
    if (
      has("insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "insufficientScopes") ||
      /insufficient authentication scopes/i.test(message)
    ) {
      return new DriveError("drive_needs_scope", MSG.needsScope, { status });
    }
    if (has("userRateLimitExceeded", "rateLimitExceeded", "RATE_LIMIT_EXCEEDED")) {
      return new DriveError("internal", MSG.busy, { status, retryable: true });
    }
  }
  if (status === 408 || status === 429 || status >= 500) {
    return new DriveError("internal", MSG.busy, { status, retryable: true });
  }
  if (status === 404) return new DriveError("not_found", "That backup is no longer on Google Drive.", { status });
  return new DriveError("internal", `Google Drive ${what} failed (HTTP ${status})${message ? `: ${message}` : "."}`, {
    status,
  });
}

async function responseError(res: Response, what: string): Promise<DriveError> {
  let text = "";
  try {
    text = await res.text();
  } catch {
    /* body already gone */
  }
  return driveErrorFrom(res.status, text, what);
}

/* ───────────────────────────── plumbing ───────────────────────────── */

function hasDriveScope(scope: string): boolean {
  const granted = scope.split(/\s+/);
  return granted.includes(DRIVE_FILE_SCOPE) || granted.includes(FULL_DRIVE_SCOPE);
}

/**
 * The bearer token for the next request, checked first against the stored grant so a
 * member who never connected Drive gets "needs scope" without a round trip to Google.
 */
async function accessToken(): Promise<string> {
  const who = await deps.signIn();
  if (!who.connected) throw new DriveError("drive_not_connected", MSG.notConnected);
  if (who.scope !== undefined && !hasDriveScope(who.scope)) throw new DriveError("drive_needs_scope", MSG.needsScope);
  let token: string | null;
  try {
    token = await deps.accessToken();
  } catch (err) {
    // getAccessToken throws when the refresh is refused (invalid_grant: revoked, or the 7-day
    // "Testing" expiry) or Google is unreachable. The text may carry Google's body; never echo it.
    const text = err instanceof Error ? err.message : "";
    if (/Token refresh failed: 4\d\d/.test(text)) throw new DriveError("drive_not_connected", MSG.expired);
    throw new DriveError("internal", MSG.offline, { retryable: true });
  }
  if (!token) throw new DriveError("drive_not_connected", MSG.expired);
  return token;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(canceled());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(canceled());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Exponential backoff with jitter: ~1 s, 2 s, 4 s, 8 s, 16 s. */
function backoff(attempt: number, signal?: AbortSignal): Promise<void> {
  const b = deps.retryBaseMs;
  const ms = Math.min(b * 2 ** Math.max(0, attempt - 1), b * 32) + Math.random() * (b / 2);
  return sleep(ms, signal);
}

/**
 * fetch with a timeout of our own, linked to the caller's signal. A caller abort becomes
 * "canceled"; a timeout or a dropped connection becomes a retryable DriveError.
 */
async function send(url: string, init: RequestInit, signal: AbortSignal | undefined, timeoutMs: number): Promise<Response> {
  if (signal?.aborted) throw canceled();
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctl.signal, cache: "no-store" });
  } catch {
    if (signal?.aborted) throw canceled();
    throw new DriveError("internal", MSG.offline, { retryable: true });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** A JSON call to the Drive API, retried on network errors, rate limits and 5xx. */
async function api<T>(
  what: string,
  url: string,
  opts: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      const token = await accessToken();
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (opts.body !== undefined) headers["Content-Type"] = "application/json; charset=UTF-8";
      const res = await send(
        url,
        {
          method: opts.method ?? "GET",
          headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        },
        opts.signal,
        REQUEST_TIMEOUT_MS,
      );
      if (!res.ok) throw await responseError(res, what);
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      return (text ? JSON.parse(text) : undefined) as T;
    } catch (err) {
      if (err instanceof DriveError && err.retryable && attempt <= 3) {
        await backoff(attempt, opts.signal);
        continue;
      }
      throw err;
    }
  }
}

interface DriveFile {
  id: string;
  name?: string;
  mimeType?: string;
  size?: string;
  createdTime?: string;
  md5Checksum?: string;
  trashed?: boolean;
  appProperties?: Record<string, string>;
}

/** Drive ids are URL-safe base64-ish; anything else never reaches a URL. */
function checkRef(ref: string): string {
  if (typeof ref !== "string" || !/^[A-Za-z0-9_-]{10,200}$/.test(ref)) {
    throw new BackupError("not_found", "That backup is no longer on Google Drive.");
  }
  return ref;
}

function tagQuery(value: string): string {
  return `appProperties has { key='ranknest' and value='${value}' }`;
}

async function fileMeta(id: string, fields: string, signal?: AbortSignal): Promise<DriveFile | null> {
  try {
    return await api<DriveFile>("files.get", `${filesUrl()}/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}`, {
      signal,
    });
  } catch (err) {
    if (err instanceof DriveError && err.status === 404) return null;
    throw err;
  }
}

/** A backup file this app tagged — never the folder or anything else a crafted ref could name. */
async function backupMeta(ref: string, signal?: AbortSignal): Promise<DriveFile | null> {
  const meta = await fileMeta(checkRef(ref), "id,name,size,md5Checksum,trashed,appProperties", signal);
  if (!meta) return null;
  if (meta.appProperties?.ranknest !== TAG_BACKUP) {
    throw new BackupError("forbidden", "That Drive file is not a RanknestAI backup.");
  }
  return meta;
}

function md5File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("md5");
    fs.createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/* ───────────────────────────── folder ───────────────────────────── */

async function cachedFolderId(): Promise<string | null> {
  try {
    return (await readBackupConfig()).drive?.folderId ?? null;
  } catch {
    return null;
  }
}

async function saveFolderId(id: string | null): Promise<void> {
  try {
    if ((await cachedFolderId()) !== id) await updateBackupConfig({ drive: { folderId: id } });
  } catch {
    /* only a cache: the tag finds the folder again next time */
  }
}

function forgetFolder(): void {
  shared().folder = null;
}

/**
 * The backups folder: the cached id while it still exists (not trashed), else the oldest
 * folder carrying our tag, else — only when `create` — a new one. The id is cached in
 * backup-config.json and, for a few minutes, in memory.
 */
async function resolveFolder(create: boolean, signal?: AbortSignal): Promise<DriveFile | null> {
  const s = shared();
  if (s.folder && Date.now() - s.folder.at < FOLDER_TTL_MS) return { id: s.folder.id, name: s.folder.name };
  // share a lookup already in flight, so two callers starting together never create two folders
  const pending = s.folderPending;
  if (pending) {
    const found = await pending.catch(() => null);
    if (found || !create) return found;
  }
  const run = (async () => {
    const cached = await cachedFolderId();
    if (cached && /^[A-Za-z0-9_-]{10,200}$/.test(cached)) {
      const meta = await fileMeta(cached, "id,name,mimeType,trashed", signal);
      if (meta && !meta.trashed && meta.mimeType === FOLDER_MIME) return meta;
    }
    const q = `mimeType = '${FOLDER_MIME}' and ${tagQuery(TAG_FOLDER)} and trashed = false`;
    const params = new URLSearchParams({ q, orderBy: "createdTime", pageSize: "10", fields: "files(id,name)", spaces: "drive" });
    const found = await api<{ files?: DriveFile[] }>("files.list", `${filesUrl()}?${params}`, { signal });
    if (found?.files?.[0]) return found.files[0];
    if (!create) {
      if (cached) await saveFolderId(null);
      return null;
    }
    return api<DriveFile>("files.create", `${filesUrl()}?fields=id,name`, {
      method: "POST",
      body: {
        name: DRIVE_FOLDER_NAME,
        mimeType: FOLDER_MIME,
        appProperties: { ranknest: TAG_FOLDER },
        description: "Backups made by RanknestAI. Restore them from RanknestAI → Settings → Backup & restore.",
      },
      signal,
    });
  })();
  s.folderPending = run;
  try {
    const folder = await run;
    if (folder) {
      s.folder = { id: folder.id, name: folder.name ?? DRIVE_FOLDER_NAME, at: Date.now() };
      await saveFolderId(folder.id);
    }
    return folder;
  } finally {
    if (s.folderPending === run) s.folderPending = null;
  }
}

function folderLink(folder: DriveFile): { id: string; name: string; url: string } {
  return {
    id: folder.id,
    name: folder.name ?? DRIVE_FOLDER_NAME,
    url: `https://drive.google.com/drive/folders/${encodeURIComponent(folder.id)}`,
  };
}

/* ───────────────────────────── list ───────────────────────────── */

const TRIGGERS: BackupTrigger[] = ["manual", "scheduled", "before-cleanup"];

function toRecord(f: DriveFile): BackupRecord {
  const p = f.appProperties ?? {};
  const created = p.createdAt && Number.isFinite(Date.parse(p.createdAt)) ? p.createdAt : f.createdTime ?? "";
  const size = Number(f.size ?? p.sizeBytes ?? 0);
  return {
    destination: "drive",
    ref: f.id,
    name: f.name ?? "RanknestAI backup",
    createdAt: created,
    sizeBytes: Number.isFinite(size) ? size : 0,
    appVersion: p.appVersion || undefined,
    trigger: TRIGGERS.includes(p.trigger as BackupTrigger) ? (p.trigger as BackupTrigger) : undefined,
    settingsIncluded: p.settingsIncluded === "true",
    // Which computer made it: retention only prunes this computer's backups from the shared folder.
    ...(p.machineId ? { machineId: p.machineId } : {}),
  };
}

async function listBackups(): Promise<BackupRecord[]> {
  const folder = await resolveFolder(false);
  if (!folder) return [];
  const q = `'${folder.id}' in parents and ${tagQuery(TAG_BACKUP)} and trashed = false`;
  const out: BackupRecord[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({
      q,
      orderBy: "createdTime desc",
      pageSize: "100",
      spaces: "drive",
      fields: "nextPageToken,files(id,name,size,createdTime,appProperties)",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await api<{ files?: DriveFile[]; nextPageToken?: string }>("files.list", `${filesUrl()}?${params}`);
    for (const f of res?.files ?? []) out.push(toRecord(f));
    pageToken = res?.nextPageToken;
    if (!pageToken) break;
  }
  return out.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}

/* ───────────────────────────── upload ───────────────────────────── */

type SessionOutcome = { file: DriveFile } | { offset: number };

/** `Range: bytes=0-1234` → 1235; no header → nothing arrived yet. */
function nextOffset(range: string | null): number {
  const m = /bytes[= ]?(\d+)-(\d+)/i.exec(range ?? "");
  return m ? Number(m[2]) + 1 : 0;
}

async function sessionOutcome(res: Response): Promise<SessionOutcome> {
  if (res.status === 200 || res.status === 201) return { file: (await res.json()) as DriveFile };
  if (res.status === 308) {
    await res.arrayBuffer().catch(() => undefined); // free the socket
    return { offset: nextOffset(res.headers.get("range")) };
  }
  if (res.status === 404 || res.status === 410) {
    await res.arrayBuffer().catch(() => undefined);
    throw new DriveError("not_found", "The Google Drive upload session expired.", { status: res.status });
  }
  throw await responseError(res, "upload");
}

/**
 * The session URL from Location, only when it is Google's (or the test server we started the
 * session on): the bearer token goes with every chunk sent to it.
 */
function trustedSession(location: string | null): string | null {
  if (!location) return null;
  try {
    const u = new URL(location, uploadUrl());
    const sameOrigin = u.origin === new URL(uploadUrl()).origin;
    const google = u.protocol === "https:" && (u.hostname === "googleapis.com" || u.hostname.endsWith(".googleapis.com"));
    return sameOrigin || google ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Open a resumable session; its URL (Location) is where every chunk goes. */
async function openSession(metadata: Record<string, unknown>, total: number, signal: AbortSignal): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      const token = await accessToken();
      const res = await send(
        `${uploadUrl()}?uploadType=resumable&fields=id,name,size,md5Checksum`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Type": BACKUP_MIME,
            "X-Upload-Content-Length": String(total),
          },
          body: JSON.stringify(metadata),
        },
        signal,
        REQUEST_TIMEOUT_MS,
      );
      if (!res.ok) throw await responseError(res, "upload");
      await res.arrayBuffer().catch(() => undefined);
      const session = trustedSession(res.headers.get("location"));
      if (!session) throw new DriveError("internal", "Google Drive did not return an upload address.");
      return session;
    } catch (err) {
      if (err instanceof DriveError && err.retryable && attempt <= MAX_RETRIES) {
        await backoff(attempt, signal);
        continue;
      }
      throw err;
    }
  }
}

/** Send `chunk` as bytes start…, or (no chunk) ask the session how much it already has. */
async function putToSession(
  session: string,
  total: number,
  signal: AbortSignal,
  chunk?: { start: number; bytes: Uint8Array },
): Promise<SessionOutcome> {
  const token = await accessToken();
  const range = chunk
    ? `bytes ${chunk.start}-${chunk.start + chunk.bytes.length - 1}/${total}`
    : `bytes */${total}`;
  const res = await send(
    session,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Range": range },
      body: chunk ? (chunk.bytes as unknown as BodyInit) : undefined,
      redirect: "manual", // 308 here means "resume incomplete", not a redirect
    },
    signal,
    chunk ? CHUNK_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
  );
  return sessionOutcome(res);
}

/** Best effort: tell Drive to drop an upload the user canceled. */
function cancelSession(session: string): void {
  void fetch(session, { method: "DELETE", signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
}

async function readAt(fh: fs.promises.FileHandle, buf: Buffer, offset: number, length: number): Promise<Buffer> {
  let got = 0;
  while (got < length) {
    const { bytesRead } = await fh.read(buf, got, length - got, offset + got);
    if (!bytesRead) throw new BackupError("corrupt", "The backup file changed while it was being uploaded.");
    got += bytesRead;
  }
  return buf.subarray(0, length);
}

async function uploadBackup(
  archivePath: string,
  manifest: BackupManifest,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<{ ref: string }> {
  if (signal.aborted) throw canceled();
  const total = (await fs.promises.stat(archivePath)).size;
  if (!total) throw new BackupError("corrupt", "The backup file is empty.");

  await accessToken(); // not connected / no Drive scope: fail before touching Drive
  let folder = await resolveFolder(true, signal);
  if (!folder) throw new DriveError("internal", "Couldn't create the backups folder in Google Drive.");

  const description = [
    `RanknestAI backup, ${manifest.createdAt}, app ${manifest.appVersion}.`,
    manifest.label ? `Label: ${manifest.label.slice(0, 200)}.` : "",
    "Restore it from RanknestAI → Settings → Backup & restore.",
  ]
    .filter(Boolean)
    .join(" ");
  const metadata = (parent: string) => ({
    name: backupFileName(manifest.createdAt),
    mimeType: BACKUP_MIME,
    parents: [parent],
    description,
    // private to this Google Cloud client, each key+value ≤ 124 bytes
    appProperties: {
      ranknest: TAG_BACKUP,
      backupId: manifest.id,
      createdAt: manifest.createdAt,
      appVersion: manifest.appVersion,
      trigger: manifest.trigger,
      settingsIncluded: String(!!manifest.settings?.included),
      sizeBytes: String(total),
      ...(manifest.machineId ? { machineId: manifest.machineId } : {}),
    },
  });

  const start = async (): Promise<string> => {
    try {
      return await openSession(metadata(folder!.id), total, signal);
    } catch (err) {
      // the folder was deleted or trashed since we looked: find or make it again, once
      if (!(err instanceof DriveError && err.status === 404)) throw err;
      forgetFolder();
      await saveFolderId(null);
      folder = await resolveFolder(true, signal);
      if (!folder) throw err;
      return openSession(metadata(folder.id), total, signal);
    }
  };

  const chunkBytes = deps.chunkBytes;
  const buf = Buffer.allocUnsafe(chunkBytes);
  const fh = await fs.promises.open(archivePath, "r");
  let session = "";
  let offset = 0;
  let failures = 0;
  let restarts = 0;
  let probe = false;
  let uploaded: DriveFile | null = null;
  try {
    session = await start();
    onProgress(0, total);
    while (!uploaded) {
      if (signal.aborted) throw canceled();
      let outcome: SessionOutcome;
      const probing = probe;
      try {
        if (probing) {
          outcome = await putToSession(session, total, signal);
        } else {
          const len = Math.min(chunkBytes, total - offset);
          const bytes = await readAt(fh, buf, offset, len);
          outcome = await putToSession(session, total, signal, { start: offset, bytes });
        }
      } catch (err) {
        if (signal.aborted) throw canceled();
        if (err instanceof DriveError && (err.status === 404 || err.status === 410)) {
          if (++restarts > MAX_SESSION_RESTARTS) throw new DriveError("internal", MSG.busy);
          session = await start();
          offset = 0;
          failures = 0;
          probe = false;
          onProgress(0, total);
          continue;
        }
        if (err instanceof DriveError && err.retryable && ++failures <= MAX_RETRIES) {
          await backoff(failures, signal);
          probe = true; // we don't know what arrived: ask the session
          continue;
        }
        throw err;
      }
      probe = false;
      if ("file" in outcome) {
        uploaded = outcome.file;
        break;
      }
      const next = Math.min(Math.max(0, outcome.offset), total);
      if (next > offset) failures = 0;
      // a chunk Drive accepted without keeping any of it: don't resend it forever
      else if (!probing && ++failures > MAX_RETRIES) throw new DriveError("internal", MSG.busy);
      offset = next;
      onProgress(offset, total);
    }
  } catch (err) {
    if (session && (signal.aborted || (err instanceof BackupError && err.code === "canceled"))) cancelSession(session);
    throw err;
  } finally {
    await fh.close();
  }
  onProgress(total, total);

  // Drive computes md5 for binary files: a mismatch means the bytes it stored are not ours
  const remote = (await fileMeta(uploaded.id, "id,size,md5Checksum")) ?? uploaded;
  const local = remote.md5Checksum ? await md5File(archivePath) : null;
  if (Number(remote.size) !== total || (local && remote.md5Checksum !== local)) {
    await api("files.delete", `${filesUrl()}/${encodeURIComponent(uploaded.id)}`, { method: "DELETE" }).catch(() => undefined);
    throw new BackupError("corrupt", "Google Drive stored a damaged copy of the backup, so it was removed. Try again.");
  }
  shared().status = null; // quota changed
  return { ref: uploaded.id };
}

/* ───────────────────────────── download ───────────────────────────── */

async function downloadBackup(
  ref: string,
  toPath: string,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw canceled();
  const meta = await backupMeta(ref, signal);
  if (!meta || meta.trashed) throw new BackupError("not_found", "That backup is no longer on Google Drive.");
  const total = Number(meta.size ?? 0) || 0;
  const url = `${filesUrl()}/${encodeURIComponent(meta.id)}?alt=media`;

  await fs.promises.mkdir(path.dirname(toPath), { recursive: true });
  const part = `${toPath}.part`;
  const fh = await fs.promises.open(part, "w");
  let written = 0;
  let failures = 0;
  let ok = false;
  onProgress(0, total);
  try {
    while (true) {
      if (signal.aborted) throw canceled();
      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      let idle = setTimeout(() => ctl.abort(), IDLE_TIMEOUT_MS);
      try {
        const token = await accessToken();
        const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
        if (written > 0) headers.Range = `bytes=${written}-`;
        let res: Response;
        try {
          res = await fetch(url, { headers, signal: ctl.signal, cache: "no-store" });
        } catch {
          if (signal.aborted) throw canceled();
          throw new DriveError("internal", MSG.offline, { retryable: true });
        }
        if (res.status === 416 && total && written === total) break;
        if (!res.ok) throw await responseError(res, "download");
        const resumed = res.status === 206 && /^bytes (\d+)-/i.exec(res.headers.get("content-range") ?? "")?.[1] === String(written);
        if (!resumed && written > 0) {
          // the server sent the whole file again: start over
          await fh.truncate(0);
          written = 0;
        }
        if (!res.body) throw new DriveError("internal", MSG.offline, { retryable: true });
        try {
          for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
            clearTimeout(idle);
            idle = setTimeout(() => ctl.abort(), IDLE_TIMEOUT_MS);
            await fh.write(piece, 0, piece.length, written);
            written += piece.length;
            failures = 0;
            onProgress(written, total);
          }
        } catch {
          if (signal.aborted) throw canceled();
          throw new DriveError("internal", MSG.offline, { retryable: true });
        }
        if (!total || written >= total) break;
        throw new DriveError("internal", MSG.offline, { retryable: true }); // ended early
      } catch (err) {
        if (signal.aborted) throw canceled();
        if (err instanceof DriveError && err.retryable && ++failures <= MAX_RETRIES) {
          await backoff(failures, signal);
          continue;
        }
        throw err;
      } finally {
        clearTimeout(idle);
        signal.removeEventListener("abort", onAbort);
      }
    }
    await fh.close();
    if (total && written !== total) throw new BackupError("corrupt", "The backup downloaded from Google Drive is incomplete.");
    if (meta.md5Checksum && (await md5File(part)) !== meta.md5Checksum) {
      throw new BackupError("corrupt", "The backup downloaded from Google Drive is damaged. Try again.");
    }
    await fs.promises.rename(part, toPath);
    ok = true;
  } finally {
    await fh.close().catch(() => undefined);
    if (!ok) await fs.promises.rm(part, { force: true }).catch(() => undefined);
  }
}

/* ───────────────────────────── remove ───────────────────────────── */

async function removeBackup(ref: string): Promise<void> {
  const meta = await backupMeta(ref);
  if (!meta) return; // already gone: retention and the list's delete are idempotent
  try {
    // permanent (bypasses the Drive trash), so the space comes back straight away
    await api("files.delete", `${filesUrl()}/${encodeURIComponent(meta.id)}`, { method: "DELETE" });
  } catch (err) {
    if (!(err instanceof DriveError && err.status === 404)) throw err;
  }
  shared().status = null;
}

/* ───────────────────────────── status ───────────────────────────── */

/**
 * The absolute URL that starts "Connect Google Drive". It is on the address the OAuth redirect is
 * registered on (APP_ORIGIN), even when the page itself was opened at 127.0.0.1: the state cookie has
 * to be set and read on the same host.
 * undefined when no OAuth client is configured (the flow could not start).
 */
async function connectUrl(origin?: string): Promise<string | undefined> {
  try {
    if (!(await liveConfigured())) return undefined;
  } catch {
    return undefined;
  }
  const at = (process.env.APP_ORIGIN || origin || "").replace(/\/+$/, "");
  return `${at}/api/gsc/auth/start?drive=1`;
}

function statusFromError(err: unknown, account?: DriveStatus["account"]): DriveStatus {
  if (err instanceof DriveError || err instanceof BackupError) {
    switch (err.code) {
      case "drive_not_connected":
        return { state: "not_connected", account, message: err.message };
      case "drive_needs_scope":
        return { state: "needs_scope", account, message: err.message };
      case "drive_api_disabled":
        return {
          state: "api_disabled",
          account,
          message: err.message,
          enableApiUrl: err instanceof DriveError ? err.enableApiUrl : undefined,
        };
      default:
        return { state: "error", account, message: err.message };
    }
  }
  return { state: "error", account, message: MSG.offline };
}

async function remoteStatus(account?: DriveStatus["account"]): Promise<DriveStatus> {
  // the Settings page waits on this: a hanging network must not stack 60 s timeouts and retries
  const deadline = AbortSignal.timeout(STATUS_DEADLINE_MS);
  try {
    const about = await api<{
      storageQuota?: { limit?: string; usage?: string; usageInDrive?: string; usageInDriveTrash?: string };
      user?: { emailAddress?: string; displayName?: string };
    }>("about.get", `${aboutUrl()}?fields=storageQuota,user`, { signal: deadline });
    const q = about?.storageQuota ?? {};
    const num = (v?: string) => (v != null && Number.isFinite(Number(v)) ? Number(v) : undefined);
    const quota = {
      limitBytes: num(q.limit) ?? null, // absent = unlimited
      usageBytes: num(q.usage) ?? 0,
      driveBytes: num(q.usageInDrive),
      trashBytes: num(q.usageInDriveTrash),
    };
    const folder = await resolveFolder(false, deadline);
    const full = quota.limitBytes != null && quota.usageBytes >= quota.limitBytes;
    return {
      state: "ready",
      account: {
        email: about?.user?.emailAddress ?? account?.email,
        name: about?.user?.displayName,
      },
      quota,
      folder: folder ? folderLink(folder) : undefined,
      message: full ? MSG.quota : undefined,
    };
  } catch (err) {
    if (deadline.aborted) return { state: "error", account, message: MSG.offline };
    return statusFromError(err, account);
  }
}

/**
 * GET /api/backup/drive. Local checks first (no sign-in, no Drive scope: no network). A
 * "ready" answer (about.get + folder) is cached for 30 s per sign-in; anything else is
 * re-checked on every call, so "Check again" after enabling the API or reconnecting is
 * immediate. `fresh` skips the cache.
 */
export async function driveStatus(opts: { origin?: string; fresh?: boolean } = {}): Promise<DriveStatus> {
  const connect = await connectUrl(opts.origin);
  let who: { connected: boolean; scope?: string; email?: string };
  try {
    who = await deps.signIn();
  } catch {
    who = { connected: false };
  }
  if (!who.connected) {
    return { state: "not_connected", connectUrl: connect, message: connect ? MSG.notConnected : MSG.noClient };
  }
  const account = who.email ? { email: who.email } : undefined;
  if (who.scope !== undefined && !hasDriveScope(who.scope)) {
    return { state: "needs_scope", account, connectUrl: connect, message: connect ? MSG.needsScope : MSG.noClient };
  }

  const s = shared();
  const key = `${who.scope ?? ""}|${who.email ?? ""}`;
  if (!opts.fresh && s.status && s.status.key === key && Date.now() - s.status.at < STATUS_TTL_MS) {
    return { ...s.status.value, connectUrl: connect };
  }
  const value = await remoteStatus(account);
  if (value.state === "ready") s.status = { key, at: Date.now(), value };
  else s.status = null;
  return { ...value, connectUrl: connect };
}

/* ───────────────────────────── destination ───────────────────────────── */

export const driveDestination: BackupDestination = {
  id: "drive",

  async status(): Promise<DestinationStatus> {
    const s = await driveStatus();
    const full = s.state === "ready" && s.quota?.limitBytes != null && s.quota.usageBytes >= s.quota.limitBytes;
    return { id: "drive", ready: s.state === "ready" && !full, state: full ? "quota" : s.state, message: s.message };
  },

  list: () => listBackups(),
  upload: (archivePath, manifest, onProgress, signal) => uploadBackup(archivePath, manifest, onProgress, signal),
  download: (ref, toPath, onProgress, signal) => downloadBackup(ref, toPath, onProgress, signal),
  remove: (ref) => removeBackup(ref),
};
