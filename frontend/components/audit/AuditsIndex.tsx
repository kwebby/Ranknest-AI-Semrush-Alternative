"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, FileText, Play, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { TrendSpark } from "@/components/charts/TrendSpark";
import { ClientReportSheet } from "@/components/reports/ClientReportSheet";
import { CsvPackButton } from "@/components/reports/CsvPackButton";
import { Facts, InspectorHead, InspectorSection, useWidth } from "@/components/reports/kit";
import { Delayed, Note, Skeleton } from "@/components/settings/ui";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { AuditCard, AuditCardSkeleton, deltaWords, runDelta } from "@/components/audit/AuditCard";
import { formatDuration } from "@/components/audit/AuditParts";
import { DeleteDetail, SavedNote } from "@/components/audit/AuditReportPage";
import { AuditRunsTable } from "@/components/audit/AuditRunsTable";
import { AuditTimeline } from "@/components/audit/AuditTimeline";
import { NO_PAGE_READ, NO_SCORE } from "@/lib/audit/outcome";
import { FOCUS, pluralOf } from "@/components/audit/reportParts";
import { formatNumber } from "@/lib/gsc/core";
import { timeAgo } from "@/lib/hooks/useReports";
import { NO_CLIENT_REPORT, appendRuns, crawlKindOf, groupRunsByDomain, healthTrend, runHref, savedLabel, shortDay, type AuditRunSummary } from "@/components/audit/runCards";

/**
 * The saved audits under the run controls on /seo/audit, three ways:
 *
 *   Cards     the usual view: one card per run, gathered by domain, the domain audited most recently
 *             first. Each domain shows its newest runs and folds the rest behind "Show older runs",
 *             so twenty runs of one site don't push every other site off the page. The Site Health
 *             trend beside a domain's name is drawn from the runs listed.
 *   Timeline  each domain's scores over time (AuditTimeline)
 *   Table     every run in one table (AuditRunsTable)
 *
 * The list is the Brain of the selected property (GET /api/audit/runs), so switching property
 * switches the list; there is no second picker here. All three views pick a run for the details
 * panel (RunDetails). useAuditRuns holds the list and everything done to it, because the page draws
 * the list, the panel and the dialogs in different places.
 *
 * Deleting goes through ConfirmDialog (Cancel first, the cost named), and the list is read again
 * afterwards: the run after a deleted one now compares against a different previous run.
 */

export const AUDIT_LAYOUTS = ["cards", "timeline", "table"] as const;
export type AuditLayout = (typeof AUDIT_LAYOUTS)[number];

/** Library items the report engine hands back when a PDF or CSV pack is saved. */
type LibraryDone = { id: string; seq: number; url: string; title: string; kind: "pdf" | "zip" | "csv" };

interface RunsResponse {
  runs?: AuditRunSummary[];
  nextCursor?: string | null;
  total?: number;
  domains?: number;
}

/** Runs shown per domain before the rest fold away: two rows at three across. */
const VISIBLE_PER_DOMAIN = 6;
const PAGE = 200;

/** Cards are at least this wide, with this gap, and never more than four across. */
const CARD_MIN = 256;
const GAP = 12;

function runsUrl(siteUrl: string | null, cursor?: string | null): string {
  const p = new URLSearchParams({ limit: String(PAGE) });
  if (siteUrl) p.set("siteUrl", siteUrl);
  if (cursor) p.set("cursor", cursor);
  return `/api/audit/runs?${p}`;
}

