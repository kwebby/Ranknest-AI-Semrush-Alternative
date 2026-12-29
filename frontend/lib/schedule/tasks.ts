/**
 * What each scheduled kind does when it runs — through the same server functions its page and the
 * chat tools call (services(): startAuditJob, the Internal Links page's analysis, syncProperty, the
 * Backup page's job, the llms.txt pipeline), then waits for it and says in one line how it went.
 *
 * Every kind here is FREE, and stays free however the user's settings change: the audit runs
 * with Lighthouse, AI visibility and AI analysis switched off (whatever the site's saved audit
 * settings say), the llms.txt rebuild never writes the AI summary, the backup goes to this computer
 * only and never folds settings or API keys in. A scheduled run has nobody to show a spend card to,
 * and the card has no off switch, so nothing metered may run here.
 *
 * That includes what a run sets off on its own: an audit or internal-links run is remembered in the
 * Brain, whose indexing embeds on the user's key when one is set. Every run therefore sits inside
 * withoutSpend (lib/ai/no-spend): the Brain keeps it for keyword search, and the vectors wait for
 * the Brain page's "Add meaning-based search", which asks first.
 *
 * Server-only.
 */

import { normalizeDomain } from "@/lib/audit/domain";
import { NO_PAGE_READ, readNothing, unreadLine, unreadPages, whyNothingRead } from "@/lib/audit/outcome";
import { DEFAULT_AUDIT_CONFIG, normalizeAuditConfig, type AuditConfig } from "@/lib/audit/config";
import { brainScopeOf } from "@/lib/brain/scope";
import { services } from "@/lib/ai/tools/services";
import { withoutSpend } from "@/lib/ai/no-spend";
import type { LlmsJobInput, LlmsSource } from "@/lib/llms/types";
import { crawlHref } from "@/lib/internal-links/saved";
import type { IlSource } from "@/lib/internal-links/types";
import type { ScheduleRecord } from "./types";

/** How a run ended: done / error, or "busy" (could not start yet — tried again in a few minutes). */
export interface TaskOutcome {
  status: "done" | "error" | "busy";
  summary: string;
  href?: string;
}

/** The longest one run is followed (a 5,000-page audit with JavaScript rendering can take hours). */
const MAX_RUN_MS = 4 * 60 * 60 * 1000;

const int = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : "—");
const plural = (n: number, one: string, many = `${one}s`) => `${int(n)} ${n === 1 ? one : many}`;
const errText = (err: unknown) => String((err as Error)?.message ?? err ?? "unknown error").slice(0, 200);

