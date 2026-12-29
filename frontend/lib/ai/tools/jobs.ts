/**
 * job_wait — the primitive that lets a chat turn outlast a crawl: "audit kelmio.example, then tell me
 * what to fix first" is audit_start, job_wait, audit_report.
 *
 * It polls the job's own registry (the same object the page's progress bar reads) every couple of
 * seconds, pushes each new phase to the run's live line, and returns when the job finishes, the
 * wait passes its limit (10 minutes per call; the model calls again to keep waiting), or the user
 * presses Stop — which stops the WAIT, not the job: a crawl already paid for finishes and is saved
 * as if the page had started it.
 *
 * Which jobs a chat may follow: audits, KB syncs, internal-links crawls and Brand Voice builds carry their property, so
 * one of this chat's Brain (for an audit, also one filed under the audited domain's own Brain, the
 * rule lib/audit/runs auditScopesFor sets for every run route) is followed wherever it was started.
 * llms.txt, carousel, Flow and Brand Performance jobs carry no Brain, so only the ones a tool of this Brain
 * started (kit rememberJob). A KB sync, an internal-links crawl or a Brand Voice build a tool of this
 * Brain started is followed too: a General chat works on the first connected site (ctx.siteUrl's
 * fallback), whose Brain is not the chat's, and must still be able to wait on the job it just
 * started (brand_voice_build waited on its own build and read "no such job"). Anything else
 * reads as "no such job", never as "someone else's".
 *
 * Server-only.
 */

import type { TrackedAuditJob } from "@/lib/audit/jobs";
import type { BrandJob } from "@/lib/brand/types";
import { NO_PAGE_READ, unreadLine, unreadPages } from "@/lib/audit/outcome";
import type { AuditReport } from "@/lib/audit/types";
import { brainScopeOf } from "@/lib/brain/scope";
import type { IlJob, IlSaved } from "@/lib/internal-links/jobs";
import { crawlHref } from "@/lib/internal-links/saved";
import type { LlmsDoc } from "@/lib/llms/types";
import {
  artifact,
  clean,
  define,
  fitLines,
  hint,
  int,
  JOB_LABELS,
  num,
  pickEnum,
  plural,
  rememberedJob,
  scopeOf,
  status,
  str,
  type JobKind,
} from "./kit";
import { crawlTrouble } from "./audit";
import { brandPerfFinished } from "./geox";
import { aivisFinished } from "./aivis";
import type { JobMirror as AivisJob } from "@/lib/geo/visibility/runner";
import type { BrandPerfJob } from "@/lib/geo/brandperf-jobs";
import { services } from "./services";
import type { ToolContext, ToolParameterSchema, ToolResult } from "./types";

export const JOB_KINDS: readonly JobKind[] = ["audit", "llms", "carousel", "kb", "internal_links", "flow", "brand", "brandperf", "aivis"];

/** The longest one job_wait call holds the turn. */
export const MAX_WAIT_MS = 10 * 60_000;

export interface JobView {
  status: "running" | "done" | "error";
  phase: string;
  done: number;
  total: number;
  error?: string;
}

interface Found {
  view: JobView;
  /** The registry's own job object, for `finish`. */
  job: unknown;
  /** What it is about ("kelmio.example"), for the live line. */
  subject: string;
}

interface JobAdapter {
  /** "The audit", "The llms.txt build" — the live line and the results start with it. */
  label: string;
  /** Where the finished job is saved, for "keeps running and will be saved on …" after a Stop. */
  savedOn: { words: string; href: string };
  /** The job, or null when there is none this chat may follow. */
  read(id: string, ctx: ToolContext): Found | null;
  /** The result once it is no longer running. */
  finish(id: string, found: Found, ctx: ToolContext): ToolResult;
}

const viewOf = (job: { status: JobView["status"]; phase?: string; done?: number; total?: number; error?: string }): JobView => ({
  status: job.status,
  phase: job.phase || "Working",
  done: Number(job.done) || 0,
  total: Number(job.total) || 0,
  error: job.error,
});

