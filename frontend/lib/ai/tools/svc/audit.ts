/**
 * The app services the site-audit tools call (../audit.ts: the saved per-site settings
 * audit_start defaults to, the "Write with AI" snippet writer, and what audit_report_pdf checks
 * about branding before it spends) — spread into the one services() table (../services.ts) so
 * tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process.
 *
 * Server-only.
 */

export const AUDIT_SERVICES = {
  /** A domain's saved audit settings (Site Audits → Audit settings), or null; throws when the database is down. */
  getAuditSettings: async (...args: Parameters<typeof import("@/lib/audit/settings").getAuditSettings>) =>
    (await import("@/lib/audit/settings")).getAuditSettings(...args),
  /** Audit settings → Custom JavaScript → Write with AI (POST /api/audit/snippets/generate). */
  generateAuditSnippet: async (...args: Parameters<typeof import("@/lib/audit/snippet-ai").generateSnippet>) =>
    (await import("@/lib/audit/snippet-ai")).generateSnippet(...args),
  /** The user's report-branding kit (Settings → Report branding). */
  getReportBrandKit: async () => (await import("@/lib/reports/brand/store")).getReportBrandKit(),
  /** The audited domain's own Brand Voice profile, as "This site's brand" uses it, or null. */
  siteBrandFor: async (...args: Parameters<typeof import("@/lib/reports/brand/resolve").siteBrandFor>) =>
    (await import("@/lib/reports/brand/resolve")).siteBrandFor(...args),
};
