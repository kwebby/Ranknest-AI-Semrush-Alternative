/**
 * Which saved run a report request may use: the same rule as GET /api/audit/history?id= — a run
 * filed under the property selected in the header, or under the audited domain's own Brain when
 * that domain is a connected property (lib/audit/runs auditScopesFor). Never a third property's.
 *
 * Server-only; call inside a request (activeScope reads the selection cookie).
 */

import { auditScopesFor, getAuditRun, type AuditRunDetail } from "@/lib/audit/runs";
import { activeScope, selectedPropertyFromCookie } from "@/lib/brain/active";

/** History ids are uuids; older rows may differ, but never contain anything path- or SQL-like. */
export const RUN_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

export interface RunAccess {
  run: AuditRunDetail;
  /** The Brain selected in the header: where new Library files go. */
  selectedScope: string;
  /**
   * The raw selected property, when there is one: the Library item's property. Not whose brand a
   * report wears — that is the audited domain's own (lib/reports/brand/resolve siteBrandFor).
   */
  property: string | null;
}

export async function runForRequest(id: string, siteUrl?: string | null): Promise<RunAccess | null> {
  if (!RUN_ID_RE.test(id)) return null;
  const selectedScope = await activeScope(siteUrl);
  const run = await getAuditRun(id, null).catch(() => null);
  if (!run || !auditScopesFor(selectedScope, run.domain).includes(run.scope)) return null;
  const explicit = typeof siteUrl === "string" && siteUrl.trim() ? siteUrl.trim().slice(0, 300) : null;
  const property = explicit ?? (await selectedPropertyFromCookie()) ?? run.report.siteUrl ?? null;
  return { run, selectedScope, property };
}
