/**
 * An AI Flow document as a PDF, printed with a browser on this computer and filed in the Library — AI chat's
 * flow_export "pdf", and the print view its card offers where nothing can print (POST
 * /api/flow/pdf).
 *
 *   exportFlowPdf  flow + node → its Markdown → the print document (lib/flow/export printDocument:
 *                  the HTML export's escaping, links and no-script CSP, on A4 pages) → the PDF
 *                  already filed for that same document, if any → else render doc → printPdf →
 *                  Library item (the PDF, page 1 as its cover) → the render doc removed
 *
 * The canvas prints its PDF in the browser instead (components/flow/docActions printHtml, a
 * sandboxed frame); a chat answer has no frame to print from, so it uses the print bridge the
 * audit report and the carousel PDF use (lib/pdf/print.ts).
 *
 * Without a browser to print with, printPdf cannot print. Like the carousel PDF the
 * render document is then kept, and its one-time link handed back (renderUrl) so the user can
 * open it and use the browser's own Save as PDF: the page size is in the document.
 *
 * Plain server functions. Server-only.
 */

import { createHash } from "node:crypto";
import { activeScope } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import { pg } from "@/lib/db/pg";
import { exportSlug, printDocument } from "@/lib/flow/export";
import { embeddedImage, postImageFileOf } from "@/lib/flow/exportImage";
import { getFlow } from "@/lib/flow/store";
import { isStoredFile, libraryPath, writeLibraryFile } from "@/lib/library/files";
import { getLibraryItem, LibraryError, registerLibraryFile, storeLibraryAsset, type RegisterLibraryInput } from "@/lib/library/store";
import { libraryFileUrl, type LibraryItem } from "@/lib/library/types";
import { isPdfError, pdfAvailable, printPdf } from "@/lib/pdf/print";
import { createRenderDoc, deleteRenderDoc, renderDocUrl } from "@/lib/reports/docs";

export type FlowPdfFailure = "not_found" | "empty" | "pdf_unavailable" | "too_large" | "failed";

export type FlowPdfResult =
  | {
      ok: true;
      libraryId: string;
      /** The Library's #number; null while the item is pending (saved with the database down). */
      librarySeq: number | null;
      title: string;
      fileName: string;
      pages: number;
      bytes: number;
      /** The PDF as an attachment, named after this item. */
      downloadHref: string;
      /** The item's own page in the Library. */
      viewHref: string;
      /** The document has not changed since its last PDF in this Library: that one is handed back. */
      reused: boolean;
    }
  | { ok: false; reason: FlowPdfFailure; message: string; renderUrl?: string };

export interface ExportFlowPdfOptions {
  /** The Brain the PDF is filed under, as registerLibraryFile takes it (a route: the selected one). */
  scope: RegisterLibraryInput["scope"];
  /** Checked between steps and handed to the print. An abort rejects with the signal's reason. */
  signal?: AbortSignal;
}

const fail = (reason: FlowPdfFailure, message: string, renderUrl?: string): FlowPdfResult =>
  renderUrl ? { ok: false, reason, message, renderUrl } : { ok: false, reason, message };

function aborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("The PDF export was stopped.", "AbortError");
}

/** Bumped when the same document would come out as a different PDF. */
const FINGERPRINT_VERSION = 1;

/**
 * What makes two exports the same PDF: the print document and the property the item is filed
 * with. The PDF's own sha256, which the Library dedupes on, cannot tell: Chromium stamps every PDF
 * with the second it was printed.
 */
export function flowPdfFingerprint(html: string, property: string | null | undefined): string {
  return createHash("sha256")
    .update(JSON.stringify({ v: FINGERPRINT_VERSION, html, property: property ?? null }))
    .digest("hex");
}

/** The live PDF this Brain already holds for the same print of this node, or null. */
async function existingPdf(scope: string, flowId: string, nodeId: string, fingerprint: string): Promise<{ item: LibraryItem; rel: string } | null> {
  const db = await pg().catch(() => null);
  if (!db) return null;
  try {
    const { rows } = await db.query<{ id: string; rel_path: string }>(
      `SELECT id, rel_path
         FROM library_items
        WHERE scope = $1 AND source_kind = 'flow' AND source_id = $2 AND kind = 'pdf'
          AND deleted_at IS NULL AND meta->>'nodeId' = $3 AND meta->>'fingerprint' = $4
        ORDER BY created_at DESC
        LIMIT 1`,
      [scope, flowId, nodeId, fingerprint],
    );
    const row = rows[0];
    if (!row) return null;
    const rel = String(row.rel_path);
    const abs = libraryPath(rel);
    if (!abs || !(await isStoredFile(abs))) return null;
    const item = await getLibraryItem(String(row.id), scope);
    return item ? { item, rel } : null;
  } catch (err) {
    console.warn("[flow] earlier PDF not looked up:", (err as Error).message);
    return null;
  }
}

function filed(
  item: { id: string; seq: number | null; title: string; rel: string; pages: number; bytes: number },
  fileName: string,
  reused: boolean,
): FlowPdfResult {
  return {
    ok: true,
    libraryId: item.id,
    librarySeq: item.seq,
    title: item.title,
    fileName,
    pages: item.pages,
    bytes: item.bytes,
    downloadHref: libraryFileUrl(item.rel, { download: true, id: item.id }),
    viewHref: `/library/item/${encodeURIComponent(item.seq ? String(item.seq) : item.id)}`,
    reused,
  };
}

