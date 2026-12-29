/**
 * The Library's index: registering files, listing everything, deleting.
 *
 * One entry point for every producer — registerLibraryFile (and registerLibraryCsv on top of it):
 * an audit's PDF or CSV pack, a report table saved from its Export menu, a chat deliverable, an
 * upload. It writes the bytes (./files), adds a library_items row, and hands back the item with
 * its #seq and the URL that serves it. Background producers (an agent finishing an audit) must
 * pass the `scope` they captured when they started; inside a request it defaults to the
 * property selected in the header, like saveHistory.
 *
 * Degrades like every store here, because pg() can be null:
 *   - register still writes the file and returns a working URL, with a sidecar entry
 *     (./files) standing in for the row; the next list with the database up indexes it.
 *   - list returns the sidecar entries alone, flagged `pending`, with `database: false`.
 *   - delete without a database can drop a pending entry, never a file a row might still use.
 *
 * listLibrary is a read-time UNION of library_items with the tables that already hold the
 * user's other made things — carousels, thumbnail projects, AI Flow canvases, X Master files
 * — so those appear without being copied and vanish when deleted on their own pages. Their
 * `property` column holds the raw property, so the Brain filter maps the (few) distinct
 * properties to scopes in JS and hands SQL the matching list: one query, paged in SQL.
 *
 * Never SELECTs anything big: previews are capped at registration (a CSV keeps up to 20 rows,
 * within PREVIEW_BUDGET), and the union reads only light columns (a carousel's slide URLs, never
 * its scripts).
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { activeScope } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import { parseCsv, toCsv, type CsvRow } from "@/lib/csv";
import { pg, type Pg } from "@/lib/db/pg";
import {
  deleteLibraryFileIfUnused,
  extFor,
  isStoredFile,
  libraryPath,
  listPendingEntries,
  readSidecar,
  sha256Of,
  writeLibraryFile,
  writeSidecar,
  type PendingLibraryEntry,
} from "./files";
import {
  LIBRARY_MIME,
  LIBRARY_REL_RE,
  isLibraryKind,
  isLibraryOrigin,
  isLibrarySource,
  isListedOrigin,
  libraryFileUrl,
  type LibraryItem,
  type LibraryKind,
  type LibraryList,
  type LibraryOrigin,
  type LibraryPreview,
  type LibrarySource,
} from "./types";

/** The largest file a producer may register. The POST route caps uploads far lower (its body limit). */
export const MAX_LIBRARY_FILE_BYTES = 100 * 1024 * 1024;
/** Previews and meta ride along in every list response; anything bigger than this is not a preview. */
const MAX_SMALL_JSON = 32 * 1024;
const MAX_TITLE = 300;
const MAX_REF = 200;
export const PREVIEW_ROWS = 20;
/** A card cannot show more columns than this, nor a longer cell. */
export const PREVIEW_COLS = 20;
const PREVIEW_CELL = 80;
/**
 * What a CSV preview may weigh as JSON. Under MAX_SMALL_JSON with room to spare, so a wide table
 * keeps fewer rows instead of losing its whole preview: 20 columns of URLs, titles and meta
 * descriptions used to come out as { truncated: true }, with no headers and no row count.
 */
export const PREVIEW_BUDGET = 24 * 1024;
const EXCERPT_CHARS = 600;
/** How much of an uploaded text file is read for its excerpt (the excerpt itself is 600 characters). */
const EXCERPT_SCAN_BYTES = 64 * 1024;
/** #seq is an int4 column: a bigger number cannot name a row, and Postgres throws on it. */
const MAX_SEQ = 2_147_483_647;
export const MAX_LIST_LIMIT = 100;

/** A refusal the routes turn into a status and a code. */
export class LibraryError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface RegisterLibraryInput {
  buf: Uint8Array | string;
  /** The original or wished-for name; only its extension is used (files are named by content). */
  fileName?: string | null;
  mime?: string | null;
  kind: LibraryKind;
  title: string;
  origin: LibraryOrigin;
  /** What it was made from: ("audit", <history id>), ("chat", <conversation id>)… */
  sourceKind?: string | null;
  sourceId?: string | null;
  /** The Brain (or a raw property, folded by brainScopeOf). Omit inside a request for the selected one. */
  scope?: string | null;
  property?: string | null;
  /**
   * Small, by rule. For a PDF, `cover` may be the rel of an image stored with storeLibraryAsset;
   * the card then shows it, and the file is kept as long as this item lives.
   */
  preview?: LibraryPreview | null;
  meta?: Record<string, unknown> | null;
}

export interface RegisteredLibraryFile {
  id: string;
  /** null while the item is pending (registered with the database down). */
  seq: number | null;
  url: string;
  /** Where the file sits under library/ — what a preview `cover` takes. */
  rel: string;
  item: LibraryItem;
  /** The same bytes were already in this Brain's Library: this is that item. */
  deduped: boolean;
  pending: boolean;
}

/* ───────────────────────────── cleaning ───────────────────────────── */

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;

