/**
 * AI chat attachments on disk: <data>/chat-uploads/<conversation>/<sha256>.<ext>, plus
 * <sha256>.json describing it (name, type, size). See ./types.ts for the flow.
 *
 * Under SEOFY_DATA_DIR (lib/backup/paths dataDir), never public/ or process.cwd(): public/ is
 * only served as it was at build time, and cwd is the app's own code. Nothing serves
 * these files back to a browser; only the run reads them, for the conversation they were
 * uploaded to.
 *
 * Content-addressed: the same bytes attached twice in one chat are one file. The id a message
 * carries is that sha256, so a path is only ever built from a 64-hex id and a known extension,
 * inside a folder named from the conversation id — a UUID as it is, anything else (the id rule
 * allows dots and colons: "..", and an NTFS stream name "a:b") hashed — and checked to be inside
 * the uploads folder before it is touched.
 *
 * The type is the extension's, and the bytes must agree with it (a PNG starts like a PNG, a PDF
 * like a PDF, a text file has no NUL bytes); a browser's claimed type is never stored.
 *
 * Deleting a chat deletes its uploads (lib/ai/agent/forget.ts). Uploads for a chat that was never
 * sent (attached, then the composer was left) are swept after DRAFT_MAX_AGE_MS.
 *
 * Server-only.
 */

import { createHash, randomUUID } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { dataDir, isInside } from "@/lib/backup/paths";
import {
  ATTACHMENT_ID_RE,
  ATTACHMENT_TYPES,
  MAX_ATTACHMENTS,
  attachmentExt,
  attachmentIdsOf,
  attachmentProblem,
  type AttachmentKind,
  type ChatAttachment,
} from "./types";

/** Files one conversation's folder may hold: a chat is not a file store. */
export const MAX_UPLOADS_PER_CHAT = 200;
/** An upload folder with no saved chat behind it is removed once it is this old. */
export const DRAFT_MAX_AGE_MS = 3 * 24 * 60 * 60_000;
const SWEEP_EVERY_MS = 6 * 60 * 60_000;

export const chatUploadsRoot = (): string => path.join(dataDir(), "chat-uploads");

const SAFE_FOLDER_RE = /^[A-Za-z0-9_-]{1,100}$/;
/** The conversation id rule (lib/ai/agent/conversation.ts CONVERSATION_ID_RE), repeated to keep this file light. */
const CONVERSATION_ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;

/** The folder of one conversation's uploads, or null for an id that is not one. */
export function chatUploadDir(conversationId: string): string | null {
  if (typeof conversationId !== "string" || !CONVERSATION_ID_RE.test(conversationId)) return null;
  const name = SAFE_FOLDER_RE.test(conversationId) ? conversationId : `x-${createHash("sha256").update(conversationId).digest("hex").slice(0, 40)}`;
  const root = chatUploadsRoot();
  const dir = path.join(root, name);
  return isInside(root, dir) && dir !== root ? dir : null;
}

/* ───────────────────────────── what the bytes are ───────────────────────────── */

const startsWith = (buf: Uint8Array, bytes: number[], at = 0): boolean => bytes.every((b, i) => buf[at + i] === b);
const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/** Do the bytes look like the type the extension says? */
export function bytesMatch(ext: string, buf: Uint8Array): boolean {
  const type = ATTACHMENT_TYPES[ext];
  if (!type || !buf.length) return false;
  switch (ext) {
    case "png":
      return startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "jpg":
    case "jpeg":
      return startsWith(buf, [0xff, 0xd8, 0xff]);
    case "gif":
      return startsWith(buf, ascii("GIF87a")) || startsWith(buf, ascii("GIF89a"));
    case "webp":
      return startsWith(buf, ascii("RIFF")) && startsWith(buf, ascii("WEBP"), 8);
    case "pdf":
      // A few writers put junk before the header; readers accept it within the first kilobyte.
      return Buffer.from(buf.subarray(0, 1024)).includes("%PDF-");
    case "docx":
      return startsWith(buf, [0x50, 0x4b, 0x03, 0x04]);
    default:
      return decodeText(buf) !== null;
  }
}

/**
 * A text file's text: UTF-8 (BOM or not), UTF-16 with a BOM (Excel's "Unicode text"), else
 * Windows-1252 (Excel's CSV on Windows). Null for something binary (NUL bytes outside UTF-16).
 */
export function decodeText(buf: Uint8Array): string | null {
  if (startsWith(buf, [0xff, 0xfe])) return safeDecode("utf-16le", buf.subarray(2));
  if (startsWith(buf, [0xfe, 0xff])) return safeDecode("utf-16be", buf.subarray(2));
  const body = startsWith(buf, [0xef, 0xbb, 0xbf]) ? buf.subarray(3) : buf;
  if (body.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return safeDecode("windows-1252", body) ?? Buffer.from(body).toString("latin1");
  }
}

