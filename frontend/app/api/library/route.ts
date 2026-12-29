import { NextResponse, type NextRequest } from "next/server";
import { activeScope, selectedPropertyFromCookie } from "@/lib/brain/active";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { extFor } from "@/lib/library/files";
import {
  LibraryError,
  MAX_LIST_LIMIT,
  listLibrary,
  registerLibraryCsv,
  registerLibraryUpload,
  type RegisteredLibraryFile,
} from "@/lib/library/store";
import {
  UPLOAD_KIND_BY_EXT,
  isLibraryKind,
  isLibraryOrigin,
  isLibrarySource,
  isListedOrigin,
  type LibraryItem,
  type LibraryKind,
  type LibraryOrigin,
  type LibrarySource,
} from "@/lib/library/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Next's middleware copies every request body it sees and that copy ends at 10 MB (see
 * app/api/backup/upload), so a JSON body past this would arrive cut short. Refused up front with
 * a clear 413 rather than failing later as "invalid JSON".
 */
const MAX_BODY_BYTES = 10 * 1024 * 1024;
/** An upload travels as base64 inside that body, which costs a third: 7 MB of file fits. */
const MAX_UPLOAD_BYTES = 7 * 1024 * 1024;
const MAX_COLUMNS = 500;
const MAX_ROWS = 200_000;
const MAX_CELL_CHARS = 32_000;

const list = <T extends string>(raw: string | null, ok: (v: unknown) => v is T): T[] =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(ok);