/** A Search Console property (what syncProperty and the GSC sources need), or null for a bare name. */
const gscSite = (property: string): string | null => (/^sc-domain:/i.test(property) || /^https?:\/\//i.test(property) ? property : null);

/**
 * Follow a job until `read` says it is no longer running (or MAX_RUN_MS passed). Uses the services'
 * clock and sleep, so a test runs it in no time.
 */
async function follow<J extends { status: string }>(read: () => J | null | Promise<J | null>): Promise<J | null> {
  const s = services();
  const start = s.now();
  for (;;) {
    const job = await read();
    if (!job || job.status !== "running") return job;
    if (s.now() - start > MAX_RUN_MS) return job;
    await s.sleep(Math.max(1, s.pollMs));
  }
}

/* ───────────────────────────── the kinds ───────────────────────────── */

/** The site audit: the site's saved settings, with every paid check off and the page cap the schedule fixed. */
export function freeAuditConfig(base: AuditConfig, maxPages: number | undefined): AuditConfig {
  return normalizeAuditConfig({
    ...base,
    crawl: { ...base.crawl, ...(maxPages ? { maxPages } : {}) },
    modules: { ...base.modules, cwv: false, aiVisibility: false, aiAnalysis: false },
  });
}

async function runAudit(row: ScheduleRecord): Promise<TaskOutcome> {
  const s = services();
  const domain = normalizeDomain(row.property);
  if (!domain) return { status: "error", summary: "No site to audit on this schedule." };
  const scope = row.scope ?? brainScopeOf(row.property);
  let jobId: string;
  const running = s.findRunningAuditJob(domain, scope);
  if (running) jobId = running.id;
  else {
    let saved: AuditConfig | null = null;
    try {
      saved = (await s.getAuditSettings(domain))?.config ?? null;
    } catch {
      saved = null;
    }
    const config = freeAuditConfig(saved ?? DEFAULT_AUDIT_CONFIG, typeof row.params.max_pages === "number" ? row.params.max_pages : undefined);
    jobId = s.startAuditJob({ target: domain, siteUrl: gscSite(row.property), config, trustTarget: true }, { scope });
  }
  const job = await follow(() => s.getAuditJob(jobId));
  if (!job) return { status: "error", summary: "The audit's progress was lost (the app restarted while it ran).", href: "/seo/audit" };
  if (job.status === "running") return { status: "error", summary: "The audit was still running after 4 hours; it may yet finish on the Site Audits page.", href: "/seo/audit" };
  if (job.status !== "done" || !job.report) return { status: "error", summary: `The audit did not finish (${job.error ?? "audit_failed"}).`, href: "/seo/audit" };
  const r = job.report;
  const href = job.savedId ? `/seo/audit/${job.savedId}` : "/seo/audit";
  // Not a finished audit to the user: there is no score, and the reason is what they need.
  if (readNothing(r)) return { status: "error", summary: `${NO_PAGE_READ}. ${whyNothingRead(r, domain)}`, href };
  const unread = unreadLine(unreadPages(r), r.pagesCrawled);
  return {
    status: "done",
    summary: `Health ${r.siteHealth} · ${plural(r.pagesCrawled, "page")} · ${plural(r.counts.errors, "error")}, ${plural(r.counts.warnings, "warning")}${unread ? ` · ${unread}` : ""}`,
    href,
  };
}

async function runInternalLinks(row: ScheduleRecord): Promise<TaskOutcome> {
  const s = services();
  const source = (["gsc", "sitemap", "kb"].includes(String(row.params.source)) ? row.params.source : "gsc") as IlSource;
  const running = await s.scheduleFindInternalLinks(row.property);
  const id = running ? running.id : await s.scheduleStartInternalLinks(row.property, source);
  const job = await follow(() => s.getInternalLinksJob(id));
  if (!job) return { status: "error", summary: "The crawl's progress was lost (the app restarted while it ran).", href: "/seo/internal-links" };
  if (job.status !== "done" || !job.map) return { status: "error", summary: `The internal-links crawl did not finish: ${job.error ?? "it stopped"}.`, href: "/seo/internal-links" };
  const st = job.map.stats;
  const unsaved = job.saved === "yes" ? "" : job.saved === "no" ? " · it couldn't be saved" : " · it may not have been saved";
  return {
    status: "done",
    summary: `${plural(st.pages, "page")} · ${plural(st.orphans, "orphan")} · ${plural(st.opportunities, "link opportunity", "link opportunities")}${unsaved}`,
    // This run's own crawl. Without one, every site's, rather than a crawl that could be another run's.
    href: crawlHref(job.runId) ?? "/seo/internal-links",
  };
}

async function runGscRefresh(row: ScheduleRecord): Promise<TaskOutcome> {
  const site = gscSite(row.property);
  if (!site) return { status: "error", summary: "This property is not a Search Console property.", href: "/properties" };
  try {
    const stored = await services().syncProperty(site);
    return { status: "done", summary: `Search Console data and reports rebuilt (data through ${String(stored.generatedAt).slice(0, 10)}).`, href: "/reports" };
  } catch (err) {
    const why = errText(err);
    if (/not_connected/.test(why)) return { status: "error", summary: "Google is not connected, so Search Console could not be refreshed. Connect it on Properties.", href: "/properties" };
    return { status: "error", summary: `Search Console could not be refreshed: ${why}`, href: "/reports" };
  }
}

async function runBackup(): Promise<TaskOutcome> {
  const s = services();
  let started: Awaited<ReturnType<typeof s.scheduleStartBackup>>;
  try {
    // "scheduled": the backup module never folds settings (or API keys) into a scheduled backup.
    started = await s.scheduleStartBackup({ destinations: ["local"], trigger: "scheduled" });
  } catch (err) {
    if ((err as { code?: string })?.code === "busy") return { status: "busy", summary: "Another backup, restore or cleanup was running." };
    return { status: "error", summary: `The backup could not start: ${errText(err)}`, href: "/settings/backup" };
  }
  const job = await follow(() => s.scheduleBackupJob(started.id));
  if (!job) return { status: "error", summary: "The backup's progress was lost (the app restarted while it ran).", href: "/settings/backup" };
  if (job.status !== "done") return { status: "error", summary: `The backup did not finish: ${job.error ?? job.status}.`, href: "/settings/backup" };
  const result = job.result as { archiveBytes?: number; delivered?: { ok: boolean; error?: string }[] } | undefined;
  const local = result?.delivered?.[0];
  if (local && !local.ok) return { status: "error", summary: `The backup was not saved: ${local.error ?? "unknown error"}.`, href: "/settings/backup" };
  const mb = typeof result?.archiveBytes === "number" ? ` (${(result.archiveBytes / 1024 / 1024).toFixed(1)} MB)` : "";
  return { status: "done", summary: `Backup saved to this computer${mb}.`, href: "/settings/backup" };
}

async function runLlmsRefresh(row: ScheduleRecord): Promise<TaskOutcome> {
  const s = services();
  const domain = normalizeDomain(row.property);
  const siteUrl = gscSite(row.property);
  const want = String(row.params.source ?? "");
  const source: LlmsSource = want === "crawl" || !siteUrl ? "crawl" : "gsc";
  const maxPages = typeof row.params.max_pages === "number" ? Math.max(1, Math.min(2000, row.params.max_pages)) : 120;
  // useAi false, always: the summary is built from the pages' own titles and descriptions.
  const input: LlmsJobInput = { source, domain, siteUrl: source === "gsc" ? siteUrl : null, maxPages, useAi: false, trustTarget: true };
  try {
    const doc = await s.scheduleGenerateLlms(input);
    const scope = siteUrl ? brainScopeOf(siteUrl) : (row.scope ?? "");
    await s.scheduleSaveLlms(doc, input, undefined, { scope, trigger: "schedule" });
    return { status: "done", summary: `llms.txt rebuilt from ${plural(doc.pages.length, "page")} (no AI summary).`, href: "/ai/llms-txt" };
  } catch (err) {
    return { status: "error", summary: `The llms.txt rebuild failed: ${errText(err)}`, href: "/ai/llms-txt" };
  }
}

/** Run one due task to its end, with nothing metered allowed. Never throws: a failure is an "error" outcome. */
export function runScheduledTask(row: ScheduleRecord): Promise<TaskOutcome> {
  return withoutSpend(() => runTask(row));
}

async function runTask(row: ScheduleRecord): Promise<TaskOutcome> {
  try {
    switch (row.kind) {
      case "audit":
        return await runAudit(row);
      case "internal_links":
        return await runInternalLinks(row);
      case "gsc_refresh":
        return await runGscRefresh(row);
      case "backup":
        return await runBackup();
      case "llms_refresh":
        return await runLlmsRefresh(row);
      default:
        return { status: "error", summary: `Not a task the scheduler runs (${row.kind}).` };
    }
  } catch (err) {
    return { status: "error", summary: `It failed: ${errText(err)}` };
  }
}