function safeDecode(encoding: string, buf: Uint8Array): string | null {
  try {
    return new TextDecoder(encoding).decode(buf);
  } catch {
    return null;
  }
}

/** The name as the chip shows it: no control characters or folders, at most 120 characters, extension kept. */
export function cleanFileName(name: string, ext: string): string {
  // eslint-disable-next-line no-control-regex
  let base = String(name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").split(/[\\/]/).pop()?.trim() ?? "";
  if (!base || base === "." || base === "..") base = `attachment.${ext}`;
  if (base.length > 120) {
    const tail = `.${ext}`;
    base = `${base.slice(0, 120 - tail.length - 1)}…${tail}`;
  }
  return base;
}

/* ───────────────────────────── saving ───────────────────────────── */

export type SaveResult =
  | { ok: true; attachment: ChatAttachment }
  | { ok: false; code: "bad_conversation" | "bad_type" | "too_large" | "empty" | "mismatch" | "too_many"; message: string; status: number };

interface StoredMeta {
  name: string;
  mime: string;
  bytes: number;
  ext: string;
  at: string;
}

async function writeAtomic(file: string, data: Uint8Array | string): Promise<void> {
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}

/**
 * Keep one uploaded file for a conversation. Checks the type (extension and bytes), the size caps
 * and the folder's file count; answers the ChatAttachment the message will name it by.
 */
export async function saveChatUpload(conversationId: string, file: { name: string; buf: Uint8Array; type?: string | null }): Promise<SaveResult> {
  const dir = chatUploadDir(conversationId);
  if (!dir) return { ok: false, code: "bad_conversation", message: "That conversation id isn't valid.", status: 400 };
  const problem = attachmentProblem({ name: file.name, size: file.buf.length, type: file.type });
  const ext = attachmentExt(file.name, file.type);
  if (problem || !ext) {
    const code = !ext ? "bad_type" : !file.buf.length ? "empty" : "too_large";
    return { ok: false, code, message: problem ?? "That file can't be attached.", status: code === "too_large" ? 413 : 400 };
  }
  const name = cleanFileName(file.name, ext);
  if (!bytesMatch(ext, file.buf)) {
    return {
      ok: false,
      code: "mismatch",
      message: `${name} isn't really a ${ATTACHMENT_TYPES[ext].label} file — its contents don't match its name, so it wasn't attached.`,
      status: 400,
    };
  }

  const sha = createHash("sha256").update(file.buf).digest("hex");
  const target = path.join(dir, `${sha}.${ext}`);
  const metaFile = path.join(dir, `${sha}.json`);
  await fsp.mkdir(dir, { recursive: true });
  // The sweeper reads the chat id back from here (a hashed folder name cannot be reversed).
  await fsp.writeFile(path.join(dir, ".conversation"), conversationId, { flag: "wx" }).catch(() => undefined);

  const known = await fsp.lstat(metaFile).then(() => true, () => false);
  if (!known) {
    const count = (await fsp.readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).length;
    if (count >= MAX_UPLOADS_PER_CHAT) {
      return { ok: false, code: "too_many", message: `This chat already has ${MAX_UPLOADS_PER_CHAT} attached files. Start a new chat to attach more.`, status: 400 };
    }
  }
  if (!(await isRegularFile(target))) await writeAtomic(target, file.buf);
  const type = ATTACHMENT_TYPES[ext];
  const meta: StoredMeta = { name, mime: type.mime, bytes: file.buf.length, ext, at: new Date().toISOString() };
  await writeAtomic(metaFile, JSON.stringify(meta));
  void sweepDraftUploads().catch(() => undefined);
  return { ok: true, attachment: { id: sha, name, mime: type.mime, bytes: file.buf.length } };
}

async function isRegularFile(abs: string): Promise<boolean> {
  try {
    return (await fsp.lstat(abs)).isFile();
  } catch {
    return false;
  }
}

/* ───────────────────────────── reading ───────────────────────────── */

export interface StoredUpload {
  attachment: ChatAttachment;
  kind: AttachmentKind;
  /** Absolute path of the bytes (a regular file inside the conversation's folder). */
  file: string;
}

/** One upload of this conversation, or null: a bad id, another chat's file, a missing or odd file. */
export async function findChatUpload(conversationId: string, id: string): Promise<StoredUpload | null> {
  if (typeof id !== "string" || !ATTACHMENT_ID_RE.test(id)) return null;
  const dir = chatUploadDir(conversationId);
  if (!dir) return null;
  let meta: Partial<StoredMeta>;
  try {
    meta = JSON.parse(await fsp.readFile(path.join(dir, `${id}.json`), "utf8")) as Partial<StoredMeta>;
  } catch {
    return null;
  }
  const ext = typeof meta.ext === "string" ? meta.ext : "";
  const type = ATTACHMENT_TYPES[ext];
  if (!type) return null;
  const file = path.join(dir, `${id}.${ext}`);
  if (!isInside(dir, file)) return null;
  let size: number;
  try {
    const st = await fsp.lstat(file);
    if (!st.isFile()) return null;
    size = st.size;
  } catch {
    return null;
  }
  const name = typeof meta.name === "string" && meta.name.trim() ? meta.name.slice(0, 160) : `attachment.${ext}`;
  return { attachment: { id, name, mime: type.mime, bytes: size }, kind: type.kind, file };
}

export async function readChatUpload(upload: StoredUpload): Promise<Buffer> {
  return fsp.readFile(upload.file);
}

/* ───────────────────────────── removing ───────────────────────────── */

/** A deleted chat's uploads go with it. */
export async function removeChatUploads(conversationId: string): Promise<void> {
  const dir = chatUploadDir(conversationId);
  if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

/** "Clear chat history": every chat's uploads. */
export async function removeAllChatUploads(): Promise<void> {
  await fsp.rm(chatUploadsRoot(), { recursive: true, force: true }).catch(() => undefined);
}

const SWEEP_KEY = Symbol.for("ranknest.ai.chatUploads.sweptAt");

/**
 * Remove the upload folders of chats that were never sent: older than DRAFT_MAX_AGE_MS and with no
 * saved conversation behind them. At most once every few hours per process, at upload time.
 * `isSaved` is for tests; the app asks the chat history.
 */
export async function sweepDraftUploads(opts: { now?: number; force?: boolean; isSaved?: (conversationId: string) => Promise<boolean> } = {}): Promise<number> {
  const g = globalThis as { [SWEEP_KEY]?: number };
  const now = opts.now ?? Date.now();
  if (!opts.force && g[SWEEP_KEY] && now - g[SWEEP_KEY]! < SWEEP_EVERY_MS) return 0;
  g[SWEEP_KEY] = now;
  const isSaved =
    opts.isSaved ??
    (async (id: string) => {
      const { findHistoryEntry } = await import("@/lib/history/store");
      const { liveRunFor } = await import("@/lib/ai/agent/live");
      if (liveRunFor(id)) return true;
      // An unreadable history counts as saved: nothing is removed on a guess.
      return (await findHistoryEntry("chat", id).catch(() => true)) !== null;
    });
  const root = chatUploadsRoot();
  const names = await fsp.readdir(root).catch(() => [] as string[]);
  let removed = 0;
  for (const name of names.slice(0, 500)) {
    const dir = path.join(root, name);
    if (!isInside(root, dir) || dir === root) continue;
    try {
      const st = await fsp.lstat(dir);
      if (!st.isDirectory() || now - st.mtimeMs < DRAFT_MAX_AGE_MS) continue;
      const id = (await fsp.readFile(path.join(dir, ".conversation"), "utf8").catch(() => "")).trim();
      if (!id || chatUploadDir(id) !== dir || (await isSaved(id))) continue;
      await fsp.rm(dir, { recursive: true, force: true });
      removed++;
    } catch {
      // One unreadable folder does not stop the sweep.
    }
  }
  return removed;
}

/* ───────────────────────────── a message's files ───────────────────────────── */

/** A message named a file this conversation does not have: another chat's, or never uploaded. */
export class AttachmentError extends Error {
  readonly code = "bad_attachment";
  constructor(message: string) {
    super(message);
    this.name = "AttachmentError";
  }
}

/**
 * The files a message names, as this conversation's folder has them (name, type and size from the
 * server, whatever the request said). Throws AttachmentError for a malformed list, more than
 * MAX_ATTACHMENTS, or any id this conversation does not have — nothing is sent half-attached.
 */
export async function resolveMessageAttachments(conversationId: string, raw: unknown): Promise<ChatAttachment[]> {
  const ids = attachmentIdsOf(raw);
  if (ids === null) throw new AttachmentError(`Attach up to ${MAX_ATTACHMENTS} files, each uploaded to this chat first.`);
  const out: ChatAttachment[] = [];
  for (const id of ids) {
    const found = await findChatUpload(conversationId, id);
    if (!found) throw new AttachmentError("One of the attached files isn't in this chat any more. Remove it and attach it again.");
    out.push(found.attachment);
  }
  return out;
}
