/**
 * Saved audit runs, as cards and as single reports — read from `history`, where every finished
 * audit is one row (lib/audit/jobs saveRun, kept 20 per domain per Brain).
 *
 * The list reads `history.meta` (lib/history/meta), never `data`: a run's data is its whole
 * AuditReport, megabytes of jsonb, and a page of cards must not detoast dozens of them. A row
 * whose meta is missing or older (restored from a backup and not yet backfilled) is summarised
 * from its report in SQL, which only reads `data` for that row.
 *
 * Every run is filed under a Brain scope (lib/brain/scope). Lists and lookups take the scope
 * the caller may see, so one property's audits never surface under another. `null` means every
 * Brain and is for server code that already knows what it is doing (an agent tool resolving a
 * run id it was handed), never a route.
 *
 * Buffered rows (the node:sqlite write buffer, used while Postgres is down) are merged in, so a
 * run saved during an outage still shows; historyDb() flushes the buffer first when it can.
 *
 * Server-only.
 */

import { brainScopeOf } from "@/lib/brain/scope";
import { bufferGet, bufferListLight } from "@/lib/history/buffer";
import { AUDIT_META_VERSION, auditMetaOf, auditMetaSql, auditMetaStale, readAuditMeta, type AuditRunMeta } from "@/lib/history/meta";
import { deleteHistoryEntry, getHistoryEntry, historyDb } from "@/lib/history/store";
import type { AuditConfig } from "./config";
import { normalizeDomain } from "./domain";
import { normalizeReport } from "./report";
import type { AuditAnalysis, AuditReport } from "./types";

/** Which Brains a call may read: one, several, or (server code only) all of them. */
export type AuditScope = string | string[] | null;

export interface AuditRunSummary {
  id: string;
  /** The normalized domain the run audited (history.query). */
  domain: string;
  title: string | null;
  /** The saved one-line summary ("Health 82 · GEO 64 · 120 pages · 3 errors"). */
  subtitle: string | null;
  savedAt: string;
  /** The Brain the run is filed under; "" = General. */
  scope: string;
  meta: AuditRunMeta;
  /** The run of the same domain saved just before this one, among the runs the caller may see. */
  previous: { id: string; savedAt: string; siteHealth: number | null; geoScore: number | null } | null;
  /** This run's scores minus the previous run's; null where either side is unknown. */
  delta: { siteHealth: number | null; geoScore: number | null } | null;
  /** How many runs of this domain the whole list holds (not just this page): the stack size. */
  domainRuns: number;
  /** This run's place in its domain's stack, 0 = newest. */
  domainIndex: number;
}

export interface AuditRunList {
  runs: AuditRunSummary[];
  /** Pass back as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
  /** Runs and distinct domains across every page. */
  total: number;
  domains: number;
}

export interface AuditRunDetail {
  id: string;
  domain: string;
  title: string | null;
  savedAt: string;
  scope: string;
  meta: AuditRunMeta;
  /** Passed through normalizeReport: old runs lack sections newer builds render. */
  report: AuditReport;
  analysis: AuditAnalysis | null;
  config: AuditConfig | null;
}

interface SavedAudit {
  report?: AuditReport;
  analysis?: AuditAnalysis | null;
  config?: AuditConfig | null;
}

/** What a list row needs, wherever it came from. */
interface RunRow {
  id: string;
  domain: string;
  title: string | null;
  subtitle: string | null;
  savedAt: string;
  scope: string;
  meta: AuditRunMeta;
}

/** Upper bound on rows one list reads: 20 runs per domain per Brain keeps real lists far below. */
const MAX_ROWS = 5000;
export const MAX_RUNS_PAGE = 200;

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ""));

function scopeList(scope: AuditScope): string[] | null {
  if (scope === null) return null;
  return [...new Set((Array.isArray(scope) ? scope : [scope]).map((s) => s ?? ""))];
}

function inScope(rowScope: string, scopes: string[] | null): boolean {
  return scopes === null || scopes.includes(rowScope);
}

/**
 * The Brains a domain's runs may be filed under, seen from the property selected now. An audit
 * of a connected property is that property's (filed under the domain's own Brain); an audit of
 * any other domain is filed under whatever was selected. So a domain's runs live in one of two
 * places, and the per-domain history list must read both — but never a third property's Brain.
 *
 * This is the one visibility rule for a single run, wherever it is asked for by id: GET
 * /api/audit/history?id=, GET/DELETE /api/audit/runs/<id>, and that run's /report and /csv
 * (lib/reports/audit/access runForRequest). It does NOT mean "only the selected property's
 * runs": a run of other.com filed in other.com's own Brain is visible with kelmio.example selected,
 * because other.com's Brain is the domain's own. "Another property's Brain" in those routes'
 * 404s means a third one — neither the selected Brain nor the audited domain's.
 */
export function auditScopesFor(selectedScope: string, domain: string): string[] {
  const own = brainScopeOf(normalizeDomain(domain));
  return [...new Set([selectedScope ?? "", own])];
}

