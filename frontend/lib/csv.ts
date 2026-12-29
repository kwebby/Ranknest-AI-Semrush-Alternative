/**
 * The one CSV writer, for the browser download (lib/export.ts) and for every CSV the server
 * stores in the Library (lib/library). Pure: no DOM, no node: imports, safe on both sides.
 *
 * Why each rule exists:
 *  - A UTF-8 byte-order mark. Excel opens a BOM-less CSV in the machine's legacy code page, so
 *    "Café" and every non-Latin title arrived as mojibake in the user's client reports.
 *  - CRLF between records, as RFC 4180 writes it. Excel and Sheets read either, but some
 *    importers (older Excel on Windows, a few BI tools) split records on CRLF only.
 *  - RFC 4180 quoting: a cell holding a quote, comma, CR or LF is wrapped and its quotes
 *    doubled. Anything else is written bare.
 *  - Formula neutralising. These files carry crawled titles, anchors, URLs and AI text, and they
 *    go to third parties. A cell that starts with = + - @ (or a tab or CR, which some
 *    spreadsheets skip before reading those) is run as a formula when the client opens it —
 *    `=HYPERLINK(...)` or a DDE payload. Such cells get a leading apostrophe so they read as
 *    text. Real numbers are left alone: a number-typed -12 is data, and so is the string "-12"
 *    (a delta someone formatted), since no spreadsheet runs a bare number.
 */

export type CsvCell = string | number | boolean | null | undefined;
export type CsvRow = CsvCell[];

export const CSV_BOM = "﻿";
export const CSV_MIME = "text/csv;charset=utf-8";

/** A plain decimal number, signed or not, optionally with an exponent: never a formula. */
const PLAIN_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
/** What a spreadsheet may treat as the start of a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;
/** What forces a cell into quotes (RFC 4180, plus a lone CR). */
const NEEDS_QUOTES = /[",\r\n]/;

/** A cell's text as it will appear in the file, before quoting. */
export function csvText(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  const s = String(value);
  return FORMULA_START.test(s) && !PLAIN_NUMBER.test(s) ? `'${s}` : s;
}

/** One cell, neutralised and quoted when it has to be. */
export function csvCell(value: CsvCell): string {
  const s = csvText(value);
  return NEEDS_QUOTES.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * The whole file: BOM, header record, data records, CRLF between them (none after the last).
 * Ragged rows are written as they come; a spreadsheet pads them, and padding here would invent
 * empty values the caller did not send.
 */
export function toCsv(headers: string[], rows: CsvRow[], opts: { bom?: boolean } = {}): string {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) lines.push((row ?? []).map(csvCell).join(","));
  return `${opts.bom === false ? "" : CSV_BOM}${lines.join("\r\n")}`;
}

/**
 * Reads CSV text back: the first record as headers, up to `maxRows` data records kept, and
 * every record counted. For previews of uploaded CSVs, so it is forgiving rather than strict:
 * a stray quote inside an unquoted cell is kept as text, an unterminated quote runs to the end,
 * and LF, CRLF and lone CR all end a record. A BOM and one trailing line break are ignored.
 * Our own neutralising apostrophes are left in place: a preview shows the file as written.
 */
export function parseCsv(text: string, opts: { maxRows?: number } = {}): { headers: string[]; rows: string[][]; rowCount: number } {
  const maxRows = Math.max(0, opts.maxRows ?? Infinity);
  const src = text.startsWith(CSV_BOM) ? text.slice(1) : text;
  let headers: string[] | null = null;
  const rows: string[][] = [];
  let rowCount = 0;
  let record: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  const endCell = () => {
    record.push(cell);
    cell = "";
  };
  const endRecord = () => {
    endCell();
    if (!headers) headers = record;
    else {
      rowCount++;
      if (rows.length < maxRows) rows.push(record);
    }
    record = [];
  };
  while (i < src.length) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === "") {
      quoted = true;
      i++;
    } else if (ch === ",") {
      endCell();
      i++;
    } else if (ch === "\r" || ch === "\n") {
      endRecord();
      i += ch === "\r" && src[i + 1] === "\n" ? 2 : 1;
    } else {
      cell += ch;
      i++;
    }
  }
  // The last record, unless the text ended exactly on a line break.
  if (cell !== "" || record.length || quoted) endRecord();
  return { headers: headers ?? [], rows, rowCount };
}
