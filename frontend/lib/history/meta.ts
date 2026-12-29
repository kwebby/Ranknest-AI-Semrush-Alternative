/**
 * `history.meta`: a small summary of a run, readable without its payload.
 *
 * An audit's `data` is the whole AuditReport, megabytes of jsonb. Listing audit runs as cards
 * (scores, duration, page and issue counts) by reading `data->'report'->>…` per row detoasts
 * every one of those payloads in WASM Postgres on every list. So the few numbers a card shows
 * are copied into `meta` when the run is saved, backfilled once for runs saved before the
 * column existed (lib/db/pg.ts), and the list reads nothing else.
 *
 * Three writers, one shape:
 *   auditMetaOf()   JS, when lib/audit/jobs saveRun or the analyze route saves a run
 *   auditMetaSql()  SQL, for the one-time backfill and for a row whose meta is still missing
 *   readAuditMeta() normalises whatever is stored (older shapes, nulls) for the API
 *
 * Pure: no database, no node: imports. pg.ts imports this, so it must never import pg.
 */

import { readNothing, unreadPages, whyNothingRead } from "@/lib/audit/outcome";
import type { AuditAnalysis, AuditReport } from "@/lib/audit/types";

/** Bumped when a field is added, so a later backfill can find rows written by an older shape. */
export const AUDIT_META_VERSION = 2;

