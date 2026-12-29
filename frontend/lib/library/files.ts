/**
 * The Library's bytes on disk: <data>/library/<yyyy-mm>/<sha256>.<ext>.
 *
 * Under SEOFY_DATA_DIR (lib/backup/paths dataDir), never public/ or process.cwd(): public/ is
 * only served as it was at build time, and cwd is the app's own code. Files are
 * served by GET /api/library/file and carried by backups as the "library" file area.
 *
 * Content-addressed, like X Master assets (lib/x/assets): the same bytes saved twice are one
 * file, so a file is only deleted once nothing still uses it. The month folder keeps any one
 * directory small and makes "what did I make in March" a folder a user can open.
 *
 * Sidecars: when the database is down a file is still registered — written here, plus an entry
 * in library/.pending/<sha256>.json describing it — and the store indexes those entries the next
 * time the Library is listed with the database up. The dot-folder never matches a file name the
 * file route or cleanup accepts, so neither can serve or delete a sidecar.
 *
 * Server-only.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { dataDir, isInside } from "@/lib/backup/paths";
import { pg, type PgPoolClient } from "@/lib/db/pg";
import { xAssetsDir } from "@/lib/x/assets";
import { DEFAULT_EXT_BY_KIND, LIBRARY_REL_RE, LIBRARY_X_REL_RE, type LibraryKind, type LibraryOrigin, type LibraryPreview } from "./types";

export function libraryDir(): string {
  return path.join(dataDir(), "library");
}

export function pendingDir(): string {
  return path.join(libraryDir(), ".pending");
}

/** The month folder a new file goes to, in UTC so the name does not depend on the machine's zone. */
export function monthFolder(at: Date = new Date()): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Spellings that are the same format, folded so one format is one extension. */
const EXT_ALIASES: Record<string, string> = { markdown: "md", htm: "html", jpe: "jpg" };

/** A safe extension from a file name, else the mime's subtype, else the kind's default. */
export function extFor(fileName: string | null | undefined, mime: string | null | undefined, kind: LibraryKind): string {
  const fromName = /\.([A-Za-z0-9]{1,10})$/.exec(String(fileName ?? "").trim())?.[1]?.toLowerCase();
  let ext = fromName ?? "";
  if (!ext && mime) {
    const sub = String(mime).split(";")[0].split("/")[1]?.toLowerCase() ?? "";
    ext = { "svg+xml": "svg", jpeg: "jpg", markdown: "md", plain: "txt", "x-zip-compressed": "zip" }[sub] ?? sub;
  }
  ext = EXT_ALIASES[ext] ?? ext;
  if (!/^[a-z0-9]{1,8}$/.test(ext)) ext = DEFAULT_EXT_BY_KIND[kind];
  return ext;
}

