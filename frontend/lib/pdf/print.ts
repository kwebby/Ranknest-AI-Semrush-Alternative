/**
 * Print a stored report document (lib/reports/docs.ts) to PDF with a browser on this computer.
 *
 * The server has no browser of its own. The launcher finds one (Chrome, Edge, Brave or Chromium) and
 * runs a loopback print service with it (scripts/launcher/print.mjs), whose address and token it
 * passes in SEOFY_PRINT_URL and SEOFY_PRINT_TOKEN. printPdf sends it a document id plus a fresh
 * single-use render token — never a URL: the launcher builds the one URL it will load itself — and
 * gets back the PDF, its page count and a PNG of page 1 for the Library card.
 *
 * Without such a browser, printPdf throws PdfError("pdf_unavailable") and the caller offers the
 * render URL (renderDocUrl) for the browser's own Save as PDF.
 *
 * No window needs to be open: a route, the report generator or an AI chat tool can all call it.
 * Server-only.
 */

import { isRenderDocId, issueRenderToken, revokeRenderToken } from "@/lib/reports/docs";
import { countPdfPages, isPdf } from "./pages";

export type PdfPageSize = "A4" | "Letter";

/**
 * pdf_unavailable — no browser to print with, or the launcher refused this server.
 * timeout       — the print, queueing included, did not finish in time.
 * render_failed — the document is gone, would not load, or printing it failed.
 */
export type PdfErrorCode = "pdf_unavailable" | "timeout" | "render_failed";

export class PdfError extends Error {
  readonly code: PdfErrorCode;
  /** What the print service answered, when it answered. */
  readonly httpStatus: number | undefined;
  constructor(code: PdfErrorCode, message: string, extra: { httpStatus?: number; cause?: unknown } = {}) {
    super(message, extra.cause === undefined ? undefined : { cause: extra.cause });
    this.name = "PdfError";
    this.code = code;
    this.httpStatus = extra.httpStatus;
  }
}

export function isPdfError(err: unknown): err is PdfError {
  return err instanceof PdfError || (err as { name?: string } | null)?.name === "PdfError";
}

