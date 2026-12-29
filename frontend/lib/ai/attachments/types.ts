/**
 * Files attached to an AI chat message — the shapes and rules the composer, the upload
 * route, the run and the saved conversation share.
 *
 * A file is uploaded on its own (POST /api/ai/uploads, multipart) into the conversation it is for,
 * under SEOFY_DATA_DIR/chat-uploads/<conversation>/<sha256>.<ext> (./store.ts), and answered with a
 * ChatAttachment. The message then names it by id only: the run reads the file back from THAT
 * conversation's folder, so an id from another chat is simply not there, and the name, type and
 * size the user sees are the server's, never what a request claims.
 *
 * What the model gets (./turn.ts): text files as their text (a CSV's header and rows), clipped, in
 * <attachment> data blocks; pictures as pictures when the model can see them, else as a written
 * description. Later turns get one line naming the file, not the file again.
 *
 * Client-safe: types, constants and pure helpers only.
 */

/** What a message carries for each file, and what its saved turn keeps (the chips on reload). */
export interface ChatAttachment {
  /** The file's sha256 (hex): its name in the conversation's upload folder. */
  id: string;
  /** The file's name as the user had it ("keywords.csv"), cleaned. */
  name: string;
  /** The type the server worked out from the extension and the bytes, never the browser's claim. */
  mime: string;
  bytes: number;
}

export type AttachmentKind = "image" | "csv" | "text" | "json" | "pdf" | "docx";

export interface AttachmentType {
  mime: string;
  kind: AttachmentKind;
  /** How the chip names it: "CSV", "PNG image". */
  label: string;
}

/** The file types chat reads, by extension (lower case). Anything else is refused at upload. */
export const ATTACHMENT_TYPES: Readonly<Record<string, AttachmentType>> = {
  png: { mime: "image/png", kind: "image", label: "PNG image" },
  jpg: { mime: "image/jpeg", kind: "image", label: "JPEG image" },
  jpeg: { mime: "image/jpeg", kind: "image", label: "JPEG image" },
  webp: { mime: "image/webp", kind: "image", label: "WebP image" },
  gif: { mime: "image/gif", kind: "image", label: "GIF image" },
  csv: { mime: "text/csv", kind: "csv", label: "CSV" },
  txt: { mime: "text/plain", kind: "text", label: "Text" },
  md: { mime: "text/markdown", kind: "text", label: "Markdown" },
  markdown: { mime: "text/markdown", kind: "text", label: "Markdown" },
  json: { mime: "application/json", kind: "json", label: "JSON" },
  pdf: { mime: "application/pdf", kind: "pdf", label: "PDF" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "docx", label: "Word document" },
};

/** A pasted screenshot often has no useful name ("image.png" at best): its type decides. */
const EXT_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "text/csv": "csv",
  "text/plain": "txt",
  "text/markdown": "md",
  "application/json": "json",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

/** Files on one message. */
export const MAX_ATTACHMENTS = 5;
/**
 * One file. Decimal megabytes on purpose: the app's middleware hands a route at most 10 MiB of
 * body (Next's proxyClientMaxBodySize), and a 10 MB file plus the multipart framing fits under it.
 */
export const MAX_ATTACHMENT_BYTES = 10_000_000;
/** One picture: vision models refuse bigger ones (Claude's limit is 5 MB a picture). */
export const MAX_IMAGE_BYTES = 5_000_000;

/** The file picker's `accept`. */
export const ATTACHMENT_ACCEPT = [
  ...Object.keys(ATTACHMENT_TYPES).map((ext) => `.${ext}`),
  ...Object.keys(EXT_BY_MIME),
].join(",");

/** The types in words, for hints and refusals. */
export const ATTACHMENT_TYPES_TEXT = "images (PNG, JPG, WebP, GIF), CSV, TXT, MD, JSON, PDF or Word (.docx)";

/** An attachment id: a sha256 in hex. Anything else never reaches a path. */
export const ATTACHMENT_ID_RE = /^[a-f0-9]{64}$/;

