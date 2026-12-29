/**
 * Just enough PDF reading to check what the print bridge hands back, with no PDF library.
 * Pure; safe on server and client.
 */

/** True when the bytes start with the PDF header. */
export function isPdf(bytes: Uint8Array): boolean {
  return bytes.length > 8 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";
}

/**
 * A PDF's object syntax alone: every stream body, string and comment cut out. Report text reaches
 * the PDF as strings (the /Title from <title>, a link's /URI) and inside content streams, and any
 * of those can spell "/Type /Page"; counting in the raw bytes made a 1-page report with three such
 * links read as 5 pages. Strings nest balanced parentheses and escape with "\"; a stream runs from
 * the line after "stream" to "endstream".
 */
function pdfSyntax(text: string): string {
  const parts: string[] = [];
  const next = /[(%]|\bstream\r?\n/g;
  let from = 0;
  for (let m = next.exec(text); m; m = next.exec(text)) {
    parts.push(text.slice(from, m.index));
    let end: number;
    if (m[0] === "(") {
      let depth = 0;
      for (end = m.index; end < text.length; end++) {
        const c = text.charCodeAt(end);
        if (c === 0x5c) end++; // "\": the next character is escaped
        else if (c === 0x28) depth++;
        else if (c === 0x29 && --depth === 0) break;
      }
      end = Math.min(end + 1, text.length);
      parts.push("()");
    } else if (m[0] === "%") {
      const eol = /[\r\n]/g;
      eol.lastIndex = m.index;
      end = eol.exec(text) ? eol.lastIndex : text.length;
      parts.push("\n");
    } else {
      const close = text.indexOf("endstream", next.lastIndex);
      end = close < 0 ? text.length : close + "endstream".length;
      parts.push("stream endstream");
    }
    from = end;
    next.lastIndex = end;
  }
  parts.push(text.slice(from));
  return parts.join("");
}

/** A PDF name ends at whitespace or a delimiter: "/Page" here, but not "/Pages" or "/PageLabels". */
const NAME_END = String.raw`(?=[\s()<>\[\]{}/%]|$)`;
const PAGE_OBJECT = new RegExp(String.raw`/Type\s*/Page${NAME_END}`, "g");
const PAGE_TREE_COUNT = new RegExp(String.raw`/Type\s*/Pages${NAME_END}[^>]*?/Count\s+(\d+)`, "g");

/**
 * Pages in a PDF: its /Type /Page objects (not /Pages), counted in the object syntax only.
 * Chromium writes page objects uncompressed; if a writer ever hid them in object streams, the
 * page tree's /Count still says. 0 when neither is readable. scripts/launcher/print-rules.mjs
 * counts the same way.
 */
export function countPdfPages(bytes: Uint8Array): number {
  const text = pdfSyntax(Buffer.from(bytes).toString("latin1"));
  const pages = (text.match(PAGE_OBJECT) ?? []).length;
  if (pages) return pages;
  let max = 0;
  for (const m of text.matchAll(PAGE_TREE_COUNT)) max = Math.max(max, Number(m[1]));
  return max;
}
