/**
 * Backups in the user's Supabase bucket.
 *
 * A `.rnbackup` is split into SUPABASE_PART_BYTES (6 MiB) parts because the Free plan caps a
 * single object at 50 MB and standard uploads are only reliable up to about 6 MB. One layout for
 * every plan keeps a single restore path:
 *
 *   users/<uid>/<backupId>/part-0001 … part-NNNN
 *   users/<uid>/<backupId>/manifest.json     RemoteManifest — parts with sha256, whole-file sha256
 *
 * The manifest goes up LAST, so a half-finished upload never lists as a backup, and comes down
 * FIRST on delete for the same reason. Each part is retried three times with backoff; uploading
 * the same backup again skips parts already there with the right size. A download checks every
 * part's checksum and the whole file's before the archive is handed to the restore.
 *
 * Folders without a manifest (a canceled or crashed upload) are swept after the next successful
 * upload once they are a day old, so they do not quietly eat a Free plan's 1 GB.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { BackupError, isAbort } from "@/lib/backup/jobs";
import { safeId } from "@/lib/backup/paths";
import {
  backupFileName,
  SUPABASE_BUCKET,
  SUPABASE_PART_BYTES,
  type BackupManifest,
  type BackupRecord,
} from "@/lib/backup/types";
import { invalidateTeamStatus } from "./cache";
import { getSession, storageDownload, storageList, storageRemove, storageUpload } from "./client";
import { readSupabaseConfig, type SupabaseConfig } from "./config";
import { configuredSupabase, requireTeamRole } from "./team";

export const REMOTE_MANIFEST_FORMAT = "ranknest-supabase-backup";
const MANIFEST = "manifest.json";
/** A 6 MiB part on a slow uplink (1 Mbit/s ≈ 50 s) must not hit the 8 s status timeout. */
const PART_TIMEOUT_MS = 180_000;
const RETRY_DELAYS_MS = [1_000, 3_000, 9_000];
const STALE_INCOMPLETE_MS = 24 * 60 * 60 * 1000;
const SEGMENT = /^[A-Za-z0-9._-]+$/;

/** The parts of the backup manifest a list or usage view needs, without the per-table detail. */
export type RemoteBackupSummary = Pick<
  BackupManifest,
  | "format"
  | "formatVersion"
  | "id"
  | "createdAt"
  | "appVersion"
  | "platform"
  | "trigger"
  | "label"
  | "machineId"
  | "settings"
  | "excluded"
  | "areas"
  | "totalBytes"
> & {
  db: { pgVersion: string; tables: number; rows: number; bytes: number };
  files: { files: number; bytes: number };
};

export interface RemotePart {
  n: number;
  bytes: number;
  sha256: string;
}

export interface RemoteManifest {
  format: typeof REMOTE_MANIFEST_FORMAT;
  version: 1;
  backupId: string;
  name: string;
  archiveBytes: number;
  sha256: string;
  partBytes: number;
  parts: RemotePart[];
  uploadedAt: string;
  backup: RemoteBackupSummary;
}

export interface RemoteBackup {
  record: BackupRecord;
  remote: RemoteManifest;
}

export const partName = (n: number) => `part-${String(n).padStart(4, "0")}`;
const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

function summarize(m: BackupManifest): RemoteBackupSummary {
  return {
    format: m.format,
    formatVersion: m.formatVersion,
    id: m.id,
    createdAt: m.createdAt,
    appVersion: m.appVersion,
    platform: m.platform,
    trigger: m.trigger,
    ...(m.label ? { label: m.label } : {}),
    // Which computer made it: one member signed in on two computers shares users/<uid>/, and
    // retention only prunes this computer's backups.
    ...(m.machineId ? { machineId: m.machineId } : {}),
    settings: m.settings,
    excluded: m.excluded,
    areas: m.areas,
    totalBytes: m.totalBytes,
    db: {
      pgVersion: m.db?.pgVersion ?? "",
      tables: m.db?.tables?.length ?? 0,
      rows: (m.db?.tables ?? []).reduce((n, t) => n + (t.rows || 0), 0),
      bytes: m.db?.bytes ?? 0,
    },
    files: {
      files: (m.files?.areas ?? []).reduce((n, a) => n + (a.files || 0), 0),
      bytes: m.files?.bytes ?? 0,
    },
  };
}

