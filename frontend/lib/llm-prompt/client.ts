/**
 * The browser half of an LLM prompt file: download it, and keep a copy in the Library.
 *
 * The Library copy goes through the Library's own upload route (POST /api/library with
 * `upload`), which writes it under SEOFY_DATA_DIR via registerLibraryFile and serves it from
 * /api/library/file — nothing is written anywhere else. The same bytes saved twice come back as
 * the same item (`deduped`): the prompt builders are deterministic, so pressing Copy and then
 * Download on the same data files one prompt, not two.
 *
 * Browser-only helpers apart from `utf8Base64` / `libraryBody`, which the tests run in Node.
 */

import { strToU8, zipSync } from "fflate";
import type { LlmPromptDoc } from "./md";

export const PROMPT_MIME = "text/markdown;charset=utf-8";
/** What the Library's upload route takes (MAX_UPLOAD_BYTES there). */
export const LIBRARY_UPLOAD_MAX = 7 * 1024 * 1024;

/** UTF-8 text as base64, in chunks: a spread of a multi-megabyte array would overflow the stack. */
export function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

/** The POST /api/library body for a prompt file. */
export function libraryBody(doc: LlmPromptDoc, siteUrl: string | null | undefined): Record<string, unknown> {
  return {
    upload: { fileName: doc.fileName, mime: "text/markdown", data: utf8Base64(doc.markdown) },
    title: doc.title,
    origin: "export",
    sourceKind: "llm-prompt",
    sourceId: doc.sourceId,
    ...(siteUrl ? { siteUrl } : {}),
  };
}

export type LibrarySaveResult =
  | { ok: true; id: string; seq: number | null; href: string; deduped: boolean }
  | { ok: false; code: string };

/** Keep the prompt in the selected property's Library. Never throws. */
export async function savePromptToLibrary(
  doc: LlmPromptDoc,
  siteUrl: string | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<LibrarySaveResult> {
  if (utf8Bytes(doc.markdown) > LIBRARY_UPLOAD_MAX) return { ok: false, code: "too_large" };
  try {
    const res = await fetchImpl("/api/library", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(libraryBody(doc, siteUrl)),
    });
    const json = (await res.json().catch(() => ({}))) as { id?: string; seq?: number | null; deduped?: boolean; error?: string };
    if (!res.ok || !json.id) return { ok: false, code: json.error || "library_save_failed" };
    const ref = json.seq != null ? String(json.seq) : json.id;
    return { ok: true, id: json.id, seq: json.seq ?? null, href: `/library/item/${encodeURIComponent(ref)}`, deduped: json.deduped === true };
  } catch {
    return { ok: false, code: "library_unreachable" };
  }
}

/** Download the file under its own name. */
export function downloadPrompt(doc: LlmPromptDoc): void {
  const blob = new Blob([doc.markdown], { type: PROMPT_MIME });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = doc.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked on the next tick: some engines start the download after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * A split export as one .zip: every part as its own .md, so a user can paste part after part
 * into a chat, and a coding agent can read them all. Fixed timestamps, so the same parts give the
 * same bytes.
 */
export function zipParts(doc: LlmPromptDoc): { fileName: string; bytes: Uint8Array } {
  const files: Record<string, [Uint8Array, { mtime: Date }]> = {};
  for (const part of doc.parts ?? [doc]) files[part.fileName] = [strToU8(part.markdown), { mtime: new Date("2026-01-01T00:00:00Z") }];
  return { fileName: doc.fileName.replace(/\.md$/, "-parts.zip"), bytes: zipSync(files, { level: 6 }) };
}

/** Download a split export's parts as one .zip. */
export function downloadParts(doc: LlmPromptDoc): string {
  const { fileName, bytes } = zipParts(doc);
  const blob = new Blob([bytes as BlobPart], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return fileName;
}

/** "≈ 12k tokens" — what a user checks against their chat's limit. */
export function tokenLabel(tokens: number): string {
  if (tokens < 1000) return `≈ ${tokens} tokens`;
  if (tokens < 1_000_000) return `≈ ${Math.round(tokens / 1000)}k tokens`;
  return `≈ ${(tokens / 1_000_000).toFixed(1)}M tokens`;
}