/** A type alias, not an interface, so it is assignable to the Record<string, unknown> of SaveHistoryInput.meta. */
export type AuditRunMeta = {
  v: number;
  siteHealth: number | null;
  geoScore: number | null;
  grade: string | null;
  pagesCrawled: number | null;
  errors: number | null;
  warnings: number | null;
  notices: number | null;
  /** No page could be read, so there is no score. */
  nothingRead: boolean;
  /** What went wrong then, in words; null for a run summarised in SQL. */
  why: string | null;
  /** Addresses of a crawl that could not be read. Null when the run doesn't say. */
  unread: number | null;
  /**
   * The whole runAudit, discovery to scoring. Null when unknown: reports saved before `crawl`
   * was recorded carry 0, which must read "unknown", never "0 s".
   */
  durationMs: number | null;
  jsRendered: boolean | null;
  /** CrawlSource: "builtin" | "crawl4ai" | "demo" | "unknown". */
  source: string | null;
  /** CrawlTier: "dfs" | "full" | "demo". */
  tier: string | null;
  demo: boolean;
  hasAnalysis: boolean;
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

/** The summary for a report about to be saved. */
export function auditMetaOf(report: AuditReport, opts: { analysis?: AuditAnalysis | null; hasAnalysis?: boolean } = {}): AuditRunMeta {
  const r = report as Partial<AuditReport> | null | undefined;
  const duration = num(r?.crawl?.durationMs);
  const nothing = !!r && readNothing(r);
  const scored = <T,>(v: T): T | null => (nothing ? null : v);
  return {
    v: AUDIT_META_VERSION,
    siteHealth: scored(num(r?.siteHealth)),
    geoScore: scored(num(r?.geoScore)),
    grade: scored(str(r?.grade)),
    pagesCrawled: num(r?.pagesCrawled),
    errors: scored(num(r?.counts?.errors)),
    warnings: scored(num(r?.counts?.warnings)),
    notices: scored(num(r?.counts?.notices)),
    nothingRead: nothing,
    why: r && nothing ? whyNothingRead(r, str(r.target) ?? "The site") : null,
    unread: Array.isArray(r?.pages) ? unreadPages(r) : null,
    durationMs: duration && duration > 0 ? duration : null,
    jsRendered: bool(r?.crawl?.jsRendered),
    source: str(r?.crawl?.source),
    tier: str(r?.tier),
    demo: r?.demo === true,
    hasAnalysis: opts.hasAnalysis ?? !!(opts.analysis && typeof opts.analysis === "object"),
  };
}

/** Any stored meta (or null) as the full shape, so the API never hands out half an object. */
export function readAuditMeta(raw: unknown): AuditRunMeta {
  const m = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const duration = num(m.durationMs);
  return {
    v: num(m.v) ?? 0,
    siteHealth: num(m.siteHealth),
    geoScore: num(m.geoScore),
    grade: str(m.grade),
    pagesCrawled: num(m.pagesCrawled),
    errors: num(m.errors),
    warnings: num(m.warnings),
    notices: num(m.notices),
    nothingRead: m.nothingRead === true,
    why: str(m.why),
    unread: num(m.unread),
    durationMs: duration && duration > 0 ? duration : null,
    jsRendered: bool(m.jsRendered),
    source: str(m.source),
    tier: str(m.tier),
    demo: m.demo === true,
    hasAnalysis: m.hasAnalysis === true,
  };
}

/** True for a row whose summary is missing or from an older version of it. '{}' (a row with no report) is neither. */
export const auditMetaStale = (meta: string): string => `(${meta} IS NULL OR COALESCE(${meta}->>'v', '${AUDIT_META_VERSION}') NOT IN ('${AUDIT_META_VERSION}'))`;

/**
 * The same summary computed in SQL from a history row's `data` (pass the column expression,
 * e.g. "data" or "h.data"). Every value is type-checked before it is taken, so one odd report
 * (a score saved as a string by some old build) yields null for that field instead of failing
 * the whole UPDATE — a failed backfill step is swallowed by migrate() and would never retry
 * with a fix.
 */
export function auditMetaSql(data: string): string {
  const r = `${data}->'report'`;
  const typed = (expr: string, type: "number" | "string" | "boolean") =>
    `CASE WHEN jsonb_typeof(${expr}) = '${type}' THEN ${expr} END`;
  const positive = (expr: string) =>
    `CASE WHEN jsonb_typeof(${expr}) = 'number' AND (${expr})::numeric > 0 THEN ${expr} END`;
  // The same answer as readNothing (lib/audit/outcome): no page with a 2xx, or none crawled.
  const listed = `jsonb_typeof(${r}->'pages') = 'array'`;
  const pages = `CASE WHEN ${listed} THEN ${r}->'pages' ELSE '[]'::jsonb END`;
  const crawled = `CASE WHEN jsonb_typeof(${r}->'pagesCrawled') = 'number' THEN (${r}->>'pagesCrawled')::numeric END`;
  const nothing = `(CASE WHEN ${r}->'demo' = 'true'::jsonb THEN false
      WHEN ${crawled} = 0 THEN true
      WHEN NOT COALESCE(${listed}, false) OR (jsonb_array_length(${pages}) = 0 AND ${crawled} > 0) THEN false
      ELSE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(${pages}) p WHERE p->>'statusCode' ~ '^2[0-9][0-9]$') END)`;
  const unread = `(SELECT count(*) FROM jsonb_array_elements(${pages}) p
      WHERE ${r}->'demo' IS DISTINCT FROM 'true'::jsonb AND (COALESCE(p->>'statusCode', '0') ~ '^(0|[5-9][0-9][0-9])$' OR p->>'statusCode' IN ('401','403','407','408','425','429','451')))`;
  const scored = (expr: string) => `CASE WHEN NOT ${nothing} THEN ${expr} END`;
  return `jsonb_build_object(
    'v', ${AUDIT_META_VERSION},
    'siteHealth', ${scored(typed(`${r}->'siteHealth'`, "number"))},
    'geoScore', ${scored(typed(`${r}->'geoScore'`, "number"))},
    'grade', ${scored(typed(`${r}->'grade'`, "string"))},
    'pagesCrawled', ${typed(`${r}->'pagesCrawled'`, "number")},
    'errors', ${scored(typed(`${r}->'counts'->'errors'`, "number"))},
    'warnings', ${scored(typed(`${r}->'counts'->'warnings'`, "number"))},
    'notices', ${scored(typed(`${r}->'counts'->'notices'`, "number"))},
    'nothingRead', ${nothing},
    'unread', CASE WHEN ${listed} THEN ${unread} END,
    'durationMs', ${positive(`${r}->'crawl'->'durationMs'`)},
    'jsRendered', ${typed(`${r}->'crawl'->'jsRendered'`, "boolean")},
    'source', ${typed(`${r}->'crawl'->'source'`, "string")},
    'tier', ${typed(`${r}->'tier'`, "string")},
    'demo', COALESCE(${typed(`${r}->'demo'`, "boolean")}, 'false'::jsonb),
    'hasAnalysis', to_jsonb(COALESCE(jsonb_typeof(${data}->'analysis') = 'object', false))
  )`;
}
