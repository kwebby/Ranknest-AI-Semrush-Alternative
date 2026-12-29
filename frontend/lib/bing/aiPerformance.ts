/**
 * AI Performance (Copilot and Bing AI citations). Bing has no API for it, so the user
 * imports the CSV files Bing Webmaster Tools exports, one per panel. A file is recognised by its header
 * row, never by its name:
 *
 *   overview   Date, Citations, Cited Pages
 *   pages      Page, Citations
 *   queries    Grounding Query, Intent, Topic, Citations, Citation Share
 *
 * Bing's exports follow the viewer's locale, so this reads a BOM (UTF-8 or UTF-16), quotes, `,` `;`
 * or tab separators, numbers like "1.234,5", "1,234.5", "1 234" and "12,5 %", and dates like
 * 2026-11-30, 11/30/2026, 30/11/2026, 30.11.2026 and "Nov 30, 2026". Extra columns (Subtopic …) are
 * ignored. An Excel file, or a header row that's none of the three, is refused with words that say
 * what to do; no spreadsheet library is used.
 *
 * Pure: client-safe.
 */

import type { DateWindow } from "@/lib/gsc/types";
import type {
  AiBreakdown,
  AiImport,
  AiKind,
  AiOverviewImport,
  AiOverviewRow,
  AiPageRow,
  AiPagesImport,
  AiPerformance,
  AiQueriesImport,
  AiQueryRow,
  ShareUnit,
} from "./types";

export type { ShareUnit } from "./types";

export type ParsedAi =
  | { ok: true; kind: "overview"; rows: AiOverviewRow[]; range: DateWindow | null; skipped: number }
  | { ok: true; kind: "pages"; rows: AiPageRow[]; range: null; skipped: number }
  | { ok: true; kind: "queries"; rows: AiQueryRow[]; range: null; skipped: number; shareUnit: ShareUnit | null }
  | { ok: false; message: string };

/** The largest file read (a sampled export is far smaller). */
export const MAX_AI_FILE_BYTES = 5 * 1024 * 1024;

export const EXCEL_MESSAGE =
  "This is an Excel file. In Bing Webmaster Tools, open AI Performance, choose Export → CSV for the same panel, and import that file instead.";

/* ── text ────────────────────────────────────────────────────────────────── */

/** Bytes → text, honouring a UTF-8 or UTF-16 BOM. null for an Excel workbook (xlsx or old xls). */
export function decodeAiFile(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return null; // xlsx (a zip)
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return null; // xls
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2));
  return new TextDecoder("utf-8").decode(b).replace(/^﻿/, "");
}

/** The separator the header row uses most, outside quotes: `,`, `;` or tab. */
function separatorOf(line: string): string {
  const counts = new Map([[",", 0], [";", 0], ["\t", 0]]);
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && counts.has(ch)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let best = ",";
  for (const [sep, n] of counts) if (n > (counts.get(best) ?? 0)) best = sep;
  return best;
}

/** Excel's "sep=;" first line: which separator the file uses. */
const SEP_LINE = /^"?sep=(.)"?[ \t]*(?:\r\n|\n|\r|$)/i;

/**
 * RFC 4180 rows: quoted fields may hold the separator, quotes ("") and line breaks. A leading
 * "sep=;" / "sep=," line (Excel writes it) names the separator and is not a row.
 */
export function parseDelimited(text: string, separator?: string): string[][] {
  let body = text.replace(/^﻿/, "");
  const hint = SEP_LINE.exec(body);
  if (hint) body = body.slice(hint[0].length);
  const firstLine = body.split(/\r?\n|\r/, 1)[0] ?? "";
  const sep = separator ?? hint?.[1] ?? separatorOf(firstLine);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field.trim() === "") {
      field = "";
      quoted = true;
    } else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((f) => f.trim())).filter((r) => r.some((f) => f !== ""));
}

/* ── numbers ─────────────────────────────────────────────────────────────── */

/**
 * "1.234,5" → 1234.5, "1,234.5" → 1234.5, "1 234" → 1234, "12,5 %" → 12.5 (percent: true).
 * `whole` is for counts, where "1,234" and "1.234" are both a thousands group. null for anything else.
 */
