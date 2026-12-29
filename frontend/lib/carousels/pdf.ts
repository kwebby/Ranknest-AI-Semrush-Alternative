/**
 * A carousel as a LinkedIn document post: one painted slide per PDF page, at the slide's own size,
 * printed by a browser on this computer and filed in the Library.
 *
 *   buildCarouselPdfHtml  the print document alone, pure: what the tests and the print harness read
 *   exportCarouselPdf     carousel → its painted slides whose images can still be read → HTML →
 *                         the PDF already filed for that same HTML and images, if any → else
 *                         render doc → printPdf → Library item (the PDF, slide 1 as its cover) →
 *                         the render doc removed
 *
 * Why Chromium and not a PDF written here: slides are PNG from OpenAI but PNG, JPEG or WebP from
 * OpenRouter, and the app has no PDF writer (unpdf only reads). The print bridge the audit report
 * uses (lib/pdf/print.ts) already turns any image Chromium can show into a PDF page.
 *
 * Page size: the ratio's target size (RATIO_DIMS), snapped to a size Chromium prints exactly (see
 * carouselPageSize), in CSS px through @page, margin 0. The print service prints with
 * preferCSSPageSize, so the "A4" printPdf is handed is only validated there: a 4:5 carousel comes
 * out 816 × 1020 pt pages, exactly 4:5, which is all LinkedIn reads of a document page.
 *
 * Images go in by same-origin relative URL, never inlined: twelve PNGs as data: URIs come close to
 * the render document's 40 MB cap. The render route's CSP (img-src 'self') and the print window's
 * request filter (images from the app server's own origin) both allow exactly that. Only the three
 * forms the app itself writes a slide under get through — a generated slide, an OpenRouter result
 * in the thumbs store, an upload — rebuilt from a checked file name; anything else is left out and
 * reported, never loaded.
 *
 * Without Chrome, Edge, Brave or Chromium printPdf cannot print. Like the audit report the
 * render document is then kept, and its one-time link handed back (renderUrl) so the user can
 * open it and use the browser's own Save as PDF: the page size is in the document, so the browser
 * takes it too.
 *
 * Plain server functions: the route calls exportCarouselPdf, and AI chat can call it the same way
 * with the scope it captured. Server-only (buildCarouselPdfHtml alone is pure).
 */

import { createHash } from "node:crypto";
import { activeScope } from "@/lib/brain/active";
import { brainScopeOf } from "@/lib/brain/scope";
import { resolveImage } from "@/lib/carousels/files";
import { getCarousel } from "@/lib/carousels/store";
import { RATIO_DIMS, type CarouselDoc, type CarouselRatio } from "@/lib/carousels/types";
import { pg } from "@/lib/db/pg";
import { isStoredFile, libraryPath, writeLibraryFile } from "@/lib/library/files";
import { getLibraryItem, LibraryError, registerLibraryFile, storeLibraryAsset, type RegisterLibraryInput } from "@/lib/library/store";
import { libraryFileUrl, type LibraryItem } from "@/lib/library/types";
import { isPdfError, pdfAvailable, printPdf } from "@/lib/pdf/print";
import { createRenderDoc, deleteRenderDoc, renderDocUrl } from "@/lib/reports/docs";

export type CarouselPdfFailure = "not_found" | "no_painted_slides" | "pdf_unavailable" | "too_large" | "failed";

/** A slide that is not a page of the PDF, and why. `index` is its place in the carousel, from 0. */
export interface SkippedSlide {
  index: number;
  /**
   * unpainted        no image yet
   * unsupported_url  an image the print window may not load (another site, a data: URI, a path
   *                  this app does not write slides under)
   * missing_image    the file behind the URL is gone or is not an image Chromium prints
   */
  reason: "unpainted" | "unsupported_url" | "missing_image";
}

export type CarouselPdfResult =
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
      /** Slides that were left out (unpainted ones included), so the caller can say so. */
      skipped: SkippedSlide[];
      /**
       * Nothing changed since this carousel was last exported to this Library: the item handed
       * back is that earlier PDF, not a new copy.
       */
      reused: boolean;
    }
  | { ok: false; reason: CarouselPdfFailure; message: string; renderUrl?: string };

export interface ExportCarouselPdfOptions {
  /**
   * The Brain the PDF is filed under, as registerLibraryFile takes it. A route passes the selected
   * one (activeScope); a background caller passes the scope it captured when it started.
   */
  scope: RegisterLibraryInput["scope"];
  /** Checked between steps and handed to the print. An abort rejects with the signal's reason. */
  signal?: AbortSignal;
}

