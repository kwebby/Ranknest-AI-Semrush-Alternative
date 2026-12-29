/**
 * The app services the "docs" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process, or a small read on top of the same
 * table with the same scope rule the Library uses (brainScopeOf(property) === scope).
 *
 * Store functions keep their own names (another family spreading the same function under the same
 * name changes nothing); the reads written here are prefixed `docs…`, so a spread can never swap
 * one family's service for a different one of another's.
 *
 * Read-only, all of it: nothing here writes a row or a file.
 *
 * Server-only.
 */

import fsp from "node:fs/promises";
import { loadConversation } from "@/lib/ai/agent/conversation";
import { brainScopeOf } from "@/lib/brain/scope";
import { pg } from "@/lib/db/pg";
import { getFlow, getFlowBySeq } from "@/lib/flow/store";
import type { FlowSummary } from "@/lib/flow/types";
import { listHistory } from "@/lib/history/store";
import type { HistoryItem } from "@/lib/history/types";
import { libraryPath, xAssetPath } from "@/lib/library/files";
import { getLibraryItem } from "@/lib/library/store";
import { LIBRARY_REL_RE, LIBRARY_X_REL_RE } from "@/lib/library/types";
import { getLlmsEntry } from "@/lib/llms/store";
import { getProject } from "@/lib/thumbs/projects-store";
import type { ThumbProject } from "@/lib/thumbs/types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A #seq as the int4 columns hold it; a bigger number makes Postgres throw. */
const SEQ_RE = /^\d{1,9}$/;

/** "12" → by seq, a uuid → by id, anything else → nothing (never sent to Postgres). */
function byRef(ref: string): { col: "seq" | "id"; value: number | string } | null {
  const v = String(ref ?? "").trim();
  if (SEQ_RE.test(v) && Number(v) >= 1) return { col: "seq", value: Number(v) };
  if (UUID_RE.test(v)) return { col: "id", value: v.toLowerCase() };
  return null;
}

/**
 * AI Flow canvases filed under `scope`, newest first, as the Library lists them: the raw
 * properties whose Brain is `scope`, and for the General Brain the canvases with no property.
 * `listFlows(property)` matches one spelling of a property only ("sc-domain:kelmio.example" but not
 * "https://kelmio.example/"), and with no property it is every Brain's 100 newest.
 */
async function docsFlowsInScope(scope: string, limit = 300): Promise<FlowSummary[]> {
  const db = await pg();
  if (!db) return [];
  const { rows: props } = await db.query<{ property: string }>("SELECT DISTINCT property FROM flows WHERE property IS NOT NULL");
  const mine = props.map((r) => r.property).filter((p) => brainScopeOf(p) === scope);
  const general = scope === "";
  if (!mine.length && !general) return [];
  const { rows } = await db.query<{ id: string; seq: number | string; name: string; property: string | null; n: number | string | null; updated_at: Date | null }>(
    `SELECT id, seq, name, property,
            jsonb_array_length(CASE WHEN jsonb_typeof(nodes) = 'array' THEN nodes ELSE '[]'::jsonb END) AS n, updated_at
       FROM flows WHERE property = ANY($1::text[])${general ? " OR property IS NULL" : ""}
      ORDER BY updated_at DESC LIMIT $2`,
    [mine, Math.min(Math.max(limit, 1), 1000)],
  );
  return rows.map((row) => ({
    id: row.id,
    seq: Number(row.seq),
    name: row.name,
    property: row.property,
    nodeCount: Number(row.n) || 0,
    updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
  }));
}

/**
 * A Thumb AI project by id or #seq, with the property it is filed under (ThumbProject leaves it
 * out, and the Brain check needs it). Null when there is no such project or no database.
 */
async function docsThumbProject(ref: string): Promise<{ project: ThumbProject; property: string | null } | null> {
  const key = byRef(ref);
  if (!key) return null;
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<{ id: string; property: string | null }>(
    `SELECT id::text AS id, property FROM thumb_projects WHERE ${key.col} = $1`,
    [key.value],
  );
  if (!rows[0]) return null;
  const project = await getProject(rows[0].id);
  return project ? { project, property: rows[0].property } : null;
}

export interface DocsXAsset {
  id: string;
  seq: number;
  property: string;
  kind: string;
  label: string | null;
  fileName: string | null;
  sourceUrl: string | null;
  bytes: number | null;
  status: string;
  createdAt: string;
}

