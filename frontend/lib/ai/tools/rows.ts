/**
 * Rows the model can actually read. The model reads a result's summary as JSON capped at 6,000
 * characters (lib/ai/agent/loop TOOL_RESULT_LIMIT, fitted by dropping table rows first), and the
 * card table is kept to a few rows for the user's eye — so a research tool that put only that
 * table in front of the model answered from eight rows of a 300-row report. These helpers put the
 * top 30-50 rows with the columns the page shows into `note`, as compact " | " lines framed as data,
 * and size the note so the whole summary goes to the model as it is.
 *
 * Server-only (no imports beyond ./kit), shared by ./registry and ./gsc.
 */

import { asData, clean, fitLines } from "./kit";
import type { ToolSummary } from "./types";

/**
 * Where a deep result's whole summary stays: under loop.ts's 6,000-character cap with room for
 * runTool's sample-data sentence (~330 characters) on a demo result, so the fitter never has to
 * drop the note's rows.
 */
export const SUMMARY_TARGET = 5600;
/** The note's first try; withNote shrinks it until the summary fits SUMMARY_TARGET. */
export const DEEP_NOTE_MAX = 4600;
/** How many rows a deep note lists by default, and at most (the `limit` parameter). */
export const ROWS_DEFAULT = 30;
export const ROWS_MAX = 100;

/** One column of a compact table: its header and how a row reads in it. */
export interface RowCol<T> {
  h: string;
  v: (row: T, index: number) => unknown;
  /** Characters a cell may take (default 80). */
  max?: number;
}

/** A cell as one clean line: control characters, brackets and the column separator neutralised. */
const cell = (value: unknown, max: number): string =>
  value == null || value === "" ? "—" : clean(String(value), max).replace(/\|/g, "/");

/**
 * Rows as compact table lines: a header, then one " | "-joined line per row. The header comes
 * first, so fitLines' "… N more" under it counts rows, not lines.
 */
export function compactRows<T>(rows: readonly T[], cols: RowCol<T>[]): string[] {
  if (!rows.length) return [];
  return [cols.map((c) => c.h).join(" | "), ...rows.map((r, i) => cols.map((c) => cell(c.v(r, i), c.max ?? 80)).join(" | "))];
}

/** One part of a note: an optional title line and its lines, fitted to its share of the room. */
export interface NoteSection {
  title?: string;
  lines: string[];
  /** Most of the note's room this section may take (0-1); omitted = whatever is left. */
  share?: number;
  /** What to print when `lines` is empty (default: the section is left out). */
  empty?: string;
}

/**
 * A note in sections under one budget, framed as data. Each section is fitted on its own — a
 * table cut short says how many of ITS rows did not fit — so the facts at the top are never
 * pushed out by a long table, and the sections after a long one still get their share.
 *
 * A share is a ceiling, not a reservation: when the sections together leave room unused and one
 * was cut short, that one gets the spare room (the first cut section first, then the next), so a
 * long list is never cut while the note still has room for it ("limit 100" listed 36 of 100
 * prompts beside two one-line sections).
 */
export function sectionNote(source: string, sections: NoteSection[], max: number): string {
  const room = Math.max(200, max - asData(source, "", max).length);
  const extra = sections.map(() => 0);
  const build = () => {
    let left = room;
    const out: string[] = [];
    let cut = -1;
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i];
      const lines = s.lines.length ? s.lines : s.empty ? [s.empty] : [];
      if (!lines.length) continue;
      const cap = Math.min(left, (s.share ? Math.floor(room * s.share) : left) + extra[i]);
      const title = s.title ? `${s.title}\n` : "";
      if (cap - title.length < 40) {
        if (cut < 0) cut = i;
        break;
      }
      const body = fitLines(lines, cap - title.length);
      if (cut < 0 && body !== lines.join("\n")) cut = i;
      const text = title + body;
      out.push(text);
      left -= text.length + 1;
    }
    return { text: out.join("\n"), left, cut };
  };
  let note = build();
  // Each pass hands the unused room to the first section still cut short; the sections after it
  // used less than that room, so they still fit as they did.
  for (let pass = 0; pass < sections.length && note.cut >= 0 && note.left >= 40; pass++) {
    extra[note.cut] += note.left;
    const next = build();
    if (next.text.length <= note.text.length) break;
    note = next;
  }
  return asData(source, note.text, max);
}

/**
 * The summary with its note, the note sized so the whole summary JSON stays within
 * SUMMARY_TARGET: built at DEEP_NOTE_MAX, then rebuilt smaller by what it overshot (JSON escapes
 * every line break and quote, so the size is measured, not guessed).
 */
export function withNote(summary: ToolSummary, build: (max: number) => string, target = SUMMARY_TARGET): ToolSummary {
  let max = DEEP_NOTE_MAX;
  let out: ToolSummary = { ...summary, note: build(max) };
  for (let i = 0; i < 6; i++) {
    const over = JSON.stringify(out).length - target;
    if (over <= 0) return out;
    max = Math.max(300, max - over - 60);
    out = { ...summary, note: build(max) };
  }
  return out;
}

/**
 * "https://kelmio.example/blog/x/" → "/blog/x"; anything unparsable as given. With `home` (the
 * property — "sc-domain:kelmio.example", "https://www.kelmio.example/" — or a domain), a page on another
 * host keeps its host ("blog.kelmio.example/a"): a domain property spans its subdomains, and a bare
 * "/a" read blog.kelmio.example/a as kelmio.example/a.
 */
export function pathOf(url: string, home?: string | null): string {
  try {
    const u = new URL(url);
    const p = u.pathname === "/" ? "/" : u.pathname.replace(/\/$/, "");
    const own = home ? hostOf(home) : "";
    const host = hostOf(url);
    return own && host && host !== own ? `${host}${p === "/" ? "" : p}` : p;
  } catch {
    return url;
  }
}

/** The host a page or property is on, lower case, without "www." — "" when there is none. */
function hostOf(target: string): string {
  const raw = String(target ?? "").trim().replace(/^sc-domain:/i, "");
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  } catch {
    return "";
  }
}

/** "https://www.example.com/a/b" → "example.com/a/b": a URL as short as it stays unambiguous. */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const p = u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "");
    return `${u.hostname.replace(/^www\./, "")}${p}${u.search}`;
  } catch {
    return url;
  }
}