/* ───────────────────────────── the print document ───────────────────────────── */

/** The three app URLs a slide is stored under, and the file names each store writes. */
const IMAGE_ROUTES = ["/api/carousels/img", "/api/thumbs/file", "/api/carousels/file"] as const;
const IMAGE_URL_RE = /^(\/api\/(?:carousels\/img|thumbs\/file|carousels\/file))\?name=([A-Za-z0-9._%/-]{1,300})$/;
/** One optional folder and an image file name; the union of what those three stores accept. */
const IMAGE_NAME_RE = /^(?:[A-Za-z0-9_-]{1,64}\/)?[A-Za-z0-9_-]{1,80}\.(?:png|jpe?g|webp|gif)$/i;

/**
 * The URL a slide image is printed from, rebuilt from its checked file name, or null for anything
 * else: another host, a protocol-relative or data: URL, a bundled /public path, a name that
 * climbs out of its folder, a file that is not an image.
 */
export function carouselPdfImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = IMAGE_URL_RE.exec(raw.trim());
  if (!m) return null;
  let name: string;
  try {
    name = decodeURIComponent(m[2]);
  } catch {
    return null;
  }
  if (!IMAGE_NAME_RE.test(name)) return null;
  const route = IMAGE_ROUTES.find((r) => r === m[1]);
  return route ? `${route}?name=${encodeURIComponent(name)}` : null;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Text or an attribute value made inert: every character markup could start with is escaped. */