/** "keywords.csv" → "csv"; "" when the name has no usable extension. */
export function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(String(name ?? "").trim());
  return m ? m[1].toLowerCase() : "";
}

/** The extension chat stores a file under: its name's, else (a pasted picture) its type's. "" = not one chat reads. */
export function attachmentExt(name: string, mime?: string | null): string {
  const ext = extOf(name);
  if (ext && ATTACHMENT_TYPES[ext]) return ext;
  if (ext) return "";
  const byMime = EXT_BY_MIME[String(mime ?? "").split(";")[0].trim().toLowerCase()];
  return byMime ?? "";
}

export const attachmentTypeOf = (name: string, mime?: string | null): AttachmentType | null => ATTACHMENT_TYPES[attachmentExt(name, mime)] ?? null;

/** The kind of a stored attachment, from its (server-set) type. */
export function attachmentKindOfMime(mime: string): AttachmentKind | null {
  const ext = EXT_BY_MIME[String(mime ?? "").split(";")[0].trim().toLowerCase()];
  return ext ? ATTACHMENT_TYPES[ext].kind : null;
}

/** "12 KB", "1.4 MB" — decimal, like the caps. */
export function formatBytes(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (n < 1000) return `${n} B`;
  if (n < 1_000_000) return `${Math.round(n / 1000)} KB`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)} MB`;
}

/** "CSV · 12 KB" */
export function attachmentLabel(a: Pick<ChatAttachment, "mime" | "bytes" | "name">): string {
  const type = attachmentTypeOf(a.name, a.mime);
  return `${type?.label ?? "File"} · ${formatBytes(a.bytes)}`;
}

/**
 * Why a file cannot be attached, in the user's words, or null when it can. The composer asks
 * before uploading and the upload route asks again (it never trusts the composer).
 */
export function attachmentProblem(file: { name: string; size: number; type?: string | null }): string | null {
  const name = String(file.name ?? "").trim() || "That file";
  const type = attachmentTypeOf(name, file.type);
  if (!type) return `${name} isn't a type of file AI chat can read. Attach ${ATTACHMENT_TYPES_TEXT}.`;
  if (!(file.size > 0)) return `${name} is empty.`;
  if (type.kind === "image" && file.size > MAX_IMAGE_BYTES) {
    return `${name} is ${formatBytes(file.size)}. Pictures can be up to ${formatBytes(MAX_IMAGE_BYTES)}: AI models refuse bigger ones.`;
  }
  if (file.size > MAX_ATTACHMENT_BYTES) return `${name} is ${formatBytes(file.size)}. Files can be up to ${formatBytes(MAX_ATTACHMENT_BYTES)}.`;
  return null;
}

/**
 * The ids a request names, in order and once each — or null when `raw` is not that shape (absent
 * is []). Each entry is an id string or an object with one ({ id, name, mime, bytes }: the rest is
 * the server's to say). A request naming more than MAX_ATTACHMENTS is refused, not trimmed.
 */
export function attachmentIdsOf(raw: unknown): string[] | null {
  if (raw == null) return [];
  if (!Array.isArray(raw)) return null;
  const ids: string[] = [];
  for (const entry of raw) {
    const id = typeof entry === "string" ? entry : entry && typeof entry === "object" ? (entry as { id?: unknown }).id : null;
    if (typeof id !== "string" || !ATTACHMENT_ID_RE.test(id)) return null;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids.length > MAX_ATTACHMENTS ? null : ids;
}

/** A saved message's attachments as the chips draw them: well-formed entries only (old saves have none). */
export function savedAttachments(raw: unknown): ChatAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (a): a is ChatAttachment =>
        !!a && typeof a === "object" && typeof (a as ChatAttachment).name === "string" && typeof (a as ChatAttachment).mime === "string",
    )
    .slice(0, MAX_ATTACHMENTS)
    .map((a) => ({ id: String(a.id ?? ""), name: a.name.slice(0, 160), mime: a.mime.slice(0, 120), bytes: Number(a.bytes) || 0 }));
}
