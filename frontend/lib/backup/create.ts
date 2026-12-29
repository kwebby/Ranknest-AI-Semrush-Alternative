/**
 * Building a backup and sending it where the user chose.
 *
 *   1. Check free disk space: room for the files before anything is written, room for each
 *      table's export before it is written (./dbExport), and room for the archive once the
 *      exports' real sizes are known — never an estimate from the database folder, whose size
 *      says little about how much text its tables export to.
 *   2. Settings first when they are included: a missing or too-short passphrase must fail in
 *      a second, not after minutes of work.
 *   3. Export the database table by table (./dbExport) into the build folder.        0–25 %
 *   4. Write the archive: manifest, tables, files, settings, checksums (./archive).  25–80 %
 *      The manifest must be the first entry, so the tables are exported to disk first and
 *      the archive is written once their sizes and row counts are known.
 *   5. Read the whole archive back and check every entry against its checksum.      80–90 %
 *   6. Deliver to each destination; one failing does not fail the others. Remote
 *      destinations go first and "This computer" last, because the local copy is a MOVE
 *      (a rename on the same volume — no second copy of a multi-GB file on disk).    90–100 %
 *   7. Keep the last N per destination, record the run, and mark the schedule satisfied for
 *      each destination the backup reached.
 *
 * The build folder `<data>/.backup-work/build-<id>` is always removed, on success, error and
 * cancel alike. Server-only.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  ArchiveReader,
  ArchiveWriter,
  MANIFEST_ENTRY,
  SETTINGS_ENTRY,
  ZIP_MAX_BYTES,
  ZIP_MAX_ENTRIES,
  breather,
  tooLargeError,
  verifyArchive,
} from "./archive";
import { appendRunLog, machineId, readBackupConfig, setScheduleLastRun } from "./config";
import { exportDatabase } from "./dbExport";
import { getDestination, isDestinationId } from "./destinations";
import { adoptIntoLocal } from "./destinations/local";
import { fileEntryName, holdWorkPath, walkFileAreas } from "./files";
import { BackupError, isAbort, startJob, type JobContext } from "./jobs";
import { appVersion, buildDir, dataDir, ensureDir } from "./paths";
import { keepFor, pruneDestination } from "./retention";
import { buildSettingsEnvelope } from "./settings";
import {
  API_KEY_PROVIDERS,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  DESTINATION_LABELS,
  FILE_AREA_STORAGE,
  SETTINGS_SECTIONS,
  STORAGE_AREA_LABELS,
  areaForTable,
  backupFileName,
  formatBytes,
  type ApiKeyProvider,
  type BackupAreaSummary,
  type BackupErrorCode,
  type BackupFileAreaEntry,
  type BackupManifest,
  type BackupTableEntry,
  type BackupTrigger,
  type CreateBackupRequest,
  type CreateBackupResult,
  type DeliveryResult,
  type DestinationId,
  type JobState,
  type SettingsSectionId,
  type StorageAreaId,
} from "./types";

/** A request that cannot be run as sent; routes answer 400 with the message. */
export class BadRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequest";
  }
}

const TRIGGERS: BackupTrigger[] = ["manual", "scheduled", "before-cleanup"];
const SECTION_IDS = new Set<string>(SETTINGS_SECTIONS.map((s) => s.id));
const PROVIDER_IDS = new Set<string>(API_KEY_PROVIDERS.map((p) => p.id));
/** Room kept free beyond an estimate, so a backup never fills the disk to the last byte. */
const SPACE_MARGIN = 64 * 1024 * 1024;
/**
 * The compressed tables' share of the archive, estimated high: measured 0.19 on a user's
 * database (63.6 MB of text → 12 MB); embeddings and other near-random text compress worse.
 */
const DB_ARCHIVE_RATIO = 0.5;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function cleanLabel(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120);
  return s || undefined;
}

