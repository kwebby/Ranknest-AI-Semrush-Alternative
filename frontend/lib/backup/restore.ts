/**
 * Restoring a backup, in three steps that never touch the live data:
 *
 *   inspect  Locate the archive (a picked file, a local backup, an upload, or a download from
 *            Drive / Supabase into .backup-work/incoming), read its manifest and say whether this
 *            version of RanknestAI can restore it. Returns a token for the next step.
 *   stage    Verify every checksum, rebuild the database in a second PGlite (./dbImport),
 *            unpack every file area, prepare the restored settings, and write restore-plan.json
 *            — all inside .backup-work/restore-<stagingId>, on the same volume as the data.
 *   swap     Done by the launcher while the server is stopped
 *            (scripts/launcher/restore-swap.cjs): the current data moves into before-restore-<time>, the
 *            staged data moves into place. Nothing here does that part.
 *
 * Every file area in the plan is replaced wholesale — a backup without X Master files restores
 * that folder EMPTY, because a restore means "make it look like the backup" — except the
 * `carry` files the launcher copies back (the Google sign-in fallback stays with the machine).
 * `.env.local` is only replaced when the user restored the settings too.
 *
 * Tokens live on globalThis for the life of the server process; `discard` deletes what a token
 * downloaded or uploaded and any staging folder. From the moment inspect starts until the
 * restore is staged, discarded or a day old, the backup a token reads is held (openRestoreRefs):
 * retention and cleanup never delete it while the user is still deciding. Server-only.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { readEnvFile } from "@/lib/env-file";
import { ArchiveReader, SETTINGS_ENTRY, ZIP_MAX_BYTES, breather, isSafeEntryName, readManifest, verifyArchive } from "./archive";
import { BadRequest } from "./create";
import { MAX_TABLE_EXPORT_BYTES, TABLE_NAME_RE } from "./dbExport";
import { buildStagedDatabase } from "./dbImport";
import { getDestination } from "./destinations";
import { localBackupsDir, resolveLocalRef } from "./destinations/local";
import { areaForEntry, holdRestoreRef, holdWorkPath, isCarryFile, releaseRestoreRef } from "./files";
import { BackupError, startJob, type JobContext } from "./jobs";
import {
  appVersion,
  dataDir,
  ensureDir,
  incomingDir,
  isInside,
  restoreClientPath,
  restoreResultPath,
  safeId,
  stagingDir,
} from "./paths";
import { decryptSettingsAsync, readSettingsEnvelope, stagedEnvText } from "./settings";
import {
  API_KEY_PROVIDERS,
  BACKUP_EXT,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  DESTINATION_LABELS,
  FILE_AREAS,
  SETTINGS_SECTIONS,
  STORAGE_AREA_LABELS,
  areaForTable,
  formatBytes,
  pickClientPrefs,
  type BackupAreaSummary,
  type BackupFileAreaEntry,
  type BackupManifest,
  type BackupTableEntry,
  type BackupTrigger,
  type JobState,
  type RestoreInspectResult,
  type RestorePlan,
  type RestoreResult,
  type RestoreSource,
  type RestoreStageRequest,
  type RestoreStageResult,
  type SettingsPayload,
  type SettingsSectionId,
} from "./types";

interface OpenArchive {
  path: string;
  /** Downloaded or uploaded for this restore: deleted on discard. */
  owned: boolean;
  release: () => void;
  openedAt: number;
}

/** A restore nobody finished or discarded lets go of its download after a day. */
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

const g = globalThis as typeof globalThis & { __rnRestoreTokens?: Map<string, OpenArchive> };
function tokens(): Map<string, OpenArchive> {
  if (!g.__rnRestoreTokens) g.__rnRestoreTokens = new Map();
  return g.__rnRestoreTokens;
}

/** Backups a restore flow has open right now; retention and cleanup must not delete them. */
export { openRestoreRefs } from "./files";

const TRIGGERS: BackupTrigger[] = ["manual", "scheduled", "before-cleanup"];
const MAX_SETTINGS_BYTES = 64 * 1024 * 1024;

