/**
 * "Include this page": what a page hands AI chat about itself when the user asks for it.
 *
 * Nothing is read off the screen. A page that has something worth sending registers a provider
 * (components/aichat/pageContext.ts) that builds a PageContext from its own state — a report's
 * title, its AI summary and the rows it shows; the dashboard's insight cards — and the Dock (or
 * the dashboard's hand-off) sends it with the message only while the user has the chip on. The
 * user sees exactly the text below before sending (pageContextText is what the preview shows and
 * what the run wraps in <page_context>), and the saved turn keeps a one-line summary, not the rows.
 *
 * Every field is clipped here, on both sides: the browser builds it, so the server cleans it again
 * (cleanPageContext) and treats all of it as data.
 *
 * Client-safe: pure helpers, one pure import.
 */

import { isAppPath } from "@/lib/http/appPath";

export type PageCell = string | number;

export interface PageContext {
  /** The page's in-app path ("/reports/strikers"). */
  href: string;
  /** What the page is, with its subject: "Strikers report · kelmio.example". */
  title: string;
  /** Short facts in display order: Property, Range, Synced… */
  facts?: [string, string][];
  /** A paragraph the page already shows (a report's AI summary and takeaways). */
  summary?: string;
  /** The rows the page shows, as it shows them: at most PAGE_CONTEXT_LIMITS.rows. */
  table?: { columns: string[]; rows: PageCell[][]; total?: number };
}

/** What the saved turn keeps: enough for the chip after a reload, never the rows. */
export interface PageContextSummary {
  href: string;
  title: string;
  rows?: number;
}

export const PAGE_CONTEXT_LIMITS = {
  title: 160,
  facts: 12,
  factLabel: 40,
  factValue: 200,
  summary: 3000,
  columns: 12,
  column: 60,
  rows: 50,
  cell: 200,
} as const;

/* eslint-disable-next-line no-control-regex */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g;

const line = (v: unknown, max: number): string => {
  const s = String(v ?? "").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

const para = (v: unknown, max: number): string => {
  const s = String(v ?? "").replace(CONTROL, " ").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

const cell = (v: unknown): PageCell =>
  typeof v === "number" ? (Number.isFinite(v) ? v : "") : line(v, PAGE_CONTEXT_LIMITS.cell);

/**
 * A PageContext with every field checked and clipped, or null when `raw` is not one (no in-app
 * href, no title). Unknown fields are dropped.
 */
export function cleanPageContext(raw: unknown): PageContext | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const href = typeof r.href === "string" ? r.href.trim().slice(0, 500) : "";
  const title = line(r.title, PAGE_CONTEXT_LIMITS.title);
  if (!isAppPath(href) || !title) return null;
  const out: PageContext = { href, title };

  if (Array.isArray(r.facts)) {
    const facts = r.facts
      .filter((f): f is unknown[] => Array.isArray(f) && f.length >= 2)
      .map(([label, value]) => [line(label, PAGE_CONTEXT_LIMITS.factLabel), line(value, PAGE_CONTEXT_LIMITS.factValue)] as [string, string])
      .filter(([label, value]) => label && value)
      .slice(0, PAGE_CONTEXT_LIMITS.facts);
    if (facts.length) out.facts = facts;
  }

  const summary = para(r.summary, PAGE_CONTEXT_LIMITS.summary);
  if (summary) out.summary = summary;

  const t = r.table as Record<string, unknown> | undefined;
  if (t && typeof t === "object" && Array.isArray(t.columns) && Array.isArray(t.rows)) {
    const columns = t.columns.slice(0, PAGE_CONTEXT_LIMITS.columns).map((c) => line(c, PAGE_CONTEXT_LIMITS.column));
    const rows = t.rows
      .filter((row): row is unknown[] => Array.isArray(row))
      .slice(0, PAGE_CONTEXT_LIMITS.rows)
      .map((row) => columns.map((_, i) => cell(row[i])));
    const total = typeof t.total === "number" && Number.isFinite(t.total) && t.total >= rows.length ? Math.floor(t.total) : undefined;
    if (columns.length && columns.some(Boolean)) out.table = { columns, rows, ...(total !== undefined && total !== rows.length ? { total } : {}) };
  }
  return out;
}

/** A table cell on one line: a pipe inside it would read as a column break. */
const shown = (v: PageCell): string => (typeof v === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : v.replace(/\|/g, "/"));

/**
 * The page context as the model reads it (inside the run's <page_context> block) and as the user
 * previews it before sending: facts, the summary, then the table as pipe-separated rows.
 */
export function pageContextText(ctx: PageContext): string {
  const parts: string[] = [];
  if (ctx.facts?.length) parts.push(ctx.facts.map(([label, value]) => `${label}: ${value}`).join("\n"));
  if (ctx.summary) parts.push(ctx.summary);
  if (ctx.table) {
    const { columns, rows, total } = ctx.table;
    const head = !rows.length
      ? "The table is empty."
      : total && total > rows.length
        ? `The first ${rows.length} of ${total.toLocaleString("en-US")} rows:`
        : `${rows.length} row${rows.length === 1 ? "" : "s"}:`;
    parts.push([head, ...(rows.length ? [columns.join(" | "), ...rows.map((row) => row.map(shown).join(" | "))] : [])].join("\n"));
  }
  return parts.join("\n\n") || "The page sent nothing beyond its title.";
}

export function pageContextSummary(ctx: PageContext): PageContextSummary {
  return { href: ctx.href, title: ctx.title, ...(ctx.table ? { rows: ctx.table.rows.length } : {}) };
}

/** A saved summary as the chip draws it, or null (old saves, anything malformed). */
export function savedPageContext(raw: unknown): PageContextSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.href !== "string" || !isAppPath(r.href) || typeof r.title !== "string" || !r.title.trim()) return null;
  return { href: r.href, title: line(r.title, PAGE_CONTEXT_LIMITS.title), ...(typeof r.rows === "number" && r.rows >= 0 ? { rows: Math.floor(r.rows) } : {}) };
}

/** "Strikers report · kelmio.example · 30 rows" — the chip's words. */
export const pageContextLabel = (s: PageContextSummary): string =>
  s.rows != null ? `${s.title} · ${s.rows} row${s.rows === 1 ? "" : "s"}` : s.title;
