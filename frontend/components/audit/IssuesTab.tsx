"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import { Panel, useWide } from "@/components/reports/kit";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { Segmented } from "@/components/v2/Segmented";
import { buildAuditBriefPrompt } from "@/lib/llm-prompt/audit";
import { compactNumber } from "@/lib/gsc/core";
import type { AuditHint } from "@/lib/audit/types";
import { IssuePrompt } from "./AuditDetails";
import { issueRowItem } from "./AuditParts";
import { FOCUS, OpenLink, PageIcon, SEVERITIES, SEVERITY, SeverityMark, pluralOf } from "./reportParts";
import { useReport, type GroupFilter, type SeverityFilter } from "./reportState";

/**
 * The Issues section: every triggered rule, filterable by severity and by SEO/GEO, each expanding to
 * why it matters, how to fix it and the affected URLs. Opening one also shows it in the details
 * panel, where there's room for that beside the list. The issue board shares its filters, LLM prompt and export (IssueFilters).
 */

const GROUPS: { value: GroupFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "seo", label: "SEO" },
  { value: "geo", label: "GEO" },
];

export function IssueFilters() {
  const { report, severity, setSeverity, group, setGroup, shownHints } = useReport();
  const severities: { value: SeverityFilter; label: string }[] = [
    { value: "all", label: "All" },
    ...SEVERITIES.map((sev) => ({ value: sev as SeverityFilter, label: `${SEVERITY[sev].plural} ${report.hints.filter((h) => h.severity === sev).length}` })),
  ];
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Severity" size="sm" options={severities} value={severity} onChange={setSeverity} />
        <Segmented label="SEO or GEO" size="sm" options={GROUPS} value={group} onChange={setGroup} />
        <span role="status" className="text-xs text-ink2">
          {pluralOf(shownHints.length, "issue type", "issue types")}
        </span>
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        <LlmPromptButton
          siteUrl={report.siteUrl}
          disabled={!shownHints.length}
          disabledReason="No issues in this filter"
          hint="Every issue in this filter as one developer brief, with every affected page — for ChatGPT, Claude, a coding agent or your developer"
          build={() =>
            shownHints.length === report.hints.length
              ? buildAuditBriefPrompt(report)
              : buildAuditBriefPrompt(report, {
                  hintIds: shownHints.map((h) => h.id),
                  filterLabel: `${severity === "all" ? "every severity" : `${severity}s only`} · ${group === "all" ? "SEO and GEO" : group.toUpperCase()}`,
                })
          }
        />
        <ExportMenu
          name="audit-issues"
          getData={() => ({
            headers: ["Issue", "Severity", "Group", "Category", "Affected", "Coverage %", "Why", "How to fix"],
            rows: shownHints.map((h) => [h.label, h.severity, h.group, h.category, h.siteLevel ? "site" : h.count, h.coverage, h.why, h.how]),
          })}
        />
      </div>
    </div>
  );
}

function IssueRow({ h }: { h: AuditHint }) {
  const { report, pick, pickedKey, pageByUrl } = useReport();
  const wide = useWide();
  const [open, setOpen] = useState(false);
  const on = pickedKey === `issue:${h.id}`;
  const Arrow = open ? ChevronDown : ChevronRight;
  return (
    <li className="border-t border-line first:border-t-0">
      {/* The toggle and the row actions are siblings: a button can't hold buttons. */}
      <div className={`group flex items-center ${on ? "bg-tint" : "hover:bg-raise"}`}>
        <button
          type="button"
          onClick={() => {
            setOpen((v) => !v);
            // In a small window the panel would cover the row, and it says the same things.
            if (!open && wide) pick({ kind: "issue", id: h.id });
          }}
          aria-expanded={open}
          className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-3 py-2 pr-2 pl-4 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
        >
          <Arrow className="size-3.5 shrink-0 text-ink3" aria-hidden />
          <SeverityMark sev={h.severity} className="w-[74px] shrink-0" />
          <span className="min-w-0 flex-1 font-medium text-ink [overflow-wrap:anywhere]">{h.label}</span>
          <span className="rn-tag shrink-0">{h.group.toUpperCase()}</span>
          {!h.siteLevel && (
            <span className="hidden shrink-0 text-[11px] text-ink2 min-[1240px]:inline" title={`${h.coverage}% of pages. ${h.indexable} indexable, ${h.nonIndexable} non-indexable.`}>
              {h.coverage}%, {h.indexable} idx / {h.nonIndexable} non
            </span>
          )}
          <span className="min-w-7 shrink-0 text-right font-semibold text-ink">{h.siteLevel ? "Site" : compactNumber(h.count)}</span>
        </button>
        <RowActions item={() => issueRowItem(h, report.target)} className="shrink-0 pr-3" />
      </div>

      {open && (
        <div className="flex flex-col gap-3 border-t border-line bg-sunk px-11 pt-3 pb-4 text-xs leading-[18px] text-ink max-[1060px]:px-4">
          <p>
            <span className="font-semibold">Why it matters: </span>
            {h.why}
          </p>
          <p>
            <span className="font-semibold">How to fix: </span>
            {h.how}
          </p>
          {/* Every affected URL (not the sample below), the fix and the steps, as one prompt. */}
          <div className="flex flex-wrap items-center gap-2 text-ink2">
            <IssuePrompt hint={h} />
            <span>{h.siteLevel ? "Hand this fix to an AI or your developer." : `Hand all ${compactNumber(h.count)} URLs and the fix to an AI or your developer.`}</span>
          </div>
          {!h.siteLevel && h.sample.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <h3 className="text-[11px] text-ink2">Affected URLs ({compactNumber(h.count)})</h3>
              <ul className="max-h-48 overflow-auto rounded-md border border-line bg-panel py-1">
                {h.sample.map((url) => (
                  <li key={url} className="flex min-w-0 items-center gap-1.5 px-2.5">
                    <PageIcon url={url} size={14} />
                    <button
                      type="button"
                      onClick={() => pick({ kind: "page", url })}
                      disabled={!pageByUrl.has(url)}
                      aria-pressed={pickedKey === `page:${url}`}
                      title={url}
                      className={`min-w-0 cursor-pointer truncate py-1 text-left text-ink hover:text-acc-ink disabled:cursor-default ${pickedKey === `page:${url}` ? "font-semibold" : ""} ${FOCUS}`}
                    >
                      {url}
                    </button>
                    <OpenLink url={url} />
                  </li>
                ))}
                {h.count > h.sample.length && <li className="px-2.5 py-1 text-ink2">+ {compactNumber(h.count - h.sample.length)} more</li>}
              </ul>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export function IssuesTab() {
  const { shownHints } = useReport();
  return (
    <Panel label="Issues">
      <IssueFilters />
      <div className="border-t border-line">
        {shownHints.length === 0 ? (
          <p className="px-5 py-10 text-center text-xs text-ink2">No issues in this filter.</p>
        ) : (
          <ul>
            {shownHints.map((h) => (
              <IssueRow key={h.id} h={h} />
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