/** The cover back at `rel` if Storage & cleanup took it between storing it and the item naming it. */
async function ensureCover(buf: Buffer, rel: string): Promise<void> {
  const abs = libraryPath(rel);
  if (!abs || (await isStoredFile(abs))) return;
  try {
    await writeLibraryFile(buf, "png", { at: rel });
  } catch (err) {
    console.warn("[flow] PDF cover could not be put back:", (err as Error).message);
  }
}

/**
 * Print one document node of a flow as a PDF and file it in the Library under `opts.scope`, with
 * the flow's own property — only when that is the document's own Brain. Every outcome is a result, never a throw, except an abort through
 * `opts.signal`, which rejects with the signal's reason and saves nothing.
 */
export async function exportFlowPdf(ref: { flowId: string; nodeId: string }, opts: ExportFlowPdfOptions): Promise<FlowPdfResult> {
  const { signal } = opts;
  aborted(signal);
  const scope = opts.scope != null ? brainScopeOf(opts.scope) : await activeScope().catch(() => "");
  const flow = await getFlow(String(ref.flowId ?? "")).catch(() => null);
  const node = flow?.nodes.find((n) => n && (n as { id?: unknown }).id === ref.nodeId) as { data?: Record<string, unknown> } | undefined;
  // Filed only in the document's own Brain's Library: another property's document reads as gone.
  if (!flow || !node || brainScopeOf(flow.property ?? "") !== scope) return fail("not_found", "That document is no longer saved.");
  const data = node.data && typeof node.data === "object" ? node.data : {};
  const markdown = typeof data.markdown === "string" ? data.markdown : "";
  if (!markdown.trim()) return fail("empty", "That document has no text to print yet.");
  const title = (typeof data.title === "string" && data.title.trim()) || flow.name || "Untitled";
  // A social post's image prints under its title, as the canvas's PDF prints it.
  const image = await postImageFileOf(data).catch(() => null);
  const html = printDocument(markdown, title, image ? embeddedImage(image, title) : null);
  const fileName = `${exportSlug(title)}.pdf`;

  const fingerprint = flowPdfFingerprint(html, flow.property);
  const earlier = async (): Promise<FlowPdfResult | null> => {
    const found = await existingPdf(scope, flow.id, ref.nodeId, fingerprint);
    if (!found) return null;
    const pages = typeof found.item.preview.pages === "number" ? found.item.preview.pages : 0;
    return filed({ id: found.item.id, seq: found.item.seq, title: found.item.title, rel: found.rel, pages, bytes: found.item.bytes ?? 0 }, fileName, true);
  };
  const unchanged = await earlier();
  aborted(signal);
  if (unchanged) return unchanged;

  let created: { docId: string; token: string };
  try {
    created = await createRenderDoc(html);
  } catch (err) {
    console.error("[flow] PDF document not stored:", (err as Error).message);
    return fail("failed", "The PDF could not be made. Try again.");
  }

  let keepDoc = false;
  try {
    aborted(signal);
    let printed;
    try {
      printed = await printPdf({ docId: created.docId, pageSize: "A4", signal });
    } catch (err) {
      aborted(signal);
      if (isPdfError(err)) {
        if (err.code === "pdf_unavailable") {
          keepDoc = true;
          const message = pdfAvailable()
            ? err.message
            : "PDF export needs Chrome, Edge, Brave or Chromium on this computer. Open the print view and use your browser's Save as PDF; the page size is already set.";
          return fail("pdf_unavailable", message, renderDocUrl(created.docId, created.token));
        }
        if (err.code === "timeout") return fail("failed", "The PDF took too long to print. Try again.");
        console.error("[flow] PDF print failed:", err.message);
        return fail("failed", "The PDF could not be printed. Try again.");
      }
      throw err;
    }
    aborted(signal);
    const meanwhile = await earlier();
    aborted(signal);
    if (meanwhile) return meanwhile;

    let coverRel: string | null = null;
    if (printed.coverPng) {
      try {
        coverRel = (await storeLibraryAsset(printed.coverPng, { fileName: "cover.png", mime: "image/png", kind: "image" })).rel;
      } catch (err) {
        console.warn("[flow] PDF cover not stored:", (err as Error).message);
      }
    }
    const registered = await registerLibraryFile({
      buf: printed.pdf,
      fileName,
      mime: "application/pdf",
      kind: "pdf",
      title: `${title.slice(0, 200)} — PDF`,
      origin: "flow",
      sourceKind: "flow",
      sourceId: flow.id,
      scope,
      property: flow.property,
      preview: { pages: printed.pages, ...(coverRel ? { cover: coverRel } : {}) },
      meta: { report: "flow-pdf", flowId: flow.id, flowSeq: flow.seq, nodeId: ref.nodeId, fingerprint },
    });
    if (coverRel && printed.coverPng) await ensureCover(printed.coverPng, coverRel);
    return filed(
      { id: registered.id, seq: registered.seq, title: registered.item.title, rel: registered.rel, pages: printed.pages, bytes: printed.pdf.length },
      fileName,
      registered.deduped,
    );
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? err;
    if (err instanceof LibraryError && err.code === "too_large") return fail("too_large", "This PDF is larger than the Library keeps (100 MB).");
    console.error("[flow] PDF export failed:", (err as Error)?.message ?? err);
    return fail("failed", "The PDF could not be made. Try again.");
  } finally {
    if (!keepDoc) await deleteRenderDoc(created.docId);
  }
}
