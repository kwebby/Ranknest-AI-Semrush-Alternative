"use client";

import { useMemo } from "react";
import { Meter } from "@/components/reports/kit";
import { StatusMark } from "@/components/v2/StatusMark";
import type { AuditHint } from "@/lib/audit/types";
import { pageSections } from "./pageMap";
import { IssueFilters } from "./IssuesTab";
import { FOCUS, SEVERITIES, SEVERITY, categoryLabel, pluralOf, reachOf } from "./reportParts";
import { useReport } from "./reportState";

/**
 * The issue board: the same issues as the Issues section, in a column for each severity, with the
 * widest-reaching ones first. Above it, every crawled page as a square in its part of the site, with
 * the picked issue's pages filled in. The details panel lists those pages.
 */

/** With more pages than this, each section shows a bar instead of a square for each page. */
const MAX_SQUARES = 600;

export function IssueBoard() {
  const { report, shownHints } = useReport();
  const lanes = SEVERITIES.map((sev) => ({
    sev,
    hints: shownHints.filter((h) => h.severity === sev).sort((a, b) => Number(b.siteLevel) - Number(a.siteLevel) || b.coverage - a.coverage),
  })).filter((lane) => lane.hints.length);

  return (
    <>
      <AffectedPages />
      <section aria-label="Filter issues" className="rounded-lg border border-line bg-panel">
        <IssueFilters />
      </section>
      {lanes.length === 0 ? (
        <p className="rounded-lg border border-line bg-panel px-5 py-10 text-center text-xs text-ink2">
          {report.hints.length ? "No issues in this filter." : "No issues found."}
        </p>
      ) : (
        // Fills what's left of the window, and is never too short to use: then the page scrolls.
        <div className="flex min-h-[340px] flex-[1_1_0] gap-3 overflow-x-auto pb-1.5">
          {lanes.map(({ sev, hints }) => (
            <section key={sev} aria-label={SEVERITY[sev].plural} className="flex w-80 shrink-0 flex-col self-start overflow-hidden rounded-lg border border-line bg-panel" style={{ maxHeight: "100%" }}>
              <div className="flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2 text-xs">
                <h2 className="font-semibold text-ink">
                  <StatusMark tone={SEVERITY[sev].tone}>{SEVERITY[sev].plural}</StatusMark>
                </h2>
                <span className="text-ink2">{pluralOf(hints.length, "type", "types")}</span>
              </div>
              <ul className="flex min-h-0 flex-col gap-2 overflow-y-auto p-2.5">
                {hints.map((hint) => (
                  <li key={hint.id}>
                    <IssueCard hint={hint} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

function IssueCard({ hint }: { hint: AuditHint }) {
  const { report, pick, pickedKey } = useReport();
  const on = pickedKey === `issue:${hint.id}`;
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => pick({ kind: "issue", id: hint.id })}
      className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-md border px-3 py-2 text-left text-xs ${on ? "border-acc bg-tint" : "border-line bg-sunk hover:border-line2 hover:bg-raise"} ${FOCUS}`}
    >
      <span className="font-medium text-ink [overflow-wrap:anywhere]">{hint.label}</span>
      <span className="flex justify-between gap-2 text-[11px] leading-4 text-ink2">
        <span className="min-w-0 truncate">
          {hint.group.toUpperCase()}, {categoryLabel(report, hint.category)}
        </span>
        <span className="shrink-0">{reachOf(hint)}</span>
      </span>
      <Meter share={hint.siteLevel ? 1 : Math.max(0.02, hint.coverage / 100)} className="h-1" />
    </button>
  );
}

/** Which parts of the site the picked issue affects. */
function AffectedPages() {
  const { report, picked, lit, isLit, clearLit, clearPick, setView } = useReport();
  const sections = useMemo(() => pageSections(report.pages), [report.pages]);
  const whole = picked?.kind === "issue" ? report.hints.find((h) => h.id === picked.id && h.siteLevel) : undefined;
  const issue = whole ?? lit;
  const squares = report.pages.length <= MAX_SQUARES;
  const rows = sections.map((s) => ({ ...s, hit: whole ? s.pages.length : lit ? s.pages.filter(isLit).length : 0 }));
  const title = !issue
    ? "Pick an issue to see the pages it affects"
    : issue.siteLevel
      ? `${issue.label}: affects the whole site`
      : `${issue.label}: ${issue.count.toLocaleString("en-US")} of ${pluralOf(report.pages.length, "page", "pages")}`;
  return (
    <section aria-label="Pages affected by the selected issue" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-2 text-xs">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className="min-w-0 font-semibold text-ink [overflow-wrap:anywhere]">{title}</h2>
        <div className="flex flex-wrap gap-2">
          {issue && (
            <button
              type="button"
              onClick={() => {
                clearLit();
                clearPick();
              }}
              className="rn-btn rn-btn-quiet rn-btn-sm"
            >
              Clear
            </button>
          )}
          <button type="button" onClick={() => setView("map")} className="rn-btn rn-btn-sm">
            Open the site map
          </button>
        </div>
      </div>
      <ul className="flex max-h-40 flex-wrap gap-x-5 gap-y-2 overflow-y-auto pb-1">
        {rows.map((s) => (
          <li key={s.key} className="flex flex-col gap-1">
            <span className="flex items-baseline gap-1.5 text-[11px] leading-4">
              <span className="font-medium text-ink">{s.label}</span>
              <span className="text-ink2">{issue ? `${s.hit.toLocaleString("en-US")} of ${s.pages.length.toLocaleString("en-US")}` : s.pages.length.toLocaleString("en-US")}</span>
            </span>
            {squares ? (
              <span aria-hidden className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${Math.ceil(s.pages.length / 4)}, 9px)` }}>
                {s.pages.map((page) => (
                  <span
                    key={page.url}
                    title={page.url}
                    className={`size-[9px] rounded-[2px] border-[1.5px] ${whole || isLit(page) ? "border-acc bg-acc" : "border-line2"}`}
                  />
                ))}
              </span>
            ) : (
              <span className="w-32">
                <Meter share={s.hit / s.pages.length} color="var(--acc)" />
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