/** Run rows from Postgres, light columns only. */
async function pgRows(scopes: string[] | null, domain: string | undefined): Promise<RunRow[] | null> {
  const db = await historyDb();
  if (!db) return null;
  const where = ["tool = 'audit'"];
  const params: unknown[] = [];
  if (scopes) {
    params.push(scopes);
    where.push(`COALESCE(scope,'') = ANY($${params.length}::text[])`);
  }
  if (domain) {
    params.push(domain);
    where.push(`query = $${params.length}`);
  }
  params.push(MAX_ROWS);
  try {
    const { rows } = await db.query<{
      id: string;
      query: string;
      title: string | null;
      subtitle: string | null;
      created_at: unknown;
      scope: string;
      meta: unknown;
    }>(
      `SELECT id, query, title, subtitle, created_at, COALESCE(scope,'') AS scope,
              CASE WHEN NOT ${auditMetaStale("meta")} THEN meta WHEN jsonb_typeof(data->'report') = 'object' THEN ${auditMetaSql("data")} ELSE '{}'::jsonb END AS meta
         FROM history
        WHERE ${where.join(" AND ")}
        ORDER BY created_at DESC
        LIMIT $${params.length}`,
      params,
    );
    return rows.map((r) => ({
      id: String(r.id),
      domain: String(r.query),
      title: r.title ?? null,
      subtitle: r.subtitle ?? null,
      savedAt: iso(r.created_at),
      scope: r.scope ?? "",
      meta: readAuditMeta(r.meta),
    }));
  } catch (err) {
    console.error("[audit/runs] list failed:", (err as Error).message);
    return null;
  }
}

/** Run rows still waiting in the write buffer. */
function bufferedRows(scopes: string[] | null, domain: string | undefined): RunRow[] {
  let pending: ReturnType<typeof bufferListLight> = [];
  try {
    pending = bufferListLight("audit");
  } catch {
    return [];
  }
  const out: RunRow[] = [];
  for (const row of pending) {
    if (domain && row.query !== domain) continue;
    if (!inScope(row.scope ?? "", scopes)) continue;
    let meta: AuditRunMeta | null = null;
    if (row.meta) {
      try {
        meta = readAuditMeta(JSON.parse(row.meta));
      } catch {
        meta = null;
      }
    }
    // Buffered before runs carried a summary, or this version of it: the only place left to read it is the report.
    if (!meta || (meta.v > 0 && meta.v < AUDIT_META_VERSION)) {
      try {
        const full = bufferGet(row.id);
        const data = full ? (JSON.parse(full.data) as SavedAudit | null) : null;
        meta = data?.report ? auditMetaOf(data.report, { analysis: data.analysis ?? null }) : readAuditMeta(null);
      } catch {
        meta = readAuditMeta(null);
      }
    }
    out.push({
      id: row.id,
      domain: row.query,
      title: row.title,
      subtitle: row.subtitle,
      savedAt: row.createdAt,
      scope: row.scope ?? "",
      meta,
    });
  }
  return out;
}

/** The sort key of a run in the grouped order. All four descend, so a plain tuple compare works. */
type SortKey = [domainLatest: string, domain: string, savedAt: string, id: string];

function compareKeys(a: SortKey, b: SortKey): number {
  for (let i = 0; i < 4; i++) {
    if (a[i] === b[i]) continue;
    return a[i] < b[i] ? 1 : -1;
  }
  return 0;
}

function encodeCursor(key: SortKey): string {
  return Buffer.from(JSON.stringify(key), "utf8").toString("base64url");
}

function decodeCursor(cursor: string | null | undefined): SortKey | null {
  if (!cursor || cursor.length > 2000) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(value) && value.length === 4 && value.every((v) => typeof v === "string")) return value as SortKey;
  } catch {
    // an unreadable cursor is the first page
  }
  return null;
}

const minus = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a - b);

/**
 * Audit runs, grouped-friendly: domains ordered by their newest run, each domain's runs together
 * and newest first, so a UI can stack a domain's runs into one card by walking the list once.
 * Each run carries the scores of the domain's previous run and the delta against it.
 *
 * Paged by an opaque cursor (the last row's sort key), not an offset, so a run saved while the
 * user scrolls does not shift the next page.
 */
