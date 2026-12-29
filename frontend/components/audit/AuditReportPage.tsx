"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Columns3, FileText, LayoutGrid, Play, RotateCw, ScrollText, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { Delayed, Note, Skeleton } from "@/components/settings/ui";
import { ClientReportSheet } from "@/components/reports/ClientReportSheet";
import { CsvPackButton } from "@/components/reports/CsvPackButton";
import { InspectorHead, InspectorSection, useWide } from "@/components/reports/kit";
import { Frame } from "@/components/v2/Frame";
import { PageTools, usePageTitle, type PageView } from "@/components/v2/PageTools";
import { Site, SiteIcon } from "@/components/v2/SiteIcon";
import { useProperty } from "@/components/providers/PropertyProvider";
import { demoAuditReport } from "@/lib/audit/demo";
import { fullAuditExport } from "@/lib/audit/export";
import { normalizeReport } from "@/lib/audit/report";
import type { AuditRunDetail } from "@/lib/audit/runs";
import type { AuditAnalysis } from "@/lib/audit/types";
import { downloadCsv } from "@/lib/export";
import { timeAgo } from "@/lib/hooks/useReports";
import { AuditDetails } from "./AuditDetails";
import { ReportBody, ReportSections, ReportTags } from "./AuditReport";
import { AuditReportProvider, useReport, type ReportViewKey } from "./reportState";
import { NO_CLIENT_REPORT, rerunHref, savedLabel, shortDay } from "./runCards";

/**
 * The two report pages under Site Audits:
 *
 *   /seo/audit/<id>    one saved run (GET /api/audit/runs/<id>), with what can be done with it:
 *                      a client report (PDF), the CSV pack, the quick CSV/Sheets export, Re-run
 *                      (Site Audits filled in with this run's domain and settings, for the user
 *                      to start), and delete.
 *   /seo/audit/sample  the built-in demo report, so the empty Site Audits page can show what an
 *                      audit gives before anything is crawled.
 *
 * Both have the same three views, in the toolbar: the report and its sections, the issue board, and
 * the site map. All three share one details panel.
 *
 * A saved run follows the selected property like every page: it is read in that property's
 * Brain (or the domain's own Brain, the rule GET /api/audit/history?id= uses), so switching to an
 * unrelated property can turn it into "not here", which says so and how to get back.
 */

type LibraryDone = { id: string; seq: number; url: string; title: string; kind: "pdf" | "zip" | "csv" };

const VIEWS: PageView<ReportViewKey>[] = [
  { value: "report", label: "Report", icon: ScrollText },
  { value: "board", label: "Issue board", icon: Columns3 },
  { value: "map", label: "Site map", icon: LayoutGrid },
];

function BackLink() {
  return (
    <Link href="/seo/audit" className="inline-flex items-center gap-1.5 rounded-sm text-xs font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc">
      <ArrowLeft className="size-3.5" aria-hidden /> Site Audits
    </Link>
  );
}

/** The header and first rows of a report, held at their final size while the run loads. */
function ReportSkeleton() {
  return (
    <div aria-busy="true" aria-label="Opening the audit" className="flex flex-col gap-3">
      <Skeleton className="h-14 w-full" />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-3">
        <Skeleton className="h-44" />
        <Skeleton className="h-44" />
        <Skeleton className="h-44" />
      </div>
      <Skeleton className="h-72 w-full" />
    </div>
  );
}

/**
 * A report's page: the heading, its actions and sections (which stay put), what's open, and the
 * details panel. In a small window the panel opens under the page once something is picked.
 */
function ReportFrame({
  title,
  meta,
  tags,
  actions,
  exportName,
  notice,
}: {
  title: ReactNode;
  meta: ReactNode;
  tags?: ReactNode;
  actions: ReactNode;
  exportName: string;
  notice?: ReactNode;
}) {
  const { report, view, setView, picked, clearPick } = useReport();
  const wide = useWide();
  return (
    <>
      <PageTools
        views={VIEWS}
        view={view}
        onView={setView}
        onExport={() => {
          const { headers, rows } = fullAuditExport(report);
          downloadCsv(exportName, headers, rows);
        }}
        exportLabel="Export the full audit as CSV"
        // The sample isn't a real site, so there's nothing the assistant could look up about it.
        ask={
          report.demo
            ? null
            : report.siteHealth === null || report.geoScore === null
              ? `Read the last site audit of ${report.target} and tell me why it couldn't read any page.`
              : `What should I fix first on ${report.target}? Its site audit has a Site Health of ${Math.round(report.siteHealth)} and a GEO score of ${Math.round(report.geoScore)}.`
        }
      />
      <Frame
        title={title}
        meta={
          // In a small window the tags go here, so the buttons under them stay on one line.
          <span className="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 min-[1061px]:hidden">{tags}</span>
            <span>{meta}</span>
          </span>
        }
        tabs={
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <BackLink />
                <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 max-[1060px]:hidden">{tags}</span>
              </div>
              {/* On the right even when it wraps: Export's menu opens to the left, and the sidebar is there. */}
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{actions}</div>
            </div>
            <ReportSections />
          </>
        }
        inspector={wide ? <AuditDetails /> : picked ? <AuditDetails onClose={clearPick} /> : null}
        inspectorLabel="Details"
      >
        {notice}
        <ReportBody />
      </Frame>
    </>
  );
}

