/**
 * The Library: every file the app made for the user to keep or send, in one place.
 *
 * Two kinds of entry share one shape (LibraryItem):
 *   - "library" rows (table library_items): files generated or saved ON PURPOSE — an audit PDF or
 *     CSV pack, a report table saved from its Export menu, a chat deliverable, an upload. Bytes in
 *     <data>/library/<yyyy-mm>/<sha256>.<ext>, served by GET /api/library/file.
 *   - Live views of objects that already have their own table and page: carousels, thumbnail
 *     projects, AI Flow canvases and X Master files. They are read from those tables when the
 *     Library is listed (lib/library/store), never copied, so deleting one on its own page removes
 *     it here too, and the Library cannot delete them.
 *
 * Pure types and constants: safe to import from client and server.
 */

export const LIBRARY_KINDS = ["pdf", "csv", "zip", "image", "doc", "md", "html"] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

/** What made a registered file. */
export const LIBRARY_ORIGINS = ["audit", "chat", "export", "flow", "brand", "carousel", "upload"] as const;
export type LibraryOrigin = (typeof LIBRARY_ORIGINS)[number];

/** Where a listed entry comes from: a registered file, or a live view of another table. */
export const LIBRARY_SOURCES = ["library", "carousel", "thumbnail", "flow", "x-asset"] as const;
export type LibrarySource = (typeof LIBRARY_SOURCES)[number];

export const isLibraryKind = (v: unknown): v is LibraryKind => (LIBRARY_KINDS as readonly unknown[]).includes(v);
export const isLibraryOrigin = (v: unknown): v is LibraryOrigin => (LIBRARY_ORIGINS as readonly unknown[]).includes(v);
export const isLibrarySource = (v: unknown): v is LibrarySource => (LIBRARY_SOURCES as readonly unknown[]).includes(v);
/** An origin a listed entry can show: a registered file's, or "thumbnail", which only Thumb AI's live view has. */
export const isListedOrigin = (v: unknown): v is LibraryOrigin | "thumbnail" => isLibraryOrigin(v) || v === "thumbnail";

/**
 * What a card shows without opening the file — small by rule (a few KB), so listing never reads
 * a file. Keys by kind:
 *   csv    { headers, rows, rowCount, columnCount }   up to 20 columns and the first 20 rows,
 *          cells clipped to 80 characters, fewer rows when a wide table would pass 24 KB
 *   doc/md { excerpt }
 *   pdf    { pages?, cover? }   cover = an image file name in the Library, when the maker made one
 *   image collections (carousel, thumbnail) { images: up to 6 URLs, count }
 */
export type LibraryPreview = Record<string, unknown>;

export interface LibraryItem {
  /** Unique across sources: "<source>:<id>". Use it for React keys and to tell rows apart. */
  key: string;
  source: LibrarySource;
  /** The row id in its own table (a library_items uuid for source "library"). */
  id: string;
  /** The short number users quote (#12) — the Library's own for registered files, the object's own otherwise. */
  seq: number | null;
  /** The Brain it is filed under; "" = General. */
  scope: string;
  property: string | null;
  kind: LibraryKind;
  title: string;
  origin: LibraryOrigin | "thumbnail";
  /** What it was made from: ("audit", <history id>), ("chat", <conversation id>), ("carousel", <id>)… */
  sourceKind: string | null;
  sourceId: string | null;
  /** The stored file name ("<sha256>.<ext>"), null for entries that are not one file (carousels, flows). */
  fileName: string | null;
  mime: string | null;
  bytes: number | null;
  /** Serves the file (GET /api/library/file), null when there is no single file. */
  url: string | null;
  /** The in-app page that owns it (a carousel, a flow), when there is one. */
  href: string | null;
  /** An image URL for the card (first slide, first variant, the image itself). */
  cover: string | null;
  preview: LibraryPreview;
  meta: Record<string, unknown>;
  status: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  /**
   * Registered while the database was unavailable: the file exists and its URL works, but it has
   * no #seq yet. It is indexed into the database the next time the Library is listed.
   */
  pending?: boolean;
}

export interface LibraryList {
  items: LibraryItem[];
  /** Pass back as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
  /** False when the database was down: only files registered meanwhile are listed. */
  database: boolean;
}

/**
 * `<yyyy-mm>/<sha256>.<ext>` — the only shape a Library file name takes. Anything else that
 * reaches the file route is a traversal attempt, not a typo.
 */
export const LIBRARY_REL_RE = /^\d{4}-(?:0[1-9]|1[0-2])\/[a-f0-9]{64}\.[a-z0-9]{1,8}$/;
/** An X Master file served through the Library: `x/<sha256>.<ext>` (lib/x/assets names). */
export const LIBRARY_X_REL_RE = /^x\/[a-f0-9]{64}\.[a-z0-9]{1,8}$/;

/**
 * The URL that serves a Library (or X Master) file. The name is encoded, like every file URL the
 * app saves. `id` names the item the link belongs to: identical bytes saved twice share one file,
 * and the download should be named after the item that was clicked, not whichever came last.
 */
export function libraryFileUrl(rel: string, opts: { download?: boolean; id?: string } = {}): string {
  return `/api/library/file?name=${encodeURIComponent(rel)}${opts.id ? `&id=${encodeURIComponent(opts.id)}` : ""}${opts.download ? "&download=1" : ""}`;
}

/** Content types by extension. Anything not listed is served as a download (octet-stream). */
export const LIBRARY_MIME: Record<string, string> = {
  pdf: "application/pdf",
  csv: "text/csv; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8",
  zip: "application/zip",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  html: "text/html; charset=utf-8",
  json: "application/json",
  rtf: "application/rtf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Extensions an upload may have, and the kind each one files under. */
export const UPLOAD_KIND_BY_EXT: Record<string, LibraryKind> = {
  pdf: "pdf",
  csv: "csv",
  tsv: "csv",
  zip: "zip",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  avif: "image",
  svg: "image",
  md: "md",
  markdown: "md",
  html: "html",
  htm: "html",
  txt: "doc",
  json: "doc",
  rtf: "doc",
  doc: "doc",
  docx: "doc",
  xlsx: "doc",
  pptx: "doc",
};

/** The extension a file is stored under when its name gives none. */
export const DEFAULT_EXT_BY_KIND: Record<LibraryKind, string> = {
  pdf: "pdf",
  csv: "csv",
  zip: "zip",
  image: "png",
  doc: "txt",
  md: "md",
  html: "html",
};

/** Served with `Content-Security-Policy: sandbox`: formats that can carry script or active content. */
export const SANDBOXED_EXTS = new Set(["svg", "html", "htm", "xhtml", "xml", "pdf"]);