export function useAuditRuns({
  siteUrl,
  ready,
  refreshKey,
}: {
  /** The selected property (null = none selected): its Brain is the list. */
  siteUrl: string | null;
  /** The property list has loaded, so `siteUrl` is the user's real selection. */
  ready: boolean;
  /** Bumped by the page when a run finishes, so the new run shows up. */
  refreshKey: number;
}) {
  const [runs, setRuns] = useState<AuditRunSummary[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<AuditRunSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<{ id: string; domain: string } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [saved, setSaved] = useState<LibraryDone | null>(null);
  /** Bumped by every load, so a slow answer for the previous property can't replace this one's. */
  const loadSeq = useRef(0);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setStatus((s) => (s === "ready" ? s : "loading"));
    try {
      const res = await fetch(runsUrl(siteUrl), { cache: "no-store" });
      const json: RunsResponse = await res.json();
      if (seq !== loadSeq.current) return;
      if (!res.ok || !Array.isArray(json.runs)) throw new Error("bad_response");
      setRuns(json.runs);
      setNextCursor(json.nextCursor ?? null);
      setMoreFailed(false);
      setStatus("ready");
    } catch {
      if (seq !== loadSeq.current) return;
      setStatus("error");
    }
  }, [siteUrl]);

  // Another property is another Brain: its list, not a refresh of this one.
  useEffect(() => {
    setRuns(null);
    setNextCursor(null);
    setStatus("loading");
  }, [siteUrl]);

  useEffect(() => {
    if (!ready) return;
    void load();
  }, [ready, load, refreshKey, reloadKey]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    const seq = loadSeq.current;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const json: RunsResponse = await fetch(runsUrl(siteUrl, nextCursor), { cache: "no-store" }).then((r) => r.json());
      if (seq !== loadSeq.current || !Array.isArray(json.runs)) return;
      setRuns((prev) => appendRuns(prev ?? [], json.runs ?? []));
      setNextCursor(json.nextCursor ?? null);
    } catch {
      if (seq === loadSeq.current) setMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const confirmDelete = async () => {
    const run = pendingDelete;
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
      setRuns((prev) => (prev ? prev.filter((r) => r.id !== run.id) : prev));
      setPendingDelete(null);
      // The next older run of that domain now has a different previous run to compare with.
      setReloadKey((k) => k + 1);
    } catch {
      setDeleteError("Couldn't delete it. Check that RanknestAI is still running, then try again.");
    } finally {
      setDeleting(false);
    }
  };

  const openSheet = useCallback((run: AuditRunSummary) => {
    setSheet({ id: run.id, domain: run.domain });
    setSheetOpen(true);
  }, []);
  const askDelete = useCallback((run: AuditRunSummary) => {
    setDeleteError(null);
    setPendingDelete(run);
  }, []);

  return {
    runs,
    status,
    retry: () => setReloadKey((k) => k + 1),
    hasMore: !!nextCursor,
    loadMore: () => void loadMore(),
    loadingMore,
    moreFailed,
    openSheet,
    askDelete,
    saved,
    setSaved,
    /** The delete question and the client report. Draw these next to the page, not inside it. */
    dialogs: (
      <>
        {pendingDelete && (
          <ConfirmDialog
            title="Delete this audit run?"
            detail={<DeleteDetail domain={pendingDelete.domain} savedAt={pendingDelete.savedAt} />}
            confirmLabel="Delete run"
            busy={deleting}
            onConfirm={() => void confirmDelete()}
            onCancel={() => setPendingDelete(null)}
          >
            {deleteError && <Note tone="error">{deleteError}</Note>}
          </ConfirmDialog>
        )}
        {sheet && (
          <ClientReportSheet
            runId={sheet.id}
            domain={sheet.domain}
            open={sheetOpen}
            onClose={() => setSheetOpen(false)}
            onDone={setSaved}
          />
        )}
      </>
    ),
  };
}

export type AuditRuns = ReturnType<typeof useAuditRuns>;