/**
 * Characters that draw nothing but change what a title shows: the bidi embeddings, overrides and
 * isolates (U+202A–U+202E, U+2066–U+2069) — an AI-written or uploaded "report\u202efdp.exe" would
 * read "reportexe.pdf" — and the other invisible format marks (zero-width space, LRM/RLM, the
 * word joiner and invisible operators, the BOM, soft hyphens). Zero-width joiners are kept: emoji
 * sequences and Indic and Persian spelling need them. components/library/format.ts drops the
 * same set when it shows a title saved before this ran.
 */
const INVISIBLE = /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g;

function cleanTitle(title: unknown, fileName?: string | null): string {
  const visible = (s: string) => s.replace(INVISIBLE, "");
  const named = typeof title === "string" ? visible(title) : "";
  const base = named.trim() ? named : visible(String(fileName ?? "")).replace(/\.[A-Za-z0-9]{1,10}$/, "");
  const clean = base.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
  return clean || "Untitled file";
}

function cleanRef(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(CONTROL, "").trim().slice(0, MAX_REF);
  return s || null;
}

function cleanMime(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return s.length <= 100 && /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;\s*charset=[a-z0-9_-]+)?$/.test(s) ? s : null;
}

/**
 * A JSON object no bigger than the cap — previews must stay previews. A table preview over it
 * loses rows from the end first, so its headers and counts survive; anything else over it keeps
 * only its numbers, flags and short strings, marked `truncated`.
 */
