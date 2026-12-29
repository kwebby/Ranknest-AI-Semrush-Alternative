/**
 * An AI Flow document as a file: Markdown as it is, a standalone HTML page, or the Word document
 * AI Flow's "Word" download makes (Word-flavoured HTML with the Office namespaces, saved as .doc —
 * Word, Pages and Google Docs open it; the app has no .docx writer and no dependency for one).
 *
 * Moved out of POST /api/flow/export (which keeps answering the canvas exactly as before) so AI
 * chat's flow_export and the PDF print (lib/flow/pdf) build the very same files in-process.
 *
 * Everything is escaped: a document's words and links can come from pages a
 * research run read, so every character markup could start with is escaped before any Markdown is
 * turned into tags, a link's URL may hold no quote, space or angle bracket, only http(s), mailto
 * and relative links become <a>, and the HTML file's first word is a no-script CSP.
 *
 * Pure (no database, no network): the route, the chat tool and the tests share it.
 */

import { togglesAsText } from "@/lib/pictures/editor/markdown";

export type FlowExportFormat = "md" | "html" | "docx";

/** Shared print styles for the HTML and Word documents. */
export const EXPORT_STYLES =
  "body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:760px;margin:40px auto;line-height:1.7;color:#1a1a1a}h1,h2,h3{line-height:1.25}a{color:#1351d8}pre{background:#f5f5f7;padding:12px;border-radius:8px;overflow:auto}blockquote{border-left:3px solid #ddd;margin:0;padding-left:14px;color:#555}";

/**
 * Text for HTML, element content and attribute values alike: quotes too, or a `"` in a link's
 * URL ends the href and starts an attribute of its own (`…ref"/onfocus=…`). The document's words
 * and links can come from pages a research run read.
 */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Schemes a link may use; a URL with no scheme (a path, a #fragment) is relative and fine too. */
const LINK_SCHEMES = new Set(["http", "https", "mailto"]);

/** A Markdown link as an <a>, or its text as written when its URL is not one a document links to (javascript:, data:). */
function link(whole: string, text: string, href: string): string {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]?.toLowerCase();
  return scheme && !LINK_SCHEMES.has(scheme) ? whole : `<a href="${href}">${text}</a>`;
}

/**
 * Bold / italic / code / links inside a line. Escaping happens first, always, so a link's URL is
 * already escaped text when it lands in the href, and it may hold no quote, space or angle bracket.
 */