/** A job of a kind that carries no property: followed only when a tool of this Brain started it. */
const startedHere = (id: string, kind: JobKind, ctx: ToolContext): boolean => {
  const job = rememberedJob(id);
  return !!job && job.kind === kind && job.scope === scopeOf(ctx);
};

const failed = (label: string, subject: string, error: string | undefined): ToolResult =>
  hint(
    `${label}${subject ? ` of ${subject}` : ""} failed.`,
    undefined,
    error && /^[a-z_]+$/.test(error) ? `It stopped with "${error}". Nothing usable was saved; the user can try again from its page.` : "Nothing usable was saved; the user can try again from its page.",
  );

/** What the model may say about a finished internal-links crawl. It never says more than the job knows. */
const CRAWL_SAVED: Record<IlSaved, string> = {
  yes: "It was saved on the Internal Links page.",
  no: "It could NOT be saved. Tell the user: it isn't on the Internal Links page, and it's gone once the app restarts. Don't say it was saved.",
  unknown: "Whether it was saved isn't known yet, so don't say it was. Calling job_wait again with the same job_id checks.",
};

/* ───────────────────────────── one adapter per kind ───────────────────────────── */

/** The worst rules of a finished audit, for the model to mention (rule names are the app's own words). */
function topIssues(report: AuditReport, max = 6): string {
  const order = { error: 0, warning: 1, notice: 2 } as const;
  return [...(report.hints ?? [])]
    .sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count)
    .slice(0, max)
    .map((h) => `- [${h.severity}] ${clean(h.label, 120)} — ${int(h.count)} page${h.count === 1 ? "" : "s"}`)
    .join("\n");
}