/**
 * The Settings → API keys form field for each env key (app/api/settings/env SECRET_KEYS). A
 * restore with settings hands the restored values to the renderer for the form's
 * seofy.apikeys cache, the same way a settings import does — otherwise the form keeps showing
 * the pre-restore keys and its next Save writes them back over the restored ones.
 */
const API_KEY_FORM_FIELD: Record<string, string> = {
  GOOGLE_CLIENT_ID: "gscClientId",
  GOOGLE_CLIENT_SECRET: "gscClientSecret",
  DATAFORSEO_USERNAME: "dataforseoLogin",
  DATAFORSEO_PASSWORD: "dataforseoPassword",
  OPENROUTER_API_KEY: "openrouter",
  OPENAI_API_KEY: "openai",
  GOOGLE_API_KEY: "googleApiKey",
  BING_WEBMASTER_API_KEY: "bingWebmaster",
  GOOGLE_MAPS_API_KEY: "googleMaps",
  X_BEARER_TOKEN: "xApi",
};
const API_KEY_ENV = new Set(API_KEY_PROVIDERS.flatMap((p) => p.envKeys));
const FORM_FIELDS = new Set(Object.values(API_KEY_FORM_FIELD));
/** Key for the form map inside restore-client.json; never a localStorage key. */
const FORM_MAP_KEY = "apiKeysForForm";
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/** -1 / 0 / 1 comparing dotted numeric versions ("0.4.10" > "0.4.9"); suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => (v.match(/\d+/g) ?? []).slice(0, 4).map(Number);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** A manifest with every field present and typed, whatever the file held — safe to render. */
function normaliseManifest(raw: unknown): { manifest: BackupManifest; damaged: boolean } {
  const m = isObj(raw) ? raw : {};
  const db = isObj(m.db) ? m.db : {};
  const files = isObj(m.files) ? m.files : {};
  const settings = isObj(m.settings) ? m.settings : {};
  let damaged = !isObj(raw);
  const tables: BackupTableEntry[] = [];
  for (const t of Array.isArray(db.tables) ? db.tables : []) {
    const ok =
      isObj(t) &&
      typeof t.name === "string" &&
      TABLE_NAME_RE.test(t.name) &&
      Array.isArray(t.columns) &&
      t.columns.every((c) => isObj(c) && typeof c.name === "string" && typeof c.type === "string") &&
      Number.isInteger(t.rows) &&
      (t.rows as number) >= 0 &&
      t.file === `db/${t.name}.tsv`;
    if (!ok) {
      damaged = true;
      continue;
    }
    const e = t as unknown as BackupTableEntry;
    tables.push({ name: e.name, columns: e.columns.map((c) => ({ name: c.name, type: c.type })), rows: e.rows, bytes: num(e.bytes), file: e.file });
  }
  const areas: BackupFileAreaEntry[] = [];
  for (const a of Array.isArray(files.areas) ? files.areas : []) {
    const def = isObj(a) ? FILE_AREAS.find((d) => d.id === a.id) : undefined;
    if (def && isObj(a)) areas.push({ id: def.id, rel: def.rel, files: num(a.files), bytes: num(a.bytes) });
  }
  const summary: BackupAreaSummary[] = [];
  for (const a of Array.isArray(m.areas) ? m.areas : []) {
    if (isObj(a) && typeof a.id === "string" && typeof a.label === "string") {
      summary.push({
        id: a.id as BackupAreaSummary["id"],
        label: str(a.label, 80),
        bytes: num(a.bytes),
        ...(a.rows !== undefined ? { rows: num(a.rows) } : {}),
        ...(a.files !== undefined ? { files: num(a.files) } : {}),
      });
    }
  }
  const sectionIds = new Set<string>(SETTINGS_SECTIONS.map((s) => s.id));
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    formatVersion: Number.isInteger(m.formatVersion) ? (m.formatVersion as number) : 0,
    id: str(m.id, 80),
    createdAt: str(m.createdAt, 40),
    appVersion: str(m.appVersion, 40),
    platform: str(m.platform, 40),
    trigger: TRIGGERS.includes(m.trigger as BackupTrigger) ? (m.trigger as BackupTrigger) : "manual",
    ...(typeof m.label === "string" && m.label ? { label: str(m.label, 120) } : {}),
    db: { engine: "pglite", pgVersion: str(db.pgVersion, 40), tables, bytes: num(db.bytes) },
    files: { areas, bytes: num(files.bytes) },
    settings: {
      included: settings.included === true,
      sections: (Array.isArray(settings.sections) ? settings.sections : []).filter(
        (s): s is SettingsSectionId => typeof s === "string" && sectionIds.has(s),
      ),
    },
    excluded: (Array.isArray(m.excluded) ? m.excluded : []).filter((s): s is string => typeof s === "string").map((s) => s.slice(0, 300)),
    areas: summary,
    totalBytes: num(m.totalBytes),
  };
  return { manifest, damaged };
}

