/**
 * The user's report-branding kit (lib/reports/brand/types): one row in PGlite, plus its logo.
 *
 *   table report_brand   id 'member' · kit jsonb · logo bytea · updated_at
 *   <data>/reports-brand/logo-<sha256>.<ext>    the logo file the app serves and embeds
 *   <data>/reports-brand/kit.json               a copy of the kit, read only while the database is down
 *
 * Why the logo is in the row as well as on disk: backups carry every table but only the file
 * folders they list, and this one is not among them. With the bytes in the row a restored (or
 * moved) kit brings its logo along; the file is put back from the row the first time it is asked
 * for. The file stays the thing that is served, so a report or a settings preview never reads a
 * bytea to show a picture.
 *
 * Uploads are staged: POST /api/reports/brand/logo writes the file and answers its name, and the
 * kit only points at it once the user presses Save (Settings saves everything at once). Files no
 * saved kit points at are removed on the next save, once they are older than STAGED_GRACE_MS (a
 * second window may be mid-upload).
 *
 * The table is created here on first use rather than in lib/db/pg.ts's migrate(): it belongs to
 * this feature alone. A restore that meets it in a backup recreates it from the manifest, so no
 * query below relies on its primary key (no ON CONFLICT).
 *
 * Server-only. Under SEOFY_DATA_DIR, never public/ or process.cwd().
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataDir } from "@/lib/backup/paths";
import { pg, type Pg } from "@/lib/db/pg";
import { KIT_LIMITS, LOGO_FILE_RE, LOGO_MIME_BY_EXT, emptyKit, sanitizeKit, type ReportBrandKit, type ReportBrandLogo } from "./types";

const ROW_ID = "member";
const STAGED_GRACE_MS = 30 * 60_000;

export class ReportBrandError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export function reportBrandDir(): string {
  return path.join(dataDir(), "reports-brand");
}

function logoPath(file: string): string | null {
  return LOGO_FILE_RE.test(file) ? path.join(reportBrandDir(), file) : null;
}

const g = globalThis as typeof globalThis & { __rnReportBrandSchema?: Promise<void> | null };

/** report_brand, idempotent. Exported for a restore that rebuilds a database elsewhere. */
export async function ensureReportBrandSchema(db: Pg): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS report_brand (
    id TEXT PRIMARY KEY,
    kit JSONB NOT NULL DEFAULT '{}'::jsonb,
    logo BYTEA,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`);
}

async function db(): Promise<Pg | null> {
  const conn = await pg();
  if (!conn) return null;
  try {
    g.__rnReportBrandSchema ??= ensureReportBrandSchema(conn);
    await g.__rnReportBrandSchema;
    return conn;
  } catch (err) {
    g.__rnReportBrandSchema = null; // try again next time
    console.error("[report-brand] schema:", (err as Error).message);
    return null;
  }
}

/* ───────────────────────────── logo files ───────────────────────────── */

/** What the bytes are, by their first bytes — never by the name or the type the browser claimed. */
export function sniffLogo(buf: Buffer): "png" | "jpg" | "webp" | "svg" | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  const head = buf.subarray(0, 2048).toString("utf8").replace(/^\uFEFF/, "").trimStart();
  // One comment at most: several in a row also read as one, and `*` instead of `?` takes twice as long
  // for each comment when there's no <svg> after them, so a 2 KB file wasn't finished after 30 seconds.
  if (/^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return "svg";
  return null;
}

async function writeAtomic(abs: string, buf: Buffer | string): Promise<void> {
  await mkdir(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    await writeFile(tmp, buf);
    await rename(tmp, abs);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** Stage an uploaded logo. It becomes the kit's once a save names it. */
export async function storeReportLogo(buf: Buffer): Promise<ReportBrandLogo> {
  if (!buf.length) throw new ReportBrandError("empty", "That file is empty.");
  if (buf.length > KIT_LIMITS.logoBytes) throw new ReportBrandError("too_large", "Use a logo under 2 MB.", 413);
  const ext = sniffLogo(buf);
  if (!ext) throw new ReportBrandError("bad_type", "Use a PNG, JPG, WebP or SVG image for the logo.", 415);
  const file = `logo-${createHash("sha256").update(buf).digest("hex")}.${ext}`;
  const abs = logoPath(file) as string;
  try {
    if (!(await stat(abs)).isFile()) throw new Error("not a file");
  } catch {
    await writeAtomic(abs, buf);
  }
  return { file, mime: LOGO_MIME_BY_EXT[ext], bytes: buf.length };
}

/**
 * A logo's bytes, by file name. A file the saved kit names but that is missing on disk (a
 * restore, a moved data folder) is written back from the row first.
 */
export async function readReportLogo(file: string): Promise<{ buf: Buffer; mime: string } | null> {
  const abs = logoPath(file);
  if (!abs) return null;
  const mime = LOGO_MIME_BY_EXT[file.split(".").pop() as string];
  try {
    return { buf: await readFile(abs), mime };
  } catch {
    /* not on disk: maybe in the row */
  }
  const conn = await db();
  if (!conn) return null;
  try {
    const { rows } = await conn.query<{ kit: unknown; logo: Uint8Array | null }>("SELECT kit, logo FROM report_brand WHERE id = $1", [ROW_ID]);
    const row = rows[0];
    if (!row?.logo || sanitizeKit(row.kit).logo?.file !== file) return null;
    const buf = Buffer.from(row.logo);
    if (`logo-${createHash("sha256").update(buf).digest("hex")}.${file.split(".").pop()}` !== file) return null;
    await writeAtomic(abs, buf).catch(() => undefined);
    return { buf, mime };
  } catch {
    return null;
  }
}

/** The logo as a data: URI for a report, or null. */
export async function reportLogoDataUri(logo: ReportBrandLogo | null): Promise<string | null> {
  if (!logo) return null;
  const found = await readReportLogo(logo.file);
  return found ? `data:${found.mime};base64,${found.buf.toString("base64")}` : null;
}

/** Remove staged logos nothing saved points at (older than the grace period). */
async function sweepLogos(keep: string | null, now = Date.now()): Promise<void> {
  let names: string[] = [];
  try {
    names = await readdir(reportBrandDir());
  } catch {
    return;
  }
  for (const name of names) {
    if (!LOGO_FILE_RE.test(name) || name === keep) continue;
    try {
      const st = await stat(path.join(reportBrandDir(), name));
      if (now - st.mtimeMs > STAGED_GRACE_MS) await rm(path.join(reportBrandDir(), name), { force: true });
    } catch {
      /* gone already */
    }
  }
}

/* ───────────────────────────── the kit ───────────────────────────── */

function mirrorPath(): string {
  return path.join(reportBrandDir(), "kit.json");
}

/** The saved kit, or an empty one. Never throws. */
export async function getReportBrandKit(): Promise<ReportBrandKit> {
  const conn = await db();
  if (conn) {
    try {
      const { rows } = await conn.query<{ kit: unknown; updated_at: unknown }>("SELECT kit, updated_at FROM report_brand WHERE id = $1", [ROW_ID]);
      if (rows[0]) return sanitizeKit(rows[0].kit);
      return emptyKit();
    } catch (err) {
      console.error("[report-brand] read:", (err as Error).message);
    }
  }
  try {
    return sanitizeKit(JSON.parse(await readFile(mirrorPath(), "utf8")));
  } catch {
    return emptyKit();
  }
}

/**
 * Save the whole kit (Settings saves everything at once). The logo it names must be one that was
 * uploaded (and is still on disk or already in the row). Returns the kit as stored.
 */
export async function saveReportBrandKit(input: unknown): Promise<ReportBrandKit> {
  const kit = sanitizeKit(input);
  kit.updatedAt = new Date().toISOString();
  let logoBytes: Buffer | null = null;
  if (kit.logo) {
    const found = await readReportLogo(kit.logo.file);
    if (!found) throw new ReportBrandError("logo_missing", "That logo is no longer on this computer. Upload it again.");
    logoBytes = found.buf;
    kit.logo = { ...kit.logo, bytes: found.buf.length };
  }
  const conn = await db();
  if (!conn) throw new ReportBrandError("db_unavailable", "RanknestAI's database is not available right now. Restart the app and try again.", 503);
  const params = [JSON.stringify(kit), logoBytes, ROW_ID];
  const updated = await conn.query<{ id: string }>(
    "UPDATE report_brand SET kit = $1::jsonb, logo = $2, updated_at = now() WHERE id = $3 RETURNING id",
    params,
  );
  if (!updated.rows.length) {
    await conn.query("INSERT INTO report_brand (kit, logo, id, updated_at) VALUES ($1::jsonb, $2, $3, now())", params);
  }
  await writeAtomic(mirrorPath(), JSON.stringify(kit)).catch(() => undefined);
  await sweepLogos(kit.logo?.file ?? null);
  return kit;
}