const ADAPTERS: Record<JobKind, JobAdapter> = {
  audit: {
    label: JOB_LABELS.audit,
    savedOn: { words: "on the audit page", href: "/seo/audit" },
    read(id, ctx) {
      const s = services();
      const job = s.getAuditJob(id);
      if (!job) return null;
      if (!s.auditScopesFor(scopeOf(ctx), job.domain).includes(job.scope ?? "")) return null;
      return { view: viewOf(job), job, subject: job.domain || job.target };
    },
    finish(id, found, ctx) {
      const job = found.job as TrackedAuditJob;
      if (found.view.status === "error") return failed("The audit", found.subject, job.error);
      const report = job.report;
      if (!report) return failed("The audit", found.subject, job.error);
      const trouble = crawlTrouble(report, found.subject);
      const unread = unreadLine(unreadPages(report), report.pagesCrawled);
      const line = `Site Health ${report.siteHealth} · GEO ${report.geoScore} · ${plural(report.pagesCrawled, "page")} · ${plural(report.counts.errors, "error")}${unread ? ` · ${unread}` : ""}`;
      if (report.demo) {
        return hint(
          `The audit of ${found.subject} found nothing it could crawl, so it showed sample data. Nothing was saved.`,
          "/seo/audit",
        );
      }
      const runId = job.savedId ?? null;
      if (runId) {
        artifact(ctx, {
          id: `audit:${runId}`,
          kind: "audit",
          title: `${clean(found.subject, 80)} site audit`,
          href: `/seo/audit/${runId}`,
          preview: { excerpt: trouble ? `${NO_PAGE_READ}, so it has no score.` : line },
        });
      }
      return {
        raw: { jobId: id, runId, domain: found.subject, siteHealth: report.siteHealth, geoScore: report.geoScore, ...(trouble ? { unreachable: true } : {}) },
        summary: {
          headline: trouble ? `Audit of ${found.subject} finished, but no page could be read, so it has no score` : `Audit of ${found.subject} finished: ${line}`,
          metrics: [
            ...(trouble ? [] : [{ label: "Site Health", value: `${report.siteHealth}/100` }, { label: "GEO", value: `${report.geoScore}/100` }]),
            { label: "pages", value: int(report.pagesCrawled) },
            ...(trouble ? [] : [{ label: "errors", value: int(report.counts.errors) }]),
          ],
          note: fitLines([
            ...(trouble ? [trouble] : []),
            runId
              ? `Saved as run ${runId}. Read it section by section with audit_report (run_id "${runId}"); audit_analyze, audit_report_pdf and audit_export_csv take the same id.`
              : "The run could not be saved to history, so the audit tools cannot read it back; the numbers above are all there is.",
            ...(trouble ? [] : [`${plural(report.counts.warnings, "warning")} · ${plural(report.counts.notices, "notice")}.`, "Worst issues:", topIssues(report)]),
          ]),
          ...(runId ? { link: { href: `/seo/audit/${runId}`, label: "Open the audit" } } : {}),
        },
      };
    },
  },

  llms: {
    label: JOB_LABELS.llms,
    savedOn: { words: "on the llms.txt page", href: "/ai/llms-txt" },
    read(id, ctx) {
      if (!startedHere(id, "llms", ctx)) return null;
      const job = services().getLlmsJob(id);
      return job ? { view: viewOf(job), job, subject: rememberedJob(id)?.label ?? "" } : null;
    },
    finish(id, found, ctx) {
      const job = found.job as { result?: LlmsDoc; savedId?: string; error?: string };
      if (found.view.status === "error" || !job.result) return failed("The llms.txt build", found.subject, job.error);
      return llmsResult(id, job.result, job.savedId ?? null, ctx);
    },
  },

  carousel: {
    label: JOB_LABELS.carousel,
    savedOn: { words: "in Carousels", href: "/ai/carousels" },
    read(id, ctx) {
      if (!startedHere(id, "carousel", ctx)) return null;
      const job = services().getCarouselJob(id);
      return job ? { view: viewOf(job), job, subject: rememberedJob(id)?.label ?? "" } : null;
    },
    finish(id, found, ctx) {
      const job = found.job as { doc?: { id: string; seq: number; title: string; slides: { headline: string; imageUrl: string | null }[] }; error?: string };
      if (found.view.status === "error" || !job.doc) return failed("The carousel", found.subject, job.error);
      const doc = job.doc;
      artifact(ctx, {
        id: `carousel:${doc.id}`,
        kind: "carousel",
        title: doc.title,
        href: `/ai/carousels/${doc.id}`,
        preview: { excerpt: clean(doc.slides[0]?.headline ?? "", 160), pages: doc.slides.length },
      });
      return {
        raw: { jobId: id, carouselId: doc.id, slides: doc.slides.length },
        summary: {
          headline: `The carousel script is ready: “${clean(doc.title, 80)}” — ${doc.slides.length} slides, not painted yet`,
          note: "Its slides can be painted on the Carousels page.",
          link: { href: `/ai/carousels/${doc.id}`, label: "Open the carousel" },
        },
      };
    },
  },

  kb: {
    label: JOB_LABELS.kb,
    savedOn: { words: "on the Knowledge Base page", href: "/kb" },
    read(id, ctx) {
      const job = services().getKbSyncJob(id);
      if (!job || (brainScopeOf(job.property) !== scopeOf(ctx) && !startedHere(id, "kb", ctx))) return null;
      // "kelmio.example", not the Search Console id "sc-domain:kelmio.example", on the user's live line.
      return { view: viewOf(job), job, subject: rememberedJob(id)?.label ?? (brainScopeOf(job.property) || job.property) };
    },
    finish(id, found) {
      const job = found.job as { result?: { fetched: number; added: number; updated: number; removed: number; chunks: number }; error?: string };
      if (found.view.status === "error" || !job.result) return failed("The knowledge-base sync", found.subject, undefined);
      const r = job.result;
      return {
        raw: { jobId: id, ...r },
        summary: {
          headline: `Knowledge base synced: ${int(r.fetched)} pages read · ${int(r.added)} added · ${int(r.updated)} updated · ${int(r.removed)} removed`,
          link: { href: "/kb", label: "Open the Knowledge Base" },
        },
      };
    },
  },

  internal_links: {
    label: JOB_LABELS.internal_links,
    savedOn: { words: "on the Internal Links page", href: "/seo/internal-links" },
    read(id, ctx) {
      const job = services().getInternalLinksJob(id);
      if (!job || (brainScopeOf(job.property) !== scopeOf(ctx) && !startedHere(id, "internal_links", ctx))) return null;
      return { view: viewOf(job), job, subject: rememberedJob(id)?.label ?? (brainScopeOf(job.property) || job.property) };
    },
    finish(id, found) {
      const job = found.job as Pick<IlJob, "map" | "runId" | "saved">;
      if (found.view.status === "error" || !job.map) return failed("The internal-links crawl", found.subject, undefined);
      const stats: Partial<typeof job.map.stats> = job.map.stats ?? {};
      const saved = job.saved ?? "unknown";
      const href = crawlHref(job.runId);
      return {
        raw: { jobId: id, runId: job.runId ?? null, saved },
        summary: {
          headline: `Internal-links analysis finished: ${int(stats.indexedPages)} pages · ${int(stats.orphans)} orphans · ${int(stats.opportunities)} link opportunities`,
          note: `${CRAWL_SAVED[saved]} Call internal_links with job_id "${id}" for this crawl's orphan pages and suggested links.`,
          ...(href ? { link: { href, label: "Open Internal Links" } } : {}),
        },
      };
    },
  },

  flow: {
    label: JOB_LABELS.flow,
    savedOn: { words: "in AI Flow", href: "/flow" },
    read(id, ctx) {
      if (!startedHere(id, "flow", ctx)) return null;
      const job = services().getFlowJob(id);
      return job ? { view: viewOf(job), job, subject: rememberedJob(id)?.label ?? "" } : null;
    },
    finish(id, found) {
      if (found.view.status === "error") return failed("The AI Flow job", found.subject, undefined);
      return { raw: { jobId: id }, summary: { headline: "The AI Flow job finished.", link: { href: "/flow", label: "Open AI Flow" } } };
    },
  },

  brand: {
    label: JOB_LABELS.brand,
    savedOn: { words: "in Brand Voice", href: "/brand-voice" },
    read(id, ctx) {
      const job = services().getBrandJob(id);
      if (!job || (brainScopeOf(job.property) !== scopeOf(ctx) && !startedHere(id, "brand", ctx))) return null;
      return { view: viewOf(job), job, subject: rememberedJob(id)?.label ?? (brainScopeOf(job.property) || job.property) };
    },
    finish(id, found) {
      const job = found.job as BrandJob;
      if (found.view.status === "error" || !job.result) return failed("The Brand Voice build", found.subject, undefined);
      const r = job.result;
      return {
        raw: { jobId: id, name: r.name, colors: r.colors, fonts: r.fonts, banned: r.banned, source: r.source },
        summary: {
          headline: `Brand Voice built for ${clean(r.name, 60)}: ${plural(r.colors, "colour")} · ${plural(r.fonts, "font")} · ${plural(r.banned, "blocked word")}`,
          note: fitLines([
            r.source === "fallback" ? "The site was read without the headless browser (the crawler was not running), so colours and fonts may be incomplete." : "",
            "Read it with brand_voice_read. AI writing for this property uses it while its voice switch is on; brand_voice_update edits the rules (approved on a card).",
          ].filter(Boolean)),
          link: { href: "/brand-voice", label: "Open Brand Voice" },
        },
      };
    },
  },

  brandperf: {
    label: JOB_LABELS.brandperf,
    savedOn: { words: "in Brand Performance", href: "/geo/brand-performance" },
    read(id, ctx) {
      // The job keeps a domain but no Brain (the page's route captures one only for its save).
      if (!startedHere(id, "brandperf", ctx)) return null;
      const job = services().getBrandPerfJob(id);
      return job ? { view: viewOf(job), job, subject: rememberedJob(id)?.label ?? job.domain } : null;
    },
    finish(id, found) {
      const job = found.job as BrandPerfJob;
      if (found.view.status === "error" || !job.report) return failed("The Brand Performance analysis", found.subject, job.error);
      return brandPerfFinished(id, job.report, job.reportId ?? null);
    },
  },

  aivis: {
    label: JOB_LABELS.aivis,
    savedOn: { words: "on AI Visibility", href: "/geo/ai-visibility" },
    read(id, ctx) {
      // A run carries its Brain: followed from any chat of that Brain, or the one that started it.
      const job = services().getAivisJob(id);
      if (!job || (brainScopeOf(job.scope) !== scopeOf(ctx) && !startedHere(id, "aivis", ctx))) return null;
      return { view: viewOf(job), job, subject: rememberedJob(id)?.label ?? job.target };
    },
    finish(id, found) {
      const job = found.job as AivisJob;
      if (found.view.status === "error") return failed("The AI Visibility run", found.subject, job.error);
      return aivisFinished(id, job);
    },
  },
};

