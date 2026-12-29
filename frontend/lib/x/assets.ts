/**
 * Everything the user drags into a profile's brain: files, URLs and pasted text.
 *
 * All of it converges on ONE representation — markdown text plus a provenance record — so the
 * retrieval side never has to care whether a chunk came from a PDF, a web page or a tweet.
 * That is also why images are captioned rather than embedded with an image model: a caption is
 * text, so it lights up the generated `fts` tsvector and the lexical arm of the RRF fusion,
 * which a raw image vector cannot do.
 *
 * Runtime writes go to SEOFY_DATA_DIR. `public/` is read-only in the packaged app.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { pg } from "@/lib/db/pg";
import { embedForIndex } from "@/lib/ai/embeddings";
import { searchNote } from "@/lib/kb/copy";
import { upsertPage } from "@/lib/kb/store";
import { chunkMarkdown } from "@/lib/kb/chunk";

export type AssetKind = "image" | "video" | "audio" | "pdf" | "doc" | "url" | "text";

export function xAssetsDir(): string {
  const base = process.env.SEOFY_DATA_DIR || join(process.cwd(), ".data");
  return join(base, "x-master", "assets");
}

/** Filenames are content-addressed, so the same upload twice is the same file once. */
export function assetFileName(sha: string, original: string): string {
  const ext = extname(original).toLowerCase().replace(/[^.a-z0-9]/g, "") || ".bin";
  return `${sha}${ext}`;
}

export function kindFor(fileName: string, mime?: string): AssetKind {
  const ext = extname(fileName).toLowerCase();
  if (mime?.startsWith("image/") || [".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"].includes(ext)) return "image";
  if (mime?.startsWith("video/") || [".mp4", ".mov", ".webm", ".m4v"].includes(ext)) return "video";
  if (mime?.startsWith("audio/") || [".mp3", ".wav", ".m4a", ".aac", ".ogg"].includes(ext)) return "audio";
  if (ext === ".pdf" || mime === "application/pdf") return "pdf";
  if ([".txt", ".md", ".csv", ".json"].includes(ext)) return "text";
  return "doc";
}

export async function saveAssetFile(buf: Buffer, originalName: string): Promise<{ sha: string; fileName: string }> {
  const sha = createHash("sha256").update(buf).digest("hex");
  const fileName = assetFileName(sha, originalName);
  const dir = xAssetsDir();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, fileName), buf);
  return { sha, fileName };
}

export async function readAssetFile(fileName: string): Promise<Buffer | null> {
  // Content-addressed names only — anything else is a traversal attempt, not a typo.
  if (!/^[a-f0-9]{64}\.[a-z0-9]{1,8}$/.test(fileName)) return null;
  try {
    return await readFile(join(xAssetsDir(), fileName));
  } catch {
    return null;
  }
}

/**
 * Delete an asset's file once no asset row uses it. Names are content-addressed, so the same
 * bytes uploaded to two profiles share ONE file: the check spans every property, not just the
 * one whose asset went. deleteAsset() removes rows only, which is why Storage & cleanup needs
 * this. False when the name is not content-addressed, a row still uses it, the database is
 * unavailable (never guess), or the file was already gone.
 */
export async function deleteAssetFileIfUnused(fileName: string): Promise<boolean> {
  if (!/^[a-f0-9]{64}\.[a-z0-9]{1,8}$/.test(fileName)) return false;
  const db = await pg();
  if (!db) return false;
  const { rows } = await db.query("SELECT 1 FROM x_assets WHERE file_name = $1 OR sha256 = $2 LIMIT 1", [
    fileName,
    fileName.slice(0, 64),
  ]);
  if (rows.length) return false;
  try {
    await unlink(join(xAssetsDir(), fileName));
    return true;
  } catch {
    return false;
  }
}

export interface AssetRow {
  id: string;
  seq: number;
  property: string;
  kind: AssetKind;
  label: string | null;
  fileName: string | null;
  sourceUrl: string | null;
  sha256: string;
  bytes: number | null;
  kbUrl: string | null;
  status: "pending" | "indexing" | "ready" | "failed";
  error: string | null;
  createdAt: string;
}

const mapAsset = (r: Record<string, unknown>): AssetRow => ({
  id: String(r.id),
  seq: Number(r.seq ?? 0),
  property: String(r.property),
  kind: (r.kind as AssetKind) ?? "text",
  label: (r.label as string) ?? null,
  fileName: (r.file_name as string) ?? null,
  sourceUrl: (r.source_url as string) ?? null,
  sha256: String(r.sha256 ?? ""),
  bytes: r.bytes == null ? null : Number(r.bytes),
  kbUrl: (r.kb_url as string) ?? null,
  status: (r.status as AssetRow["status"]) ?? "pending",
  error: (r.error as string) ?? null,
  createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? ""),
});

export async function listAssets(property: string): Promise<AssetRow[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<Record<string, unknown>>(
    "SELECT * FROM x_assets WHERE property=$1 ORDER BY seq DESC",
    [property],
  );
  return rows.map(mapAsset);
}

