/**
 * The one ordering every sortable table in the app uses — DataTable's and the hand-built
 * <table>s' alike (useTableSort / SortableTh wrap it for React).
 *
 * Cells are compared the way a user reads them, not as raw strings: "3.45%", "1.2k", "$1,200",
 * "#4", "1.2s"/"45ms", "2.5 MB" and dates compare as numbers, text compares case-insensitively with digit
 * runs as numbers ("page 2" before "page 10"). Empty cells ("", "—", "n/a", null) always sink to
 * the bottom whichever way the column is sorted, and rows that tie keep the order they came in.
 *
 * A few readings depend on the rest of the column, so a column is read as a whole:
 *   - "5m" is 5 million, unless the column also holds times ("45s", "120ms", "2h"), when it is 5
 *     minutes and every time compares in one unit.
 *   - "03/04/2026" is a date only when the column settles which number is the day: one cell with a
 *     day above 12 ("15/03/2026" or "03/15/2026") decides it for all; dd.mm.yyyy is always day-first.
 *     A column that never settles it, or contradicts itself, stays text.
 */

export type SortDir = "asc" | "desc";

/** A sort key: rank 0 is a number or a date, 1 is text, 2 is empty (always last). */
interface SortKey {
  rank: 0 | 1 | 2;
  n: number;
  s: string;
  /** Written as a position ("#4"), so lowest-first reads as best-first. */
  position?: boolean;
}

const EMPTY: SortKey = { rank: 2, n: 0, s: "" };

const SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

/** File sizes, in bytes. */
const BYTES: Record<string, number> = { kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 };

/** Milliseconds per time unit. "m" joins them only in a column that holds times. */
const TIME: Record<string, number> = { ms: 1, s: 1e3, sec: 1e3, secs: 1e3, min: 6e4, mins: 6e4, h: 36e5, hr: 36e5, hrs: 36e5 };

// sign · optional currency · optional "#" · digits (with thousands commas) · decimals · a unit:
// k/m/b/t, %, a file size (KB, MB, GB, TB) or a time (ms, s, sec, min, h, hr)
const NUMERIC =
  /^([+\-−]?)\s*(?:[$€£¥₹])?\s*(#)?\s*([+\-−]?)\s*(\d{1,3}(?:,\d{3})+|\d+)?(\.\d+)?\s*(ms|secs?|s|mins?|hrs?|h|[kmgt]b|[kmbt%])?$/i;

const ISO_DATE = /^\d{4}-\d{2}(?:-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}(?::?\d{2})?)?)?)?$/i;
const ISO_DAY = /^\d{4}-\d{2}(?:-\d{2})?$/;
/** An explicit zone ("Z", "+05:30", "+00"): the string names one instant, not a wall-clock time. */
const HAS_ZONE = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

// "Oct 28, 2026", "Tue, Oct 28, 2026, 3:04 PM", "28 October 2026", "Oct 2026". Only real month and
// weekday names count, so "Page 3", "mayor 12", "marketing 2024" or "decor 2025" stay text.
const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const WEEKDAY =
  "(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\\.?";
const NAMED_DATE = new RegExp(
  `^(?:${WEEKDAY},?\\s+)?(?:${MONTH}\\s+\\d{4}|(?:${MONTH}\\s+\\d{1,2}|\\d{1,2}\\s+${MONTH})(?:,?\\s+\\d{4})?)(?:,?\\s+\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:[ap]\\.?m\\.?)?)?$`,
  "i",
);

/** 03/04/2026, 3-4-2026, 15.03.2025: which number is the day is a column-wide question. */
const NUMERIC_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/;

/** A cell read on its own, before the column has its say. */
type Token =
  | { t: "key"; key: SortKey }
  | { t: "num"; n: number; unit: string; position: boolean }
  | { t: "nd"; a: number; b: number; y: number; dot: boolean; s: string };

/** True for the placeholders tables print where there is no value. */
export function isEmptyCell(v: unknown): boolean {
  return sortKey(v).rank === 2;
}

const num = (n: number): SortKey => ({ rank: 0, n, s: "" });

/**
 * A date as a number. Strings without a zone are wall-clock times and are all read the same way —
 * as if they were UTC — so "2026-10-28" (which Date.parse reads as UTC) and "Oct 28, 2026" (read
 * as local time) land on the same day.
 */
function dateFrom(s: string): SortKey | null {
  if (!ISO_DATE.test(s) && !NAMED_DATE.test(s)) return null;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  if (ISO_DAY.test(s) || (ISO_DATE.test(s) && HAS_ZONE.test(s))) return num(t);
  const d = new Date(t);
  return num(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()));
}

function tokenOf(v: unknown): Token {
  if (v == null) return { t: "key", key: EMPTY };
  if (typeof v === "number") return { t: "key", key: Number.isNaN(v) ? EMPTY : num(v) };
  if (typeof v === "bigint") return { t: "key", key: num(Number(v)) };
  if (typeof v === "boolean") return { t: "key", key: num(v ? 1 : 0) };
  if (v instanceof Date) {
    const t = v.getTime();
    return { t: "key", key: Number.isNaN(t) ? EMPTY : num(t) };
  }
  if (Array.isArray(v)) return tokenOf(v.join(", "));
  if (typeof v !== "string") return { t: "key", key: EMPTY };
  const s = v.trim();
  // "n/a" only with its slash: "NA" is Namibia in a country column.
  if (!s || /^[—–-]+$/.test(s) || /^n\/a$/i.test(s)) return { t: "key", key: EMPTY };
  const m = NUMERIC.exec(s);
  if (m && (m[4] || m[5])) {
    let n = Number(`${m[4] ?? "0"}${m[5] ?? ""}`.replace(/,/g, ""));
    if (Number.isFinite(n)) {
      const sign = m[1] || m[3];
      if (sign === "-" || sign === "−") n = -n;
      return { t: "num", n, unit: (m[6] ?? "").toLowerCase(), position: m[2] === "#" };
    }
  }
  const nd = NUMERIC_DATE.exec(s);
  if (nd) return { t: "nd", a: +nd[1], b: +nd[3], y: +nd[4], dot: nd[2] === ".", s };
  const date = dateFrom(s);
  return { t: "key", key: date ?? { rank: 1, n: 0, s } };
}