/** Validate a CreateBackupRequest from the wire (throws BadRequest). */
export function normaliseBackupRequest(body: unknown): CreateBackupRequest {
  if (!isObj(body)) throw new BadRequest("Send the backup request as a JSON object.");
  const d = body.destinations;
  if (!Array.isArray(d) || !d.length || !d.every(isDestinationId)) throw new BadRequest("Choose where to save the backup.");
  const destinations = [...new Set(d as DestinationId[])];
  const trigger = body.trigger === undefined ? "manual" : body.trigger;
  if (!TRIGGERS.includes(trigger as BackupTrigger)) throw new BadRequest("Unknown backup trigger.");
  const req: CreateBackupRequest = { destinations, trigger: trigger as BackupTrigger };
  const label = cleanLabel(body.label);
  if (label) req.label = label;
  if (body.settings !== undefined && body.settings !== null) {
    const s = body.settings;
    if (!isObj(s) || !Array.isArray(s.sections)) throw new BadRequest("Invalid settings selection.");
    const sections = [...new Set(s.sections.filter((x): x is SettingsSectionId => typeof x === "string" && SECTION_IDS.has(x)))];
    // No sections ticked is the same as not including settings.
    if (sections.length) {
      req.settings = {
        sections,
        providers: Array.isArray(s.providers) ? s.providers.filter((x): x is ApiKeyProvider => PROVIDER_IDS.has(x as string)) : undefined,
        passphrase: typeof s.passphrase === "string" ? s.passphrase : undefined,
        client: isObj(s.client) ? (s.client as Record<string, string>) : undefined,
      };
    }
  }
  return req;
}

/**
 * A scheduled destination the scheduler left out because its status() was not ready: it is
 * logged with the run as a failed attempt, so its retry back-off applies, without an export.
 */
export interface UnavailableDestination {
  destination: DestinationId;
  error: string;
  errorCode?: BackupErrorCode;
}

/** Internal options (never from the wire). */
export interface CreateBackupOptions {
  unavailable?: UnavailableDestination[];
}

/** Start a backup as a job. Throws BadRequest for a bad request, BackupError("busy") when another heavy job runs. */
export function startBackupJob(req: CreateBackupRequest, opts: CreateBackupOptions = {}): JobState<CreateBackupResult> {
  const clean = normaliseBackupRequest(req);
  return startJob<CreateBackupResult>("backup", (ctx) => createBackup(clean, ctx, opts), { phase: "Preparing the backup…" });
}