export async function listAuditRuns(opts: {
  scope: AuditScope;
  /** Only this domain (normalized here). Omitted, null or blank: every domain. */
  domain?: string | null;
  limit?: number;
  cursor?: string | null;
}): Promise<AuditRunList> {
  const scopes = scopeList(opts.scope);
  // A domain asked for that is no domain at all ("/", "https://", "?q") matches nothing. It used
  // to read as "no filter" and list every run of every domain in the Brains given.
  const asked = typeof opts.domain === "string" && opts.domain.trim() !== "";
  const domain = asked ? normalizeDomain(opts.domain as string) : undefined;
  if (asked && !domain) return { runs: [], nextCursor: null, total: 0, domains: 0 };
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 60) || 60, 1), MAX_RUNS_PAGE);

  const persisted = (await pgRows(scopes, domain)) ?? [];
  const byId = new Map<string, RunRow>();
  for (const row of [...bufferedRows(scopes, domain), ...persisted]) if (!byId.has(row.id)) byId.set(row.id, row);
  const rows = [...byId.values()];

  // Group by domain: newest first inside a domain, and each domain's newest run decides its place.
  const byDomain = new Map<string, RunRow[]>();
  for (const row of rows) byDomain.set(row.domain, [...(byDomain.get(row.domain) ?? []), row]);
  const keyed: { key: SortKey; summary: AuditRunSummary }[] = [];
  for (const [d, list] of byDomain) {
    list.sort((a, b) => (a.savedAt === b.savedAt ? (a.id < b.id ? 1 : -1) : a.savedAt < b.savedAt ? 1 : -1));
    const latest = list[0].savedAt;
    list.forEach((row, i) => {
      // A run that read nothing has no score to compare with, so the one before it is the previous one.
      const prev = list.slice(i + 1).find((r) => !r.meta.nothingRead) ?? null;
      keyed.push({
        key: [latest, d, row.savedAt, row.id],
        summary: {
          ...row,
          previous: prev
            ? { id: prev.id, savedAt: prev.savedAt, siteHealth: prev.meta.siteHealth, geoScore: prev.meta.geoScore }
            : null,
          delta: prev
            ? {
                siteHealth: minus(row.meta.siteHealth, prev.meta.siteHealth),
                geoScore: minus(row.meta.geoScore, prev.meta.geoScore),
              }
            : null,
          domainRuns: list.length,
          domainIndex: i,
        },
      });
    });
  }
  keyed.sort((a, b) => compareKeys(a.key, b.key));

  const after = decodeCursor(opts.cursor);
  const start = after ? keyed.findIndex((k) => compareKeys(k.key, after) > 0) : 0;
  const page = start < 0 ? [] : keyed.slice(start, start + limit);
  const last = page[page.length - 1];
  const more = start >= 0 && start + limit < keyed.length;
  return {
    runs: page.map((k) => k.summary),
    nextCursor: more && last ? encodeCursor(last.key) : null,
    total: keyed.length,
    domains: byDomain.size,
  };
}

/**
 * One run with its report (normalized), analysis and config, or null when there is no such
 * audit run or it is filed under a Brain `scope` does not include.
 */
export async function getAuditRun(id: string, scope: AuditScope): Promise<AuditRunDetail | null> {
  if (!id) return null;
  const entry = await getHistoryEntry(id);
  if (!entry || entry.tool !== "audit") return null;
  if (!inScope(entry.scope ?? "", scopeList(scope))) return null;
  const data = entry.data as SavedAudit | null;
  if (!data?.report || typeof data.report !== "object") return null;
  const analysis = data.analysis && typeof data.analysis === "object" ? data.analysis : null;
  return {
    id: entry.id,
    domain: entry.query,
    title: entry.title,
    savedAt: entry.createdAt,
    scope: entry.scope ?? "",
    meta: entry.meta ? readAuditMeta(entry.meta) : auditMetaOf(data.report, { analysis }),
    report: normalizeReport(data.report),
    analysis,
    config: data.config ?? null,
  };
}

/**
 * Delete one run. Goes through deleteHistoryEntry, so the Brain forgets the run too (a deleted
 * audit must not keep being offered to chat). False when there is no such audit run in `scope`.
 * Library files made from the run are left alone: a report already sent to a client outlives it.
 */
export async function deleteAuditRun(id: string, scope: AuditScope): Promise<boolean> {
  if (!id) return false;
  const scopes = scopeList(scope);
  let found: { tool: string; scope: string } | null = null;
  const db = await historyDb();
  if (db) {
    try {
      const { rows } = await db.query<{ tool: string; scope: string }>(
        "SELECT tool, COALESCE(scope,'') AS scope FROM history WHERE id = $1",
        [id],
      );
      if (rows[0]) found = { tool: rows[0].tool, scope: rows[0].scope ?? "" };
    } catch {
      found = null;
    }
  }
  if (!found) {
    try {
      const pending = bufferGet(id);
      if (pending) found = { tool: pending.tool, scope: pending.scope ?? "" };
    } catch {
      // no buffer either
    }
  }
  if (!found || found.tool !== "audit" || !inScope(found.scope, scopes)) return false;
  await deleteHistoryEntry(id, { orThrow: true });
  return true;
}

/**
 * Flag a run as analysed in its summary, after attachAuditAnalysis wrote the analysis into its
 * data. A row with no summary yet gets the full one first, so the flag never stands alone.
 */
export async function markAuditAnalyzed(id: string): Promise<void> {
  const db = await historyDb();
  if (!db || !id) return;
  try {
    await db.query(
      `UPDATE history
          SET meta = (CASE WHEN NOT ${auditMetaStale("meta")} THEN meta WHEN jsonb_typeof(data->'report') = 'object' THEN ${auditMetaSql("data")} ELSE '{}'::jsonb END)
                     || jsonb_build_object('hasAnalysis', true)
        WHERE id = $1 AND tool = 'audit'`,
      [id],
    );
  } catch {
    // The badge is a convenience; the analysis itself is already saved.
  }
}