/** Which number of a numeric date is the day, decided by the whole column; null leaves them text. */
function dayFirst(dates: Extract<Token, { t: "nd" }>[]): boolean | null {
  if (!dates.length) return null;
  const dmy = dates.every((d) => d.b >= 1 && d.b <= 12 && d.a >= 1 && d.a <= 31);
  const mdy = dates.every((d) => d.a >= 1 && d.a <= 12 && d.b >= 1 && d.b <= 31);
  if (dmy && mdy) {
    // dd.mm.yyyy is the only dotted form in use; slashes and dashes stay open unless every date
    // reads the same either way (day and month equal).
    if (dates.every((d) => d.dot)) return true;
    return dates.every((d) => d.a === d.b) ? true : null;
  }
  return dmy ? true : mdy ? false : null;
}

/** Every cell of one column as a sort key, read together (see the header comment). */
export function columnKeys(values: readonly unknown[]): SortKey[] {
  const tokens = values.map(tokenOf);
  const hasTime = tokens.some((k) => k.t === "num" && k.unit in TIME);
  const order = dayFirst(tokens.filter((k): k is Extract<Token, { t: "nd" }> => k.t === "nd"));
  return tokens.map((k) => {
    if (k.t === "key") return k.key;
    if (k.t === "nd") {
      if (order === null) return { rank: 1, n: 0, s: k.s };
      const [day, month] = order ? [k.a, k.b] : [k.b, k.a];
      return num(Date.UTC(k.y, month - 1, day));
    }
    const { unit } = k;
    let n = k.n;
    if (hasTime && unit === "m") n *= TIME.min;
    else if (unit in TIME) n *= TIME[unit];
    else if (unit in BYTES) n *= BYTES[unit];
    else if (unit && unit !== "%") n *= SCALE[unit];
    return { rank: 0, n, s: "", position: k.position };
  });
}

/** What a single cell sorts by (a column of one). Exported for tests. */
export function sortKey(v: unknown): SortKey {
  return columnKeys([v])[0];
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareKeys(a: SortKey, b: SortKey): number {
  if (a.rank !== b.rank) return a.rank - b.rank;
  if (a.rank === 0) return a.n === b.n ? 0 : a.n < b.n ? -1 : 1;
  return collator.compare(a.s, b.s);
}

function valuesOf<T>(rows: readonly T[], valueOf: (row: T) => unknown): unknown[] {
  return rows.map((row) => {
    try {
      return valueOf(row);
    } catch {
      return null;
    }
  });
}

/**
 * Sorts a copy of `rows` by `valueOf`, ties in their incoming order, empty cells last in both
 * directions. The input array is never mutated.
 */
export function sortRows<T>(rows: readonly T[], valueOf: (row: T) => unknown, dir: SortDir): T[] {
  const keys = columnKeys(valuesOf(rows, valueOf));
  const keyed = rows.map((row, i) => ({ row, i, key: keys[i] }));
  const flip = dir === "desc" ? -1 : 1;
  keyed.sort((a, b) => {
    const ea = a.key.rank === 2;
    const eb = b.key.rank === 2;
    if (ea || eb) return ea && eb ? a.i - b.i : ea ? 1 : -1;
    return flip * compareKeys(a.key, b.key) || a.i - b.i;
  });
  return keyed.map((k) => k.row);
}

/**
 * The direction a column's first click sorts in: biggest-first for numbers and dates (most clicks,
 * newest), best-first for positions ("#1" before "#9"), A→Z for text. Decided by the first cell
 * that has a value; an all-empty column sorts ascending.
 */
export function naturalDir<T>(rows: readonly T[], valueOf: (row: T) => unknown): SortDir {
  const key = columnKeys(valuesOf(rows, valueOf)).find((k) => k.rank !== 2);
  return !key || key.rank === 1 || key.position ? "asc" : "desc";
}

const TOTAL_LABEL = /^(?:grand\s+)?(?:totals?|sum|overall)\b/i;

/**
 * A table written as text (an AI answer, a CSV) often closes with a "Total", "Sum" or "Overall"
 * row; that row is not one of the rows it sums, so it stays at the bottom whichever way the rows
 * above it are sorted. Only trailing rows count, read by their first cell.
 */
export function splitTotalRows<T>(rows: readonly T[], label: (row: T) => string): { body: T[]; totals: T[] } {
  let cut = rows.length;
  while (cut > 0 && TOTAL_LABEL.test(label(rows[cut - 1]).replace(/[*_`~]+/g, "").trim())) cut--;
  // A table that is nothing but totals has nothing to pin them below.
  if (cut === 0) return { body: [...rows], totals: [] };
  return { body: rows.slice(0, cut), totals: rows.slice(cut) };
}