export interface PrintPdfOptions {
  docId: string;
  pageSize: PdfPageSize;
  landscape?: boolean;
  /**
   * Chromium's running header and footer, printed in the page margin the document's @page leaves.
   * Inline styles and data: images only — the launcher refuses anything that loads or runs. Elements
   * with class pageNumber / totalPages are filled in.
   */
  headerFooter?: { footerHtml?: string; headerHtml?: string };
  /** The whole print, waiting in the queue included. Default 120 s. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface PrintedPdf {
  pdf: Buffer;
  pages: number;
  /** Page 1 as the print window showed it, about 640 px wide. Absent when the capture failed. */
  coverPng?: Buffer;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const SERVICE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/**
 * The launcher's print service, from the env. Null when there is none, and for anything that is
 * not plain http on 127.0.0.1: the service token and the render token never go anywhere else,
 * whatever the env says.
 */
export function printBridge(): { url: string; token: string } | null {
  const raw = (process.env.SEOFY_PRINT_URL ?? "").trim();
  const token = (process.env.SEOFY_PRINT_TOKEN ?? "").trim();
  if (!raw || !SERVICE_TOKEN_RE.test(token)) return null;
  try {
    const u = new URL(raw);
    const plain = u.protocol === "http:" && u.hostname === "127.0.0.1" && !!u.port && u.pathname === "/";
    return plain && !u.search && !u.hash && !u.username && !u.password ? { url: u.origin, token } : null;
  } catch {
    return null;
  }
}

/** Whether printPdf can work here — for a UI choosing between "Download PDF" and "Open printable view". */
export function pdfAvailable(): boolean {
  return printBridge() !== null;
}

/** What a print-service status means for the caller. */
function statusError(status: number, detail: { error?: unknown; message?: unknown } | null): PdfError {
  const said = typeof detail?.message === "string" && detail.message ? detail.message : "";
  if (status === 504) return new PdfError("timeout", said || "The PDF took too long to print.", { httpStatus: status });
  if (status === 503) return new PdfError("timeout", "The PDF printer is busy. Try again in a moment.", { httpStatus: status });
  if (status === 401 || status === 403 || status === 404 || status === 405 || status === 415) {
    // This server and the launcher disagree about the token (one from another start): only a
    // restart of the app fixes that, which is what "unavailable" tells the user.
    return new PdfError("pdf_unavailable", "The PDF printer refused this request. Restart RanknestAI and try again.", { httpStatus: status });
  }
  return new PdfError("render_failed", said ? `The report could not be printed: ${said}.` : "The report could not be printed.", { httpStatus: status });
}

/**
 * Print one document. Each call mints its own render token, so the same document can be printed
 * again (another page size) while it lasts. The document is left in place; delete it with
 * deleteRenderDoc once the PDF is stored, or let the hourly sweep take it.
 */
export async function printPdf(opts: PrintPdfOptions): Promise<PrintedPdf> {
  const bridge = printBridge();
  if (!bridge) {
    throw new PdfError(
      "pdf_unavailable",
      "Making a PDF needs Chrome, Edge, Brave or Chromium on this computer. Install one and restart RanknestAI, or open the printable view and use your browser's Save as PDF.",
    );
  }
  if (opts.pageSize !== "A4" && opts.pageSize !== "Letter") throw new PdfError("render_failed", "The page size must be A4 or Letter.");
  if (!isRenderDocId(opts.docId)) throw new PdfError("render_failed", "That report document does not exist.");
  const token = await issueRenderToken(opts.docId);
  if (!token) throw new PdfError("render_failed", "That report document has expired. Generate the report again.");

  const timeout = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  /** A failed fetch or body read: the caller's own abort passes through as is. */
  const failed = (err: unknown, otherwise: PdfError): unknown => {
    if (opts.signal?.aborted) return opts.signal.reason;
    if (timeout.aborted) return new PdfError("timeout", "The PDF took too long to print.", { cause: err });
    return otherwise;
  };

  try {
    let res: Response;
    try {
      res = await fetch(`${bridge.url}/print`, {
        method: "POST",
        headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          docId: opts.docId,
          token,
          pageSize: opts.pageSize,
          landscape: opts.landscape === true,
          footerHtml: opts.headerFooter?.footerHtml || undefined,
          headerHtml: opts.headerFooter?.headerHtml || undefined,
        }),
        cache: "no-store",
        signal,
      });
    } catch (err) {
      // Refused or reset: the launcher that started this server is gone.
      throw failed(err, new PdfError("pdf_unavailable", "The PDF printer is not answering. Restart RanknestAI and try again.", { cause: err }));
    }
    if (!res.ok) {
      const detail = (await res.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
      throw statusError(res.status, detail);
    }
    let body: { pdfBase64?: unknown; coverPngBase64?: unknown; pages?: unknown };
    try {
      body = (await res.json()) as typeof body;
    } catch (err) {
      throw failed(err, new PdfError("render_failed", "The PDF printer sent back something unreadable.", { cause: err }));
    }
    const pdf = typeof body.pdfBase64 === "string" ? Buffer.from(body.pdfBase64, "base64") : Buffer.alloc(0);
    if (!isPdf(pdf)) throw new PdfError("render_failed", "The PDF printer sent back something that is not a PDF.");
    const pages = countPdfPages(pdf) || Math.max(0, Math.floor(Number(body.pages) || 0));
    const cover = typeof body.coverPngBase64 === "string" && body.coverPngBase64 ? Buffer.from(body.coverPngBase64, "base64") : null;
    return cover && cover.subarray(0, 4).equals(PNG_MAGIC) ? { pdf, pages, coverPng: cover } : { pdf, pages };
  } finally {
    // Spent already if the print window loaded it; this covers a print that never got that far.
    await revokeRenderToken(opts.docId, token);
  }
}
