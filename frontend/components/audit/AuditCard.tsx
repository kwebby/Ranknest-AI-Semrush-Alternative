"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Sparkles, Trash2 } from "lucide-react";
import { CsvPackButton } from "@/components/reports/CsvPackButton";
import { formatDuration } from "@/components/audit/AuditParts";
import { Skeleton } from "@/components/settings/ui";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { NO_PAGE_READ, NO_SCORE } from "@/lib/audit/outcome";
import { timeAgo } from "@/lib/hooks/useReports";
import {
  NO_CLIENT_REPORT,
  countsLine,
  crawlKindOf,
  runHref,
  savedLabel,
  scoreDelta,
  shortDay,
  shownDelta,
  type AuditRunSummary,
  type DeltaView,
} from "@/components/audit/runCards";

/**
 * One saved audit run on the Site Audits page: when it ran and for how long, its two scores with
 * the change since the domain's previous run, what was crawled, and what can be done with it.
 *
 * The domain is a button stretched over the card, so a click anywhere shows the run in the details
 * panel, and a double-click opens its report. The other buttons sit above it (relative z-10) so they
 * stay buttons. Nested interactive elements would be invalid and unreachable by keyboard, which is
 * why the card is not itself a button.
 *
 * Open, Client report and CSV sit together along the bottom, worded, because an icon alone can't
 * tell a PDF from a spreadsheet. Delete is the odd one out — it removes something — so it sits
 * alone in the top corner, away from where a hand reaches for Open, and it asks first.
 */

const CIRCUMFERENCE = 2 * Math.PI * 15.9;

/** Each score keeps its colour on the cards and the timeline. */
export const HEALTH_COLOR = "var(--s1)";
export const GEO_COLOR = "var(--s2)";