function freeBytes(dir: string): number | null {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

function excludedList(settingsSections: SettingsSectionId[] | null): string[] {
  const out = [
    "Your Google sign-in. Search Console stays connected on this computer; on another computer, sign in to Google again.",
  ];
  if (!settingsSections) out.push("API keys, AI model choices and other settings (settings were not included).");
  else if (!settingsSections.includes("api_keys")) out.push("API keys (not ticked when this backup was made).");
  out.push("The advanced crawler install. Reinstall it from Settings → System status.");
  out.push("Caches, temporary files, safety copies and other backups.");
  return out;
}

function summariseAreas(tables: BackupTableEntry[], files: BackupFileAreaEntry[]): BackupAreaSummary[] {
  const by = new Map<StorageAreaId, BackupAreaSummary>();
  const get = (id: StorageAreaId) => {
    let a = by.get(id);
    if (!a) by.set(id, (a = { id, label: STORAGE_AREA_LABELS[id], bytes: 0 }));
    return a;
  };
  for (const t of tables) {
    const a = get(areaForTable(t.name));
    a.rows = (a.rows ?? 0) + t.rows;
    a.bytes += t.bytes;
  }
  for (const f of files) {
    const a = get(FILE_AREA_STORAGE[f.id]);
    a.files = (a.files ?? 0) + f.files;
    a.bytes += f.bytes;
  }
  return [...by.values()].filter((a) => a.bytes > 0 || (a.rows ?? 0) > 0 || (a.files ?? 0) > 0).sort((x, y) => y.bytes - x.bytes);
}

function isNoSpace(err: unknown): boolean {
  return (err as NodeJS.ErrnoException)?.code === "ENOSPC";
}

/** The build folder, or a plain-language error (a full disk stays ENOSPC so it maps to disk_full). */
function makeBuildDir(dir: string): void {
  try {
    ensureDir(dir);
  } catch (err) {
    if (isNoSpace(err)) throw err;
    const code = (err as NodeJS.ErrnoException)?.code ?? "error";
    throw new BackupError(
      "internal",
      `RanknestAI could not create its work folder for the backup (${code}). Check that the data folder can be written to, then try again.`,
    );
  }
}

/**
 * Build one backup and deliver it. Runs inside a job (startBackupJob) or directly inside
 * another job that already holds the heavy slot (cleanup's "Back up first").
 */
export async function createBackup(
  req: CreateBackupRequest,
  ctx: JobContext,
  opts: CreateBackupOptions = {},
): Promise<CreateBackupResult> {
  const clean = normaliseBackupRequest(req);
  // Scheduled destinations that were not ready: logged with this run, never tried.
  const skipped: DeliveryResult[] = (opts.unavailable ?? [])
    .filter((u) => isDestinationId(u.destination) && !clean.destinations.includes(u.destination))
    .map((u) => ({ destination: u.destination, ok: false, error: u.error, ...(u.errorCode ? { errorCode: u.errorCode } : {}) }));
  const logEntries = (list: DeliveryResult[]) =>
    [...list, ...skipped].map((d) => ({ id: d.destination, ok: d.ok, ...(d.error ? { error: d.error } : {}) }));
  const trigger = clean.trigger ?? "manual";
  // Scheduled runs never include settings: nobody is there to type a passphrase at 3 am.
  const settingsSel = trigger === "scheduled" ? undefined : clean.settings;
  const createdAt = new Date().toISOString();
  const id = randomUUID();
  const work = buildDir(id);
  let release: (() => void) | undefined;
  let writer: ArchiveWriter | null = null;
  let delivered: DeliveryResult[] = [];

  // Everything that can fail, the build folder included, is inside the try: a run that cannot
  // even start (full disk, unwritable data folder) is logged, so the Schedule shows it and the
  // scheduler backs off instead of retrying every hour.
  try {
    release = holdWorkPath(work);
    makeBuildDir(work);
    if (settingsSel && !(typeof settingsSel.passphrase === "string" && settingsSel.passphrase.length)) {
      throw new BackupError("passphrase_required", "Choose a passphrase to include settings: settings inside a backup are always encrypted.");
    }

    ctx.phase("Checking free space…", 0);
    const walk = await walkFileAreas(ctx.signal);
    // The files go into the archive as they are, so at least they must fit. The tables are
    // checked one by one as they are exported, and the archive once their sizes are known.
    const filesNeed = Math.round(walk.bytes * 1.02) + SPACE_MARGIN;
    const free = freeBytes(dataDir());
    if (free !== null && free < filesNeed) {
      throw new BackupError(
        "disk_full",
        `Not enough free disk space for this backup: it needs more than ${formatBytes(filesNeed)} while it is being made, and ${formatBytes(free)} is free.`,
      );
    }
    // Media is stored as is, so the files alone must fit the format's 4 GB.
    if (walk.bytes > ZIP_MAX_BYTES * 0.97) throw tooLargeError();
    if (walk.items.length + 200 > ZIP_MAX_ENTRIES) {
      throw new BackupError(
        "internal",
        `This backup would hold ${walk.items.length.toLocaleString("en-US")} files, more than the backup format can hold yet. Remove old files in Storage & cleanup, then try again.`,
      );
    }
    ctx.check();

    let settingsBuf: Buffer | null = null;
    let settingsSections: SettingsSectionId[] | null = null;
    if (settingsSel) {
      ctx.phase("Encrypting your settings…", 1);
      const envelope = await buildSettingsEnvelope({ ...settingsSel, label: clean.label }, { forceEncrypt: true });
      if (!envelope.encrypted) throw new BackupError("internal", "Settings could not be encrypted, so they were not added to the backup.");
      settingsBuf = Buffer.from(JSON.stringify(envelope));
      settingsSections = settingsSel.sections;
      ctx.check();
    }

    ctx.phase("Exporting the database…", 2);
    const db = await exportDatabase(path.join(work, "db"), {
      signal: ctx.signal,
      onTable: (done, total) => ctx.pct(2 + (done / Math.max(1, total)) * 23),
      // Every table's text stays on disk until the archive is written: the archive's files
      // part must still fit after each one.
      reserveBytes: filesNeed,
    });
    ctx.check();
    // The exports are on disk; the archive (compressed tables + files) is written next to them.
    const archiveNeed = Math.round(db.bytes * DB_ARCHIVE_RATIO) + filesNeed;
    const freeNow = freeBytes(dataDir());
    if (freeNow !== null && freeNow < archiveNeed) {
      throw new BackupError(
        "disk_full",
        `Not enough free disk space for this backup: the database exported to ${formatBytes(db.bytes)}, and packing it needs about ${formatBytes(archiveNeed)} more while ${formatBytes(freeNow)} is free.`,
      );
    }

    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      id,
      createdAt,
      appVersion: appVersion(),
      platform: `${process.platform}-${process.arch}`,
      trigger,
      ...(clean.label ? { label: clean.label } : {}),
      machineId: await machineId(),
      db: { engine: "pglite", pgVersion: db.pgVersion, tables: db.tables, bytes: db.bytes },
      files: { areas: walk.areas, bytes: walk.bytes },
      settings: { included: !!settingsBuf, sections: settingsSections ?? [] },
      excluded: excludedList(settingsSections),
      areas: summariseAreas(db.tables, walk.areas),
      totalBytes: db.bytes + walk.bytes + (settingsBuf?.length ?? 0),
    };

    const archivePath = path.join(work, backupFileName(createdAt));
    writer = await ArchiveWriter.create(archivePath);
    ctx.phase("Packing the database…", 25);
    await writer.addBuffer(MANIFEST_ENTRY, Buffer.from(JSON.stringify(manifest, null, 2)));
    // Thousands of small entries can hold the event loop for seconds; let job polls and Cancel in.
    const breathe = breather();
    let packed = 0;
    for (const t of db.tables) {
      await breathe();
      await writer.addFile(t.file, path.join(db.dir, `${t.name}.tsv`), {
        store: false,
        signal: ctx.signal,
        onBytes: (n) => {
          packed += n;
          ctx.pct(25 + (packed / Math.max(1, db.bytes)) * 15);
        },
      });
    }

    ctx.phase("Packing your files…", 40);
    let filesDone = 0;
    for (const item of walk.items) {
      await breathe();
      ctx.check();
      try {
        await writer.addFile(fileEntryName(item), item.abs, {
          signal: ctx.signal,
          onBytes: (n) => {
            filesDone += n;
            ctx.pct(40 + (filesDone / Math.max(1, walk.bytes)) * 40);
          },
        });
      } catch (err) {
        if (ctx.signal.aborted || isAbort(err)) throw err;
        // Deleted since it was listed (before a byte was written): it is not in this backup.
        if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw err;
      }
    }
    if (settingsBuf) await writer.addBuffer(SETTINGS_ENTRY, settingsBuf);
    ctx.phase("Finishing the archive…", 80);
    const finished = await writer.finish();
    writer = null;
    const archiveBytes = finished.bytes;
    // The table exports are in the archive now; give their disk space back before delivery.
    await fsp.rm(db.dir, { recursive: true, force: true });

    ctx.phase("Checking the backup…", 80);
    const reader = await ArchiveReader.open(archivePath);
    await verifyArchive(reader, {
      signal: ctx.signal,
      onProgress: (done, total) => ctx.pct(80 + (done / Math.max(1, total)) * 10),
    });

    const order = [...clean.destinations.filter((d) => d !== "local"), ...clean.destinations.filter((d) => d === "local")];
    for (let i = 0; i < order.length; i++) {
      ctx.check();
      const dest = order[i];
      const base = 90 + (i / order.length) * 10;
      ctx.phase(`Saving to ${DESTINATION_LABELS[dest]}…`, base);
      const onProgress = (done: number, total: number) =>
        ctx.pct(90 + ((i + (total > 0 ? Math.min(1, done / total) : 1)) / order.length) * 10);
      try {
        const { ref } =
          dest === "local"
            ? await adoptIntoLocal(archivePath, manifest, onProgress, ctx.signal)
            : await getDestination(dest).upload(archivePath, manifest, onProgress, ctx.signal);
        delivered.push({ destination: dest, ok: true, ref });
      } catch (err) {
        if (ctx.signal.aborted || isAbort(err)) throw err;
        const code = err instanceof BackupError ? err.code : isNoSpace(err) ? "disk_full" : "internal";
        const message = isNoSpace(err) ? `Not enough free space to save to ${DESTINATION_LABELS[dest]}.` : (err as Error).message;
        delivered.push({ destination: dest, ok: false, error: message, errorCode: code });
        console.warn(`[backup] saving to ${dest} failed:`, message);
      }
    }
    delivered = clean.destinations.map((d) => delivered.find((r) => r.destination === d)!);
    if (!delivered.some((d) => d.ok)) {
      const first = delivered[0];
      const message =
        delivered.length === 1
          ? first.error ?? "The backup could not be saved."
          : delivered.map((d) => `${DESTINATION_LABELS[d.destination]}: ${d.error}`).join(" · ");
      throw new BackupError(first.errorCode ?? "internal", message);
    }

    // Past this point the backup exists; cancelling would only leave the bookkeeping half done.
    ctx.lockCancel();
    ctx.phase("Tidying up old backups…", 99);
    const config = await readBackupConfig();
    for (const d of delivered) {
      if (d.ok) await pruneDestination(d.destination, keepFor(config, d.destination), d.ref);
    }
    const okIds = delivered.filter((d) => d.ok).map((d) => d.destination);
    await appendRunLog({ at: createdAt, trigger, ok: true, archiveBytes, destinations: logEntries(delivered) });
    // Per destination, and only where it arrived: a destination that failed stays due. A
    // "Back up first" snapshot is kept on its own short rule, so it never stands in for one.
    if (trigger !== "before-cleanup") await setScheduleLastRun(createdAt, okIds);

    const all = [...delivered, ...skipped];
    const failed = all.filter((d) => !d.ok).length;
    ctx.phase(failed ? `Saved, but ${failed} destination${failed === 1 ? "" : "s"} failed.` : "Backup saved.", 100);
    console.log(
      `[backup] ${trigger} backup ${id} saved (${formatBytes(archiveBytes)}) to ${okIds.join(", ")}${failed ? `; ${failed} failed` : ""}`,
    );
    return { manifest, archiveBytes, delivered: all };
  } catch (err) {
    const canceled = ctx.signal.aborted || isAbort(err);
    const error = isNoSpace(err)
      ? new BackupError("disk_full", "The disk filled up while the backup was being written. Free some space and try again.")
      : err;
    await appendRunLog({
      at: createdAt,
      trigger,
      ok: false,
      destinations: delivered.length
        ? logEntries(delivered)
        : logEntries(clean.destinations.map((d) => ({ destination: d, ok: false }))),
      error: canceled ? "Canceled." : error instanceof Error ? error.message : String(error),
    }).catch(() => undefined);
    throw error;
  } finally {
    if (writer) await writer.abort();
    await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined);
    release?.();
  }
}