type Loaded =
  | { status: "loading" }
  | { status: "ready"; run: AuditRunDetail }
  | { status: "missing" }
  | { status: "error" };

export function SavedAuditPage({ id }: { id: string }) {
  const router = useRouter();
  const { selected, loading: propsLoading } = useProperty();
  const siteUrl = selected?.siteUrl ?? null;
  const [state, setState] = useState<Loaded>({ status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetMounted, setSheetMounted] = useState(false);
  const [saved, setSaved] = useState<LibraryDone | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const loadSeq = useRef(0);
  const wide = useWide();

  // Read in the Brain of the property selected now; again when another one is picked.
  useEffect(() => {
    if (propsLoading) return;
    const seq = ++loadSeq.current;
    const q = siteUrl ? `?siteUrl=${encodeURIComponent(siteUrl)}` : "";
    void (async () => {
      try {
        const res = await fetch(`/api/audit/runs/${encodeURIComponent(id)}${q}`, { cache: "no-store" });
        if (seq !== loadSeq.current) return;
        if (res.status === 404 || res.status === 400) {
          setState({ status: "missing" });
          return;
        }
        const json = (await res.json()) as ({ found?: boolean } & AuditRunDetail) | null;
        if (seq !== loadSeq.current) return;
        if (!res.ok || !json?.found || !json.report) {
          setState(res.ok ? { status: "missing" } : { status: "error" });
          return;
        }
        // The route normalizes server-side; once more here is cheap and keeps the client's
        // shape guarantees even if an older server answered.
        setState({ status: "ready", run: { ...json, report: normalizeReport(json.report) } });
      } catch {
        if (seq === loadSeq.current) setState((s) => (s.status === "ready" ? s : { status: "error" }));
      }
    })();
  }, [id, siteUrl, propsLoading, reloadKey]);

  useEffect(
    () => () => {
      loadSeq.current++;
    },
    [],
  );

  const run = state.status === "ready" ? state.run : null;
  usePageTitle(run ? `${run.domain}, ${shortDay(run.savedAt)}` : null);

  // A new analysis is attached to the run server-side; keep it with the run so a refetch-free
  // re-render (the sheet opening, say) still shows it.
  const onAnalysis = useCallback((analysis: AuditAnalysis) => {
    setState((s) => (s.status === "ready" ? { status: "ready", run: { ...s.run, analysis, meta: { ...s.run.meta, hasAnalysis: true } } } : s));
  }, []);

  const confirmDelete = async () => {
    if (!run) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const q = siteUrl ? `?siteUrl=${encodeURIComponent(siteUrl)}` : "";
      // JSON, same-site: the route turns away anything a page on another site could send.
      const res = await fetch(`/api/audit/runs/${encodeURIComponent(run.id)}${q}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
      });
      if (!res.ok && res.status !== 404) throw new Error(String(res.status));
      router.push("/seo/audit");
    } catch {
      setDeleteError("Couldn't delete it. Check that RanknestAI is still running, then try again.");
      setDeleting(false);
    }
  };

  if (state.status === "loading")
    return (
      <Frame
        tabs={<BackLink />}
        inspector={
          // Keeps the panel's place, so the page doesn't move when the report arrives.
          wide ? (
            <>
              <InspectorHead kind="Audit">Opening the audit</InspectorHead>
              <InspectorSection>
                <Skeleton className="h-7" />
                <Skeleton className="h-7" />
                <Skeleton className="h-7" />
              </InspectorSection>
            </>
          ) : null
        }
      >
        <Delayed>
          <ReportSkeleton />
        </Delayed>
      </Frame>
    );

  if (state.status === "missing" || state.status === "error")
    return (
      <Frame tabs={<BackLink />}>
        <section role={state.status === "error" ? "alert" : undefined} className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-line bg-panel px-5 py-10 text-center">
          <h1 className="text-[13px] font-semibold text-ink">{state.status === "missing" ? "This audit isn't here" : "Couldn't open this audit"}</h1>
          <p className="max-w-[52ch] text-[13px] leading-5 text-ink2">
            {state.status === "missing"
              ? "It was deleted, or it belongs to another property's Brain. Pick that property at the top left to open it."
              : "RanknestAI didn't answer. Check that it is still running, then try again."}
          </p>
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            {state.status === "error" && (
              <button type="button" onClick={() => setReloadKey((k) => k + 1)} className="rn-btn">
                Try again
              </button>
            )}
            <Link href="/seo/audit" className="rn-btn rn-btn-pri">
              <ArrowLeft aria-hidden /> Back to Site Audits
            </Link>
          </div>
        </section>
      </Frame>
    );

  if (!run) return null;

  return (
    <>
      <AuditReportProvider key={run.id} report={run.report} initialAnalysis={run.analysis} onAnalysis={onAnalysis}>
        <ReportFrame
          title={
            <Site site={run.domain} size={18} wrap>
              {run.domain}
            </Site>
          }
          meta={
            <>
              Saved <time dateTime={run.savedAt}>{savedLabel(run.savedAt)}</time> · {timeAgo(run.savedAt)}
            </>
          }
          tags={<ReportTags />}
          exportName={`${run.domain}-full-audit`}
          actions={
            <>
              <ExportMenu name={`${run.domain}-full-audit`} getData={() => fullAuditExport(run.report)} />
              <CsvPackButton runId={run.id} domain={run.domain} className="rn-btn rn-btn-sm" onDone={setSaved} />
              {/* Only fills in Site Audits; the crawl starts when the user presses Re-run there. */}
              <Link href={rerunHref(run.id)} title={`Crawl ${run.domain} again with the settings this run used`} className="rn-btn rn-btn-sm">
                <RotateCw aria-hidden /> Re-run
              </Link>
              <button
                type="button"
                onClick={() => {
                  setDeleteError(null);
                  setConfirming(true);
                }}
                aria-label="Delete this audit run"
                title="Delete this audit run"
                className="rn-btn rn-btn-sm rn-btn-icon hover:border-bad"
              >
                <Trash2 aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSheetMounted(true);
                  setSheetOpen(true);
                }}
                disabled={run.report.siteHealth === null}
                title={run.report.siteHealth === null ? NO_CLIENT_REPORT : undefined}
                className="rn-btn rn-btn-sm rn-btn-pri"
              >
                <FileText aria-hidden /> Client report
              </button>
            </>
          }
          notice={saved && <SavedNote item={saved} onDismiss={() => setSaved(null)} />}
        />
      </AuditReportProvider>

      {confirming && (
        <ConfirmDialog
          title="Delete this audit run?"
          detail={<DeleteDetail domain={run.domain} savedAt={run.savedAt} />}
          confirmLabel="Delete run"
          busy={deleting}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setConfirming(false)}
        >
          {deleteError && <Note tone="error">{deleteError}</Note>}
        </ConfirmDialog>
      )}

      {sheetMounted && (
        <ClientReportSheet
          runId={run.id}
          domain={run.domain}
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          onDone={setSaved}
        />
      )}
    </>
  );
}

/** What a delete removes, and what it leaves. */
export function DeleteDetail({ domain, savedAt }: { domain: string; savedAt: string }) {
  return (
    <>
      <span className="mb-1 flex items-center gap-1.5 font-semibold text-ink">
        <SiteIcon site={domain} />
        {domain} · {savedLabel(savedAt)}
      </span>
      Deletes this audit run. PDFs and CSVs already in your Library stay.
    </>
  );
}

/** A client report or CSV pack that was just made, and where it is. */
export function SavedNote({ item, onDismiss }: { item: LibraryDone; onDismiss: () => void }) {
  return (
    <Note
      tone="success"
      action={
        <>
          <a href={item.url} download className="rn-btn rn-btn-sm">
            Download
          </a>
          <button type="button" onClick={onDismiss} className="rn-btn rn-btn-quiet rn-btn-sm">
            Dismiss
          </button>
        </>
      }
    >
      <span className="font-semibold">{item.title}</span> is saved in your{" "}
      <Link href={`/library/item/${item.id}`} className="font-medium text-acc-ink hover:underline">
        Library as #{item.seq}
      </Link>
      .
    </Note>
  );
}

/** Not a real site: example.com is reserved for examples, so nobody reads this as their own crawl. */
const SAMPLE_DOMAIN = "example.com";

export function SampleAuditPage() {
  const report = useMemo(() => normalizeReport(demoAuditReport(SAMPLE_DOMAIN)), []);
  return (
    <AuditReportProvider report={report}>
      <ReportFrame
        title="Sample report"
        meta="A made-up site, scored by the same rules as a real audit."
        exportName={`${SAMPLE_DOMAIN}-sample-audit`}
        tags={<ReportTags />}
        actions={
          <>
            <ExportMenu name={`${SAMPLE_DOMAIN}-sample-audit`} getData={() => fullAuditExport(report)} />
            <Link href="/seo/audit" className="rn-btn rn-btn-sm rn-btn-pri">
              <Play aria-hidden /> Run your own
            </Link>
          </>
        }
        notice={
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs text-ink">
            <span className="rn-tag">Sample</span>
            <span className="min-w-0 flex-[1_1_280px]">
              Sample audit of {SAMPLE_DOMAIN}. Nothing here is saved; run an audit of your own site from{" "}
              <Link href="/seo/audit" className="font-medium text-acc-ink hover:underline">
                Site Audits
              </Link>
              .
            </span>
          </div>
        }
      />
    </AuditReportProvider>
  );
}