export async function upsertAsset(a: {
  property: string;
  kind: AssetKind;
  label?: string | null;
  fileName?: string | null;
  sourceUrl?: string | null;
  sha256: string;
  bytes?: number | null;
}): Promise<AssetRow | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Record<string, unknown>>(
    `INSERT INTO x_assets (property, kind, label, file_name, source_url, sha256, bytes, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'pending')
     ON CONFLICT (property, kind, sha256) DO UPDATE SET
       label=COALESCE(EXCLUDED.label, x_assets.label), updated_at=now()
     RETURNING *`,
    [a.property, a.kind, a.label ?? null, a.fileName ?? null, a.sourceUrl ?? null, a.sha256, a.bytes ?? null],
  );
  return rows[0] ? mapAsset(rows[0]) : null;
}

export async function setAssetStatus(
  id: string,
  status: AssetRow["status"],
  patch: { kbUrl?: string | null; error?: string | null } = {},
): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query(
    "UPDATE x_assets SET status=$2, kb_url=COALESCE($3, kb_url), error=$4, updated_at=now() WHERE id=$1",
    [id, status, patch.kbUrl ?? null, patch.error ?? null],
  );
}

/** Returns the profile the asset belonged to, or null when there was no such asset. */
export async function deleteAsset(id: string): Promise<string | null> {
  const db = await pg();
  if (!db) return null;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ property: string; kb_url: string | null }>(
      "SELECT property, kb_url FROM x_assets WHERE id=$1",
      [id],
    );
    const row = rows[0];
    if (row?.kb_url) {
      // Remove it from the brain too, or the generator keeps citing something the user deleted. All or
      // nothing: if this fails, the source stays listed, so it can be removed again.
      await client.query("DELETE FROM kb_chunks WHERE property=$1 AND url=$2", [row.property, row.kb_url]);
      await client.query("DELETE FROM kb_pages  WHERE property=$1 AND url=$2", [row.property, row.kb_url]);
    }
    await client.query("DELETE FROM x_assets WHERE id=$1", [id]);
    await client.query("COMMIT");
    return row?.property ?? null;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Whether exactly this text is already in the brain with all its vectors, so there's nothing to buy. It
 * throws if it can't tell, because "not there" would mean paying again. Text that was only indexed by its
 * words isn't all there: it can get its vectors now. `contentHash` is null for a file, whose own
 * contents are what its address is made from.
 */
export async function inBrain(property: string, url: string, contentHash: string | null): Promise<{ chunks: number } | null> {
  const db = await pg();
  if (!db) throw new Error("the database isn't available");
  const { rows } = await db.query<{ content_hash: string | null; chunks: number | string; bare: number | string }>(
    `SELECT p.content_hash, count(c.*) AS chunks, count(c.*) FILTER (WHERE c.embedding IS NULL) AS bare
       FROM kb_pages p LEFT JOIN kb_chunks c ON c.page_id = p.id
      WHERE p.property=$1 AND p.url=$2 AND p.deleted_at IS NULL GROUP BY p.id, p.content_hash`,
    [property, url],
  );
  const row = rows[0];
  return row && (contentHash === null || row.content_hash === contentHash) && Number(row.chunks) > 0 && Number(row.bare) === 0 ? { chunks: Number(row.chunks) } : null;
}

/** One asset by its content, if this profile already has it. */
export async function assetBySha(property: string, sha256: string): Promise<AssetRow | null> {
  const db = await pg();
  if (!db) throw new Error("the database isn't available");
  const { rows } = await db.query<Record<string, unknown>>("SELECT * FROM x_assets WHERE property=$1 AND sha256=$2", [property, sha256]);
  return rows[0] ? mapAsset(rows[0]) : null;
}

/**
 * Put one asset's extracted text into the brain.
 *
 * Chunked with the KB's own splitter so an asset behaves exactly like a crawled page at
 * retrieval time.
 */
export async function indexAssetText(opts: {
  property: string;
  assetId: string;
  kind: AssetKind;
  title: string;
  markdown: string;
  sourceRef: string;
  derivation: Record<string, unknown>;
  /** A paid job passes its own, which never buys the same vectors twice. */
  embed?: typeof embedForIndex;
}): Promise<{ ok: boolean; chunks: number; reason?: string; search?: "hybrid" | "keyword"; note?: string | null }> {
  const text = opts.markdown.trim();
  if (!text) {
    await setAssetStatus(opts.assetId, "failed", { error: "Nothing readable was extracted." });
    return { ok: false, chunks: 0, reason: "empty" };
  }

  const chunks = chunkMarkdown(text, opts.title);
  // Null: indexed for keyword search only (no key, or the key refused) — still "ready", because
  // retrieval finds it by its words.
  const { vectors, error } = await (opts.embed ?? embedForIndex)(chunks.map((c) => c.content));

  const kbUrl = `asset:${opts.sourceRef}`;
  await upsertPage({
    property: opts.property,
    url: kbUrl,
    title: opts.title.slice(0, 200),
    contentHash: createHash("sha256").update(text).digest("hex"),
    lastmod: null,
    etag: null,
    wordCount: text.split(/\s+/).filter(Boolean).length,
    tokenCount: chunks.reduce((n, c) => n + c.tokenCount, 0),
    chunks: chunks.map((c, i) => ({ ...c, embedding: vectors?.[i] ?? null })),
    sourceKind: opts.kind,
    sourceRef: opts.sourceRef,
    derivation: opts.derivation,
  });

  await setAssetStatus(opts.assetId, "ready", { kbUrl });
  return { ok: true, chunks: chunks.length, search: vectors ? "hybrid" : "keyword", note: searchNote(vectors, error) };
}