export function parseNumber(raw: string, whole = false): { value: number; percent: boolean } | null {
  let s = raw.trim().replace(/[   ' ]/g, "");
  const percent = /%$/.test(s);
  s = s.replace(/%$/, "");
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  if (!s || !/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const dot = s.lastIndexOf(".");
  const comma = s.lastIndexOf(",");
  let normal: string;
  if (dot >= 0 && comma >= 0) {
    // Both: whichever comes last is the decimal point.
    normal = dot > comma ? s.replace(/,/g, "") : s.replace(/\./g, "").replace(",", ".");
  } else if (comma >= 0) {
    const groups = /^\d{1,3}(,\d{3})+$/.test(s);
    normal = (s.match(/,/g)?.length ?? 0) > 1 || (whole && groups) ? s.replace(/,/g, "") : s.replace(",", ".");
  } else if (dot >= 0) {
    const groups = /^\d{1,3}(\.\d{3})+$/.test(s);
    normal = (s.match(/\./g)?.length ?? 0) > 1 || (whole && groups) ? s.replace(/\./g, "") : s;
  } else normal = s;
  if (!/^\d+(\.\d+)?$/.test(normal) && !/^\d*\.\d+$/.test(normal)) return null;
  const value = Number(normal) * (negative ? -1 : 1);
  return Number.isFinite(value) ? { value, percent } : null;
}

const count = (raw: string): number | null => {
  const n = parseNumber(raw, true);
  return n && n.value >= 0 ? Math.round(n.value) : null;
};

/**
 * How a Citation Share column is written, decided once for the whole column, never value by value (a
 * lone "0.8" or "1" could be either): "percent" when every value has a % sign or any value is above 1,
 * "fraction" when they're all 0–1 (0.125 = 12.5%). null when the column has no number.
 */
export function shareUnitOf(values: string[]): ShareUnit | null {
  const read = values.filter((v) => v.trim()).map((v) => parseNumber(v)).filter((n): n is { value: number; percent: boolean } => n !== null && n.value >= 0);
  if (!read.length) return null;
  return read.every((n) => n.percent) || read.some((n) => n.value > 1) ? "percent" : "fraction";
}

/** One Citation Share as 0–1, read in its column's unit (a value with a % sign is always a percent). */
export function shareIn(raw: string, unit: ShareUnit | null): number | null {
  if (!raw.trim()) return null;
  const n = parseNumber(raw);
  if (!n || n.value < 0) return null;
  const v = n.percent || unit === "percent" ? n.value / 100 : n.value;
  return v <= 1 ? Math.round(v * 1e6) / 1e6 : null;
}

/** What the import result says about it: "Citation share read as percent" / "… as fractions". */
export const SHARE_UNIT_WORDS: Record<ShareUnit, string> = { percent: "Citation share read as percent", fraction: "Citation share read as fractions (0.125 = 12.5%)" };

/* ── dates ───────────────────────────────────────────────────────────────── */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");

function isoOf(y: number, m: number, d: number): string | null {
  if (!(y >= 1900 && y <= 2999 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/**
 * A column's dates. "a/b/yyyy" is month first unless some row's first number is above 12 (then the
 * whole column is day first), so one file is never read two ways.
 */
export function parseDates(values: string[]): (string | null)[] {
  const slashed = values.map((v) => /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(v.trim()));
  const dayFirst = slashed.some((m) => m && Number(m[1]) > 12);
  return values.map((raw, i) => {
    const v = raw.trim().replace(/T.*$/, "");
    let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(v);
    if (m) return isoOf(+m[1], +m[2], +m[3]);
    m = slashed[i];
    if (m) return dayFirst ? isoOf(+m[3], +m[2], +m[1]) : isoOf(+m[3], +m[1], +m[2]);
    m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(v);
    if (m) return isoOf(+m[3], +m[2], +m[1]);
    m = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})$/.exec(v);
    if (m && MONTHS.includes(m[1].toLowerCase())) return isoOf(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
    m = /^(\d{1,2}) ([A-Za-z]{3})[a-z]*\.? (\d{4})$/.exec(v);
    if (m && MONTHS.includes(m[2].toLowerCase())) return isoOf(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
    return null;
  });
}

/* ── which file is it ────────────────────────────────────────────────────── */

const norm = (h: string) => h.replace(/^﻿/, "").trim().toLowerCase().replace(/[_\s]+/g, " ").replace(/[^a-z0-9 ]/g, "").trim();

/** Each column's accepted names, normalised (Bing's UI keys are accepted too: CitationRate, Query …). */
const COLUMNS = {
  date: ["date", "day"],
  citations: ["citations", "total citations"],
  citedPages: ["cited pages", "average cited pages", "avg cited pages", "citedpages"],
  page: ["page", "url", "page url", "cited page"],
  query: ["grounding query", "query", "grounding queries"],
  intent: ["intent"],
  topic: ["topic"],
  share: ["citation share", "citationrate", "citation rate", "share"],
} as const;
type Column = keyof typeof COLUMNS;

const KINDS: { kind: AiKind; needs: Column[] }[] = [
  { kind: "queries", needs: ["query", "citations"] },
  { kind: "overview", needs: ["date", "citations"] },
  { kind: "pages", needs: ["page", "citations"] },
];

const EXPECTED =
  "RanknestAI reads Bing's AI Performance exports: citations by day (Date, Citations, Cited Pages), cited pages (Page, Citations) and grounding queries (Grounding Query, Intent, Topic, Citations, Citation Share).";

/** Reads one export. `fileName` only decides the Excel message; the header row decides the kind. */
export function parseAiCsv(text: string, fileName = ""): ParsedAi {
  if (/\.(xlsx|xlsm|xls)$/i.test(fileName.trim())) return { ok: false, message: EXCEL_MESSAGE };
  const rows = parseDelimited(text);
  if (!rows.length) return { ok: false, message: "The file is empty." };
  const header = rows[0].map(norm);
  const at = (col: Column) => header.findIndex((h) => (COLUMNS[col] as readonly string[]).includes(h));
  const found = KINDS.find((k) => k.needs.every((c) => at(c) >= 0));
  if (!found) {
    const shown = rows[0].slice(0, 6).map((h) => `"${h}"`).join(", ");
    return { ok: false, message: `These columns aren't an AI Performance export: ${shown}. ${EXPECTED}` };
  }
  const body = rows.slice(1);
  let skipped = 0;

  if (found.kind === "overview") {
    const di = at("date"), ci = at("citations"), pi = at("citedPages");
    const dates = parseDates(body.map((r) => r[di] ?? ""));
    const byDay = new Map<string, AiOverviewRow>();
    body.forEach((r, i) => {
      const date = dates[i], citations = count(r[ci] ?? "");
      const cited = pi >= 0 ? parseNumber(r[pi] ?? "") : { value: 0, percent: false };
      if (!date || citations === null || !cited || cited.value < 0) {
        skipped += 1;
        return;
      }
      // A day twice (two exports pasted together): the later row wins.
      byDay.set(date, { date, citations, citedPages: Math.round(cited.value * 100) / 100 });
    });
    const out = [...byDay.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!out.length) return { ok: false, message: "No day in this file could be read. Check that its Date column holds dates." };
    return { ok: true, kind: "overview", rows: out, range: { startDate: out[0].date, endDate: out[out.length - 1].date }, skipped };
  }

  if (found.kind === "pages") {
    const pi = at("page"), ci = at("citations");
    const byPage = new Map<string, AiPageRow>();
    for (const r of body) {
      const page = (r[pi] ?? "").trim(), citations = count(r[ci] ?? "");
      if (!page || citations === null || /^total$/i.test(page)) {
        skipped += 1;
        continue;
      }
      const was = byPage.get(page);
      if (was) was.citations += citations;
      else byPage.set(page, { page, citations });
    }
    const out = [...byPage.values()].sort((a, b) => b.citations - a.citations || (a.page < b.page ? -1 : 1));
    if (!out.length) return { ok: false, message: "No page in this file could be read." };
    return { ok: true, kind: "pages", rows: out, range: null, skipped };
  }

  const qi = at("query"), ii = at("intent"), ti = at("topic"), ci = at("citations"), si = at("share");
  const kept = body.filter((r) => (r[qi] ?? "").trim() && count(r[ci] ?? "") !== null);
  // Percent or fractions: decided from the column's readable rows, then every row is read the same way.
  const shareUnit = si >= 0 ? shareUnitOf(kept.map((r) => r[si] ?? "")) : null;
  const out: AiQueryRow[] = [];
  for (const r of body) {
    const query = (r[qi] ?? "").trim(), citations = count(r[ci] ?? "");
    if (!query || citations === null) {
      skipped += 1;
      continue;
    }
    out.push({ query, intent: ii >= 0 ? (r[ii] ?? "").trim() : "", topic: ti >= 0 ? (r[ti] ?? "").trim() : "", citations, share: si >= 0 ? shareIn(r[si] ?? "", shareUnit) : null });
  }
  out.sort((a, b) => b.citations - a.citations || (a.query < b.query ? -1 : 1));
  if (!out.length) return { ok: false, message: "No grounding query in this file could be read." };
  return { ok: true, kind: "queries", rows: out, range: null, skipped, shareUnit };
}

/** Reads one uploaded file's bytes. */
export function parseAiFile(bytes: Uint8Array, fileName = ""): ParsedAi {
  if (bytes.byteLength > MAX_AI_FILE_BYTES) return { ok: false, message: "This file is larger than 5 MB, so it isn't an AI Performance export." };
  if (/\.(xlsx|xlsm|xls)$/i.test(fileName.trim())) return { ok: false, message: EXCEL_MESSAGE };
  const text = decodeAiFile(bytes);
  if (text === null) return { ok: false, message: EXCEL_MESSAGE };
  return parseAiCsv(text, fileName);
}

/** A parsed file as it's kept: re-importing a kind replaces it. */
export function toImport(parsed: Extract<ParsedAi, { ok: true }>, fileName: string, importedAt: string, range: DateWindow | null = null): AiImport {
  const base = { importedAt, fileName: fileName.slice(0, 200), rowCount: parsed.rows.length };
  if (parsed.kind === "overview") return { ...base, kind: "overview", rows: parsed.rows, range: parsed.range } satisfies AiOverviewImport;
  if (parsed.kind === "pages") return { ...base, kind: "pages", rows: parsed.rows, range } satisfies AiPagesImport;
  return { ...base, kind: "queries", rows: parsed.rows, range, shareUnit: parsed.shareUnit } satisfies AiQueriesImport;
}

function breakdown(rows: AiQueryRow[], of: (r: AiQueryRow) => string): AiBreakdown[] {
  const by = new Map<string, AiBreakdown>();
  for (const r of rows) {
    const name = of(r) || "Not given";
    const b = by.get(name) ?? { name, citations: 0, queries: 0 };
    b.citations += r.citations;
    b.queries += 1;
    by.set(name, b);
  }
  return [...by.values()].sort((a, b) => b.citations - a.citations || (a.name < b.name ? -1 : 1));
}

/** The three imports of one property, with their sums. null when nothing is imported. */
export function buildAiPerformance(
  siteUrl: string,
  overview: AiOverviewImport | null,
  pages: AiPagesImport | null,
  queries: AiQueriesImport | null,
): AiPerformance | null {
  if (!overview && !pages && !queries) return null;
  const days = overview?.rows.length ?? 0;
  const citations = overview ? overview.rows.reduce((s, r) => s + r.citations, 0) : pages ? pages.rows.reduce((s, r) => s + r.citations, 0) : null;
  const avgCitedPages = overview && days ? Math.round((overview.rows.reduce((s, r) => s + r.citedPages, 0) / days) * 10) / 10 : null;
  return {
    siteUrl,
    overview,
    pages,
    queries,
    summary: {
      citations,
      avgCitedPages,
      days,
      pages: pages?.rows.length ?? 0,
      queries: queries?.rows.length ?? 0,
      intents: queries ? breakdown(queries.rows, (r) => r.intent) : [],
      topics: queries ? breakdown(queries.rows, (r) => r.topic) : [],
    },
  };
}