/** A small 0–100 ring with the score inside. */
function Dial({ value, color }: { value: number | null; color: string }) {
  return (
    <span className="relative flex size-11 shrink-0 items-center justify-center">
      <svg className="size-full -rotate-90" viewBox="0 0 36 36" aria-hidden>
        <circle cx="18" cy="18" r={15.9} fill="none" stroke="var(--line)" strokeWidth="3.5" />
        {value !== null && value > 0 && (
          <circle
            cx="18"
            cy="18"
            r={15.9}
            fill="none"
            stroke={color}
            strokeWidth="3.5"
            strokeDasharray={`${(Math.min(100, value) / 100) * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            strokeLinecap="round"
          />
        )}
      </svg>
      <span className="absolute text-[13px] font-semibold text-ink">{value === null ? "—" : Math.round(value)}</span>
    </span>
  );
}

const DELTA_ICON = { up: ArrowUp, down: ArrowDown, flat: null } as const;

/** "↑ Up 4": an arrow and words. Nothing to compare with says why. */
export function DeltaTag({ delta, hasPrevious, scored = true }: { delta: DeltaView | null; hasPrevious: boolean; scored?: boolean }) {
  if (!scored) return null;
  if (!delta) return <span className="text-[11px] text-ink2">{hasPrevious ? "—" : "First run"}</span>;
  const Icon = DELTA_ICON[delta.direction];
  return (
    <span title={delta.label} className={`inline-flex items-center gap-0.5 text-[11px] whitespace-nowrap ${delta.direction === "up" ? "text-acc-ink" : delta.direction === "down" ? "text-bad" : "text-ink2"}`}>
      {Icon && <Icon className="size-3 shrink-0" aria-hidden />}
      {deltaWords(delta)}
    </span>
  );
}

/** "Up 4", "Down 3" or "No change". */
export const deltaWords = (delta: DeltaView): string => delta.label.replace(" since the previous run", "");

/** A run's change in one score since the domain's previous run. */
export const runDelta = (run: AuditRunSummary, score: "siteHealth" | "geoScore"): DeltaView | null => scoreDelta(shownDelta(run.meta[score], run.previous?.[score]));

function ScoreCell({ label, run, score, color }: { label: string; run: AuditRunSummary; score: "siteHealth" | "geoScore"; color: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Dial value={run.meta[score]} color={color} />
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-[11px] leading-4 text-ink2">{label}</span>
        <DeltaTag delta={runDelta(run, score)} hasPrevious={!!run.previous} />
      </div>
    </div>
  );
}

/** The small button every card action uses. Without their icons, all three fit on one line of a narrow card. */
const CARD_ACTION = "rn-btn rn-btn-sm px-2 [&>svg]:hidden";

export function AuditCard({
  run,
  fresh = false,
  picked,
  onPick,
  onClientReport,
  onDelete,
  onCsvDone,
}: {
  run: AuditRunSummary;
  /** The run that just finished on this page: outlined, and says so. */
  fresh?: boolean;
  /** Shown in the details panel. */
  picked: boolean;
  onPick: (run: AuditRunSummary) => void;
  onClientReport: (run: AuditRunSummary) => void;
  onDelete: (run: AuditRunSummary) => void;
  onCsvDone?: (item: { id: string; seq: number; url: string; title: string; kind: "zip" | "csv" }) => void;
}) {
  const router = useRouter();
  const { meta } = run;
  const kind = crawlKindOf(meta);
  const counts = countsLine(meta);

  return (
    <article
      aria-label={`Audit of ${run.domain}, ${timeAgo(run.savedAt)}`}
      className={`relative flex min-w-0 flex-col gap-3 rounded-lg border bg-panel px-4 py-3.5 text-xs ${picked || fresh ? "border-acc" : "border-line hover:border-line2"}`}
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex min-w-0 items-center gap-1.5 text-[13px] leading-5 font-semibold text-ink">
            <SiteIcon site={run.domain} />
            {/* Stretched over the card: a click anywhere outside the other buttons picks this run. */}
            <button
              type="button"
              aria-pressed={picked}
              title={`${run.domain}: double-click to open the report`}
              onClick={() => onPick(run)}
              onDoubleClick={() => router.push(runHref(run.id))}
              className="min-w-0 cursor-pointer truncate text-left after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-1 focus-visible:after:outline-acc"
            >
              {run.domain}
            </button>
          </h3>
          <p className="mt-0.5 text-[11px] leading-4 text-ink2">
            <time dateTime={run.savedAt} title={savedLabel(run.savedAt)}>
              {shortDay(run.savedAt)}, {timeAgo(run.savedAt)}
            </time>
            {meta.durationMs ? <span title="How long the audit took">, took {formatDuration(meta.durationMs)}</span> : ""}
          </p>
        </div>
        {/* In the corner, away from Open: the one action that removes something. It asks first. */}
        <button
          type="button"
          onClick={() => onDelete(run)}
          title="Delete this run"
          aria-label={`Delete the audit of ${run.domain} from ${timeAgo(run.savedAt)}`}
          className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon relative z-10 -mt-1 -mr-2"
        >
          <Trash2 aria-hidden />
        </button>
      </div>

      {meta.nothingRead ? (
        // As tall as the scores it stands in for, so a row of cards lines up.
        <div className="min-h-11">
          <p className="font-semibold text-ink">{NO_PAGE_READ}</p>
          <p title={meta.why ?? undefined} className="line-clamp-2 text-[11px] leading-4 text-ink2">
            {meta.why ?? "Open it to see what went wrong."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <ScoreCell label="Site Health" run={run} score="siteHealth" color={HEALTH_COLOR} />
          <ScoreCell label="GEO" run={run} score="geoScore" color={GEO_COLOR} />
        </div>
      )}

      <p className="text-ink2">{meta.nothingRead ? NO_SCORE : counts || "No counts recorded"}</p>
      <div className="flex min-h-5 flex-wrap gap-1">
        {fresh ? (
          <span className="rn-tag border-acc text-acc-ink">Just finished</span>
        ) : run.domainIndex === 0 && run.domainRuns > 1 ? (
          <span className="rn-tag border-acc text-acc-ink">Latest</span>
        ) : null}
        {kind && <span className="rn-tag">{kind}</span>}
        {meta.hasAnalysis && (
          <span className="rn-tag">
            <Sparkles className="size-3" aria-hidden /> AI analysis
          </span>
        )}
      </div>

      {/* At the bottom, so a row of cards lines up. Above the stretched button (z-10), so these stay
          buttons. Wraps rather than overflows when a label grows ("Download CSVs #12"). */}
      <div className="relative z-10 mt-auto flex flex-wrap items-center gap-1.5">
        <Link href={runHref(run.id)} className={CARD_ACTION} aria-label={`Open the audit of ${run.domain} from ${timeAgo(run.savedAt)}`}>
          Open
        </Link>
        <button type="button" onClick={() => onClientReport(run)} disabled={meta.nothingRead} title={meta.nothingRead ? NO_CLIENT_REPORT : "Client report (PDF)"} className={CARD_ACTION}>
          Client report
        </button>
        <CsvPackButton runId={run.id} domain={run.domain} className={CARD_ACTION} onDone={onCsvDone} />
      </div>
    </article>
  );
}

/** Holds a card's final size while the list loads, so nothing jumps when the runs arrive. */
export function AuditCardSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-3.5">
      <div>
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="mt-0.5 h-4 w-1/2" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        {[0, 1].map((i) => (
          <div key={i} className="flex items-center gap-2.5">
            <Skeleton className="size-11 rounded-full!" />
            <div className="flex-1 space-y-1">
              <Skeleton className="h-3 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
        ))}
      </div>
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-5 w-24" />
      <div className="flex gap-1.5">
        <Skeleton className="h-7 w-12" />
        <Skeleton className="h-7 w-24" />
        <Skeleton className="h-7 w-18" />
      </div>
    </div>
  );
}