/* ───────────────────────────── llms.txt result (shared with llms_txt_generate) ───────────────────────────── */

/** A finished llms.txt as a result and an artifact card. */
export function llmsResult(jobId: string, doc: LlmsDoc, savedId: string | null, ctx: ToolContext): ToolResult {
  const included = doc.pages.filter((p) => p.include);
  const sections = new Set(included.map((p) => p.section));
  const href = savedId ? `/ai/llms-txt/${savedId}` : "/ai/llms-txt";
  artifact(ctx, {
    id: `llms:${savedId ?? jobId}`,
    kind: "llms",
    title: `llms.txt — ${clean(doc.domain, 80)}`,
    href,
    preview: { excerpt: clean(doc.summary || doc.siteName, 220), pages: included.length },
  });
  return {
    raw: { jobId, savedId, domain: doc.domain, pages: included.length, sections: sections.size, aiEnhanced: doc.aiEnhanced },
    summary: {
      headline: `llms.txt for ${doc.domain} is ready: ${int(included.length)} pages in ${sections.size} sections${doc.aiEnhanced ? " (AI summaries)" : ""}${savedId ? "" : " — not saved"}`,
      metrics: [
        { label: "pages listed", value: int(included.length) },
        { label: "sections", value: String(sections.size) },
        { label: "URLs found", value: int(doc.totalUrls) },
      ],
      note: fitLines([
        `Sections: ${[...sections].map((s) => clean(s, 40)).join(", ") || "none"}.`,
        savedId
          ? "It is saved in llms.txt, where the user can review the pages, download the file and turn on the daily refresh."
          : "It could not be saved; the user can build it again from the llms.txt page.",
      ]),
      link: { href, label: "Open llms.txt" },
    },
  };
}

