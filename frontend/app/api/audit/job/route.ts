import { NextResponse, type NextRequest } from "next/server";
import { DEFAULT_AUDIT_CONFIG, normalizeAuditConfig, type AuditConfigPatch } from "@/lib/audit/config";
import { approvalMatches, planAiScopes } from "@/lib/audit/mentions/plan";
import { findRunningAuditJob, getAuditJob, startAuditJob } from "@/lib/audit/jobs";
import { activeScope } from "@/lib/brain/active";
import { normalizeDomain } from "@/lib/audit/service";
import type { AuditAnalysis, AuditJob, AuditReport } from "@/lib/audit/types";
import { findHistoryEntry } from "@/lib/history/store";
import { refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Audits are stored in history keyed by their normalized domain. */
interface SavedAudit {
  report?: AuditReport;
  analysis?: AuditAnalysis | null;
}

/** What the page needs to reattach to a crawl it did not start in this visit. */
function runningSummary(job: AuditJob | null) {
  return job
    ? { jobId: job.id, phase: job.phase, done: job.done, total: job.total, startedAt: job.startedAt }
    : null;
}

/**
 * GET /api/audit/job?target=example.com[&siteUrl=…] → the last saved audit for that domain, so
 * opening the screen shows the previous report instantly instead of re-crawling, plus `running`:
 * the audit of that domain still in progress, if any, so a page reopened mid-crawl picks its
 * progress back up. `siteUrl` is the property the page would run the audit under; it picks the
 * Brain the running job must belong to, exactly as POST does.
 * Always resolves — a missing/unreadable history entry is just `{ found: false }`.
 *
 * GET /api/audit/job?target=…&running=1[&siteUrl=…] → `{ running }` alone. Site Audits asks this
 * on every open and every change of the header's property, and only wants to know whether to
 * reattach: the saved report is megabytes it would download, parse and throw away.
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const onlyRunning = p.get("running") === "1";
  const target = String(p.get("target") ?? "").trim();
  if (!target) return NextResponse.json(onlyRunning ? { running: null } : { found: false, running: null });
  const domain = normalizeDomain(target);
  const scope = await activeScope(p.get("siteUrl"));
  const running = runningSummary(findRunningAuditJob(domain, scope));
  if (onlyRunning) return NextResponse.json({ running }, { headers: { "Cache-Control": "no-store" } });
  try {
    // Only a run filed under this Brain: the same domain audited while another property was
    // selected is that property's report, not this one's.
    const saved = (await findHistoryEntry("audit", domain, null, scope)) as {
      createdAt: string;
      data: SavedAudit | null;
    } | null;
    if (!saved?.data?.report) return NextResponse.json({ found: false, running });
    return NextResponse.json({
      found: true,
      savedAt: saved.createdAt,
      report: saved.data.report,
      analysis: saved.data.analysis ?? null,
      running,
    });
  } catch {
    return NextResponse.json({ found: false, running });
  }
}

/**
 * POST /api/audit/job → start a crawl and return its job id immediately; the client
 * then polls GET /api/audit/status?id=… . Either a raw target or a connected GSC
 * property is enough (the property doubles as the target when no domain is typed).
 *
 * When an audit of the same domain is already running in the same Brain, its id comes back
 * with `reused: true` instead of a second crawl: running twice would load the site twice and
 * pay for the metered checks twice, and both runs would land in history. The switches sent
 * with the second request are ignored in that case, which is why the page says it joined.
 */
export async function POST(req: NextRequest) {
  // A run spends metered DataForSEO checks and loads the user's site: a page on another site
  // must not be able to start one (the same guard as the AI routes).
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let body: { target?: unknown; siteUrl?: unknown; maxPages?: unknown; config?: unknown; aiApproved?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const target = String(body.target ?? "").trim();
  const siteUrl = body.siteUrl ? String(body.siteUrl) : null;
  if (!target && !siteUrl) return NextResponse.json({ error: "empty_target" }, { status: 400 });

  const maxPages =
    typeof body.maxPages === "number" ? Math.min(Math.max(body.maxPages, 1), 2000) : undefined;

  // The client sends whatever the switches produced; normalize clamps and drops junk, so a
  // hand-rolled request can't push the crawler past what it can honour.
  const config =
    body.config && typeof body.config === "object"
      ? normalizeAuditConfig(body.config as AuditConfigPatch)
      : undefined;

  // The AI Visibility total the user approved on the page. Re-priced here from the config this run
  // will use (lib/audit/mentions/plan, the plan the page showed): a stale or edited number starts
  // nothing and spends nothing, and the page asks again with the right total.
  let aiApproved: number | undefined;
  if (body.aiApproved !== undefined && body.aiApproved !== null) {
    const used = config ?? DEFAULT_AUDIT_CONFIG;
    const plan = planAiScopes(used.aiScopes, used.modules.aiVisibility);
    if (!approvalMatches(body.aiApproved, plan)) {
      return NextResponse.json({ error: "price_changed", total: plan.total }, { status: 409 });
    }
    aiApproved = plan.total;
  }

  // The Brain the run is filed in, fixed now while the request (and its cookie) is alive: an
  // audit of a connected property is that property's; any other audit is the selected one's.
  const scope = await activeScope(siteUrl);
  // The user typed this target on the Site Audit page (refuseCrossSite above: no other page can
  // send it), so their own dev box may be crawled: that one host, nothing it links or redirects to.
  const input = { target: target || (siteUrl as string), siteUrl, maxPages, config, trustTarget: true, ...(aiApproved !== undefined ? { aiApproved } : {}) };

  // Look up and start with no await in between: two clicks racing each other then still
  // produce one crawl, because the first one's job is registered before the second looks.
  const existing = findRunningAuditJob(input.target, scope);
  if (existing) return NextResponse.json({ jobId: existing.id, reused: true, startedAt: existing.startedAt });

  const jobId = startAuditJob(input, { scope });
  return NextResponse.json({ jobId, reused: false, startedAt: getAuditJob(jobId)?.startedAt ?? Date.now() });
}