function isRemoteManifest(v: unknown): v is RemoteManifest {
  const m = v as RemoteManifest | null;
  if (!m || m.format !== REMOTE_MANIFEST_FORMAT || m.version !== 1) return false;
  if (typeof m.backupId !== "string" || typeof m.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(m.sha256)) return false;
  if (!Number.isSafeInteger(m.archiveBytes) || m.archiveBytes < 0 || !Array.isArray(m.parts) || !m.parts.length) return false;
  if (!m.backup || typeof m.backup.createdAt !== "string") return false;
  let total = 0;
  for (let i = 0; i < m.parts.length; i++) {
    const p = m.parts[i];
    if (!p || p.n !== i + 1 || !Number.isSafeInteger(p.bytes) || p.bytes < 0 || !/^[0-9a-f]{64}$/.test(String(p.sha256))) return false;
    total += p.bytes;
  }
  return total === m.archiveBytes;
}

function toRecord(ref: string, m: RemoteManifest): BackupRecord {
  return {
    destination: "supabase",
    ref,
    name: m.name || backupFileName(m.backup.createdAt),
    createdAt: m.backup.createdAt,
    sizeBytes: m.archiveBytes,
    appVersion: m.backup.appVersion,
    trigger: m.backup.trigger,
    settingsIncluded: !!m.backup.settings?.included,
    ...(typeof m.backup.machineId === "string" && m.backup.machineId ? { machineId: m.backup.machineId } : {}),
  };
}

function abortError(): Error {
  const err = new Error("canceled");
  err.name = "AbortError";
  return err;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Retry what a flaky connection explains (timeouts, drops, 5xx, 429); never a refusal. */
async function withRetry<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (isAbort(err) || signal?.aborted) throw signal?.aborted ? abortError() : err;
      const retryable = err instanceof BackupError && err.code === "supabase_unreachable";
      if (!retryable || attempt >= RETRY_DELAYS_MS.length) throw err;
      await sleep(RETRY_DELAYS_MS[attempt], signal);
    }
  }
}

/** For uploads, "the project is restricted" means "no room for this backup". */
function asQuota(err: unknown): unknown {
  if (err instanceof BackupError && err.code === "supabase_restricted") {
    return new BackupError(
      "supabase_quota",
      "Supabase refused the upload: the project is over its plan's storage or has been restricted. Delete old backups or upgrade the plan.",
    );
  }
  return err;
}

/** A backup ref as a folder name, or "not_found" for anything that could escape the folder. */
function refSegment(ref: string): string {
  if (typeof ref !== "string" || !SEGMENT.test(ref) || ref === "." || ref === "..") {
    throw new BackupError("not_found", "That backup reference is not valid.");
  }
  return ref;
}

async function userRoot(cfg: SupabaseConfig): Promise<string> {
  const session = await getSession(cfg);
  return `users/${safeId(session.user.id)}`;
}

/** The folder's manifest, null when there is none yet (an upload still in progress or abandoned). */
async function readRemoteManifest(cfg: SupabaseConfig, folder: string, signal?: AbortSignal): Promise<RemoteManifest | null> {
  const buf = await withRetry(() => storageDownload(cfg, SUPABASE_BUCKET, `${folder}/${MANIFEST}`, { signal }), signal);
  if (!buf) return null;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(buf.toString("utf8"));
  } catch {
    parsed = null;
  }
  if (!isRemoteManifest(parsed)) throw new BackupError("corrupt", "This backup's description in Supabase is damaged.");
  return parsed;
}

async function readPart(fh: fs.FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await fh.read(buf, read, length - read, position + read);
    if (!bytesRead) throw new BackupError("internal", "The backup file ended early while it was being uploaded.");
    read += bytesRead;
  }
  return buf;
}