function EmptyAudits({ domain, showIcon, running, onStart }: { domain: string; showIcon: boolean; running: boolean; onStart: () => void }) {
  const gives = [
    "Site Health and GEO scores, and how they moved since the last run",
    "Every issue with the pages it affects and how to fix it",
    "Whether AI search can reach, read and cite your pages",
    "A client-ready PDF report and a CSV pack for your developers",
  ];
  return (
    <section aria-labelledby="audits-empty-title" className="flex flex-1 flex-col justify-center gap-4 rounded-lg border border-line bg-panel px-8 py-10 max-[1060px]:px-5 max-[1060px]:py-6">
      <h2 id="audits-empty-title" className="text-[20px] leading-[26px] font-semibold text-ink">
        {running ? "Your first audit is running" : "No audits here yet"}
      </h2>
      <p className="max-w-[68ch] text-[13px] leading-5 text-ink2">
        {running
          ? "Its card appears here when it finishes. You can leave this page; the crawl keeps going."
          : "An audit crawls a site the way a search engine and an AI assistant would, and saves the result here as a card you can reopen, compare and send."}
      </p>
      <ul className="grid max-w-[900px] grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-3">
        {gives.map((text) => (
          <li key={text} className="rounded-md bg-raise px-2.5 py-2 text-xs leading-[18px] text-ink">
            {text}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        {!running && (
          <button type="button" onClick={onStart} className="rn-btn rn-btn-pri max-w-full">
            {domain ? (
              <>
                <Play aria-hidden />
                <span>Audit</span>
                {showIcon && <SiteIcon site={domain} size={14} />}
                <span className="min-w-0 truncate">{domain}</span>
              </>
            ) : (
              "Enter a domain to audit"
            )}
          </button>
        )}
        <Link href="/seo/audit/sample" className={`text-xs font-medium text-acc-ink hover:underline ${FOCUS}`}>
          See a sample report
        </Link>
      </div>
    </section>
  );
}

function DomainCards({
  domain,
  runs,
  across,
  freshId,
  picked,
  onPick,
  list,
}: {
  domain: string;
  runs: AuditRunSummary[];
  /** How many cards fit side by side. */
  across: number;
  freshId: string | null;
  picked: string | null;
  onPick: (run: AuditRunSummary) => void;
  list: AuditRuns;
}) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? runs : runs.slice(0, VISIBLE_PER_DOMAIN);
  const hidden = runs.length - shown.length;
  const trend = healthTrend(runs);
  const first = trend[0];
  const last = trend[trend.length - 1];
  const headingId = `audits-${domain.replace(/[^a-z0-9]+/gi, "-")}`;
  // The server counts every run of the domain, also those on a page not loaded yet.
  const total = Math.max(runs[0]?.domainRuns ?? runs.length, runs.length);

  return (
    // As many of the page's columns as it has cards, up to the row: two sites with one run each share
    // a row, and a site with twelve still lines its cards up with everyone else's.
    <section aria-labelledby={headingId} className="grid grid-cols-subgrid content-start gap-y-3" style={{ gridColumn: `span ${Math.min(across, shown.length)}` }}>
      {/* Always two lines of fixed height, never wrapped: two domains can share a row of the page
          grid, and a heading that wrapped in one of them dropped its cards below its neighbour's. */}
      <div className="col-span-full min-w-0">
        <h2 id={headingId} title={domain} className="flex min-w-0 items-center gap-1.5 text-[13px] leading-5 font-semibold text-ink">
          <SiteIcon site={domain} />
          <span className="truncate">{domain}</span>
        </h2>
        <div className="flex h-5 min-w-0 items-center gap-2 text-[11px] text-ink2">
          {trend.length >= 2 && (
            <TrendSpark
              points={trend}
              tone={last > first ? "up" : last < first ? "down" : "neutral"}
              label={`Site Health over ${trend.length} runs: ${Math.round(first)} to ${Math.round(last)}`}
              className="h-4 w-14 shrink-0"
            />
          )}
          <span className="truncate">
            {trend.length >= 2 && (Math.round(first) === Math.round(last) ? `Site Health steady at ${Math.round(last)} · ` : `Site Health ${Math.round(first)} to ${Math.round(last)} · `)}
            {total} {total === 1 ? "run" : "runs"} · last {timeAgo(runs[0]?.savedAt)}
          </span>
        </div>
      </div>
      {shown.map((run) => (
        <AuditCard
          key={run.id}
          run={run}
          fresh={run.id === freshId}
          picked={run.id === picked}
          onPick={onPick}
          onClientReport={list.openSheet}
          onDelete={list.askDelete}
          onCsvDone={list.setSaved}
        />
      ))}
      {runs.length > VISIBLE_PER_DOMAIN && (
        <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded} className="rn-btn rn-btn-quiet rn-btn-sm col-span-full justify-self-start">
          {expanded ? (
            <>
              <ChevronUp aria-hidden /> Show fewer
            </>
          ) : (
            <>
              <ChevronDown aria-hidden /> Show {hidden} older {hidden === 1 ? "run" : "runs"}
            </>
          )}
        </button>
      )}
    </section>
  );
}

function Grid({ children }: { children: (across: number) => ReactNode }) {
  const [box, width] = useWidth();
  const across = Math.max(1, Math.min(4, Math.floor((width + GAP) / (CARD_MIN + GAP))));
  return (
    <div ref={box} className="grid gap-x-3 gap-y-6" style={{ gridTemplateColumns: `repeat(${across}, minmax(0, 1fr))` }}>
      {/* Not until it has been measured, or the cards would be drawn once in one column and jump. */}
      {width > 0 && children(across)}
    </div>
  );
}

export function AuditList({
  list,
  layout,
  freshId,
  picked,
  onPick,
  emptyDomain,
  emptyIcon,
  running,
  onStartFirst,
}: {
  list: AuditRuns;
  layout: AuditLayout;
  /** The run that just finished here, outlined. */
  freshId: string | null;
  /** The run in the details panel. */
  picked: string | null;
  onPick: (run: AuditRunSummary) => void;
  /** What the empty state offers to audit (the Run Audit field's domain). */
  emptyDomain: string;
  /** The user has finished typing that domain, so its icon may be fetched. */
  emptyIcon: boolean;
  /** A crawl is under way on this page. */
  running: boolean;
  /** The empty state's action: the same as Run Audit. */
  onStartFirst: () => void;
}) {
  const { runs, status, retry } = list;
  const again = (
    <button type="button" onClick={retry} className="rn-btn rn-btn-sm">
      Try again
    </button>
  );

  if (!runs) {
    if (status === "error")
      return (
        <Note tone="error" action={again}>
          Couldn&rsquo;t load your saved audits.
        </Note>
      );
    return (
      <Delayed>
        {/* A domain heading and a row of cards, the shape the list arrives in. */}
        <div aria-busy="true" aria-label="Loading saved audits" className="flex flex-col gap-3">
          <div>
            <Skeleton className="h-5 w-56" />
            <div className="flex h-5 items-center">
              <Skeleton className="h-3 w-36" />
            </div>
          </div>
          <Grid>{(across) => Array.from({ length: Math.min(3, across) }, (_, i) => <AuditCardSkeleton key={i} />)}</Grid>
        </div>
      </Delayed>
    );
  }

  if (!runs.length) return <EmptyAudits domain={emptyDomain} showIcon={emptyIcon} running={running} onStart={onStartFirst} />;

  return (
    <>
      {status === "error" && (
        <Note tone="error" action={again}>
          Couldn&rsquo;t refresh the list. These are the audits loaded before.
        </Note>
      )}
      {list.saved && <SavedNote item={list.saved} onDismiss={() => list.setSaved(null)} />}

      {layout === "timeline" ? (
        <AuditTimeline runs={runs} picked={picked} onPick={onPick} />
      ) : layout === "table" ? (
        <AuditRunsTable runs={runs} picked={picked} onPick={onPick} />
      ) : (
        <Grid>
          {(across) =>
            groupRunsByDomain(runs).map((group) => (
              <DomainCards key={group.domain} domain={group.domain} runs={group.runs} across={across} freshId={freshId} picked={picked} onPick={onPick} list={list} />
            ))
          }
        </Grid>
      )}

      {list.hasMore && (
        <div className="flex flex-col items-center gap-2">
          <button type="button" onClick={list.loadMore} disabled={list.loadingMore} className="rn-btn">
            {list.loadingMore ? "Loading…" : "Load more audits"}
          </button>
          {list.moreFailed && (
            <p role="alert" className="text-xs text-ink2">
              Couldn&rsquo;t load more. Try again.
            </p>
          )}
        </div>
      )}
    </>
  );
}

/** The picked run, in the details panel: its scores, how it was crawled, and what can be done with it. */
export function RunDetails({ run, list, onClose }: { run: AuditRunSummary; list: AuditRuns; onClose?: () => void }) {
  const { meta, previous } = run;
  const score = (value: number | null, key: "siteHealth" | "geoScore") => {
    if (value === null) return meta.nothingRead ? NO_SCORE : "Not recorded";
    const delta = runDelta(run, key);
    return `${Math.round(value)}${delta ? `, ${deltaWords(delta).toLowerCase()}` : ""}`;
  };
  return (
    <>
      <InspectorHead kind={`Crawl, ${savedLabel(run.savedAt)}`} site={run.domain} onClose={onClose}>
        {run.domain}
      </InspectorHead>
      <InspectorSection title="Scores">
        <Facts
          rows={[
            ["Site Health", score(meta.siteHealth, "siteHealth")],
            ["GEO", score(meta.geoScore, "geoScore")],
          ]}
        />
        {meta.nothingRead && <p className="text-xs leading-[18px] text-ink">{meta.why ?? `${NO_PAGE_READ}. Open the report to see what went wrong.`}</p>}
        <p className="text-[11px] leading-4 text-ink2">{previous && !meta.nothingRead ? `Compared with the run on ${shortDay(previous.savedAt)}.` : "Nothing to compare with yet."}</p>
      </InspectorSection>
      <InspectorSection title="Crawl">
        <Facts
          rows={[
            ["Pages", meta.pagesCrawled === null ? null : formatNumber(meta.pagesCrawled)],
            ["Could not be read", meta.unread ? formatNumber(meta.unread) : null],
            ["Errors", meta.errors === null ? null : formatNumber(meta.errors)],
            ["Warnings", meta.warnings === null ? null : formatNumber(meta.warnings)],
            ["Took", meta.durationMs ? formatDuration(meta.durationMs) : null],
            ["Crawl", crawlKindOf(meta)],
            ["AI analysis", meta.hasAnalysis ? "Written" : "Not yet"],
            ["Runs of this site", pluralOf(run.domainRuns, "run", "runs")],
          ]}
        />
      </InspectorSection>
      <InspectorSection title="Actions">
        <Link href={runHref(run.id)} className="rn-btn rn-btn-pri w-full">
          Open report
        </Link>
        <button type="button" onClick={() => list.openSheet(run)} disabled={meta.nothingRead} title={meta.nothingRead ? NO_CLIENT_REPORT : undefined} className="rn-btn w-full">
          <FileText aria-hidden /> Client report
        </button>
        <span className="flex flex-col [&>span]:w-full [&>span]:flex-wrap">
          <CsvPackButton runId={run.id} domain={run.domain} className="rn-btn flex-1" onDone={list.setSaved} />
        </span>
        <button type="button" onClick={() => list.askDelete(run)} className="rn-btn w-full hover:border-bad">
          <Trash2 aria-hidden /> Delete this run
        </button>
      </InspectorSection>
    </>
  );
}