/* ───────────────────────────── waiting ───────────────────────────── */

export type PollOutcome = "done" | "timeout" | "aborted" | "missing";

/**
 * Look at a job every pollMs until it is no longer running, `maxMs` passes, ctx.signal aborts, or
 * the job disappears from its registry; each new phase goes to the run's live line. The wait never
 * stops the job itself. Shared by job_wait and the tools that wait on a job they just started.
 */
export async function pollJob(
  read: () => JobView | null,
  ctx: ToolContext,
  opts: { line: (view: JobView) => string; maxMs: number },
): Promise<{ outcome: PollOutcome; view: JobView | null; waitedMs: number }> {
  const s = services();
  const started = s.now();
  let view = read();
  if (!view) return { outcome: "missing", view: null, waitedMs: 0 };
  let last = "";
  while (view.status === "running") {
    if (ctx.signal?.aborted) return { outcome: "aborted", view, waitedMs: s.now() - started };
    const line = opts.line(view);
    const key = `${line}|${view.done}|${view.total}`;
    if (key !== last) {
      last = key;
      status(ctx, line, view.total ? view.done : undefined, view.total || undefined);
    }
    if (s.now() - started >= opts.maxMs) return { outcome: "timeout", view, waitedMs: s.now() - started };
    await s.sleep(s.pollMs, ctx.signal);
    const next = read();
    // Gone mid-wait: the registry dropped it (an app restart, or an old prune rule).
    if (!next) return { outcome: "missing", view, waitedMs: s.now() - started };
    view = next;
  }
  return { outcome: "done", view, waitedMs: s.now() - started };
}