/* ───────────────────────────── adapter operations ───────────────────────────── */

export async function uploadBackup(
  archivePath: string,
  manifest: BackupManifest,
  onProgress: (doneBytes: number, totalBytes: number) => void,
  signal: AbortSignal,
): Promise<{ ref: string }> {
  try {
    const cfg = await configuredSupabase();
    await requireTeamRole(cfg, "member", signal);
    const root = await userRoot(cfg);
    const id = refSegment(manifest.id);
    const folder = `${root}/${id}`;
    const total = (await fs.stat(archivePath)).size;
    const count = Math.max(1, Math.ceil(total / SUPABASE_PART_BYTES));

    // Resume: parts already there with the right size are not sent again.
    const present = new Map<string, number>();
    for (const e of await withRetry(() => storageList(cfg, SUPABASE_BUCKET, folder, { signal }), signal)) {
      if (e.id) present.set(e.name, e.size);
    }

    const whole = createHash("sha256");
    const parts: RemotePart[] = [];
    let done = 0;
    onProgress(0, total);
    const fh = await fs.open(archivePath, "r");
    try {
      for (let n = 1; n <= count; n++) {
        if (signal.aborted) throw abortError();
        const start = (n - 1) * SUPABASE_PART_BYTES;
        const length = Math.min(SUPABASE_PART_BYTES, total - start);
        const buf = await readPart(fh, start, length);
        whole.update(buf);
        const name = partName(n);
        if (present.get(name) !== length) {
          await withRetry(
            () => storageUpload(cfg, SUPABASE_BUCKET, `${folder}/${name}`, buf, { timeoutMs: PART_TIMEOUT_MS, signal }),
            signal,
          );
        }
        parts.push({ n, bytes: length, sha256: sha256(buf) });
        done += length;
        onProgress(done, total);
      }
    } finally {
      await fh.close().catch(() => {});
    }

    const remote: RemoteManifest = {
      format: REMOTE_MANIFEST_FORMAT,
      version: 1,
      backupId: id,
      name: backupFileName(manifest.createdAt),
      archiveBytes: total,
      sha256: whole.digest("hex"),
      partBytes: SUPABASE_PART_BYTES,
      parts,
      uploadedAt: new Date().toISOString(),
      backup: summarize(manifest),
    };
    if (signal.aborted) throw abortError();
    await withRetry(
      () =>
        storageUpload(cfg, SUPABASE_BUCKET, `${folder}/${MANIFEST}`, Buffer.from(JSON.stringify(remote), "utf8"), {
          contentType: "application/json",
          signal,
        }),
      signal,
    );
    invalidateTeamStatus();
    void sweepIncomplete(cfg, root, id).catch(() => {});
    return { ref: id };
  } catch (err) {
    throw asQuota(err);
  }
}