export function escapeHtml(text: unknown): string {
  return String(text ?? "")
    .replace(CONTROL, "")
    .replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/**
 * The page a slide prints on, in CSS px: the ratio's target size (RATIO_DIMS), moved to the
 * nearest size Chromium prints exactly, with the ratio kept exact. A ratio the table does not know
 * prints as 4:5.
 *
 * printToPDF honours @page, but rounds the page up to a whole point and then to 1/300 inch, so a
 * side is exact only when it is a multiple of 6 pt, which is 8 CSS px. 1080 × 1350 is not: 1350 px
 * is 1012.5 pt, and it printed 810 × 1013.04 pt with a white strip 0.54 pt tall under every slide. So each side becomes a multiple of 8 px: 4:5 prints 1088 × 1360 (816 × 1020 pt), while 1:1 and 9:16 are already exact
 * at 1080 × 1080 and 1080 × 1920.
 */
export function carouselPageSize(ratio: CarouselRatio | string | null | undefined): { w: number; h: number } {
  // Own keys only: "constructor" or "toString" (a ratio stored by a hand-made PUT) would find
  // Object's own functions and print NaN-sized pages.
  const target = typeof ratio === "string" && Object.hasOwn(RATIO_DIMS, ratio) ? RATIO_DIMS[ratio as CarouselRatio] : RATIO_DIMS["4:5"];
  const g = gcd(target.w, target.h);
  const [a, b] = [target.w / g, target.h / g];
  // w = a·k and h = b·k are both multiples of 8 when k is a multiple of `step`.
  const need = (n: number) => 8 / gcd(8, n);
  const step = (need(a) * need(b)) / gcd(need(a), need(b));
  const k = Math.max(step, Math.round(g / step) * step);
  return { w: a * k, h: b * k };
}

export interface CarouselPdfPage {
  /** The slide's place in the carousel, from 0. */
  index: number;
  url: string;
}

export interface CarouselPdfHtml {
  html: string;
  /** What is printed, in order: one page each. Empty means there is nothing to print. */
  pages: CarouselPdfPage[];
  skipped: SkippedSlide[];
  size: { w: number; h: number };
}

/**
 * The print document: one full-bleed page per painted slide, in the carousel's order, sized by
 * @page. `missing` names slides (by place, from 0) whose image the caller could not read: they are
 * left out like an unpainted one, so a deleted file never prints as an empty page.
 *
 * On screen (the browser fallback) the same document shows the pages scaled to the window with a
 * one-line hint; none of that reaches print.
 */
export function buildCarouselPdfHtml(
  doc: Pick<CarouselDoc, "title" | "ratio" | "slides">,
  opts: { missing?: ReadonlySet<number> } = {},
): CarouselPdfHtml {
  const size = carouselPageSize(doc.ratio);
  const pages: CarouselPdfPage[] = [];
  const skipped: SkippedSlide[] = [];
  const slides = Array.isArray(doc.slides) ? doc.slides : [];
  slides.forEach((slide, index) => {
    const raw = typeof slide?.imageUrl === "string" ? slide.imageUrl.trim() : "";
    if (!raw) return skipped.push({ index, reason: "unpainted" });
    const url = carouselPdfImageUrl(raw);
    if (!url) return skipped.push({ index, reason: "unsupported_url" });
    if (opts.missing?.has(index)) return skipped.push({ index, reason: "missing_image" });
    pages.push({ index, url });
  });

  const title = String(doc.title ?? "").trim() || "Carousel";
  const { w, h } = size;
  const body = pages
    .map((p, n) => {
      const headline = String(slides[p.index]?.headline ?? "").trim();
      const alt = `Slide ${n + 1} of ${pages.length}${headline ? `: ${headline}` : ""}`;
      return `<div class="page"><img src="${escapeHtml(p.url)}" alt="${escapeHtml(alt)}"></div>`;
    })
    .join("\n");
  // `break-after` on every page but the last: a break after the last one is what prints a blank
  // trailing page. The screen rules only matter to the browser fallback.
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
@page { size: ${w}px ${h}px; margin: 0; }
html, body { margin: 0; padding: 0; background: #ffffff; }
.page { position: relative; width: ${w}px; height: ${h}px; overflow: hidden; break-after: page; break-inside: avoid; }
.page:last-of-type { break-after: auto; }
.page img { display: block; width: 100%; height: 100%; object-fit: cover; }
.hint { display: none; }
@media screen {
  html { background: #e7e5e4; }
  body { padding: 24px 16px; background: transparent; }
  .hint { display: block; max-width: ${w}px; margin: 0 auto 16px; font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #292524; }
  .page { width: min(${w}px, 100%); height: auto; aspect-ratio: ${w} / ${h}; margin: 0 auto 24px; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.2); }
}
</style>
</head>
<body>
<p class="hint">${escapeHtml(`${pages.length} ${pages.length === 1 ? "page" : "pages"}, one slide each. Print this page and choose Save as PDF: the page size and margins are already set.`)}</p>
${body}
</body>
</html>
`;
  return { html, pages, skipped, size };
}

/* ───────────────────────────── export ───────────────────────────── */

/** The image types Chromium prints, by their first bytes; the stores' own names can be wrong. */
function sniffImage(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { mime: "image/png", ext: "png" };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return { mime: "image/webp", ext: "webp" };
  if (buf.length >= 6 && buf.toString("latin1", 0, 4) === "GIF8") return { mime: "image/gif", ext: "gif" };
  return null;
}

/** "<slug>-linkedin.pdf": the title in lowercase ASCII words, or "carousel" when none is left. */
export function carouselPdfFileName(title: string | null | undefined): string {
  const slug = String(title ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${slug || "carousel"}-linkedin.pdf`;
}

function aborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("The PDF export was stopped.", "AbortError");
}

const fail = (reason: CarouselPdfFailure, message: string, renderUrl?: string): CarouselPdfResult =>
  renderUrl ? { ok: false, reason, message, renderUrl } : { ok: false, reason, message };

/** Bumped when the same print document and images would come out as a different PDF. */
const FINGERPRINT_VERSION = 1;

/**
 * What makes two exports the same PDF: the print document (title, page size, which slides in
 * which order, their alt text), the bytes of every image it prints, and the property the item is
 * filed with. The PDF's own sha256, which the Library dedupes on, cannot tell: Chromium stamps
 * every PDF with the second it was printed, so an unchanged carousel printed twice made two items.
 */
export function carouselPdfFingerprint(html: string, imageShas: readonly string[], property: string | null | undefined): string {
  return createHash("sha256")
    .update(JSON.stringify({ v: FINGERPRINT_VERSION, html, images: imageShas, property: property ?? null }))
    .digest("hex");
}

/**
 * The live PDF this Brain already holds for the same print of this carousel, or null. Without a
 * database a pending item is not looked for (the Library's byte dedupe still applies), and an
 * item whose file is gone is not handed back: a fresh print is filed instead.
 */
async function existingPdf(scope: string, carouselId: string, fingerprint: string): Promise<{ item: LibraryItem; rel: string } | null> {
  const db = await pg().catch(() => null);
  if (!db) return null;
  try {
    const { rows } = await db.query<{ id: string; rel_path: string }>(
      `SELECT id, rel_path
         FROM library_items
        WHERE scope = $1 AND source_kind = 'carousel' AND source_id = $2 AND kind = 'pdf'
          AND deleted_at IS NULL AND meta->>'fingerprint' = $3
        ORDER BY created_at DESC
        LIMIT 1`,
      [scope, carouselId, fingerprint],
    );
    const row = rows[0];
    if (!row) return null;
    const rel = String(row.rel_path);
    const abs = libraryPath(rel);
    if (!abs || !(await isStoredFile(abs))) return null;
    const item = await getLibraryItem(String(row.id), scope);
    return item ? { item, rel } : null;
  } catch (err) {
    console.warn("[carousels] earlier PDF not looked up:", (err as Error).message);
    return null;
  }
}

/** The success result for a filed item, new or handed back. */
function filed(
  item: { id: string; seq: number | null; title: string; rel: string; pages: number; bytes: number },
  fileName: string,
  skipped: SkippedSlide[],
  reused: boolean,
): CarouselPdfResult {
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
    skipped,
    reused,
  };
}

/**
 * The cover back at `rel` if Storage & cleanup took it in the moment between storing it and the
 * item that names it being written (lib/reports/audit/generate does the same for its cover).
 */
async function ensureCover(buf: Buffer, rel: string, ext: string): Promise<void> {
  const abs = libraryPath(rel);
  if (!abs || (await isStoredFile(abs))) return;
  try {
    await writeLibraryFile(buf, ext, { at: rel });
  } catch (err) {
    console.warn("[carousels] PDF cover could not be put back:", (err as Error).message);
  }
}

/**
 * Print a carousel's painted slides as a LinkedIn PDF and file it in the Library under
 * `opts.scope`, with the carousel's own property. Every outcome is a result, never a throw, except
 * an abort through `opts.signal`, which rejects with the signal's reason and saves nothing.
 *
 * Exporting a carousel that has not changed since its last export to this Library hands back
 * that PDF (`reused`) instead of printing a copy: a user clicking again, or an agent retrying,
 * gets the same item.
 */
export async function exportCarouselPdf(idOrSeq: string, opts: ExportCarouselPdfOptions): Promise<CarouselPdfResult> {
  const { signal } = opts;
  aborted(signal);
  const doc = await getCarousel(String(idOrSeq ?? "").trim()).catch(() => null);
  if (!doc) return fail("not_found", "That carousel is no longer saved.");
  aborted(signal);

  const planned = buildCarouselPdfHtml(doc);
  if (!planned.pages.length) {
    const painted = planned.skipped.some((s) => s.reason !== "unpainted");
    return fail(
      "no_painted_slides",
      painted ? "None of this carousel's slide images can be printed. Paint the slides again, then make the PDF." : "Paint at least one slide before making the PDF.",
    );
  }

  // Read every image first: a slide whose file Storage & cleanup removed would print as an empty
  // page, and a file that is not an image would print as a broken one. Slide 1 is also the cover.
  const missing = new Set<number>();
  const shas = new Map<number, string>();
  let cover: { buf: Buffer; mime: string; ext: string } | null = null;
  for (const page of planned.pages) {
    const found = await resolveImage(page.url).catch(() => null);
    const type = found ? sniffImage(found.buf) : null;
    if (!found || !type) missing.add(page.index);
    else {
      shas.set(page.index, createHash("sha256").update(found.buf).digest("hex"));
      if (!cover) cover = { buf: found.buf, ...type };
    }
    aborted(signal);
  }
  const built = missing.size ? buildCarouselPdfHtml(doc, { missing }) : planned;
  if (!built.pages.length) {
    return fail("no_painted_slides", "The images of this carousel's painted slides are gone. Paint the slides again, then make the PDF.");
  }

  // The Brain as registerLibraryFile works it out, so the earlier PDF is looked for where it was filed.
  const scope = opts.scope != null ? brainScopeOf(opts.scope) : await activeScope().catch(() => "");
  const fingerprint = carouselPdfFingerprint(
    built.html,
    built.pages.map((p) => shas.get(p.index) ?? ""),
    doc.property,
  );
  const fileName = carouselPdfFileName(doc.title);
  const earlier = async (): Promise<CarouselPdfResult | null> => {
    const found = await existingPdf(scope, doc.id, fingerprint);
    if (!found) return null;
    const { item, rel } = found;
    const pages = typeof item.preview.pages === "number" ? item.preview.pages : built.pages.length;
    return filed({ id: item.id, seq: item.seq, title: item.title, rel, pages, bytes: item.bytes ?? 0 }, fileName, built.skipped, true);
  };
  const unchanged = await earlier();
  aborted(signal);
  if (unchanged) return unchanged;

  let created: { docId: string; token: string };
  try {
    created = await createRenderDoc(built.html);
  } catch (err) {
    console.error("[carousels] PDF document not stored:", (err as Error).message);
    return fail("failed", "The PDF could not be made. Try again.");
  }

  let keepDoc = false;
  try {
    aborted(signal);
    let printed;
    try {
      // "A4" is only what the print service validates: the document's @page size wins.
      printed = await printPdf({ docId: created.docId, pageSize: "A4", signal });
    } catch (err) {
      aborted(signal);
      if (isPdfError(err)) {
        if (err.code === "pdf_unavailable") {
          keepDoc = true;
          // No browser to print with is said as such; one that refused or did not answer keeps print.ts's own words.
          const message = pdfAvailable()
            ? err.message
            : "PDF export needs Chrome, Edge, Brave or Chromium on this computer. Open the print view and use your browser's Save as PDF; the page size is already set.";
          return fail("pdf_unavailable", message, renderDocUrl(created.docId, created.token));
        }
        // print.ts words a render failure for a report; the detail goes to the log instead.
        if (err.code === "timeout") return fail("failed", "The PDF took too long to print. Try again.");
        console.error("[carousels] PDF print failed:", err.message);
        return fail("failed", "The PDF could not be printed. Try again.");
      }
      throw err;
    }
    aborted(signal);
    if (printed.pages !== built.pages.length) {
      // Chromium spilling a slide over two pages, or a blank page at the end: worth knowing, but
      // the PDF still holds every slide, so it is kept.
      console.warn(`[carousels] PDF has ${printed.pages} pages for ${built.pages.length} slides`);
    }

    // An export of the same carousel that ran alongside this one may have filed the same PDF
    // while this one printed: hand that one back rather than file a second copy.
    const meanwhile = await earlier();
    aborted(signal);
    if (meanwhile) return meanwhile;

    // The cover first, so the item can name it; then the item; then make sure the cover is still
    // there (Storage & cleanup may remove an image nothing referenced in the moment between).
    let coverRel: string | null = null;
    if (cover) {
      try {
        coverRel = (await storeLibraryAsset(cover.buf, { fileName: `cover.${cover.ext}`, mime: cover.mime, kind: "image" })).rel;
      } catch (err) {
        console.warn("[carousels] PDF cover not stored:", (err as Error).message);
      }
    }
    const title = `${String(doc.title ?? "").trim() || "Untitled carousel"} — LinkedIn PDF`;
    const size = built.size;
    const registered = await registerLibraryFile({
      buf: printed.pdf,
      fileName,
      mime: "application/pdf",
      kind: "pdf",
      title,
      origin: "carousel",
      sourceKind: "carousel",
      sourceId: doc.id,
      scope,
      property: doc.property,
      preview: { pages: printed.pages, ...(coverRel ? { cover: coverRel } : {}) },
      meta: {
        report: "carousel-linkedin-pdf",
        carouselId: doc.id,
        carouselSeq: doc.seq,
        ratio: doc.ratio,
        width: size.w,
        height: size.h,
        slides: built.pages.map((p) => p.index + 1),
        skipped: built.skipped.map((s) => ({ slide: s.index + 1, reason: s.reason })),
        fingerprint,
      },
    });
    if (coverRel && cover) await ensureCover(cover.buf, coverRel, cover.ext);
    // `deduped`: the very same bytes were already filed (two exports in the same second).
    return filed(
      { id: registered.id, seq: registered.seq, title: registered.item.title, rel: registered.rel, pages: printed.pages, bytes: printed.pdf.length },
      fileName,
      built.skipped,
      registered.deduped,
    );
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? err;
    if (err instanceof LibraryError && err.code === "too_large") {
      return fail("too_large", "This PDF is larger than the Library keeps (100 MB). Make it from fewer slides.");
    }
    console.error("[carousels] PDF export failed:", (err as Error)?.message ?? err);
    return fail("failed", "The PDF could not be made. Try again.");
  } finally {
    if (!keepDoc) await deleteRenderDoc(created.docId);
  }
}