/**
 * GET /api/library[?siteUrl=…][&kind=pdf,csv][&source=library,carousel][&origin=carousel][&q=…][&cursor=…][&limit=…]
 *   → { scope, items: LibraryItem[], nextCursor, database }
 *
 * The Library of the property selected in the header (`siteUrl`, when the page sends it, is that
 * same selection): files the app generated or the user saved, plus their carousels, thumbnails,
 * flows and X Master files as live views (lib/library/store). Newest first, paged by `cursor`.
 * `database: false` means the database is down and only files saved meanwhile are listed.
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const scope = await activeScope(p.get("siteUrl"));
  const limit = Number(p.get("limit"));
  try {
    const result = await listLibrary({
      scope,
      kinds: list<LibraryKind>(p.get("kind"), isLibraryKind),
      sources: list<LibrarySource>(p.get("source"), isLibrarySource),
      origins: list<LibraryItem["origin"]>(p.get("origin"), isListedOrigin),
      q: p.get("q"),
      cursor: p.get("cursor"),
      limit: Number.isFinite(limit) && limit > 0 ? Math.min(limit, MAX_LIST_LIMIT) : undefined,
    });
    return NextResponse.json({ scope, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[library] list failed:", (err as Error).message);
    return NextResponse.json({ error: "library_unavailable" }, { status: 500 });
  }
}

/** A table cell as JSON can carry it — anything else (objects, huge strings) is refused. */
function validCell(v: unknown): boolean {
  if (v === null || typeof v === "number" || typeof v === "boolean") return true;
  return typeof v === "string" && v.length <= MAX_CELL_CHARS;
}

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * POST /api/library — keep a file in the Library, filed under the selected property.
 *
 *   A table:  { title, headers: string[], rows: (string|number|boolean|null)[][],
 *               origin?: "export"|"audit"|"chat"|…, sourceKind?, sourceId?, siteUrl? }
 *             written as a CSV by lib/csv (BOM, CRLF, formula-safe), previewed by its first rows.
 *   A file:   { upload: { fileName, mime?, data: <base64> }, title?, origin?, sourceKind?, sourceId?, siteUrl? }
 *             up to 7 MB, in the formats UPLOAD_KIND_BY_EXT lists.
 *
 * → 201 { id, seq, url, rel, deduped, pending, item }. The same bytes already in this property's
 * Library return that item (`deduped`). `pending`: the database is down; the file is kept and
 * gets its #seq when the Library is next listed.
 *
 * JSON only, from this app only (refuseCrossSite): an upload is base64 in the body for that
 * reason — a multipart form is exactly what a page on another site can send without asking.
 * 400 with a `code` for a body that cannot be a Library file, 413 when it is too big.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const declared = Number(req.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "too_large", message: "That is more than the Library takes in one request (10 MB)." }, { status: 413 });
  }
  let body: Record<string, unknown>;
  try {
    const text = await req.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
      return NextResponse.json({ error: "too_large", message: "That is more than the Library takes in one request (10 MB)." }, { status: 413 });
    }
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const siteUrl = typeof body.siteUrl === "string" && body.siteUrl.trim() ? body.siteUrl.trim().slice(0, 300) : null;
  const scope = await activeScope(siteUrl);
  const property = siteUrl ?? (await selectedPropertyFromCookie());
  const origin = body.origin === undefined ? undefined : isLibraryOrigin(body.origin) ? (body.origin as LibraryOrigin) : null;
  if (origin === null) return NextResponse.json({ error: "bad_origin" }, { status: 400 });
  const sourceKind = typeof body.sourceKind === "string" ? body.sourceKind : null;
  const sourceId = typeof body.sourceId === "string" ? body.sourceId : null;
  const title = typeof body.title === "string" ? body.title : "";

  try {
    let saved: RegisteredLibraryFile;
    if (body.upload !== undefined) {
      const up = body.upload as Record<string, unknown> | null;
      const fileName = typeof up?.fileName === "string" ? up.fileName.trim().slice(0, 255) : "";
      const ext = /\.([A-Za-z0-9]{1,10})$/.exec(fileName)?.[1]?.toLowerCase() ?? "";
      const kind = UPLOAD_KIND_BY_EXT[ext];
      if (!fileName || !kind) {
        return NextResponse.json(
          { error: "unsupported_type", message: "The Library keeps PDF, CSV, ZIP, images, Markdown, HTML and documents." },
          { status: 415 },
        );
      }
      let data = typeof up?.data === "string" ? up.data : "";
      data = data.replace(/^data:[^;,]*;base64,/, "").replace(/\s+/g, "");
      if (!data || !BASE64_RE.test(data)) return NextResponse.json({ error: "bad_upload" }, { status: 400 });
      // Checked before decoding: the decoded size is three quarters of the text.
      if (Math.floor((data.length * 3) / 4) > MAX_UPLOAD_BYTES + 3) {
        return NextResponse.json({ error: "too_large", message: "Files up to 7 MB can be added to the Library." }, { status: 413 });
      }
      const buf = Buffer.from(data, "base64");
      if (!buf.length) return NextResponse.json({ error: "empty" }, { status: 400 });
      if (buf.length > MAX_UPLOAD_BYTES) {
        return NextResponse.json({ error: "too_large", message: "Files up to 7 MB can be added to the Library." }, { status: 413 });
      }
      saved = await registerLibraryUpload({
        buf,
        fileName: `upload.${extFor(fileName, null, kind)}`,
        mime: typeof up?.mime === "string" ? up.mime : null,
        kind,
        title: title || fileName,
        origin: origin ?? "upload",
        sourceKind,
        sourceId,
        scope,
        property,
      });
    } else {
      const headers = body.headers;
      const rows = body.rows;
      if (!Array.isArray(headers) || !headers.length || headers.length > MAX_COLUMNS || !headers.every((h) => typeof h === "string" && h.length <= 1000)) {
        return NextResponse.json({ error: "bad_headers", message: `Send 1–${MAX_COLUMNS} column names.` }, { status: 400 });
      }
      if (!Array.isArray(rows) || rows.length > MAX_ROWS) {
        return NextResponse.json({ error: "bad_rows", message: `Send up to ${MAX_ROWS.toLocaleString("en")} rows.` }, { status: 400 });
      }
      for (const row of rows) {
        if (!Array.isArray(row) || row.length > MAX_COLUMNS || !row.every(validCell)) {
          return NextResponse.json({ error: "bad_rows", message: "Every row must be a list of text, numbers or blanks." }, { status: 400 });
        }
      }
      saved = await registerLibraryCsv({
        title: title || "Table export",
        headers: headers as string[],
        rows: rows as unknown[][],
        origin: origin ?? "export",
        sourceKind,
        sourceId,
        scope,
        property,
      });
    }
    return NextResponse.json(
      {
        id: saved.id,
        seq: saved.seq,
        url: saved.url,
        rel: saved.rel,
        deduped: saved.deduped,
        pending: saved.pending,
        item: saved.item,
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof LibraryError) return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
    console.error("[library] save failed:", (err as Error).message);
    return NextResponse.json({ error: "library_save_failed" }, { status: 500 });
  }
}