export function sha256Of(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

/** Absolute path of a Library-relative name, or null for anything that is not one. */
export function libraryPath(rel: string): string | null {
  if (!LIBRARY_REL_RE.test(rel)) return null;
  const abs = path.join(libraryDir(), ...rel.split("/"));
  return isInside(libraryDir(), abs) ? abs : null;
}

/** Absolute path of an X Master file served through the Library (`x/<sha>.<ext>`), or null. */
export function xAssetPath(rel: string): string | null {
  if (!LIBRARY_X_REL_RE.test(rel)) return null;
  // The folder lib/x/assets itself writes to, so the two can never disagree.
  const base = xAssetsDir();
  const abs = path.join(base, rel.slice(2));
  return isInside(base, abs) ? abs : null;
}

/** A regular file there (never a symlink or a folder), or false. */
export async function isStoredFile(abs: string): Promise<boolean> {
  try {
    return (await fsp.lstat(abs)).isFile();
  } catch {
    return false;
  }
}

/**
 * The stored copy of these bytes, if any month folder already has one. Only consulted when the
 * database cannot say (it is down) — otherwise the rows know where a sha lives.
 */
async function findOnDisk(fileName: string): Promise<string | null> {
  let months: string[] = [];
  try {
    months = (await fsp.readdir(libraryDir())).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort().reverse();
  } catch {
    return null;
  }
  for (const month of months) {
    const rel = `${month}/${fileName}`;
    const abs = libraryPath(rel);
    if (abs && (await isStoredFile(abs))) return rel;
  }
  return null;
}

/**
 * Put bytes in the Library and return where they are. `reuse` is a rel the caller already knows
 * holds these bytes (from the database); otherwise the month folders are searched, and only then
 * is a new file written. `at` writes to that exact rel when it is missing — a row whose file
 * went astray gets it back where its URL points. Written to a temporary name and renamed, so the
 * file route can never serve half a file.
 */
export async function writeLibraryFile(
  buf: Uint8Array,
  ext: string,
  opts: { reuse?: string | null; searchDisk?: boolean; at?: string | null } = {},
): Promise<{ sha: string; fileName: string; rel: string; reused: boolean }> {
  const sha = sha256Of(buf);
  const fileName = `${sha}.${ext}`;
  for (const candidate of [opts.reuse ?? null, opts.searchDisk ? await findOnDisk(fileName) : null]) {
    if (!candidate || !candidate.endsWith(`/${fileName}`)) continue;
    const abs = libraryPath(candidate);
    if (abs && (await isStoredFile(abs))) return { sha, fileName, rel: candidate, reused: true };
  }
  const rel = opts.at && opts.at.endsWith(`/${fileName}`) && LIBRARY_REL_RE.test(opts.at) ? opts.at : `${monthFolder()}/${fileName}`;
  const abs = libraryPath(rel);
  if (!abs) throw new Error("Invalid library file name");
  if (await isStoredFile(abs)) return { sha, fileName, rel, reused: true };
  await sweepTempsNow();
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${randomUUID()}`;
  try {
    await fsp.writeFile(tmp, buf, { flag: "wx" });
    await fsp.rename(tmp, abs);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  return { sha, fileName, rel, reused: false };
}

/* ───────────────────────────── sidecars ───────────────────────────── */

/** One file registered while the database was down — everything its row will hold. */
export interface PendingLibraryEntry {
  id: string;
  scope: string;
  property: string | null;
  kind: LibraryKind;
  title: string;
  origin: LibraryOrigin;
  sourceKind: string | null;
  sourceId: string | null;
  fileName: string;
  relPath: string;
  mime: string;
  bytes: number;
  sha256: string;
  preview: LibraryPreview;
  meta: Record<string, unknown>;
  createdAt: string;
}

interface Sidecar {
  version: 1;
  items: PendingLibraryEntry[];
}

const SHA_RE = /^[a-f0-9]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sidecarPath(sha: string): string {
  if (!SHA_RE.test(sha)) throw new Error("Invalid sha256");
  return path.join(pendingDir(), `${sha}.json`);
}

/** A sidecar entry exactly as it must look; anything else on disk is ignored, never trusted. */
function validEntry(e: unknown, sha: string): e is PendingLibraryEntry {
  if (!e || typeof e !== "object") return false;
  const x = e as Record<string, unknown>;
  return (
    typeof x.id === "string" &&
    UUID_RE.test(x.id) &&
    typeof x.scope === "string" &&
    typeof x.kind === "string" &&
    typeof x.title === "string" &&
    typeof x.origin === "string" &&
    typeof x.fileName === "string" &&
    typeof x.relPath === "string" &&
    LIBRARY_REL_RE.test(x.relPath) &&
    x.relPath.endsWith(`/${x.fileName}`) &&
    x.sha256 === sha &&
    typeof x.mime === "string" &&
    typeof x.bytes === "number" &&
    typeof x.createdAt === "string"
  );
}

export async function readSidecar(sha: string): Promise<PendingLibraryEntry[]> {
  try {
    const parsed = JSON.parse(await fsp.readFile(sidecarPath(sha), "utf8")) as Partial<Sidecar>;
    return Array.isArray(parsed.items) ? parsed.items.filter((e) => validEntry(e, sha)) : [];
  } catch {
    return [];
  }
}

/** Replace a sidecar's entries; an empty list removes the file. Written atomically. */
export async function writeSidecar(sha: string, items: PendingLibraryEntry[]): Promise<void> {
  const file = sidecarPath(sha);
  if (!items.length) {
    await fsp.rm(file, { force: true });
    return;
  }
  await sweepTempsNow();
  await fsp.mkdir(pendingDir(), { recursive: true });
  const tmp = `${file}.tmp-${randomUUID()}`;
  await fsp.writeFile(tmp, JSON.stringify({ version: 1, items } satisfies Sidecar), { flag: "wx" });
  await fsp.rename(tmp, file);
}

/** Every pending entry on disk, newest first. */
export async function listPendingEntries(): Promise<PendingLibraryEntry[]> {
  let names: string[] = [];
  try {
    names = await fsp.readdir(pendingDir());
  } catch {
    return [];
  }
  const out: PendingLibraryEntry[] = [];
  for (const name of names) {
    const m = /^([a-f0-9]{64})\.json$/.exec(name);
    if (m) out.push(...(await readSidecar(m[1])));
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1));
}

/** Whether a pending entry still needs this file (so cleanup and deletes leave it alone). */
export function hasPendingFor(sha: string): boolean {
  try {
    return fs.existsSync(sidecarPath(sha));
  } catch {
    return false;
  }
}

/* ───────────────────────────── deletion ───────────────────────────── */

/**
 * Delete a Library file once nothing uses it: no live library_items row names it (as its file or
 * as its preview's cover image) and no pending entry is waiting to. False when the name is not a Library name, something still uses it, the
 * database is down (never guess), or the file was already gone. Storage & cleanup deletes
 * through this (lib/cleanup/files FILE_STORES), and so does deleting an item.
 *
 * The check and the unlink hold the database's one connection between them, so a registration
 * of the same bytes cannot add its row in the gap: with the check and the unlink apart, deleting
 * an item in one Brain while the same file was saved in another left the new item's URL on a
 * file that was gone. A registration may still have found the file on disk just before this
 * removed it; registerLibraryFile looks again once its row is in and puts the bytes back. Never
 * call the handle's query() in here: it waits for the connection this holds.
 */
export async function deleteLibraryFileIfUnused(rel: string): Promise<boolean> {
  const abs = libraryPath(rel);
  if (!abs) return false;
  const sha = rel.slice(rel.indexOf("/") + 1, rel.indexOf("/") + 65);
  const db = await pg();
  if (!db) return false;
  let conn: PgPoolClient;
  try {
    conn = await db.connect();
  } catch {
    return false;
  }
  try {
    if (hasPendingFor(sha)) return false;
    const { rows } = await conn.query(
      "SELECT 1 FROM library_items WHERE deleted_at IS NULL AND (rel_path = $1 OR preview->>'cover' = $1) LIMIT 1",
      [rel],
    );
    if (rows.length) return false;
    await fsp.unlink(abs);
    return true;
  } catch {
    return false;
  } finally {
    conn.release();
  }
}

/* ───────────────────────────── stale temp files ───────────────────────────── */

/**
 * What a write leaves when the app quits between writing and renaming: `<sha>.<ext>.tmp-<uuid>`
 * in a month folder, `<sha>.json.tmp-<uuid>` in .pending. Cleanup's name pattern refuses these
 * on purpose (it must never delete a file mid-write), so without a sweep they stayed forever and
 * rode along in every backup.
 */
const TEMP_RE = /^[a-f0-9]{64}\.[a-z0-9]{1,8}\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A write takes milliseconds; a temp file an hour old is a leftover, never one in progress. */
const TEMP_MAX_AGE_MS = 60 * 60 * 1000;
const SWEEP_EVERY_MS = 60 * 60 * 1000;

/** Remove temp leftovers older than `olderThanMs` from the month folders and .pending. Returns how many. */
export async function sweepLibraryTemps(opts: { olderThanMs?: number; now?: number } = {}): Promise<number> {
  const cutoff = (opts.now ?? Date.now()) - (opts.olderThanMs ?? TEMP_MAX_AGE_MS);
  let months: string[] = [];
  try {
    months = (await fsp.readdir(libraryDir())).filter((m) => /^\d{4}-\d{2}$/.test(m));
  } catch {
    return 0;
  }
  let removed = 0;
  for (const dir of [...months.map((m) => path.join(libraryDir(), m)), pendingDir()]) {
    let names: string[] = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!TEMP_RE.test(name)) continue;
      const abs = path.join(dir, name);
      try {
        const st = await fsp.lstat(abs);
        if (!st.isFile() || st.mtimeMs > cutoff) continue;
        await fsp.unlink(abs);
        removed++;
      } catch {
        // gone already
      }
    }
  }
  return removed;
}

const sweep = globalThis as typeof globalThis & { __seofyLibraryTempsSweptAt?: number };

/** The sweep, at most once an hour per process: the first write after a start finds a crash's leftovers. */
async function sweepTempsNow(): Promise<void> {
  const now = Date.now();
  if (sweep.__seofyLibraryTempsSweptAt && now - sweep.__seofyLibraryTempsSweptAt < SWEEP_EVERY_MS) return;
  sweep.__seofyLibraryTempsSweptAt = now;
  await sweepLibraryTemps({ now }).catch(() => 0);
}