/** An X Master file by id or #seq (the row the Library's "x-asset" view lists), or null. */
async function docsXAsset(ref: string): Promise<DocsXAsset | null> {
  const key = byRef(ref);
  if (!key) return null;
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT id::text AS id, seq, property, kind, label, file_name, source_url, bytes, status, created_at FROM x_assets WHERE ${key.col} = $1`,
    [key.value],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: String(r.id),
    seq: Number(r.seq ?? 0),
    property: String(r.property ?? ""),
    kind: String(r.kind ?? "doc"),
    label: typeof r.label === "string" ? r.label : null,
    fileName: typeof r.file_name === "string" ? r.file_name : null,
    sourceUrl: typeof r.source_url === "string" ? r.source_url : null,
    bytes: r.bytes == null ? null : Number(r.bytes),
    status: String(r.status ?? ""),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? ""),
  };
}

export type StoredFileRead = { ok: true; buf: Buffer; bytes: number } | { ok: false; reason: "missing" | "too_big"; bytes?: number };

/**
 * The bytes of a Library file (`<yyyy-mm>/<sha>.<ext>`) or an X Master file (`x/<sha>.<ext>`),
 * resolved exactly as GET /api/library/file resolves them — any other name is refused before a
 * path is built. Files over `maxBytes` are not read at all.
 */
async function docsReadStoredFile(rel: string, maxBytes: number): Promise<StoredFileRead> {
  const abs = LIBRARY_X_REL_RE.test(rel) ? xAssetPath(rel) : LIBRARY_REL_RE.test(rel) ? libraryPath(rel) : null;
  if (!abs) return { ok: false, reason: "missing" };
  try {
    const st = await fsp.lstat(abs);
    if (!st.isFile()) return { ok: false, reason: "missing" };
    if (st.size > maxBytes) return { ok: false, reason: "too_big", bytes: st.size };
    return { ok: true, buf: await fsp.readFile(abs), bytes: st.size };
  } catch {
    return { ok: false, reason: "missing" };
  }
}

/**
 * A PDF's text, one string per page, with unpdf (already a dependency, no native build; imported
 * when called — it pulls in pdf.js). A scanned PDF comes back as near-empty pages.
 */
async function docsPdfText(buf: Uint8Array): Promise<{ pages: string[] }> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  return { pages: Array.isArray(text) ? text : [String(text ?? "")] };
}

/** Entries a listing keeps: a zip can name millions of files, and a page shows a few dozen. */
const ZIP_LIST_MAX = 5000;

/**
 * A zip's file list (names and sizes) without inflating anything: fflate reads the central
 * directory and the filter declines every entry.
 */
async function docsZipEntries(buf: Uint8Array): Promise<{ entries: { name: string; size: number }[]; total: number }> {
  const { unzipSync } = await import("fflate");
  const entries: { name: string; size: number }[] = [];
  let total = 0;
  unzipSync(new Uint8Array(buf), {
    filter: (file) => {
      total++;
      if (entries.length < ZIP_LIST_MAX) entries.push({ name: file.name, size: file.originalSize });
      return false;
    },
  });
  return { entries, total };
}

/** The largest word/document.xml inflated to read a .docx: a zip bomb stops here. */
const DOCX_XML_MAX = 20 * 1024 * 1024;

/**
 * A .docx's text: word/document.xml inflated (only that entry, only when it is a sane size) and
 * its paragraphs, tabs and breaks kept as text. Null when it is not a readable .docx.
 */
async function docsDocxText(buf: Uint8Array): Promise<string | null> {
  const { strFromU8, unzipSync } = await import("fflate");
  let xml = "";
  try {
    const files = unzipSync(new Uint8Array(buf), {
      filter: (file) => file.name === "word/document.xml" && file.originalSize <= DOCX_XML_MAX && (file.compression === 0 || file.compression === 8),
    });
    const doc = files["word/document.xml"];
    if (!doc) return null;
    xml = strFromU8(doc);
  } catch {
    return null;
  }
  return xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:(?:br|cr)\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^<>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Saved AI chat conversations of one Brain, newest first (list columns only, never a transcript). */
async function docsChatsInScope(scope: string): Promise<HistoryItem[]> {
  return (await listHistory("chat", 1000)).filter((row) => (row.scope ?? "") === scope);
}

/** Saved llms.txt runs filed in one Brain, newest first (list columns only). */
async function docsLlmsInScope(scope: string): Promise<HistoryItem[]> {
  return (await listHistory("llms", 1000)).filter((row) => (row.scope ?? "") === scope);
}

export const DOCS_SERVICES = {
  // AI Flow
  getFlow,
  getFlowBySeq,
  docsFlowsInScope,
  // the Library (getLibraryItem takes the Brain and refuses any other) and what its files hold
  getLibraryItem,
  docsReadStoredFile,
  docsPdfText,
  docsZipEntries,
  docsDocxText,
  docsThumbProject,
  docsXAsset,
  // past chats (loadConversation returns the Brain the chat is filed under)
  loadConversation,
  docsChatsInScope,
  // saved llms.txt files
  getLlmsEntry,
  docsLlmsInScope,
};
