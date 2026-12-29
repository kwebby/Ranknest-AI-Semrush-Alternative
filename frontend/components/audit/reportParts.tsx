"use client";

import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Meter } from "@/components/reports/kit";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { NO_PAGE_READ, NO_SCORE, whyNothingRead } from "@/lib/audit/outcome";
import type { AuditGrade, AuditHint, AuditReport, PageBucket, Severity } from "@/lib/audit/types";
import { shortAddress, webAddress } from "./pageMap";
import { pickKey, useReport, type AuditPick } from "./reportState";

/**
 * The small parts every section of a report is built from: scores, severities, page statuses, the
 * cells and rows that pick something for the details panel, and the empty states.
 */

export const FOCUS = "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/* ---------------------------------------------------------------- words */

/** The same three steps for every score: 75 and up, 50 and up, and below. */
export const scoreTone = (score: number | null): StatusTone => (score === null ? "off" : score >= 75 ? "ok" : score >= 50 ? "mid" : "bad");
export const geoWord = (score: number | null): string => (score === null ? NO_SCORE : score >= 75 ? "AI-ready" : score >= 50 ? "Partial" : "At risk");
export const gradeTone = (grade: AuditGrade | null): StatusTone => (grade === null ? "off" : grade === "Excellent" || grade === "Good" ? "ok" : grade === "Fair" ? "mid" : "bad");
/** "82, Good", or "No score" for an audit that read no page. */
export const scoreText = (score: number | null, word: string | null): string => (score === null ? NO_SCORE : `${Math.round(score)}, ${word}`);

export const SEVERITIES: readonly Severity[] = ["error", "warning", "notice"];
export const SEVERITY: Record<Severity, { label: string; plural: string; tone: StatusTone }> = {
  error: { label: "Error", plural: "Errors", tone: "bad" },
  warning: { label: "Warning", plural: "Warnings", tone: "mid" },
  notice: { label: "Notice", plural: "Notices", tone: "off" },
};

export function SeverityMark({ sev, className }: { sev: Severity; className?: string }) {
  return (
    <StatusMark tone={SEVERITY[sev].tone} className={className}>
      {SEVERITY[sev].label}
    </StatusMark>
  );
}

export const BUCKETS: readonly PageBucket[] = ["healthy", "issues", "redirects", "blocked", "broken"];
/** Each page status keeps its colour on every map. Most pages of most sites have issues, so that's the first one. */
export const BUCKET_FILL: Record<PageBucket, string> = {
  issues: "var(--s1)",
  broken: "var(--s2)",
  healthy: "var(--s3)",
  blocked: "var(--s4)",
  redirects: "var(--s5)",
};
/** Pages that loaded normally. The others are drawn with a dashed edge. */
export const loadsNormally = (bucket: PageBucket): boolean => bucket === "healthy" || bucket === "issues";

export const statusTone = (code: number): StatusTone => (code >= 400 ? "bad" : code >= 300 ? "mid" : code >= 200 ? "ok" : "off");

export const pluralOf = (n: number, one: string, many: string): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** Where an issue shows up: "Whole site", or "12 pages, 10%". */
export const reachOf = (h: AuditHint): string => (h.siteLevel ? "Whole site" : `${pluralOf(h.count, "page", "pages")}, ${h.coverage}%`);

/** A rule category's name, as this report's scores call it. */
export const categoryLabel = (report: AuditReport, key: AuditHint["category"]): string =>
  report.categories.find((c) => c.key === key)?.label ?? report.geoCategories.find((c) => c.key === key)?.label ?? key;

/* --------------------------------------------------------------- scores */

const CIRCUMFERENCE = 2 * Math.PI * 15.9;