const EMPTY_MANIFEST = (): BackupManifest => normaliseManifest({}).manifest;

/** Plain-language reasons this version cannot restore the backup (empty = it can). */
function compatibilityProblems(manifest: BackupManifest, damaged: boolean): string[] {
  const problems: string[] = [];
  const newer = "Update RanknestAI first, then restore it.";
  if (manifest.formatVersion > BACKUP_FORMAT_VERSION) {
    problems.push(`This backup was made by a newer version of RanknestAI${manifest.appVersion ? ` (${manifest.appVersion})` : ""}. ${newer}`);
  } else if (manifest.appVersion && compareVersions(manifest.appVersion, appVersion()) > 0) {
    problems.push(`This backup was made by RanknestAI ${manifest.appVersion}, which is newer than this one (${appVersion()}). ${newer}`);
  }
  if (manifest.formatVersion < 1) problems.push("This backup's manifest is incomplete, so it cannot be restored.");
  if (damaged) problems.push("This backup's manifest is damaged, so it cannot be restored.");
  if (!manifest.db.tables.length && !problems.length) problems.push("This backup has no database in it, so it cannot be restored.");
  // Tables load in blocks (./dbImport), so size only matters past what one archive entry holds.
  const huge = manifest.db.tables.find((t) => t.bytes > MAX_TABLE_EXPORT_BYTES);
  if (huge) {
    problems.push(
      `This backup's ${STORAGE_AREA_LABELS[areaForTable(huge.name)] ?? huge.name} data is listed as larger than 4 GB, which this version of RanknestAI cannot load.`,
    );
  }
  return problems;
}

function badSource(): BadRequest {
  return new BadRequest("Choose a backup to restore.");
}

/** Validate a RestoreSource from the wire (throws BadRequest). */
export function normaliseRestoreSource(v: unknown): RestoreSource {
  if (!isObj(v)) throw badSource();
  if (v.kind === "path") {
    if (typeof v.path !== "string" || !path.isAbsolute(v.path) || v.path.length > 4096) throw badSource();
    return { kind: "path", path: v.path };
  }
  if (v.kind === "local" || v.kind === "upload" || v.kind === "drive" || v.kind === "supabase") {
    if (typeof v.ref !== "string" || !v.ref || v.ref.length > 512) throw badSource();
    return { kind: v.kind, ref: v.ref };
  }
  throw badSource();
}

function notFound(): BackupError {
  return new BackupError("not_found", "That backup file is no longer there. Choose it again.");
}

async function regularFile(p: string): Promise<fs.Stats> {
  const st = await fsp.stat(p).catch(() => null);
  if (!st || !st.isFile()) throw notFound();
  return st;
}

/* ───────────────────────────── inspect ───────────────────────────── */