export async function downloadBackup(
  ref: string,
  toPath: string,
  onProgress: (doneBytes: number, totalBytes: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const cfg = await configuredSupabase();
  const folder = `${await userRoot(cfg)}/${refSegment(ref)}`;
  const remote = await readRemoteManifest(cfg, folder, signal);
  if (!remote) throw new BackupError("not_found", "That backup is no longer in Supabase.");

  await fs.mkdir(path.dirname(toPath), { recursive: true });
  const tmp = `${toPath}.download`;
  const out = await fs.open(tmp, "w");
  let closed = false;
  try {
    const whole = createHash("sha256");
    let done = 0;
    onProgress(0, remote.archiveBytes);
    for (const part of remote.parts) {
      if (signal.aborted) throw abortError();
      const buf = await withRetry(async () => {
        const b = await storageDownload(cfg, SUPABASE_BUCKET, `${folder}/${partName(part.n)}`, { timeoutMs: PART_TIMEOUT_MS, signal });
        if (!b) throw new BackupError("corrupt", `Part ${part.n} of this backup is missing in Supabase.`);
        return b;
      }, signal);
      if (buf.length !== part.bytes || sha256(buf) !== part.sha256) {
        throw new BackupError("corrupt", `Part ${part.n} of this backup in Supabase is damaged (its checksum does not match).`);
      }
      whole.update(buf);
      await out.write(buf);
      done += buf.length;
      onProgress(done, remote.archiveBytes);
    }
    await out.close();
    closed = true;
    if (done !== remote.archiveBytes || whole.digest("hex") !== remote.sha256) {
      throw new BackupError("corrupt", "The backup downloaded from Supabase does not match its checksum.");
    }
    await fs.rename(tmp, toPath);
  } catch (err) {
    if (!closed) await out.close().catch(() => {});
    await fs.rm(tmp, { force: true }).catch(() => {});
    if ((err as NodeJS.ErrnoException)?.code === "ENOSPC") {
      throw new BackupError("disk_full", "There is not enough free disk space to download this backup.");
    }
    throw err;
  }
}

/** Every complete backup of the signed-in user, newest first. */
export async function listRemoteBackups(cfg?: SupabaseConfig): Promise<RemoteBackup[]> {
  const conf = cfg ?? (await configuredSupabase());
  const root = await userRoot(conf);
  const folders = (await withRetry(() => storageList(conf, SUPABASE_BUCKET, root)))
    .filter((e) => !e.id && SEGMENT.test(e.name))
    .map((e) => e.name);
  const out: RemoteBackup[] = [];
  // A few manifests at a time: a member keeps 3 by default, but a folder may hold more.
  for (let i = 0; i < folders.length; i += 4) {
    const batch = await Promise.all(
      folders.slice(i, i + 4).map(async (name) => {
        try {
          const remote = await readRemoteManifest(conf, `${root}/${name}`);
          return remote ? { record: toRecord(name, remote), remote } : null;
        } catch (err) {
          if (err instanceof BackupError && err.code === "corrupt") return null;
          throw err;
        }
      }),
    );
    for (const b of batch) if (b) out.push(b);
  }
  return out.sort((a, b) => Date.parse(b.record.createdAt) - Date.parse(a.record.createdAt));
}

export async function removeBackup(ref: string): Promise<void> {
  const cfg = await configuredSupabase();
  const folder = `${await userRoot(cfg)}/${refSegment(ref)}`;
  const files = (await storageList(cfg, SUPABASE_BUCKET, folder)).filter((e) => e.id).map((e) => e.name);
  if (!files.length) return;
  // The manifest first: if the rest fails, what is left is an incomplete folder, never a
  // backup that lists but cannot be restored.
  if (files.includes(MANIFEST)) await storageRemove(cfg, SUPABASE_BUCKET, [`${folder}/${MANIFEST}`]);
  const rest = files.filter((f) => f !== MANIFEST).map((f) => `${folder}/${f}`);
  if (rest.length) await storageRemove(cfg, SUPABASE_BUCKET, rest);
  invalidateTeamStatus();
}

/** Per-tool sizes from the newest backup, for the usage page. */
export async function latestBackupAreas(cfg?: SupabaseConfig) {
  const list = await listRemoteBackups(cfg ?? (await readSupabaseConfig()));
  return list[0]?.remote.backup.areas;
}

/** Delete folders a canceled or crashed upload left without a manifest, once a day old. */
async function sweepIncomplete(cfg: SupabaseConfig, root: string, keep: string): Promise<void> {
  const folders = (await storageList(cfg, SUPABASE_BUCKET, root)).filter((e) => !e.id && e.name !== keep && SEGMENT.test(e.name));
  for (const f of folders.slice(0, 20)) {
    const files = await storageList(cfg, SUPABASE_BUCKET, `${root}/${f.name}`);
    if (!files.length || files.some((x) => x.name === MANIFEST) || files.some((x) => !x.id)) continue;
    const newest = Math.max(...files.map((x) => Date.parse(x.updatedAt ?? "") || 0));
    // No timestamps at all: cannot tell an abandoned upload from one running on another computer.
    if (!newest || Date.now() - newest < STALE_INCOMPLETE_MS) continue;
    await storageRemove(cfg, SUPABASE_BUCKET, files.map((x) => `${root}/${f.name}/${x.name}`));
  }
}