function inline(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\(([^)\s"'<>]+)\)/g, link);
}

/**
 * The HTML export's first word: no script, no frame, nothing fetched — only its own styles. It
 * holds wherever the file is opened (a browser, the print frame), even if something in the
 * document were to slip past the escaping.
 */
export const NO_SCRIPT_CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`;

/**
 * A social post's image, embedded in its export (lib/flow/socialImages PostImage): a data: URI only,
 * so the file stays whole on its own and the CSP still fetches nothing — it only lets that inline
 * image draw (img-src data:).
 */
export interface ExportImage {
  dataUri: string;
  alt: string;
  /** Its pixel size, for the width/height the documents give it (Word ignores CSS max-width). */
  w?: number;
  h?: number;
}

/** How wide a post's image is set in an exported document: a readable column, its shape kept. */
export const EXPORT_IMAGE_WIDTH = 480;

/** The width/height an exported image is set at: EXPORT_IMAGE_WIDTH wide (or its own width if smaller). */
export function exportImageBox(image: Pick<ExportImage, "w" | "h">): { width: number; height: number } | null {
  if (!image.w || !image.h || image.w <= 0 || image.h <= 0) return null;
  const width = Math.min(EXPORT_IMAGE_WIDTH, Math.round(image.w));
  return { width, height: Math.round((width * image.h) / image.w) };
}

const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;

const cspFor = (image?: ExportImage | null): string =>
  image && DATA_IMAGE_RE.test(image.dataUri)
    ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`
    : NO_SCRIPT_CSP;

/**
 * The document's HTML with the image placed under its title (or first, when it has none). `src` is
 * the data: URI (HTML, print) or, for Word, the MHTML part the image travels in.
 */
function withImage(html: string, image?: ExportImage | null, src?: string): string {
  if (!image || !DATA_IMAGE_RE.test(image.dataUri)) return html;
  const box = exportImageBox(image);
  const size = box ? ` width="${box.width}" height="${box.height}"` : "";
  const figure = `<figure style="margin:0 0 24px"><img src="${src ?? image.dataUri}" alt="${escapeHtml(image.alt)}"${size} style="display:block;max-width:100%;height:auto;border-radius:8px"></figure>`;
  const at = html.indexOf("</h1>");
  return at === -1 ? `${figure}\n${html}` : `${html.slice(0, at + 5)}\n${figure}${html.slice(at + 5)}`;
}

/**
 * The Markdown of a post that travels with its image file (the Markdown export's zip): the image
 * line goes under the title, pointing at the file beside it.
 */
export function markdownWithImage(markdown: string, fileName: string, alt: string): string {
  const line = `![${alt.replace(/[[\]\n]/g, " ").trim()}](${fileName})`;
  const m = /^#\s+.*$/m.exec(markdown);
  if (!m) return `${line}\n\n${markdown}`;
  const end = m.index + m[0].length;
  return `${markdown.slice(0, end)}\n\n${line}${markdown.slice(end)}`;
}

/**
 * A small line-based Markdown → HTML pass: headings, fenced code, blockquotes,
 * ordered/unordered lists, rules and paragraphs. Deliberately not a full parser — the
 * input is our own generated Markdown, and pulling in a parser for a download button
 * is not worth the bundle.
 */
export function markdownToHtml(markdown: string): string {
  // Toggles are saved as <details>, which these documents would show as tags.
  const lines = togglesAsText(markdown).split("\n");
  const out: string[] = [];
  let i = 0;
  let listTag: "ul" | "ol" | null = null;

  const closeList = (): void => {
    if (listTag) {
      out.push(`</${listTag}>`);
      listTag = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.match(/^\s*```/)) {
      closeList();
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); ) {
        code.push(escapeHtml(lines[i]));
        i++;
      }
      i++;
      out.push(`<pre><code>${code.join("\n")}</code></pre>`);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      closeList();
      out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
      i++;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      closeList();
      out.push(`<blockquote>${inline(line.replace(/^\s*>\s?/, ""))}</blockquote>`);
      i++;
      continue;
    }

    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const tag = bullet ? "ul" : "ol";
      if (listTag !== tag) {
        closeList();
        out.push(`<${tag}>`);
        listTag = tag;
      }
      out.push(`<li>${inline((bullet ?? numbered)![1])}</li>`);
      i++;
      continue;
    }

    if (/^\s*---+\s*$/.test(line)) {
      closeList();
      out.push("<hr>");
      i++;
      continue;
    }

    if (line.trim() === "") {
      closeList();
      i++;
      continue;
    }

    closeList();
    out.push(`<p>${inline(line)}</p>`);
    i++;
  }

  closeList();
  return out.join("\n");
}

/** The file name AI Flow gives an export: the title slugged, 50 characters at most ("content" when nothing is left). */
export function exportSlug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50) || "content"
  );
}

/** The standalone HTML page: the no-script CSP first, the title, the shared styles. */
export function htmlDocument(markdown: string, title: string, image?: ExportImage | null): string {
  return `<!doctype html><html><head><meta charset="utf-8">${cspFor(image)}<title>${escapeHtml(title)}</title><style>${EXPORT_STYLES}</style></head><body>${withImage(markdownToHtml(markdown), image)}</body></html>`;
}

/** The Word document: Word-flavoured HTML with the Office namespaces (saved as .doc). */
export function wordDocument(markdown: string, title: string, image?: ExportImage | null): string {
  const page = (src?: string) =>
    `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${EXPORT_STYLES}</style></head><body>${withImage(markdownToHtml(markdown), image, src)}</body></html>`;
  if (!image || !DATA_IMAGE_RE.test(image.dataUri)) return page();
  return wordWebArchive(page, image);
}

const MHTML_BOUNDARY = "----=_NextPart_RanknestAI_Flow";
const MHTML_BASE = "file:///C:/RanknestAI/post";
const base64Lines = (b64: string): string => b64.replace(/(.{76})/g, "$1\r\n");

/**
 * Word with a picture: Word does not draw a data: URI inside an HTML .doc, but it opens a web
 * archive (MHTML, multipart/related) saved as .doc — the page and the image as separate parts, the
 * page's <img> pointing at the image part's Content-Location. This is the shape Word itself writes
 * for "Single File Web Page"; the image has width/height because Word ignores CSS max-width.
 */
function wordWebArchive(page: (src: string) => string, image: ExportImage): string {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,(.*)$/.exec(image.dataUri)!;
  const ext = m[1] === "image/jpeg" ? "jpg" : m[1] === "image/webp" ? "webp" : "png";
  const imageLocation = `${MHTML_BASE}_files/image001.${ext}`;
  const html = Buffer.from(page(imageLocation), "utf8").toString("base64");
  return [
    "MIME-Version: 1.0",
    `Content-Type: multipart/related; boundary="${MHTML_BOUNDARY}"; type="text/html"`,
    "",
    "This is a multi-part message in MIME format.",
    "",
    `--${MHTML_BOUNDARY}`,
    'Content-Type: text/html; charset="utf-8"',
    "Content-Transfer-Encoding: base64",
    `Content-Location: ${MHTML_BASE}.htm`,
    "",
    base64Lines(html),
    "",
    `--${MHTML_BOUNDARY}`,
    `Content-Type: ${m[1]}`,
    "Content-Transfer-Encoding: base64",
    `Content-Location: ${imageLocation}`,
    "",
    base64Lines(m[2]),
    "",
    `--${MHTML_BOUNDARY}--`,
    "",
  ].join("\r\n");
}

export interface FlowExportFile {
  body: string;
  /** "md" | "html" | "doc" — the extension the file is saved under. */
  ext: "md" | "html" | "doc";
  mime: string;
  fileName: string;
}

/** A document as the file the export route downloads, for `format`. `title` is cut to 120 characters, as the route cuts it. */
export function buildFlowExport(markdown: string, title: string, format: FlowExportFormat, image?: ExportImage | null): FlowExportFile {
  const name = (title || "Untitled").slice(0, 120);
  const slug = exportSlug(name);
  if (format === "md") return { body: markdown, ext: "md", mime: "text/markdown; charset=utf-8", fileName: `${slug}.md` };
  if (format === "html") return { body: htmlDocument(markdown, name, image), ext: "html", mime: "text/html; charset=utf-8", fileName: `${slug}.html` };
  return { body: wordDocument(markdown, name, image), ext: "doc", mime: "application/msword; charset=utf-8", fileName: `${slug}.doc` };
}

/**
 * The document laid out for the PDF print (lib/flow/pdf): the HTML export's escaping, CSP and
 * styles, an A4 page with margins, and — on screen only, for the browser fallback — one line
 * saying how to save it as a PDF.
 */
export function printDocument(markdown: string, title: string, image?: ExportImage | null): string {
  const name = (title || "Untitled").slice(0, 120);
  const print =
    "@page{size:A4;margin:18mm 16mm}@media print{body{max-width:none;margin:0}.hint{display:none}a{color:#1a1a1a}pre,blockquote,li{break-inside:avoid}h1,h2,h3{break-after:avoid}}" +
    "@media screen{.hint{font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#44403c;background:#f5f5f4;border-radius:8px;padding:8px 12px}}";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${cspFor(image)}<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(name)}</title><style>${EXPORT_STYLES}${print}</style></head><body><p class="hint">Print this page and choose Save as PDF: the page size and margins are already set.</p>${withImage(markdownToHtml(markdown), image)}</body></html>`;
}