async function locate(source: RestoreSource, token: string, ctx: JobContext): Promise<{ file: string; owned: boolean }> {
  if (source.kind === "path") {
    if (!source.path.toLowerCase().endsWith(BACKUP_EXT)) {
      throw new BackupError("incompatible", `Choose a RanknestAI backup (a ${BACKUP_EXT} file).`);
    }
    await regularFile(source.path);
    return { file: source.path, owned: false };
  }
  if (source.kind === "local") return { file: await resolveLocalRef(source.ref), owned: false };
  if (source.kind === "upload") {
    let ref: string;
    try {
      ref = safeId(source.ref);
    } catch {
      throw notFound();
    }
    if (!ref.toLowerCase().endsWith(BACKUP_EXT)) throw new BackupError("incompatible", `Choose a RanknestAI backup (a ${BACKUP_EXT} file).`);
    const file = path.join(incomingDir(), ref);
    await regularFile(file);
    return { file, owned: true };
  }
  const file = path.join(ensureDir(incomingDir()), `download-${token}${BACKUP_EXT}`);
  const release = holdWorkPath(file);
  try {
    ctx.phase(`Downloading from ${DESTINATION_LABELS[source.kind]}…`, 0);
    await getDestination(source.kind).download(
      source.ref,
      file,
      (done, total) => ctx.pct(total > 0 ? (done / total) * 95 : null),
      ctx.signal,
    );
    await regularFile(file);
    return { file, owned: true };
  } catch (err) {
    await fsp.rm(file, { force: true }).catch(() => undefined);
    throw err;
  } finally {
    release();
  }
}

/** A picked file that sits in the local backups folder is one of that folder's backups: hold it too. */
async function holdPickedFile(file: string, token: string): Promise<void> {
  const dir = await localBackupsDir().catch(() => null);
  if (dir && path.dirname(path.resolve(file)) === path.resolve(dir)) holdRestoreRef(token, "local", path.basename(file));
}

async function inspect(source: RestoreSource, ctx: JobContext): Promise<RestoreInspectResult> {
  const token = randomUUID();
  // Hold the backup before anything awaits: a scheduled backup's retention may run while this
  // downloads, or while the user reads the plan and types the passphrase.
  if (source.kind !== "path" && source.kind !== "upload") holdRestoreRef(token, source.kind, source.ref);
  try {
    if (source.kind === "path") await holdPickedFile(source.path, token);
    const now = Date.now();
    for (const [old, open] of tokens()) if (now - open.openedAt > TOKEN_TTL_MS) await discardRestore({ token: old });
    return await inspectOpened(source, token, ctx);
  } catch (err) {
    // No token reaches the user, so nothing would ever discard it.
    await discardRestore({ token });
    throw err;
  }
}

async function inspectOpened(source: RestoreSource, token: string, ctx: JobContext): Promise<RestoreInspectResult> {
  ctx.phase("Opening the backup…", null);
  const { file, owned } = await locate(source, token, ctx);
  tokens().set(token, { path: file, owned, release: owned ? holdWorkPath(file) : () => undefined, openedAt: Date.now() });

  ctx.phase("Reading the backup…", 96);
  const size = (await fsp.stat(file)).size;
  let manifest = EMPTY_MANIFEST();
  const problems: string[] = [];
  try {
    const parsed = normaliseManifest(await readManifest(file));
    manifest = parsed.manifest;
    problems.push(...compatibilityProblems(manifest, parsed.damaged));
    if (size > ZIP_MAX_BYTES) {
      problems.push("This backup is larger than 4 GB, which this version of RanknestAI cannot read.");
    } else if (!problems.length) {
      // Cheap structure check (the file index only); every byte is verified when staging.
      const reader = await ArchiveReader.open(file);
      const missing = manifest.db.tables.filter((t) => !reader.get(t.file));
      if (missing.length || (manifest.settings.included && !reader.get(SETTINGS_ENTRY))) {
        problems.push("This backup file is incomplete: parts listed in its manifest are missing. If it was copied or downloaded, try that again.");
      }
    }
  } catch (err) {
    if (err instanceof BackupError && err.code !== "internal") problems.push(err.message);
    else throw err;
  }
  return { token, manifest, archiveBytes: size, compatible: problems.length === 0, problems };
}

