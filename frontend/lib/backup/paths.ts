/**
 * Where Backup & restore, Settings transfer and Cleanup keep their files.
 *
 *   <data>/backups/            local backups ("This computer"), unless the user picked a folder
 *   <data>/backup-config.json  BackupConfig — per machine, never inside a backup
 *   <data>/.backup-work/       scratch: builds, downloads, uploads, exports, restore staging.
 *                              Same volume as the data, so the restore swap is a rename.
 *   <data>/.restore-result.json  written by the shell after a restore swap
 *
 * All of it is under SEOFY_DATA_DIR — never process.cwd() (inside the signed app bundle) and
 * never public/. Server-only.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RELEASES } from "@/lib/changelog";

/** Same resolution as lib/db/pg.ts, so every path here sits next to the live database. */
export function dataDir(): string {
  return process.env.SEOFY_DATA_DIR || path.join(os.homedir(), ".ranknestai-dev");
}

export function workDir(): string {
  return path.join(dataDir(), ".backup-work");
}

/** Archives being built, one folder per backup id. */
export function buildDir(id: string): string {
  return path.join(workDir(), `build-${safeId(id)}`);
}

/** Remote backups downloaded for a restore, and files the browser fallback uploaded. */
export function incomingDir(): string {
  return path.join(workDir(), "incoming");
}

/** Settings files built for "Export settings…", waiting for the save dialog or download. */
export function exportsDir(): string {
  return path.join(workDir(), "exports");
}

/** Restore staging: the rebuilt database and files, swapped in by the shell on restart. */
export function stagingDir(stagingId: string): string {
  return path.join(workDir(), `restore-${safeId(stagingId)}`);
}

export function defaultLocalBackupsDir(): string {
  return path.join(dataDir(), "backups");
}

export function backupConfigPath(): string {
  return path.join(dataDir(), "backup-config.json");
}

export function restoreResultPath(): string {
  return path.join(dataDir(), ".restore-result.json");
}

/** Renderer preferences a restore carries (moved into place by the swap, read once). */
export function restoreClientPath(): string {
  return path.join(dataDir(), ".restore-client.json");
}

/**
 * The running app's version. The shell passes SEOFY_APP_VERSION; a dev server falls back to
 * the newest changelog entry, which is bumped with every release.
 */
export function appVersion(): string {
  return process.env.SEOFY_APP_VERSION || RELEASES[0]?.version || "0.0.0";
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Ids and refs that become path segments: letters, digits, dot, dash, underscore only. */
export function safeId(id: string): string {
  const clean = String(id).replace(/[^A-Za-z0-9._-]/g, "");
  if (!clean || clean === "." || clean === "..") throw new Error("Invalid id");
  return clean;
}

/** True when `child` is `parent` or inside it (after resolving `..` and symlink-free joins). */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}
