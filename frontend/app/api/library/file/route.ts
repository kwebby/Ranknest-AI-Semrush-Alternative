import fs from "node:fs";
import fsp from "node:fs/promises";
import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { pg } from "@/lib/db/pg";
import { libraryPath, xAssetPath } from "@/lib/library/files";
import { LIBRARY_MIME, LIBRARY_REL_RE, LIBRARY_X_REL_RE, SANDBOXED_EXTS } from "@/lib/library/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/library/file?name=<yyyy-mm>/<sha256>.<ext>[&id=<item uuid>][&download=1]
 * GET /api/library/file?name=x/<sha256>.<ext>[&download=1]   (an X Master file)
 *
 * Streams a Library file out of SEOFY_DATA_DIR — never public/, which is only served
 * as it was at build time. The name must be exactly one of the two content-addressed shapes above;
 * anything else is refused before a path is built, so `..`, absolute paths, encoded slashes and
 * sidecars (library/.pending) can never be reached.
 *
 * Unlike the older file routes (carousels, thumbs), these files can come from anywhere — an AI
 * deliverable, a user's upload — and they are served from the app's own origin, so:
 *   - X-Content-Type-Options: nosniff, with the type taken from the extension we stored (never
 *     from the bytes or the upload's claim): a "PNG" that is really HTML stays an image.
 *   - Content-Security-Policy: sandbox for SVG, HTML and PDF: opened directly they run in a
 *     unique origin with scripts off, so a file cannot reach the app's API as the user.
 *   - Content-Disposition with a real file name (the item's title), `attachment` on ?download=1
 *     and for anything a browser should not try to show.
 * Content-addressed names never change meaning, so the response is cached for good.
 */
export async function GET(req: NextRequest) {
  const name = req.nextUrl.searchParams.get("name") ?? "";
  const isX = LIBRARY_X_REL_RE.test(name);
  if (!isX && !LIBRARY_REL_RE.test(name)) return NextResponse.json({ error: "bad_name" }, { status: 400 });
  const abs = isX ? xAssetPath(name) : libraryPath(name);
  if (!abs) return NextResponse.json({ error: "bad_name" }, { status: 400 });

  let size = 0;
  try {
    const st = await fsp.lstat(abs);
    if (!st.isFile()) throw new Error("not a file");
    size = st.size;
  } catch {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const ext = name.slice(name.lastIndexOf(".") + 1);
  const type = LIBRARY_MIME[ext] ?? "application/octet-stream";
  const showable = /^(?:image\/|text\/|application\/pdf|application\/json)/.test(type);
  const download = req.nextUrl.searchParams.get("download") === "1" || !showable;
  const title = await titleFor(name, isX, req.nextUrl.searchParams.get("id"));

  const headers: Record<string, string> = {
    "Content-Type": type,
    "Content-Length": String(size),
    "Content-Disposition": contentDisposition(download ? "attachment" : "inline", fileNameFor(title, ext, name)),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=31536000, immutable",
  };
  if (SANDBOXED_EXTS.has(ext)) headers["Content-Security-Policy"] = "sandbox";

  const stream = Readable.toWeb(fs.createReadStream(abs)) as unknown as ReadableStream<Uint8Array>;
  return new NextResponse(stream, { headers });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The item's title for the saved file name; best effort — the bytes are served either way. With
 * `id` (the item URLs carry it) the title is that item's, provided it really names this file;
 * otherwise the newest item that does.
 */
async function titleFor(name: string, isX: boolean, id: string | null): Promise<string | null> {
  const db = await pg();
  if (!db) return null;
  try {
    if (!isX && id && UUID_RE.test(id)) {
      const { rows } = await db.query<{ title: string | null }>(
        "SELECT title FROM library_items WHERE id = $1::uuid AND rel_path = $2",
        [id, name],
      );
      if (rows[0]?.title) return rows[0].title;
    }
    const { rows } = isX
      ? await db.query<{ title: string | null }>(
          "SELECT COALESCE(NULLIF(label, ''), file_name) AS title FROM x_assets WHERE file_name = $1 LIMIT 1",
          [name.slice(2)],
        )
      : await db.query<{ title: string | null }>(
          "SELECT title FROM library_items WHERE rel_path = $1 ORDER BY (deleted_at IS NULL) DESC, created_at DESC LIMIT 1",
          [name],
        );
    return rows[0]?.title ?? null;
  } catch {
    return null;
  }
}

/** "Acme audit — Oct 2026" + "pdf" → "Acme audit — Oct 2026.pdf"; no title → "ranknest-<sha8>.pdf". */
function fileNameFor(title: string | null, ext: string, name: string): string {
  const sha = name.slice(name.lastIndexOf("/") + 1, name.lastIndexOf("/") + 9);
  // Invisible format characters go too, bidi overrides above all: old titles and X
  // Master labels were never cleaned, and "report\u202efdp.exe" would save as a name that reads
  // "report.pdf" in a file list but is not.
  let base = (title ?? "")
    .replace(/[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 150);
  if (base.toLowerCase().endsWith(`.${ext}`)) base = base.slice(0, -(ext.length + 1)).trim();
  return `${base || `ranknest-${sha}`}.${ext}`;
}

/** RFC 6266: an ASCII fallback for old clients plus the UTF-8 name (RFC 5987) for everyone else. */
function contentDisposition(type: "inline" | "attachment", fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const utf8 = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}
