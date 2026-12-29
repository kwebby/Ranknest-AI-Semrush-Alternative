/**
 * Persistence for everything Search Console: OAuth credentials/tokens, the cached
 * property list, and every generated report blob.
 *
 * Two-tier on purpose. The PGlite `gsc_store` table is the primary home (one row per
 * logical file, keyed by its path relative to the data root) because it survives an
 * app update cleanly and gets the same durability as the rest of the app data. But
 * `pg()` returns null whenever the embedded database can't start, so every read falls
 * back to a plain JSON file in SEOFY_DATA_DIR and every write falls back to writing
 * one — the GSC features must keep working with the DB down.
 *
 * Blobs are addressed by a short FNV-1a hash of the siteUrl so a property URL never
 * has to be escaped into a filename.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { pg } from "@/lib/db/pg";
import { fnv1a } from "@/lib/gsc/core";
import { readEnvFile } from "@/lib/env-file";
import type {
  AnalyticsReport,
  CredsSource,
  GoogleTokens,
  IndexationReport,
  OAuthConfig,
  RangeKey,
  ReportType,
  SiteEntry,
  StoredDataset,
  StoredReport,
} from "@/lib/gsc/types";

/** Falls back to the OS temp dir in dev, where SEOFY_DATA_DIR isn't set. */
const DATA_ROOT = path.join(process.env.SEOFY_DATA_DIR || os.tmpdir(), "seofy-data");
const REPORTS_DIR = path.join(DATA_ROOT, "reports");
const TOKENS_FILE = path.join(DATA_ROOT, "tokens.json");
const SITES_FILE = path.join(DATA_ROOT, "sites.json");
/** Which sign-in the saved site list is: { signIn }. The list stays in sites.json. */
const SIGN_IN_SITES_FILE = path.join(DATA_ROOT, "sites-sign-in.json");
/** gsc_store keys of the saved site list and its sign-in, for a restore (lib/backup/dbImport). */
export const SITES_KEY = "sites.json";
export const SITES_SIGN_IN_KEY = "sites-sign-in.json";

/* ── Google OAuth credentials ────────────────────────────────────────────── */

/**
 * The client id/secret/redirect for the OAuth dance. The environment wins over the user's
 * .env.local, so a copy can be started with its own credentials; `origin` is the live
 * request origin, which matters because the port can be changed.
 */
export async function oauthConfig(origin?: string): Promise<OAuthConfig> {
  const file = await readEnvFile();
  const clientId = process.env.GOOGLE_CLIENT_ID || file.GOOGLE_CLIENT_ID || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || file.GOOGLE_CLIENT_SECRET || "";
  const redirectUri =
    process.env.GSC_REDIRECT_URI ||
    file.GSC_REDIRECT_URI ||
    `${origin ?? process.env.APP_ORIGIN ?? file.APP_ORIGIN ?? "http://localhost:3000"}/api/gsc/auth/callback`;
  return { clientId, clientSecret, redirectUri };
}

/** Can we even start the OAuth flow (are credentials configured at all)? */
export async function liveConfigured(): Promise<boolean> {
  const config = await oauthConfig();
  return !!(config.clientId && config.clientSecret);
}

/** Which source the credentials came from — shown in Settings. */
export async function credsSource(): Promise<CredsSource> {
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) return "env";
  const file = await readEnvFile();
  return file.GOOGLE_CLIENT_ID && file.GOOGLE_CLIENT_SECRET ? "file" : "none";
}

/* ── DB-first / file-fallback blob store ─────────────────────────────────── */

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

/** A file path becomes a stable, POSIX-style DB key ("reports/xyz-dataset.json"). */
const storeKey = (file: string): string => path.relative(DATA_ROOT, file).split(path.sep).join("/");

async function dbRead<T>(key: string): Promise<T | null> {
  const db = await pg();
  if (!db) return null;
  try {
    const { rows } = await db.query("SELECT value FROM gsc_store WHERE key=$1", [key]);
    const row = rows[0] as { value: T } | undefined;
    return row ? row.value : null;
  } catch {
    return null;
  }
}