function small(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  try {
    let text = JSON.stringify(value, jsonbString);
    if (text.length <= MAX_SMALL_JSON) return JSON.parse(text) as Record<string, unknown>;
    const src = value as Record<string, unknown>;
    if (Array.isArray(src.rows)) {
      const rows = src.rows.slice(0, PREVIEW_ROWS);
      const trimmed = { ...src, rows };
      text = JSON.stringify(trimmed, jsonbString);
      while (rows.length && text.length > MAX_SMALL_JSON) {
        rows.pop();
        text = JSON.stringify(trimmed, jsonbString);
      }
      if (text.length <= MAX_SMALL_JSON) return JSON.parse(text) as Record<string, unknown>;
    }
    const kept: Record<string, unknown> = { truncated: true };
    let n = 0;
    for (const [k, v] of Object.entries(src)) {
      if (n >= 20) break;
      if ((typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean" || (typeof v === "string" && v.length <= 300)) {
        kept[k] = jsonbString(k, v);
        n++;
      }
    }
    return kept;
  } catch {
    return {};
  }
}

/**
 * A JSON.stringify replacer for strings jsonb can hold. A NUL ("unsupported Unicode escape
 * sequence") or a lone UTF-16 half ("invalid input syntax for type json") fails the whole INSERT,
 * and the item then sat in a sidecar no later pass could index. As lib/planner/store jsonbSafe.
 */
function jsonbString(_key: string, v: unknown): unknown {
  if (typeof v !== "string") return v;
  // eslint-disable-next-line no-control-regex
  return v.replace(/\u0000/g, "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\uFFFD");
}

/** At most `n` characters, never cutting an emoji in half (a lone half is what jsonb refuses). */
const clip = (v: unknown, n = PREVIEW_CELL): string => {
  const s = v === null || v === undefined ? "" : typeof v === "number" && !Number.isFinite(v) ? "" : String(v);
  if (s.length <= n) return s;
  let end = n - 1;
  const last = s.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${s.slice(0, end)}…`;
};

/**
 * A CSV card: the header, the first rows (up to 20, as many as fit PREVIEW_BUDGET), cells and
 * columns clipped, and how big the whole table is. Headers, rowCount and columnCount always
 * survive — even 20 headers clipped to 80 characters, every one escaped, stay far under budget.
 */
export function csvPreview(headers: unknown[], rows: unknown[][]): LibraryPreview {
  const preview = {
    headers: headers.slice(0, PREVIEW_COLS).map((h) => clip(h)),
    rows: rows.slice(0, PREVIEW_ROWS).map((r) => (Array.isArray(r) ? r : []).slice(0, PREVIEW_COLS).map((c) => clip(c))),
    rowCount: rows.length,
    columnCount: headers.length,
  };
  while (preview.rows.length && JSON.stringify(preview).length > PREVIEW_BUDGET) preview.rows.pop();
  return preview;
}

/**
 * The visible text of an HTML file, for its excerpt. Every pass is linear: the file is an upload,
 * and `/<[^>]*>/` rescans to the end from every "<" with no ">" after it — a 96 KB file of "<"
 * held Node's one thread (every route) for 4.5 seconds. Script and style bodies are skipped by
 * searching forward for their end tag once; an unclosed one runs to the end, as a browser reads it.
 */
export function htmlText(html: string): string {
  const open = /<(script|style)\b/gi;
  let out = "";
  let i = 0;
  for (;;) {
    open.lastIndex = i;
    const m = open.exec(html);
    if (!m) {
      out += html.slice(i);
      break;
    }
    out += `${html.slice(i, m.index)} `;
    const close = new RegExp(`</${m[1]}\\b[^<>]*>`, "gi");
    close.lastIndex = open.lastIndex;
    if (!close.exec(html)) break;
    i = close.lastIndex;
  }
  return out
    .replace(/<[^<>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** What a card can show of an uploaded file without opening it. */
function previewOfUpload(buf: Uint8Array, kind: LibraryKind, ext: string): LibraryPreview {
  const text = (max: number) => Buffer.from(buf.subarray(0, max)).toString("utf8");
  if (kind === "csv" && ext !== "tsv") {
    const parsed = parseCsv(Buffer.from(buf).toString("utf8"), { maxRows: PREVIEW_ROWS });
    return { ...csvPreview(parsed.headers, parsed.rows), rowCount: parsed.rowCount };
  }
  if (kind === "md" || (kind === "doc" && (ext === "txt" || ext === "json"))) {
    return { excerpt: clip(text(EXCERPT_SCAN_BYTES).replace(/\s+/g, " ").trim(), EXCERPT_CHARS) };
  }
  if (kind === "html") return { excerpt: clip(htmlText(text(EXCERPT_SCAN_BYTES)), EXCERPT_CHARS) };
  return {};
}

/** A preview's `cover`, kept only when it is a Library rel; its URL rides along for the card. */
function withCover(preview: Record<string, unknown>): Record<string, unknown> {
  const out = { ...preview };
  delete out.coverUrl;
  if (typeof out.cover === "string" && LIBRARY_REL_RE.test(out.cover)) {
    // As a `name=` URL so Storage & cleanup (lib/cleanup/refs) sees the cover as in use.
    out.coverUrl = libraryFileUrl(out.cover);
  } else {
    delete out.cover;
  }
  return out;
}

/* ───────────────────────────── rows ───────────────────────────── */

const LIB_COLS =
  "id, seq, scope, property, kind, title, origin, source_kind, source_id, file_name, rel_path, mime, bytes, sha256, preview, meta, status, pinned, created_at, updated_at";

type Row = Record<string, unknown>;

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : v == null ? "" : String(v));
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

function extOf(name: string | null): string {
  return /\.([a-z0-9]{1,8})$/.exec(name ?? "")?.[1] ?? "";
}

/** A library_items row (or a union row of any source) as the API shape. */
function toItem(r: Row): LibraryItem {
  const source = (isLibrarySource(r.source) ? r.source : "library") as LibrarySource;
  const id = String(r.id);
  const rel = strOrNull(r.rel_path);
  const fileName = strOrNull(r.file_name);
  const preview = obj(r.preview);
  const url = rel && (source === "library" || source === "x-asset") ? libraryFileUrl(rel, source === "library" ? { id } : {}) : null;
  const kind = (isLibraryKind(r.kind) ? r.kind : "doc") as LibraryKind;
  const property = strOrNull(r.property);
  const cover =
    strOrNull(r.cover) ??
    (typeof preview.coverUrl === "string" ? preview.coverUrl : null) ??
    (kind === "image" && url ? url : null);
  return {
    key: `${source}:${id}`,
    source,
    id,
    seq: numOrNull(r.seq),
    // Live views keep the raw property; their Brain is worked out the same way as everywhere else.
    scope: source === "library" ? String(r.scope ?? "") : brainScopeOf(property ?? ""),
    property,
    kind,
    title: String(r.title ?? ""),
    origin: (strOrNull(r.origin) ?? "upload") as LibraryItem["origin"],
    sourceKind: strOrNull(r.source_kind),
    sourceId: strOrNull(r.source_id),
    fileName,
    // By extension first, as the file route serves it: a row saved with a client's claimed type
    // (before register stopped keeping one) must not steer a renderer either.
    mime: (fileName ? LIBRARY_MIME[extOf(fileName)] : undefined) ?? strOrNull(r.mime),
    bytes: numOrNull(r.bytes),
    url,
    href: strOrNull(r.href),
    cover,
    preview,
    meta: obj(r.meta),
    status: String(r.status ?? "ready"),
    pinned: r.pinned === true,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at ?? r.created_at),
  };
}

function pendingToItem(e: PendingLibraryEntry): LibraryItem {
  return {
    ...toItem({
      source: "library",
      id: e.id,
      seq: null,
      scope: e.scope,
      property: e.property,
      kind: e.kind,
      title: e.title,
      origin: e.origin,
      source_kind: e.sourceKind,
      source_id: e.sourceId,
      file_name: e.fileName,
      rel_path: e.relPath,
      mime: e.mime,
      bytes: e.bytes,
      preview: e.preview,
      meta: e.meta,
      status: "ready",
      pinned: false,
      created_at: e.createdAt,
      updated_at: e.createdAt,
    }),
    pending: true,
  };
}

/* ───────────────────────────── register ───────────────────────────── */

/**
 * Store a file in the Library and index it. Throws LibraryError for input that cannot be a
 * Library file (empty, too big, unknown kind or origin); a database failure never throws — the
 * file is kept and indexed later (see the header).
 */
export async function registerLibraryFile(input: RegisterLibraryInput): Promise<RegisteredLibraryFile> {
  const buf = typeof input.buf === "string" ? Buffer.from(input.buf, "utf8") : Buffer.from(input.buf);
  if (!isLibraryKind(input.kind)) throw new LibraryError("bad_kind", "That is not a kind of file the Library keeps.");
  if (!isLibraryOrigin(input.origin)) throw new LibraryError("bad_origin", "Unknown origin for a Library file.");
  if (!buf.length) throw new LibraryError("empty", "The file is empty.");
  if (buf.length > MAX_LIBRARY_FILE_BYTES) throw new LibraryError("too_large", "That file is too large for the Library.", 413);

  const ext = extFor(input.fileName, input.mime, input.kind);
  // The extension decides, as it does when the file is served: a claimed type is only kept for an
  // extension the Library has no type for. A .png sent as "text/html" used to be listed as HTML.
  const mime = LIBRARY_MIME[ext] ?? cleanMime(input.mime) ?? "application/octet-stream";
  const scope = input.scope != null ? brainScopeOf(input.scope) : await activeScope().catch(() => "");
  const title = cleanTitle(input.title, input.fileName);
  const preview = withCover(small(input.preview));
  const meta = small(input.meta);
  const sourceKind = cleanRef(input.sourceKind);
  const sourceId = cleanRef(input.sourceId);
  const property = typeof input.property === "string" ? input.property.replace(CONTROL, "").trim().slice(0, 300) || null : null;
  const sha = sha256Of(buf);
  const fileName = `${sha}.${ext}`;

  const db = await pg();
  if (db) {
    try {
      await indexPending(db);
      // The same bytes already in this Brain's Library: hand that item back (an agent retrying,
      // a double click). Its file is put back if something removed it.
      const existing = await db.query<Row>(
        `SELECT ${LIB_COLS} FROM library_items WHERE scope = $1 AND sha256 = $2 AND deleted_at IS NULL LIMIT 1`,
        [scope, sha],
      );
      const found = existing.rows[0];
      if (found) {
        const rel = String(found.rel_path);
        await ensureStored(buf, rel, ext);
        // Only while it is still live: a delete that got there first leaves nothing to hand back
        // (it used to return the item being deleted, a dead id and URL), and this registration
        // makes a new item below instead.
        const touched = await db.query(
          "UPDATE library_items SET updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id",
          [found.id],
        );
        if (touched.rows.length) {
          const item = toItem({ ...found, source: "library" });
          return { id: item.id, seq: item.seq, url: item.url as string, rel, item, deduped: true, pending: false };
        }
      }
      // A copy may already be on disk for another Brain (or a deleted item whose file is shared).
      const known = await db.query<{ rel_path: string }>(
        "SELECT rel_path FROM library_items WHERE sha256 = $1 AND file_name = $2 ORDER BY (deleted_at IS NULL) DESC, created_at DESC LIMIT 1",
        [sha, fileName],
      );
      const stored = await writeLibraryFile(buf, ext, { reuse: known.rows[0]?.rel_path ?? null });
      const id = randomUUID();
      const { rows } = await db.query<Row>(
        `INSERT INTO library_items
           (id, scope, property, kind, title, origin, source_kind, source_id, file_name, rel_path, url, mime, bytes, sha256, preview, meta)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb)
         ON CONFLICT (scope, sha256) WHERE deleted_at IS NULL DO UPDATE SET updated_at = now()
         RETURNING ${LIB_COLS}, (xmax = 0) AS inserted`,
        [
          id,
          scope,
          property,
          input.kind,
          title,
          input.origin,
          sourceKind,
          sourceId,
          stored.fileName,
          stored.rel,
          libraryFileUrl(stored.rel),
          mime,
          buf.length,
          sha,
          JSON.stringify(preview),
          JSON.stringify(meta),
        ],
      );
      const row = rows[0];
      if (row) {
        const rel = String(row.rel_path);
        // writeLibraryFile may have found the file on disk just before a delete of another item
        // on these bytes checked for live rows (this one was not in yet) and removed it. The row
        // is in now, so nothing removes the file after this: put it back if it went.
        await ensureStored(buf, rel, ext);
        const item = toItem({ ...row, source: "library" });
        return {
          id: item.id,
          seq: item.seq,
          url: item.url as string,
          rel,
          item,
          deduped: row.inserted === false,
          pending: false,
        };
      }
    } catch (err) {
      if (err instanceof LibraryError) throw err;
      console.error("[library] register fell back to a sidecar:", (err as Error).message);
    }
  }

  // No database (or it failed): the file still lands, and a sidecar entry stands in for the row.
  const stored = await writeLibraryFile(buf, ext, { searchDisk: true });
  const entries = await readSidecar(sha);
  const same = entries.find((e) => e.scope === scope);
  if (same) {
    await ensureStored(buf, same.relPath, ext);
    const item = pendingToItem(same);
    return { id: same.id, seq: null, url: item.url as string, rel: same.relPath, item, deduped: true, pending: true };
  }
  const entry: PendingLibraryEntry = {
    id: randomUUID(),
    scope,
    property,
    kind: input.kind,
    title,
    origin: input.origin,
    sourceKind,
    sourceId,
    fileName: stored.fileName,
    relPath: stored.rel,
    mime,
    bytes: buf.length,
    sha256: sha,
    preview,
    meta,
    createdAt: new Date().toISOString(),
  };
  await writeSidecar(sha, [...entries, entry]);
  // Same gap as above, with the sidecar standing in for the row: a delete that looked before it
  // was written may have removed the file.
  await ensureStored(buf, entry.relPath, ext);
  const item = pendingToItem(entry);
  return { id: entry.id, seq: null, url: item.url as string, rel: entry.relPath, item, deduped: false, pending: true };
}

/** The bytes back at `rel` when its file is missing (a row or sidecar already names it). */
async function ensureStored(buf: Buffer, rel: string, ext: string): Promise<void> {
  const abs = libraryPath(rel);
  if (abs && !(await isStoredFile(abs))) await writeLibraryFile(buf, extOf(rel) || ext, { at: rel });
}

/**
 * A table as a CSV in the Library: written by lib/csv (BOM, CRLF, formula-safe), previewed by
 * its first rows (csvPreview). What "Save to Library" and server-side CSV deliverables call.
 */
export async function registerLibraryCsv(input: {
  title: string;
  headers: unknown[];
  rows: unknown[][];
  origin?: LibraryOrigin;
  sourceKind?: string | null;
  sourceId?: string | null;
  scope?: string | null;
  property?: string | null;
  meta?: Record<string, unknown> | null;
}): Promise<RegisteredLibraryFile> {
  const headers = input.headers.map((h) => (h === null || h === undefined ? "" : String(h)));
  const rows = input.rows as CsvRow[];
  const title = cleanTitle(input.title);
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "table";
  return registerLibraryFile({
    buf: toCsv(headers, rows),
    fileName: `${slug}.csv`,
    mime: "text/csv; charset=utf-8",
    kind: "csv",
    title,
    origin: input.origin ?? "export",
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    scope: input.scope,
    property: input.property,
    preview: csvPreview(headers, rows),
    meta: input.meta,
  });
}

/** An uploaded file, previewed from its own bytes. The route has already checked type and size. */
export async function registerLibraryUpload(input: {
  buf: Uint8Array;
  fileName: string;
  mime?: string | null;
  kind: LibraryKind;
  title?: string | null;
  origin?: LibraryOrigin;
  sourceKind?: string | null;
  sourceId?: string | null;
  scope?: string | null;
  property?: string | null;
}): Promise<RegisteredLibraryFile> {
  const ext = extFor(input.fileName, input.mime, input.kind);
  return registerLibraryFile({
    buf: input.buf,
    fileName: input.fileName,
    mime: input.mime,
    kind: input.kind,
    title: input.title || input.fileName,
    origin: input.origin ?? "upload",
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    scope: input.scope,
    property: input.property,
    preview: previewOfUpload(input.buf, input.kind, ext),
  });
}

/**
 * Store a file WITHOUT making it a Library item — a PDF's cover image, say. Reference its `rel`
 * from an item's preview.cover straight away: a file nothing references is an unused file, which
 * Storage & cleanup may remove after a day.
 */
export async function storeLibraryAsset(
  buf: Uint8Array,
  opts: { fileName?: string | null; mime?: string | null; kind?: LibraryKind } = {},
): Promise<{ rel: string; url: string }> {
  if (!buf.length) throw new LibraryError("empty", "The file is empty.");
  if (buf.length > MAX_LIBRARY_FILE_BYTES) throw new LibraryError("too_large", "That file is too large for the Library.", 413);
  const stored = await writeLibraryFile(buf, extFor(opts.fileName, opts.mime, opts.kind ?? "image"), { searchDisk: true });
  return { rel: stored.rel, url: libraryFileUrl(stored.rel) };
}

/* ───────────────────────────── pending sidecars ───────────────────────────── */

const g = globalThis as typeof globalThis & { __seofyLibraryIndexing?: Promise<number> | null };

/**
 * Fold sidecar entries into library_items, then drop each sidecar whose entries all landed.
 * An entry whose bytes are already a live item in its Brain is skipped by the conflict rule;
 * its URL keeps working (same file). One pass at a time; callers share a running one.
 */
export async function indexPending(db: Pg): Promise<number> {
  if (g.__seofyLibraryIndexing) return g.__seofyLibraryIndexing;
  const run = (async () => {
    const entries = await listPendingEntries();
    if (!entries.length) return 0;
    const bySha = new Map<string, PendingLibraryEntry[]>();
    for (const e of entries) bySha.set(e.sha256, [...(bySha.get(e.sha256) ?? []), e]);
    let indexed = 0;
    for (const [sha, list] of bySha) {
      let ok = true;
      for (const e of list) {
        if (!isLibraryKind(e.kind) || !isLibraryOrigin(e.origin)) continue;
        try {
          const res = await db.query(
            `INSERT INTO library_items
               (id, scope, property, kind, title, origin, source_kind, source_id, file_name, rel_path, url, mime, bytes, sha256, preview, meta, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,$17,$17)
             ON CONFLICT DO NOTHING`,
            [
              e.id,
              brainScopeOf(e.scope),
              e.property,
              e.kind,
              cleanTitle(e.title),
              e.origin,
              cleanRef(e.sourceKind),
              cleanRef(e.sourceId),
              e.fileName,
              e.relPath,
              libraryFileUrl(e.relPath),
              LIBRARY_MIME[extOf(e.fileName)] ?? cleanMime(e.mime) ?? "application/octet-stream",
              Math.max(0, Math.floor(e.bytes)),
              e.sha256,
              JSON.stringify(withCover(small(e.preview))),
              JSON.stringify(small(e.meta)),
              e.createdAt,
            ],
          );
          indexed += res.rowCount ?? 0;
        } catch (err) {
          ok = false;
          console.error("[library] could not index a pending file:", (err as Error).message);
        }
      }
      if (ok) await writeSidecar(sha, []).catch(() => undefined);
    }
    return indexed;
  })();
  g.__seofyLibraryIndexing = run;
  try {
    return await run;
  } catch {
    return 0;
  } finally {
    g.__seofyLibraryIndexing = null;
  }
}

/* ───────────────────────────── list ───────────────────────────── */

export interface ListLibraryOptions {
  /** The Brain to list ("" = General). null = every Brain — server code only, never a route. */
  scope: string | null;
  kinds?: LibraryKind[] | null;
  sources?: LibrarySource[] | null;
  /**
   * What made it: a registered file's origin, a live view's own ("carousel", "thumbnail", "flow",
   * "upload" for X Master). The Carousels tab asks for "carousel": the decks and their PDFs.
   */
  origins?: LibraryItem["origin"][] | null;
  /** Matched against titles, case-insensitively. */
  q?: string | null;
  cursor?: string | null;
  limit?: number;
}

type Cursor = [ts: string, key: string];

function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

function decodeCursor(raw: string | null | undefined): Cursor | null {
  if (!raw || raw.length > 1000) return null;
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (
      Array.isArray(v) &&
      v.length === 2 &&
      typeof v[0] === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(v[0]) &&
      typeof v[1] === "string" &&
      v[1].length <= 200
    ) {
      return [v[0], v[1]];
    }
  } catch {
    // an unreadable cursor is the first page
  }
  return null;
}

/** Raw properties (as the union tables store them) that belong to `scope`. */
async function propertiesIn(db: Pg, scope: string): Promise<string[]> {
  const { rows } = await db.query<{ property: string }>(
    `SELECT DISTINCT property FROM (
       SELECT property FROM carousels UNION ALL SELECT property FROM thumb_projects
       UNION ALL SELECT property FROM flows UNION ALL SELECT property FROM x_assets
     ) p WHERE property IS NOT NULL`,
  );
  return rows.map((r) => r.property).filter((p) => brainScopeOf(p) === scope);
}

const ORDER_KEY = "(u.source || ':' || u.id)";

async function queryList(db: Pg, opts: ListLibraryOptions, limit: number, union: boolean): Promise<Row[]> {
  const params: unknown[] = [];
  const p = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };
  const libWhere = ["l.deleted_at IS NULL"];
  if (opts.scope !== null) libWhere.push(`l.scope = ${p(opts.scope)}`);
  const branches = [
    `SELECT 'library'::text AS source, l.id::text AS id, l.seq::int AS seq, l.scope AS scope, l.property AS property,
            l.kind AS kind, l.title AS title, l.origin AS origin, l.source_kind AS source_kind, l.source_id AS source_id,
            l.file_name AS file_name, l.rel_path AS rel_path, l.mime AS mime, l.bytes::bigint AS bytes,
            NULL::text AS cover, NULL::text AS href, l.preview AS preview, l.meta AS meta, l.status AS status,
            l.pinned AS pinned, l.created_at AS created_at, l.updated_at AS updated_at, l.created_at AS ts
       FROM library_items l WHERE ${libWhere.join(" AND ")}`,
  ];

  if (union) {
    // Which raw properties are this Brain's. NULL is "nothing selected" = General.
    let owned = (_col: string): string => "TRUE";
    if (opts.scope !== null) {
      const props = p(await propertiesIn(db, opts.scope));
      const general = opts.scope === "";
      owned = (col) => (general ? `(${col} = ANY(${props}::text[]) OR ${col} IS NULL)` : `${col} = ANY(${props}::text[])`);
    }
    // Image collections: the painted slides / variants only (an unpainted carousel is a script,
    // not a file), as app URLs — a data: URI would put megabytes into a list response.
    branches.push(
      `SELECT 'carousel', c.id::text, c.seq::int, NULL::text, c.property, 'image', c.title, 'carousel', 'carousel', c.id::text,
              NULL::text, NULL::text, NULL::text, NULL::bigint, img.cover, '/ai/carousels/' || c.seq,
              jsonb_build_object('images', img.images, 'count', img.n), '{}'::jsonb, 'ready', false,
              c.created_at, c.updated_at, c.updated_at
         FROM carousels c
         CROSS JOIN LATERAL (
           SELECT (array_agg(s.v->>'imageUrl' ORDER BY s.o))[1] AS cover,
                  to_jsonb((array_agg(s.v->>'imageUrl' ORDER BY s.o))[1:6]) AS images,
                  count(*)::int AS n
             FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.slides) = 'array' THEN c.slides ELSE '[]'::jsonb END)
                  WITH ORDINALITY AS s(v, o)
            WHERE COALESCE(s.v->>'imageUrl', '') <> '' AND left(s.v->>'imageUrl', 5) <> 'data:'
         ) img
        WHERE img.n > 0 AND ${owned("c.property")}`,
      `SELECT 'thumbnail', t.id::text, t.seq::int, NULL::text, t.property, 'image',
              COALESCE(NULLIF(t.title, ''), 'Untitled thumbnail'), 'thumbnail', 'thumbnail', t.id::text,
              NULL::text, NULL::text, NULL::text, NULL::bigint, img.cover, '/ai/thumbnails/' || t.id::text,
              jsonb_build_object('images', img.images, 'count', img.n), '{}'::jsonb, COALESCE(t.status, 'ready'), false,
              t.created_at, t.updated_at, t.updated_at
         FROM thumb_projects t
         CROSS JOIN LATERAL (
           SELECT (array_agg(v.image_url ORDER BY v.idx, v.created_at))[1] AS cover,
                  to_jsonb((array_agg(v.image_url ORDER BY v.idx, v.created_at))[1:6]) AS images,
                  count(*)::int AS n
             FROM thumb_variants v
            WHERE v.project_id = t.id AND v.image_url <> '' AND left(v.image_url, 5) <> 'data:'
         ) img
        WHERE img.n > 0 AND ${owned("t.property")}`,
      `SELECT 'flow', f.id::text, f.seq::int, NULL::text, f.property, 'doc', f.name, 'flow', 'flow', f.id::text,
              NULL::text, NULL::text, NULL::text, NULL::bigint, NULL::text, '/flow/' || f.seq,
              '{}'::jsonb, '{}'::jsonb, 'ready', false, f.created_at, f.updated_at, f.updated_at
         FROM flows f WHERE ${owned("f.property")}`,
      // Only X Master files that are files (not URLs or pasted text), in the kinds the Library has.
      `SELECT 'x-asset', a.id::text, a.seq::int, NULL::text, a.property,
              CASE WHEN a.kind = 'image' THEN 'image' WHEN a.kind = 'pdf' THEN 'pdf'
                   WHEN a.file_name LIKE '%.csv' OR a.file_name LIKE '%.tsv' THEN 'csv'
                   WHEN a.file_name LIKE '%.md' OR a.file_name LIKE '%.markdown' THEN 'md'
                   WHEN a.file_name LIKE '%.html' OR a.file_name LIKE '%.htm' THEN 'html'
                   ELSE 'doc' END,
              COALESCE(NULLIF(a.label, ''), a.file_name), 'upload', 'x-asset', a.id::text,
              a.file_name, 'x/' || a.file_name, NULL::text, a.bytes::bigint, NULL::text, NULL::text,
              '{}'::jsonb, '{}'::jsonb, a.status, false, a.created_at, a.updated_at, a.created_at
         FROM x_assets a
        WHERE a.file_name ~ '^[a-f0-9]{64}[.][a-z0-9]{1,8}$' AND a.kind IN ('image', 'pdf', 'doc', 'text')
          AND ${owned("a.property")}`,
    );
  }

  const where: string[] = [];
  if (opts.kinds?.length) where.push(`u.kind = ANY(${p(opts.kinds)}::text[])`);
  if (opts.sources?.length) where.push(`u.source = ANY(${p(opts.sources)}::text[])`);
  if (opts.origins?.length) where.push(`u.origin = ANY(${p(opts.origins)}::text[])`);
  const q = (opts.q ?? "").trim().slice(0, 200);
  if (q) where.push(`strpos(lower(u.title), lower(${p(q)})) > 0`);
  const cursor = decodeCursor(opts.cursor);
  if (cursor) where.push(`(u.ts, ${ORDER_KEY}) < (${p(cursor[0])}::timestamptz, ${p(cursor[1])})`);

  const { rows } = await db.query<Row>(
    `SELECT u.*, to_char(u.ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ts_key, ${ORDER_KEY} AS order_key
       FROM (${branches.join("\nUNION ALL\n")}) u
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY u.ts DESC, ${ORDER_KEY} DESC
      LIMIT ${p(limit + 1)}`,
    params,
  );
  return rows;
}

/** Pending entries filtered and paged the same way, for when there is no database. */
function listPendingOnly(entries: PendingLibraryEntry[], opts: ListLibraryOptions, limit: number): LibraryList {
  const q = (opts.q ?? "").trim().toLowerCase();
  const cursor = decodeCursor(opts.cursor);
  const keyed = entries
    .map((e) => ({ item: pendingToItem(e), ts: new Date(e.createdAt).toISOString().replace(/Z$/, "000Z") }))
    .filter(({ item }) => opts.scope === null || item.scope === opts.scope)
    .filter(({ item }) => !opts.kinds?.length || opts.kinds.includes(item.kind))
    .filter(({ item }) => !opts.sources?.length || opts.sources.includes("library"))
    .filter(({ item }) => !opts.origins?.length || opts.origins.includes(item.origin))
    .filter(({ item }) => !q || item.title.toLowerCase().includes(q))
    .sort((a, b) => (a.ts === b.ts ? (a.item.key < b.item.key ? 1 : -1) : a.ts < b.ts ? 1 : -1))
    .filter(({ item, ts }) => !cursor || ts < cursor[0] || (ts === cursor[0] && item.key < cursor[1]));
  const page = keyed.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((k) => k.item),
    nextCursor: keyed.length > limit && last ? encodeCursor([last.ts, last.item.key]) : null,
    database: false,
  };
}

/**
 * The Library, newest first: registered files plus the live views (see the header), one Brain at
 * a time. Paged by an opaque cursor. Indexes pending sidecars first when the database is up.
 */
export async function listLibrary(opts: ListLibraryOptions): Promise<LibraryList> {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 40) || 40, 1), MAX_LIST_LIMIT);
  const kinds = (opts.kinds ?? []).filter(isLibraryKind);
  const sources = (opts.sources ?? []).filter(isLibrarySource);
  const origins = (opts.origins ?? []).filter(isListedOrigin);
  const clean: ListLibraryOptions = { ...opts, kinds, sources, origins };
  const db = await pg();
  if (!db) return listPendingOnly(await listPendingEntries(), clean, limit);

  await indexPending(db).catch(() => 0);
  let rows: Row[];
  try {
    rows = await queryList(db, clean, limit, true);
  } catch (err) {
    // One of the other tables is unusable: the Library's own files still list.
    console.error("[library] union list failed, listing Library files only:", (err as Error).message);
    rows = sources.length && !sources.includes("library") ? [] : await queryList(db, { ...clean, sources: [] }, limit, false);
  }
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(toItem),
    nextCursor: more && last ? encodeCursor([String(last.ts_key), String(last.order_key)]) : null,
    database: true,
  };
}

/* ───────────────────────────── one item ───────────────────────────── */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "12" → by #seq, a uuid → by id; anything else matches nothing. A #seq past int4 is nothing too:
 * Postgres throws on it ("out of range for type integer"), which made DELETE a 500 where GET
 * answered 404.
 */
function idClause(idOrSeq: string, param: string): { sql: string; value: unknown } | null {
  if (/^\d{1,12}$/.test(idOrSeq)) {
    const seq = Number(idOrSeq);
    return seq >= 1 && seq <= MAX_SEQ ? { sql: `seq = ${param}`, value: seq } : null;
  }
  if (UUID_RE.test(idOrSeq)) return { sql: `id = ${param}::uuid`, value: idOrSeq.toLowerCase() };
  return null;
}

/** One registered file (by uuid or #seq) in `scope`, or null. Pending entries count, by uuid. */
export async function getLibraryItem(idOrSeq: string, scope: string | null): Promise<LibraryItem | null> {
  const clause = idClause(String(idOrSeq ?? ""), "$1");
  if (!clause) return null;
  const db = await pg();
  if (db) {
    await indexPending(db).catch(() => 0);
    try {
      const { rows } = await db.query<Row>(
        `SELECT ${LIB_COLS} FROM library_items WHERE ${clause.sql} AND deleted_at IS NULL${scope !== null ? " AND scope = $2" : ""}`,
        scope !== null ? [clause.value, scope] : [clause.value],
      );
      return rows[0] ? toItem({ ...rows[0], source: "library" }) : null;
    } catch {
      return null;
    }
  }
  const entry = (await listPendingEntries()).find((e) => e.id === String(idOrSeq).toLowerCase());
  return entry && (scope === null || entry.scope === scope) ? pendingToItem(entry) : null;
}

/**
 * Delete a registered file from the Library: the row is kept as a tombstone (deleted_at), its
 * file — and its cover image — removed once no live item uses them. Only Library files: a
 * carousel, flow or thumbnail is deleted on its own page. Without a database only a pending entry
 * can go, and its file stays (a row the database holds might share it — never guess).
 */
export async function deleteLibraryItem(
  idOrSeq: string,
  scope: string | null,
): Promise<{ ok: boolean; fileRemoved: boolean }> {
  const clause = idClause(String(idOrSeq ?? ""), "$1");
  if (!clause) return { ok: false, fileRemoved: false };
  const db = await pg();
  if (!db) {
    const entry = (await listPendingEntries()).find((e) => e.id === String(idOrSeq).toLowerCase());
    if (!entry || (scope !== null && entry.scope !== scope)) return { ok: false, fileRemoved: false };
    const rest = (await readSidecar(entry.sha256)).filter((e) => e.id !== entry.id);
    await writeSidecar(entry.sha256, rest);
    return { ok: true, fileRemoved: false };
  }
  await indexPending(db).catch(() => 0);
  const { rows } = await db.query<{ rel_path: string; cover: string | null }>(
    `UPDATE library_items
        SET deleted_at = now(), updated_at = now(), url = NULL, preview = preview - 'coverUrl'
      WHERE ${clause.sql} AND deleted_at IS NULL${scope !== null ? " AND scope = $2" : ""}
      RETURNING rel_path, preview->>'cover' AS cover`,
    scope !== null ? [clause.value, scope] : [clause.value],
  );
  const row = rows[0];
  if (!row) return { ok: false, fileRemoved: false };
  const fileRemoved = await deleteLibraryFileIfUnused(row.rel_path);
  if (row.cover && LIBRARY_REL_RE.test(row.cover)) await deleteLibraryFileIfUnused(row.cover);
  return { ok: true, fileRemoved };
}