/** POST /api/backup/restore/inspect. Light: runs alongside a heavy job. */
export function startInspectJob(source: RestoreSource): JobState<RestoreInspectResult> {
  const clean = normaliseRestoreSource(source);
  return startJob<RestoreInspectResult>("restore-inspect", (ctx) => inspect(clean, ctx), { phase: "Opening the backup…" });
}

/* ───────────────────────────── stage ───────────────────────────── */

function freeBytes(dir: string): number | null {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

async function writeAtomic(file: string, text: string, mode = 0o600): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}`;
  await fsp.writeFile(tmp, text, { mode });
  await fsp.rename(tmp, file);
}

/** The restored API keys, keyed by their Settings form field (only what the backup carried). */
function apiKeysForForm(payload: SettingsPayload): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(payload.env)) if (API_KEY_ENV.has(k) && API_KEY_FORM_FIELD[k] && v) out[API_KEY_FORM_FIELD[k]] = v;
  return out;
}

/**
 * Whether the restored settings switch the Google OAuth client this computer uses. The sign-in
 * a restore keeps was issued to the current client, so its refresh token stops working under
 * another one. A client set in the shell environment wins over .env.local and does not change.
 */
function googleClientChanges(payload: SettingsPayload, current: Record<string, string>): boolean {
  if (process.env.GOOGLE_CLIENT_ID) return false;
  const now = current.GOOGLE_CLIENT_ID ?? "";
  const next = payload.env.GOOGLE_CLIENT_ID ?? "";
  return !!now && !!next && next !== now;
}

/**
 * Whether to keep this computer's GOOGLE_CLIENT_SECRET instead of the backup's: the OAuth
 * client stays the same but the backup holds a different secret for it. Google's way to get a
 * secret again is to add a new one and disable the old, so a different secret for the same
 * client is almost always an older one; restoring it would make the kept sign-in's next
 * refresh fail (invalid_client). For one client, this computer's working secret is
 * interchangeable with the backup's.
 */
function keepsGoogleSecret(payload: SettingsPayload, current: Record<string, string>): boolean {
  // A client configured in the shell environment is not .env.local's to change (as above).
  if (process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_SECRET) return false;
  const nowSecret = current.GOOGLE_CLIENT_SECRET ?? "";
  const nextSecret = payload.env.GOOGLE_CLIENT_SECRET ?? "";
  if (!nowSecret || !nextSecret || nowSecret === nextSecret) return false;
  const nowId = current.GOOGLE_CLIENT_ID ?? "";
  // A backup with a secret but no client id keeps this computer's id, so it is the same client.
  const nextId = payload.env.GOOGLE_CLIENT_ID || nowId;
  return !!nowId && nextId === nowId;
}

function withoutEnv(payload: SettingsPayload, key: string): SettingsPayload {
  const env = { ...payload.env };
  delete env[key];
  return { ...payload, env };
}

async function readSettingsPayload(reader: ArchiveReader, dir: string, passphrase: string, signal: AbortSignal): Promise<SettingsPayload> {
  const entry = reader.get(SETTINGS_ENTRY);
  if (!entry) throw new BackupError("corrupt", "This backup's settings are missing from the file.");
  const tmp = path.join(dir, "settings.rnsettings");
  await fsp.writeFile(tmp, await reader.readBuffer(entry, MAX_SETTINGS_BYTES, signal), { mode: 0o600 });
  try {
    const envelope = await readSettingsEnvelope(tmp);
    return await decryptSettingsAsync(envelope, passphrase);
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}

async function stage(req: RestoreStageRequest, ctx: JobContext): Promise<RestoreStageResult> {
  const open = tokens().get(req.token);
  if (!open) throw new BackupError("not_found", "This backup is no longer open. Choose it again.");
  const file = open.path;
  const size = (await regularFile(file)).size;

  ctx.phase("Checking the backup…", 0);
  const parsed = normaliseManifest(await readManifest(file));
  const manifest = parsed.manifest;
  const problems = compatibilityProblems(manifest, parsed.damaged);
  if (size > ZIP_MAX_BYTES) problems.push("This backup is larger than 4 GB, which this version of RanknestAI cannot read.");
  if (problems.length) throw new BackupError("incompatible", problems[0]);
  const reader = await ArchiveReader.open(file);
  const withSettings = !!req.settings && manifest.settings.included;
  if (withSettings && !req.settings?.passphrase) {
    throw new BackupError("passphrase_required", "Enter the passphrase the settings in this backup were saved with.");
  }

  // Room for the rebuilt database (about 3× its text export once indexed) and the files.
  const need = manifest.db.bytes * 3 + manifest.files.bytes * 1.05 + 64 * 1024 * 1024;
  const free = freeBytes(dataDir());
  if (free !== null && free < need) {
    throw new BackupError(
      "disk_full",
      `Not enough free disk space to prepare this restore: it needs about ${formatBytes(need)} and ${formatBytes(free)} is free.`,
    );
  }

  const stagingId = randomUUID();
  const sdir = ensureDir(stagingDir(stagingId));
  const release = holdWorkPath(sdir);
  try {
    // Settings first: a wrong passphrase should fail in seconds, before the heavy work.
    let payload: SettingsPayload | null = null;
    if (withSettings) {
      ctx.phase("Unlocking your settings…", 1);
      payload = await readSettingsPayload(reader, sdir, req.settings!.passphrase, ctx.signal);
      ctx.check();
    }

    ctx.phase("Checking the backup…", 2);
    await verifyArchive(reader, { signal: ctx.signal, onProgress: (done, total) => ctx.pct(2 + (done / Math.max(1, total)) * 13) });
    ctx.check();

    ctx.phase("Rebuilding the database…", 15);
    const db = await buildStagedDatabase({
      reader,
      manifest,
      dir: path.join(sdir, "pgdata"),
      signal: ctx.signal,
      onProgress: (pct, text) => ctx.phase(text, 15 + pct * 0.6),
    });
    ctx.check();

    ctx.phase("Unpacking your files…", 75);
    const filesRoot = path.join(sdir, "files");
    const perArea = new Map<string, { files: number; bytes: number }>();
    for (const area of FILE_AREAS) {
      // Every area gets a folder, even one the backup has nothing for: replaced wholesale.
      ensureDir(path.join(filesRoot, ...area.rel.split("/")));
      perArea.set(area.id, { files: 0, bytes: 0 });
    }
    const fileEntries = reader.entries.map((e) => ({ e, where: areaForEntry(e.name) })).filter((x) => x.where);
    const totalBytes = fileEntries.reduce((n, x) => n + x.e.size, 0) || 1;
    const pause = breather();
    let done = 0;
    for (const { e, where } of fileEntries) {
      await pause();
      ctx.check();
      const { area, rel } = where!;
      if (!isSafeEntryName(e.name) || isCarryFile(area, rel)) continue;
      const areaDir = path.join(filesRoot, ...area.rel.split("/"));
      const target = path.join(areaDir, ...rel.split("/"));
      if (!isInside(areaDir, target) || target === areaDir) continue;
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await reader.extract(e, target, ctx.signal, (n) => {
        done += n;
        ctx.pct(75 + (done / totalBytes) * 18);
      });
      const tally = perArea.get(area.id)!;
      tally.files++;
      tally.bytes += e.size;
    }

    const items: RestorePlan["items"] = [
      { rel: "pgdata", staged: "pgdata", kind: "dir" },
      ...FILE_AREAS.map((a) => ({ rel: a.rel, staged: `files/${a.rel}`, kind: "dir" as const, ...(a.carry ? { carry: [...a.carry] } : {}) })),
    ];
    let googleChanged = false;
    let secretKept = false;
    // Renderer-side state the app applies once after the restart: localStorage preferences
    // (top-level strings) and the API-keys form map under its own non-string key. Staged on
    // EVERY restore, empty when the settings were not restored: the swap then moves an older
    // restore's file (with its keys) into the safety folder instead of leaving it to be served
    // again under this restore's result.
    const client: Record<string, unknown> = {};
    if (payload) {
      ctx.phase("Preparing your settings…", 94);
      const current = await readEnvFile();
      googleChanged = googleClientChanges(payload, current);
      secretKept = !googleChanged && keepsGoogleSecret(payload, current);
      const restored = secretKept ? withoutEnv(payload, "GOOGLE_CLIENT_SECRET") : payload;
      await writeAtomic(path.join(sdir, "env.local"), await stagedEnvText(restored));
      items.push({ rel: ".env.local", staged: "env.local", kind: "file" });
      Object.assign(client, pickClientPrefs(payload.client ?? {}, ["ai_prefs", "audit_defaults", "app_prefs"]));
      const form = apiKeysForForm(restored);
      if (Object.keys(form).length) client[FORM_MAP_KEY] = form;
    }
    await writeAtomic(path.join(sdir, "restore-client.json"), JSON.stringify(client));
    items.push({ rel: ".restore-client.json", staged: "restore-client.json", kind: "file" });

    // The last thing written: its presence is what makes the folder a finished staging.
    const plan: RestorePlan = {
      version: 1,
      stagingId,
      createdAt: new Date().toISOString(),
      backupCreatedAt: manifest.createdAt,
      backupAppVersion: manifest.appVersion,
      items,
    };
    ctx.lockCancel();
    await writeAtomic(path.join(sdir, "restore-plan.json"), JSON.stringify(plan, null, 2));
    // Everything the restart needs is staged now; the backup itself may be pruned again.
    releaseRestoreRef(req.token);

    const replaces: RestoreStageResult["replaces"] = [
      {
        label: "All tool data",
        detail: `History, Search Console data, knowledge base, Brain, chats, flows, planner and every other tool: ${db.rows.toLocaleString("en-US")} rows from the backup.`,
      },
    ];
    for (const area of FILE_AREAS) {
      const t = perArea.get(area.id)!;
      const kept = area.carry?.length && !googleChanged ? " Your Google sign-in on this computer is kept." : "";
      replaces.push({
        label: area.label,
        detail: t.files
          ? `${t.files.toLocaleString("en-US")} file${t.files === 1 ? "" : "s"} (${formatBytes(t.bytes)}) from the backup.${kept}`
          : `Emptied: the backup has none.${kept}`,
      });
    }
    if (payload) {
      const labels = manifest.settings.sections.map((id) => SETTINGS_SECTIONS.find((s) => s.id === id)?.label).filter(Boolean);
      replaces.push({ label: "Settings", detail: `Replaced with the backup's ${labels.length ? labels.join(", ") : "settings"}.` });
    }
    const warnings: string[] = [];
    if (googleChanged) {
      replaces.push({
        label: "Google sign-in",
        detail: "You'll need to reconnect Google (the backup uses a different Google OAuth client).",
      });
      warnings.push(
        "The settings in this backup use a different Google OAuth client from this computer's, so Google disconnects after the restart. Connect Google again in Settings to keep using Search Console, and Google Drive backups if you use them.",
      );
    } else if (secretKept) {
      replaces.push({
        label: "Google sign-in",
        detail: "Kept from this computer, together with this computer's Google OAuth client secret (the backup has a different secret for the same client).",
      });
      warnings.push(
        "The settings in this backup have a different secret for the same Google OAuth client. This computer's secret is kept, so Google stays connected. If you meant to switch to the backup's secret, enter it again in Settings → API keys after the restart.",
      );
    } else {
      replaces.push({ label: "Google sign-in", detail: "Kept from this computer." });
    }
    replaces.push({
      label: "Safety copy",
      detail: "Everything that is replaced is kept in a before-restore folder inside your data folder until you remove it in Storage & cleanup.",
    });

    console.log(`[backup] restore staged (${stagingId}): ${db.tables.length} tables, ${db.rows} rows`);
    return { stagingId, backupCreatedAt: manifest.createdAt, replaces, ...(warnings.length ? { warnings } : {}) };
  } catch (err) {
    await fsp.rm(sdir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  } finally {
    release();
  }
}