const notFound = (kind: JobKind): ToolResult =>
  hint(
    `No ${ADAPTERS[kind].label.replace(/^The /, "")} with that id is running for this property — it may have finished long ago, or the app was restarted.`,
    undefined,
    kind === "audit" ? "Saved audits are listed by audit_runs." : undefined,
  );

/** "The audit of kelmio.example" / "The llms.txt build". */
const named = (label: string, subject: string) => `${label}${subject ? ` of ${subject}` : ""}`;

/** What a wait that ended before its job did says, by why it ended. */
export function waitEnded(kind: JobKind, id: string, subject: string, outcome: Exclude<PollOutcome, "done">, view: JobView | null, waitedMs: number): ToolResult {
  const what = named(ADAPTERS[kind].label, subject);
  if (outcome === "missing") return notFound(kind);
  if (outcome === "aborted") {
    // Stop ends the wait, never the job: a crawl already under way finishes and is saved, and the
    // user should hear that rather than read the Stop as the end of it.
    const { words, href } = ADAPTERS[kind].savedOn;
    return hint(
      `Stopped. ${what} keeps running and will be saved ${words}.`,
      href,
      "The user pressed Stop, which stopped the wait, not the job. Tell them it carries on and where it will be saved; do not wait on it again unless they ask.",
    );
  }
  const minutes = Math.max(1, Math.round(waitedMs / 60_000));
  return hint(
    `${what} is still running after ${minutes} min: ${view?.phase ?? "working"}${view?.total ? ` (${int(view.done)} of ${int(view.total)})` : ""}.`,
    undefined,
    `To keep waiting, call job_wait again with job_id "${id}" and kind "${kind}".`,
  );
}

/**
 * Wait for a job until it is no longer running, `maxMs` passes, or ctx.signal aborts, then answer
 * with its result. llms_txt_generate calls this right after starting its job.
 */
export async function waitForJob(kind: JobKind, id: string, ctx: ToolContext, maxMs = MAX_WAIT_MS): Promise<ToolResult> {
  const adapter = ADAPTERS[kind];
  let found = adapter.read(id, ctx);
  if (!found) return notFound(kind);
  const subject = found.subject;
  const polled = await pollJob(
    () => {
      const next = adapter.read(id, ctx);
      if (next) found = next;
      return next?.view ?? null;
    },
    ctx,
    { line: (v) => `${named(adapter.label, subject)}: ${v.phase}`, maxMs },
  );
  if (polled.outcome !== "done") return waitEnded(kind, id, subject, polled.outcome, polled.view, polled.waitedMs);
  return adapter.finish(id, found, ctx);
}

/* ───────────────────────────── the tool ───────────────────────────── */

const params: ToolParameterSchema = {
  type: "object",
  properties: {
    job_id: { type: "string", description: "The jobId the starting tool returned." },
    kind: { type: "string", enum: JOB_KINDS, description: "What kind of job it is (the starting tool says)." },
    max_wait_sec: { type: "number", description: "How long to wait in this call, up to 600 seconds (default 600)." },
  },
  required: ["job_id"],
};

export const jobWaitTool = define("job_wait", params, async (args, ctx) => {
  const id = str(args.job_id, args.jobId, args.id);
  if (!id || !/^[A-Za-z0-9-]{8,80}$/.test(id)) return hint("Which job? Pass the jobId the starting tool returned.");
  const given = typeof args.kind === "string" ? pickEnum(args.kind, JOB_KINDS, "audit") : null;
  // Without a kind: the one a tool remembered, else the kinds that carry their own property.
  const kinds: JobKind[] = given ? [given] : rememberedJob(id) ? [rememberedJob(id)!.kind] : ["audit", "kb", "internal_links", "brand"];
  const kind = kinds.find((k) => ADAPTERS[k].read(id, ctx));
  if (!kind) return notFound(given ?? "audit");
  const maxMs = num(args.max_wait_sec, MAX_WAIT_MS / 1000, 5, MAX_WAIT_MS / 1000) * 1000;
  return waitForJob(kind, id, ctx, maxMs);
});