/** Returns false when the DB is unavailable so the caller can write a file instead. */
async function dbWrite(key: string, value: unknown): Promise<boolean> {
  const db = await pg();
  if (!db) return false;
  try {
    await db.query(
      `INSERT INTO gsc_store (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
    return true;
  } catch {
    return false;
  }
}

async function dbDelete(key: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  try {
    await db.query("DELETE FROM gsc_store WHERE key=$1", [key]);
  } catch {
    /* nothing to clean up */
  }
}

async function readJson<T>(file: string): Promise<T | null> {
  const fromDb = await dbRead<T>(storeKey(file));
  if (fromDb !== null) return fromDb;
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  if (await dbWrite(storeKey(file), value)) return;
  await ensureDir(path.dirname(file));
  await fs.writeFile(file, JSON.stringify(value, null, 2), "utf8");
}

/** Short, filesystem-safe id for a property URL. */
function siteKey(siteUrl: string): string {
  return fnv1a(siteUrl).toString(36);
}

/* ── Which sign-in this is ───────────────────────────────────────────────── */

/**
 * Work that began under one Google sign-in must not finish under another. So:
 *
 *   - signInCount() goes up at every sign-in and disconnect, and NEVER at a renewal: listing the sites
 *     can cause one, and would then throw its own answer away. Read it before anything that reads the
 *     sign-in.
 *   - inSignInTurn() runs one thing at a time: a sign-in, a disconnect, saving a renewal, saving or
 *     remembering the site list. Compare the count INSIDE a turn. Nothing can change the sign-in until
 *     the turn ends, so there's no gap between checking and saving. Never start a turn inside another.
 *
 * On globalThis, like the remembered list below: each route can have its own copy of this module.
 */
const SIGN_IN_KEY = "__rnGoogleSignIn";
interface SignInState {
  count: number;
  last: Promise<unknown>;
}
const signInState = (): SignInState => ((globalThis as Record<string, unknown>)[SIGN_IN_KEY] ??= { count: 0, last: Promise.resolve() }) as SignInState;

export const signInCount = (): number => signInState().count;

export function inSignInTurn<T>(work: () => Promise<T>): Promise<T> {
  const state = signInState();
  const turn = state.last.then(work);
  state.last = turn.catch(() => undefined);
  return turn;
}

/* ── Tokens ──────────────────────────────────────────────────────────────── */

export function readTokens(): Promise<GoogleTokens | null> {
  return readJson<GoogleTokens>(TOKENS_FILE);
}

/**
 * Which Google sign-in some tokens are, for its saved site list: the account,
 * when its email is known, so the same account signing in again keeps its list
 * (saveSignIn). Without an email, the refresh token, which a renewal keeps and a new sign-in changes.
 */
export function signInId(tokens: GoogleTokens): string {
  const email = tokens.email?.trim().toLowerCase();
  const key = email ? `email|${email}` : `token|${tokens.refresh_token ?? tokens.access_token}`;
  return createHash("sha256").update(key).digest("hex");
}

/**
 * For renewing the current sign-in (getAccessToken). It keeps the saved site list, which the picker
 * needs offline. A user signing in is saveSignIn.
 */
export async function writeTokens(tokens: GoogleTokens): Promise<void> {
  // Whatever writes a sign-in (saveSignIn, a renewal, a test, a copy put back), it can't leave the last
  // one's saved sites usable, or its work running. When it's another sign-in: the saved list stops
  // counting BEFORE the new sign-in is usable (it's kept with the sign-in it came from), and the count
  // moves on only AFTER it's saved, so work that began while it was being written is dropped too.
  // A renewal is the same sign-in, so both stay.
  const before = await readTokens();
  const another = !before || signInId(before) !== signInId(tokens);
  if (another) await forgetSignInSites();
  await writeJson(TOKENS_FILE, tokens);
  forgetPropertyList();
  if (another) signInState().count += 1;
}

/**
 * For a user signing in (the OAuth callback, and nothing else). The last account's saved site list
 * is cleared BEFORE the new sign-in is saved, unless both emails are known and are the same account.
 * If the list can't be cleared this throws and the sign-in isn't saved, so one account's sites never
 * count as another's.
 */
export function saveSignIn(tokens: GoogleTokens): Promise<void> {
  return inSignInTurn(async () => {
    forgetPropertyList();
    // One step per sign-in: writeTokens takes it when it's another sign-in, and this one otherwise.
    const count = signInState().count;
    try {
      const { sameGoogleAccount } = await import("@/lib/gsc/google");
      if (!sameGoogleAccount((await readTokens())?.email, tokens.email)) await clearSites();
      await writeTokens(tokens);
    } finally {
      forgetPropertyList();
      if (signInState().count === count) signInState().count += 1;
    }
  });
}

/**
 * Disconnect: drop both copies of the sign-in, ignoring a missing file, and the saved site list. If the
 * list can't be cleared, it still disconnects. No sign-in is left then, so the next one has to clear
 * the list before it's saved (saveSignIn).
 */
export function clearTokens(): Promise<void> {
  return inSignInTurn(async () => {
    forgetPropertyList();
    try {
      // First: with no sign-in it belongs to, the saved list is never used, even if it can't be cleared.
      await forgetSignInSites().catch((err) => console.error("[gsc] the saved site list's sign-in couldn't be cleared:", String((err as Error)?.message ?? err).slice(0, 200)));
      await clearSites().catch((err) => console.error("[gsc] the saved site list couldn't be cleared:", String((err as Error)?.message ?? err).slice(0, 200)));
      await dbDelete(storeKey(TOKENS_FILE));
      try {
        await fs.unlink(TOKENS_FILE);
      } catch {
        /* already gone */
      }
    } finally {
      forgetPropertyList();
      signInState().count += 1;
    }
  });
}

/**
 * The property list lib/gsc/service.ts memoises for a minute lives on globalThis under this key, so
 * the sign-in can drop it from here without importing the service. Without this, connecting Google
 * within a minute of opening the app answered the picker with the "not connected, no properties"
 * it had remembered from before the sign-in — the page said "connected" and listed nothing.
 */
export const PROPERTY_LIST_CACHE_KEY = "__rnGscPropertyList";

export function forgetPropertyList(): void {
  (globalThis as Record<string, unknown>)[PROPERTY_LIST_CACHE_KEY] = null;
}

/* ── Property list (cached so the picker still works offline) ────────────── */

export async function readSites(): Promise<SiteEntry[]> {
  return (await readJson<SiteEntry[]>(SITES_FILE)) ?? [];
}

/**
 * Only inside a turn whose sign-in is still the one that listed them (inSignInTurn). `signIn` is that
 * sign-in (signInId). readSites stays every reader's plain list of names; only the copy kept with its
 * sign-in may stand in for Google's answer (readSignInSites).
 */
export async function saveSites(sites: SiteEntry[], signIn: string): Promise<void> {
  await writeJson(SITES_FILE, sites);
  await writeJson(SIGN_IN_SITES_FILE, { signIn });
}

/**
 * The saved sites, only if they're this sign-in's: after switching Google accounts, a
 * restored backup, or anything else that put another sign-in beside them, another account's sites
 * never count as this one's while Google can't be reached. A list saved before this version has no
 * sign-in: it's used until the sign-in changes (writeTokens), and a restore never leaves one
 * (lib/backup/dbImport keepSitesOfThisSignIn).
 */
export async function readSignInSites(signIn: string): Promise<SiteEntry[]> {
  const kept = await readJson<{ signIn?: unknown }>(SIGN_IN_SITES_FILE);
  if (kept && kept.signIn !== signIn) return [];
  return readSites();
}

/** No sign-in's: the saved list stops standing in for Google's answer. Not even an old one's. */
async function forgetSignInSites(): Promise<void> {
  await writeJson(SIGN_IN_SITES_FILE, { signIn: "" });
}

/** A database to fix up: the live one, or the one a restore builds (lib/backup/dbImport). */
interface SiteListDb {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

/**
 * For a restore, on the database it builds, after it has put THIS computer's sign-in in it: the
 * backup's saved site list stays only if it's kept with that sign-in. Any other is emptied and
 * belongs to no sign-in, so it never stands in for Google's answer: another account's (a backup made
 * while it was signed in), or one with no sign-in at all (a backup from before this version, which
 * could be anyone's). Google fills it in again the next time it answers. Returns whether it stayed.
 */
export async function keepSitesOfThisSignIn(db: SiteListDb): Promise<boolean> {
  const value = async (key: string): Promise<unknown> =>
    ((await db.query("SELECT value FROM gsc_store WHERE key=$1", [key])).rows[0] as { value?: unknown } | undefined)?.value ?? null;
  const tokens = (await value(storeKey(TOKENS_FILE))) as GoogleTokens | null;
  const tag = (await value(SITES_SIGN_IN_KEY)) as { signIn?: unknown } | null;
  if (tokens && tag && tag.signIn === signInId(tokens)) return true;
  const write = (key: string, v: unknown) =>
    db.query(
      `INSERT INTO gsc_store (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(v)],
    );
  // The tag first: once it says no sign-in, the list can't be used, whatever happens next.
  await write(SITES_SIGN_IN_KEY, { signIn: "" });
  await write(SITES_KEY, []);
  return false;
}

/**
 * Clears both copies, and throws unless both are gone. readSites() uses the file when the row is
 * missing, and dbDelete and dbRead hide their errors, so neither can show that the row went.
 */
async function clearSites(): Promise<void> {
  const db = await pg();
  if (db) {
    await db.query("DELETE FROM gsc_store WHERE key=$1", [storeKey(SITES_FILE)]);
    const { rows } = await db.query("SELECT 1 FROM gsc_store WHERE key=$1", [storeKey(SITES_FILE)]);
    if (rows.length) throw new Error("the saved site list is still in the database");
  }
  await fs.rm(SITES_FILE, { force: true });
}

/* ── Reports ─────────────────────────────────────────────────────────────── */

function reportFile(siteUrl: string, type: ReportType): string {
  return path.join(REPORTS_DIR, `${siteKey(siteUrl)}-${type}.json`);
}

export function readReport(siteUrl: string, type: ReportType): Promise<StoredReport | null> {
  return readJson<StoredReport>(reportFile(siteUrl, type));
}

export async function saveReport(report: StoredReport): Promise<void> {
  await writeJson(reportFile(report.siteUrl, report.type), report);
}

/* ── Cache cleanup (Storage & cleanup) ───────────────────────────────────── */

/**
 * Report blobs that are safe to drop: generated caches under reports/ that are rebuilt from
 * Google on the next visit. Never the sign-in (tokens.json), the property list (sites.json),
 * URL inspection results (rebuilding them costs days of inspection quota) or the quota counter.
 */
export function isDisposableReportKey(key: string): boolean {
  return /^reports\/[a-z0-9]+-[a-z0-9-]+\.json$/.test(key) && !/-(indexation|inspect-quota)\.json$/.test(key);
}

/** How every report key of one property starts ("reports/<siteKey>-"). */
export function reportKeyPrefix(siteUrl: string): string {
  return `reports/${siteKey(siteUrl)}-`;
}

/** The file fallback's folder; a file there is named exactly like its DB key minus "reports/". */
export function reportsDir(): string {
  return REPORTS_DIR;
}

/**
 * Delete cached report blobs — the DB row and the fallback file of each key. A key that
 * isDisposableReportKey rejects is skipped, whatever the caller passes. Returns how many keys
 * had something removed.
 */
export async function deleteCachedReports(keys: string[]): Promise<number> {
  const safe = [...new Set(keys)].filter(isDisposableReportKey);
  if (!safe.length) return 0;
  const removed = new Set<string>();
  const db = await pg();
  if (db) {
    try {
      const { rows } = await db.query<{ key: string }>("DELETE FROM gsc_store WHERE key = ANY($1::text[]) RETURNING key", [
        safe,
      ]);
      for (const r of rows) removed.add(r.key);
    } catch {
      /* the files below still go */
    }
  }
  for (const key of safe) {
    try {
      await fs.unlink(path.join(REPORTS_DIR, key.slice("reports/".length)));
      removed.add(key);
    } catch {
      /* no fallback file for this key */
    }
  }
  return removed.size;
}

/** Anything generated more than 24h ago gets rebuilt on next access. */
export function isStale(blob: { generatedAt: string }, now: number = Date.now()): boolean {
  return now - new Date(blob.generatedAt).getTime() > 86_400_000;
}

/* ── The 28-day dataset every report is derived from ─────────────────────── */

function datasetFile(siteUrl: string): string {
  return path.join(REPORTS_DIR, `${siteKey(siteUrl)}-dataset.json`);
}

export function readDataset(siteUrl: string): Promise<StoredDataset | null> {
  return readJson<StoredDataset>(datasetFile(siteUrl));
}

export async function saveDataset(stored: StoredDataset): Promise<void> {
  await writeJson(datasetFile(stored.siteUrl), stored);
}

/* ── Analytics explorer (one blob per range) ─────────────────────────────── */

function analyticsFile(siteUrl: string, range: RangeKey): string {
  return path.join(REPORTS_DIR, `${siteKey(siteUrl)}-analytics-${range}.json`);
}

export function readAnalytics(siteUrl: string, range: RangeKey): Promise<AnalyticsReport | null> {
  return readJson<AnalyticsReport>(analyticsFile(siteUrl, range));
}

export async function saveAnalytics(report: AnalyticsReport): Promise<void> {
  await writeJson(analyticsFile(report.property.siteUrl, report.range), report);
}

/* ── Google Analytics blobs (keyed by whatever the GA layer asks for) ────── */

function gaFile(siteUrl: string, key: string): string {
  return path.join(REPORTS_DIR, `${siteKey(siteUrl)}-ga-${key}.json`);
}

export function readGa<T>(siteUrl: string, key: string): Promise<T | null> {
  return readJson<T>(gaFile(siteUrl, key));
}

export async function saveGa(siteUrl: string, key: string, value: unknown): Promise<void> {
  await writeJson(gaFile(siteUrl, key), value);
}

/* ── Bing Webmaster Tools (lib/bing/store) ───────────────────────────────── */

/**
 * Bing's daily cache of a property ("reports/<siteKey>-bing-<key>.json"). It's a rebuildable cache like
 * the reports, so isDisposableReportKey lets Storage cleanup delete it. `key` is lower-case letters,
 * digits and hyphens.
 */
function bingFile(siteUrl: string, key: string): string {
  return path.join(REPORTS_DIR, `${siteKey(siteUrl)}-bing-${key}.json`);
}

export function readBing<T>(siteUrl: string, key: string): Promise<T | null> {
  return readJson<T>(bingFile(siteUrl, key));
}

export async function saveBing(siteUrl: string, key: string, value: unknown): Promise<void> {
  await writeJson(bingFile(siteUrl, key), value);
}

/**
 * AI Performance files the user imported ("bing-ai/<siteKey>-<kind>.json"). Not under reports/, so
 * Storage cleanup never deletes them: they can't be fetched again, only imported again.
 */
const BING_AI_DIR = path.join(DATA_ROOT, "bing-ai");

function bingImportFile(siteUrl: string, kind: string): string {
  return path.join(BING_AI_DIR, `${siteKey(siteUrl)}-${kind}.json`);
}

export function readBingImport<T>(siteUrl: string, kind: string): Promise<T | null> {
  return readJson<T>(bingImportFile(siteUrl, kind));
}

export async function saveBingImport(siteUrl: string, kind: string, value: unknown): Promise<void> {
  await writeJson(bingImportFile(siteUrl, kind), value);
}

/** Removes both copies (the row and the fallback file). */
export async function deleteBingImport(siteUrl: string, kind: string): Promise<void> {
  const file = bingImportFile(siteUrl, kind);
  await dbDelete(storeKey(file));
  await fs.rm(file, { force: true });
}

/** Where an import's fallback file is, for the sample seed (sample/bing/seed.ts) and tests. */
export function bingImportPath(siteUrl: string, kind: string): string {
  return bingImportFile(siteUrl, kind);
}

/* ── Indexation ──────────────────────────────────────────────────────────── */

function indexationFile(siteUrl: string): string {
  return path.join(REPORTS_DIR, `${siteKey(siteUrl)}-indexation.json`);
}

export function readIndexation(siteUrl: string): Promise<IndexationReport | null> {
  return readJson<IndexationReport>(indexationFile(siteUrl));
}

export async function saveIndexation(report: IndexationReport): Promise<void> {
  await writeJson(indexationFile(report.siteUrl), report);
}

/**
 * URL Inspection is capped per property per day by Google, so we keep our own
 * counter. It stores the date alongside the count and simply reports 0 once the
 * date rolls over — no cron, no cleanup.
 */
function quotaFile(siteUrl: string): string {
  return path.join(REPORTS_DIR, `${siteKey(siteUrl)}-inspect-quota.json`);
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function getInspectQuotaUsed(siteUrl: string): Promise<number> {
  const saved = await readJson<{ date: string; count: number }>(quotaFile(siteUrl));
  return saved && saved.date === today() ? saved.count : 0;
}

/** Adds `count` inspections to today's tally and returns the new total. */
export async function bumpInspectQuota(siteUrl: string, count: number): Promise<number> {
  const next = (await getInspectQuotaUsed(siteUrl)) + count;
  await writeJson(quotaFile(siteUrl), { date: today(), count: next });
  return next;
}