/** A 0 to 100 score as a ring with the number inside, its name, and what the number means. */
export function ScoreRing({ value, label, word, tone, size = 96 }: { value: number | null; label: string; word: string | null; tone: StatusTone; size?: number }) {
  if (value === null) return null;
  const shown = Math.round(value);
  return (
    <div className="flex min-w-0 flex-col items-center gap-1.5 text-center">
      <div className="relative" style={{ width: size, height: size }}>
        <svg role="img" aria-label={`${label} ${shown} out of 100`} viewBox="0 0 36 36" className="size-full -rotate-90">
          <title>{`${label}: ${shown} out of 100`}</title>
          <circle cx="18" cy="18" r={15.9} fill="none" stroke="var(--line)" strokeWidth="3" />
          {shown > 0 && (
            <circle
              cx="18"
              cy="18"
              r={15.9}
              fill="none"
              stroke="var(--s1)"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={`${(Math.min(100, shown) / 100) * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            />
          )}
        </svg>
        <span aria-hidden className="absolute inset-0 flex items-center justify-center text-[20px] leading-[26px] font-semibold text-ink">
          {shown}
        </span>
      </div>
      <span className="text-xs font-medium text-ink">{label}</span>
      <StatusMark tone={tone} className="text-xs">
        {word}
      </StatusMark>
    </div>
  );
}

export interface ScoreRow {
  label: string;
  score: number;
  note?: string;
}

/** A score for each category: the name, the number, and a bar out of 100. */
export function ScoreRows({ rows, color }: { rows: ScoreRow[]; color: string }) {
  if (!rows.length) return <p className="py-4 text-center text-xs text-ink2">No data</p>;
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((row) => (
        <li key={row.label} title={`${row.label}: ${row.score} out of 100${row.note ? ` (${row.note})` : ""}`} className="flex flex-col gap-1 text-xs">
          <span className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 text-ink">
              {row.label} {row.note && <span className="text-ink3">{row.note}</span>}
            </span>
            <span className="font-medium text-ink">{row.score}</span>
          </span>
          <Meter share={row.score / 100} color={color} />
        </li>
      ))}
    </ul>
  );
}

/* ---------------------------------------------------------------- sites */

/**
 * A crawled address's icon, for a full address or the report's own site. Anything else has none: a path
 * such as "/logo.svg" would be read as a website (see webAddress).
 *
 * The built-in sample is about a made-up site, so it only gets an icon the app already has: the real
 * example.com is never contacted.
 */
export function PageIcon({ url, size = 16, className }: { url: string; size?: number; className?: string }) {
  const { report } = useReport();
  if (url !== report.target && !webAddress(url)) return null;
  return <SiteIcon site={url} size={size} untrusted={report.demo} className={className} />;
}

/** Opens a full web address in a new tab. A path alone would open a page of this app, so it has no link. */
export function OpenLink({ url, className = "" }: { url: string; className?: string }) {
  if (!webAddress(url)) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title="Open in a new tab"
      aria-label={`Open ${url} in a new tab`}
      className={`inline-flex size-6 shrink-0 items-center justify-center text-ink3 hover:text-ink ${FOCUS} ${className}`}
    >
      <ExternalLink className="size-3" aria-hidden />
    </a>
  );
}

/* ----------------------------------------------------- picking something */

/** Text that shows its thing in the details panel. It's built when it's clicked. */
export function PickButton({ id, make, children, title, className = "" }: { id: string; make: () => AuditPick; children: ReactNode; title?: string; className?: string }) {
  const { pickedKey, pick } = useReport();
  return (
    <button type="button" aria-pressed={pickedKey === id} title={title} onClick={() => pick(make())} className={`min-w-0 cursor-pointer text-left text-ink hover:text-acc-ink ${FOCUS} ${className}`}>
      {children}
    </button>
  );
}

/** The report's tables. Their cells are narrower than usual, so more columns fit beside the details panel. */
export const TABLE = "rn-tbl [&_:is(td,th):not(:first-child,:last-child)]:px-2";

/** A table row that's tinted while its thing is in the details panel. */
export function PickRow({ id, children }: { id: string; children: ReactNode }) {
  const { pickedKey } = useReport();
  return (
    <tr data-picked={pickedKey === id || undefined} className={`group ${pickedKey === id ? "[&>td]:bg-tint" : ""}`}>
      {children}
    </tr>
  );
}

/** A table's address column takes the room the others leave, and is never narrower than this. */
export const URL_TH = "w-full min-w-60";

/**
 * A crawled address in a table's first column: its icon, the address (which picks the row), and a
 * link that opens it. The icon stands for the report's own site, so there the text is only the path:
 * a long address is cut at its end, the part that tells pages apart. It's shown in full on hover.
 */
export function UrlCell({ url, title = url, pick, children, sub }: { url: string; title?: string; pick: () => AuditPick; children?: ReactNode; sub?: ReactNode }) {
  const { report } = useReport();
  const id = pickKey(pick());
  return (
    <td className="max-w-0">
      <span className="flex min-w-0 items-center gap-1.5">
        <PageIcon url={url} />
        <PickButton id={id} make={pick} title={title} className="truncate">
          {children ?? shortAddress(url, report.target)}
        </PickButton>
        <OpenLink url={url} />
      </span>
      {sub && <span className="block truncate pl-[22px] text-[11px] text-ink3">{sub}</span>}
    </td>
  );
}

/** The pick for a table row: the same facts its row actions use. */
export const rowPick = (list: string, key: string, item: RowActionItem): AuditPick => ({ kind: "row", key: `${list}:${key}`, item });

/* --------------------------------------------------------------- values */

/** Yes or no, where one of them is a problem. */
export function Flag({ on, bad = true }: { on: boolean; /** Which answer is the problem. */ bad?: boolean }) {
  return <StatusMark tone={on === bad ? "bad" : "ok"}>{on ? "Yes" : "No"}</StatusMark>;
}

/** Core Web Vitals as they're written everywhere: "2.71s", "0.141" and "412 ms". The exports keep the exact values. */
export const vitalText = {
  lcp: (v: number | null) => (v == null ? null : `${v}s`),
  cls: (v: number | null) => (v == null ? null : String(v)),
  tbt: (v: number | null) => (v == null ? null : `${Math.round(v)} ms`),
};

/** A Lighthouse or Core Web Vitals value, with a mark for how good it is. */
export function Graded({ value, text, tone }: { value: number | null; text?: string | null; tone: (value: number) => StatusTone }) {
  if (value == null) return <span className="text-ink3">—</span>;
  const grade = tone(value);
  return (
    <StatusMark tone={grade}>
      <span title={GRADE_WORD[grade]}>{text ?? value}</span>
      <span className="sr-only">, {GRADE_WORD[grade]}</span>
    </StatusMark>
  );
}

export const GRADE_WORD: Record<StatusTone, string> = { ok: "Good", mid: "Needs improvement", bad: "Poor", off: "Not checked" };

/* --------------------------------------------------------------- blocks */

/** A section with nothing in it: what it's for, and what to do about it. */
export function EmptySection({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-line bg-panel px-5 py-10 text-center">
      <h2 className="text-xs font-semibold text-ink">{title}</h2>
      <p className="max-w-[58ch] text-[13px] leading-5 text-ink2">{children}</p>
      {action && <div className="mt-1 flex flex-wrap justify-center gap-2">{action}</div>}
    </section>
  );
}

/** In place of every section that would judge pages nobody could read. */
export function NothingRead({ report, action }: { report: AuditReport; action?: ReactNode }) {
  return (
    <EmptySection title={NO_PAGE_READ} action={action}>
      {whyNothingRead(report, report.target)} This audit has no score.
    </EmptySection>
  );
}

/** "Showing 300 of 2,000", under a table that stops at `shown` rows. */
export function MoreRows({ shown, total }: { shown: number; total: number }) {
  if (total <= shown) return null;
  return (
    <p className="border-t border-line px-4 py-2.5 text-xs text-ink2">
      Showing {shown.toLocaleString("en-US")} of {total.toLocaleString("en-US")} — export for the full list.
    </p>
  );
}

/** Figures that also filter the table under them. Pressing the one that's on shows everything again. */
export function FilterFigures<K extends string>({
  label,
  tiles,
  value,
  onChange,
}: {
  label: string;
  tiles: readonly { key: K; label: string; value: number }[];
  value: K | "all";
  onChange: (next: K | "all") => void;
}) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-[repeat(auto-fit,minmax(min(160px,100%),1fr))] gap-px overflow-hidden rounded-lg border border-line bg-line">
      {tiles.map((tile) => {
        const on = value === tile.key;
        return (
          <button
            key={tile.key}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? "all" : tile.key)}
            className={`flex min-w-0 cursor-pointer flex-col gap-1 border-b-2 px-3.5 py-2.5 text-left hover:bg-raise focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "border-acc bg-tint" : "border-transparent bg-panel"}`}
          >
            <span className="text-[11px] leading-4 text-ink2">{tile.label}</span>
            <span className="text-[20px] leading-6 font-semibold text-ink">{tile.value.toLocaleString("en-US")}</span>
          </button>
        );
      })}
    </div>
  );
}

/** A picked address in the details panel: its icon, the whole address, and a button that opens it. Give it a full web address. */
export function AddressBlock({ url, label = "Open page" }: { url: string; label?: string }) {
  return (
    <>
      <span className="flex items-start gap-1.5 rounded-md bg-raise px-2.5 py-2">
        <PageIcon url={url} className="mt-px" />
        <span className="min-w-0 font-mono text-[11px] leading-4 [overflow-wrap:anywhere]">{url}</span>
      </span>
      <a href={url} target="_blank" rel="noopener noreferrer" className="rn-btn w-full">
        <ExternalLink aria-hidden /> {label}
      </a>
    </>
  );
}

/**
 * A card holding a table. The table scrolls sideways inside it when it's too wide. The actions stay on
 * the right, even on a line of their own: Export's menu opens to the left, and would be cut off there.
 */
export function TablePanel({ title, note, actions, footer, children }: { title: string; note?: ReactNode; actions?: ReactNode; footer?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 rounded-lg border border-line bg-panel">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3.5 gap-y-1.5 border-b border-line px-4 py-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h2 className="font-semibold text-ink">{title}</h2>
          {note && <span className="text-[11px] leading-4 text-ink2">{note}</span>}
        </div>
        {actions && <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{actions}</div>}
      </div>
      <div className="overflow-x-auto rounded-b-lg">{children}</div>
      {footer}
    </section>
  );
}