/** POST /api/backup/restore/stage. Heavy: refused (busy) while another backup/restore/cleanup runs. */
export function startStageJob(req: unknown): JobState<RestoreStageResult> {
  if (!isObj(req) || typeof req.token !== "string" || !req.token) throw new BadRequest("Choose a backup to restore.");
  let settings: RestoreStageRequest["settings"];
  if (req.settings !== undefined && req.settings !== null) {
    if (!isObj(req.settings) || typeof req.settings.passphrase !== "string") throw new BadRequest("Invalid settings passphrase.");
    settings = { passphrase: req.settings.passphrase };
  }
  if (!tokens().has(req.token)) throw new BackupError("not_found", "This backup is no longer open. Choose it again.");
  const clean: RestoreStageRequest = { token: req.token, ...(settings ? { settings } : {}) };
  return startJob<RestoreStageResult>("restore-stage", (ctx) => stage(clean, ctx), { phase: "Checking the backup…" });
}

/* ───────────────────────────── discard / result ───────────────────────────── */

/** Forget a token (deleting what it downloaded or uploaded) and/or delete a staging folder. */
export async function discardRestore(ids: { token?: unknown; stagingId?: unknown }): Promise<void> {
  if (typeof ids.token === "string" && ids.token) {
    releaseRestoreRef(ids.token);
    const open = tokens().get(ids.token);
    if (open) {
      tokens().delete(ids.token);
      open.release();
      if (open.owned && isInside(incomingDir(), open.path)) await fsp.rm(open.path, { force: true }).catch(() => undefined);
    }
  }
  if (typeof ids.stagingId === "string" && ids.stagingId) {
    let dir: string;
    try {
      dir = stagingDir(ids.stagingId);
    } catch {
      return;
    }
    // A staging id only exists once its job has finished, so there is no job to stop here.
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * The one-time result the launcher left after a restore swap, the renderer preferences it moved
 * into place (re-filtered: never seofy.apikeys / seofy.user) and, after a successful restore
 * with API keys, the restored keys by Settings form field for the form's cache. Both files go
 * on DELETE.
 */
export async function readRestoreResult(): Promise<{
  result: RestoreResult | null;
  client?: Record<string, string>;
  apiKeysForForm?: Record<string, string>;
}> {
  let result: RestoreResult | null = null;
  try {
    const raw = JSON.parse(await fsp.readFile(restoreResultPath(), "utf8"));
    if (isObj(raw) && typeof raw.ok === "boolean") {
      result = {
        ok: raw.ok,
        at: str(raw.at, 40),
        ...(typeof raw.backupCreatedAt === "string" ? { backupCreatedAt: str(raw.backupCreatedAt, 40) } : {}),
        ...(typeof raw.safetyDir === "string" ? { safetyDir: str(raw.safetyDir, 300) } : {}),
        ...(typeof raw.error === "string" ? { error: str(raw.error, 1000) } : {}),
      };
    }
  } catch {
    // none
  }
  let client: Record<string, string> | undefined;
  let form: Record<string, string> | undefined;
  try {
    const raw = JSON.parse(await fsp.readFile(restoreClientPath(), "utf8"));
    if (isObj(raw)) {
      const entries: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw)) if (typeof v === "string") entries[k] = v;
      const picked = pickClientPrefs(entries, ["ai_prefs", "audit_defaults", "app_prefs"]);
      if (Object.keys(picked).length) client = picked;
      // Secret values: only for a restore that actually went in, known fields, single-line strings.
      const map = raw[FORM_MAP_KEY];
      if (result?.ok && isObj(map)) {
        const keys: Record<string, string> = {};
        for (const [k, v] of Object.entries(map)) {
          if (FORM_FIELDS.has(k) && typeof v === "string" && v && v.length <= 4096 && !/[\r\n\0]/.test(v)) keys[k] = v;
        }
        if (Object.keys(keys).length) form = keys;
      }
    }
  } catch {
    // none
  }
  return { result, ...(client ? { client } : {}), ...(form ? { apiKeysForForm: form } : {}) };
}

export async function dismissRestoreResult(): Promise<void> {
  await fsp.rm(restoreResultPath(), { force: true });
  await fsp.rm(restoreClientPath(), { force: true });
}
