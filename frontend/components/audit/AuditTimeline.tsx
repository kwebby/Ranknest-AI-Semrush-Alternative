"use client";

import { Key, useTip } from "@/components/reports/kit";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { formatNumber } from "@/lib/gsc/core";
import { timeAgo } from "@/lib/hooks/useReports";
import { GEO_COLOR, HEALTH_COLOR } from "./AuditCard";
import { pluralOf } from "./reportParts";
import { groupRunsByDomain, savedLabel, shortDay, type AuditRunSummary } from "./runCards";

/**
 * Every domain's runs along a line, oldest first: Site Health and GEO on one 0 to 100 scale, with a
 * table under the chart that has a column for each run. Picking a run in either one shows it in the
 * details panel.
 */

const LABELS = 76;
const COLUMN = 62;

const ROWS: { label: string; read: (run: AuditRunSummary) => number | null; strong?: boolean }[] = [
  { label: "Site Health", read: (r) => (r.meta.siteHealth === null ? null : Math.round(r.meta.siteHealth)), strong: true },
  { label: "GEO", read: (r) => (r.meta.geoScore === null ? null : Math.round(r.meta.geoScore)), strong: true },
  { label: "Errors", read: (r) => r.meta.errors },
  { label: "Warnings", read: (r) => r.meta.warnings },
  { label: "Pages", read: (r) => r.meta.pagesCrawled },
];

const SERIES = [
  { label: "Site Health", read: ROWS[0].read, color: HEALTH_COLOR, round: true },
  { label: "GEO", read: ROWS[1].read, color: GEO_COLOR, round: false },
];

const moved = (label: string, first: number | null, last: number | null): string | null =>
  first === null || last === null ? null : `${label} ${last === first ? `steady at ${last}` : last > first ? `up ${last - first}` : `down ${first - last}`}`;

export function AuditTimeline({ runs, picked, onPick }: { runs: AuditRunSummary[]; picked: string | null; onPick: (run: AuditRunSummary) => void }) {
  return (
    <div className="flex flex-wrap items-start gap-3">
      {groupRunsByDomain(runs).map((group) => (
        <DomainTimeline key={group.domain} domain={group.domain} runs={[...group.runs].reverse()} picked={picked} onPick={onPick} />
      ))}
    </div>
  );
}

function DomainTimeline({ domain, runs, picked, onPick }: { domain: string; runs: AuditRunSummary[]; picked: string | null; onPick: (run: AuditRunSummary) => void }) {
  const tip = useTip();
  const n = runs.length;
  const first = runs[0];
  const last = runs[n - 1];
  const height = n > 2 ? 190 : 120;
  const x = (i: number) => ((i + 0.5) / n) * 100;
  const changes = n > 1 ? SERIES.map((s) => moved(s.label, s.read(first), s.read(last))).filter(Boolean) : [];
  const finding = changes.length ? `${changes.join(", ")} since ${shortDay(first.savedAt)}` : "";
  // Runs of one day get their times, so the columns can be told apart.
  const days = new Map<string, number>();
  for (const run of runs) days.set(shortDay(run.savedAt), (days.get(shortDay(run.savedAt)) ?? 0) + 1);

  return (
    <section aria-label={domain} className="min-w-0 rounded-lg border border-line bg-panel text-xs" style={{ flex: n > 2 ? "1 1 100%" : "1 1 320px" }}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-line px-4 py-2.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="flex min-w-0 items-center gap-1.5 text-[13px] leading-5 font-semibold text-ink">
            <SiteIcon site={domain} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{domain}</span>
          </h2>
          {finding && <span className="text-ink">{finding}</span>}
          <span className="text-[11px] leading-4 text-ink2">
            {pluralOf(n, "run", "runs")}, last {timeAgo(last.savedAt)}
          </span>
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          <Key color={HEALTH_COLOR} shape="dot">Site Health</Key>
          <Key color={GEO_COLOR} shape="square">GEO</Key>
        </div>
      </div>

      <div className="overflow-x-auto rounded-b-lg px-4 py-3">
        <div ref={tip.box} className="relative" style={{ minWidth: LABELS + n * COLUMN }}>
          <div
            role="img"
            aria-label={`${domain}: ${SERIES.map((s) => `${s.label} ${s.read(first) ?? "not recorded"}${n > 1 ? ` to ${s.read(last) ?? "not recorded"}` : ""}`).join(", ")}, over ${pluralOf(n, "run", "runs")}. The table under it has every run.`}
            className="relative"
            style={{ height, marginLeft: LABELS }}
          >
            {[100, 50, 0].map((v) => (
              <span key={v} aria-hidden className="absolute -left-9 w-7 -translate-y-1/2 text-right text-[11px] leading-none text-ink3" style={{ top: `${100 - v}%` }}>
                {v}
              </span>
            ))}
            {runs.map((run, i) => {
              const on = run.id === picked;
              return (
                // For the mouse only: the table's first row has a button for each run.
                <span
                  key={run.id}
                  aria-hidden
                  onClick={() => onPick(run)}
                  onPointerEnter={(e) => {
                    const box = e.currentTarget.getBoundingClientRect();
                    const highest = Math.max(...SERIES.map((s) => s.read(run) ?? 0));
                    const top = box.top + (box.height * (100 - highest)) / 100 - 6;
                    tip.showAt(box.left + box.width / 2, top, top + 12, {
                      title: savedLabel(run.savedAt),
                      rows: ROWS.map((row) => [row.label, row.read(run) === null ? "—" : formatNumber(row.read(run) as number)]),
                    });
                  }}
                  onPointerLeave={tip.hide}
                  className={`absolute inset-y-0 cursor-pointer rounded-t-md ${on ? "bg-tint" : "hover:bg-sunk"}`}
                  style={{ left: `${(i / n) * 100}%`, width: `${100 / n}%` }}
                />
              );
            })}
            <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full overflow-visible">
              {[0, 50, 100].map((y) => (
                <line key={y} x1={0} x2={100} y1={y} y2={y} stroke="var(--line)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              ))}
              {SERIES.map((s) => (
                <polyline
                  key={s.label}
                  points={runs.map((run, i) => (s.read(run) === null ? "" : `${x(i)},${100 - (s.read(run) as number)}`)).filter(Boolean).join(" ")}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>
            {runs.map((run, i) =>
              SERIES.map((s) => {
                const value = s.read(run);
                const size = run.id === picked ? 13 : 10;
                return (
                  value !== null && (
                    <span
                      key={`${run.id} ${s.label}`}
                      aria-hidden
                      className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 border-2 border-panel ${s.round ? "rounded-full" : "rounded-[2px]"}`}
                      style={{ left: `${x(i)}%`, top: `${100 - value}%`, width: size, height: size, backgroundColor: s.color }}
                    />
                  )
                );
              }),
            )}
          </div>

          <table className="mt-1 w-full table-fixed border-collapse text-center">
            <caption className="sr-only">Every audit of {domain}</caption>
            <colgroup>
              <col style={{ width: LABELS }} />
              {runs.map((run) => (
                <col key={run.id} />
              ))}
            </colgroup>
            <thead data-sticky="off">
              <tr>
                <th scope="row" className="pr-2 text-left text-[11px] font-normal text-ink2">
                  Crawled
                </th>
                {runs.map((run) => {
                  const on = run.id === picked;
                  const day = shortDay(run.savedAt);
                  const time = (days.get(day) ?? 0) > 1 ? new Date(run.savedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : null;
                  return (
                    <th key={run.id} scope="col" className={`p-0 font-normal ${on ? "bg-tint!" : ""}`}>
                      <button
                        type="button"
                        aria-pressed={on}
                        aria-label={`Show the audit saved ${savedLabel(run.savedAt)}`}
                        onClick={() => onPick(run)}
                        className={`min-h-7 w-full cursor-pointer rounded-sm px-0.5 py-1 text-[11px] leading-4 hover:text-acc-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "font-semibold text-ink" : "text-ink2"}`}
                      >
                        {day}
                        {time && <span className="block">{time}</span>}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr key={row.label}>
                  <th scope="row" className="h-6 pr-2 text-left text-[11px] font-normal text-ink2">
                    {row.label}
                  </th>
                  {runs.map((run) => {
                    const value = row.read(run);
                    return (
                      <td key={run.id} className={`h-6 text-ink ${row.strong ? "font-medium" : ""} ${run.id === picked ? "bg-tint" : ""}`}>
                        {value === null ? "—" : formatNumber(value)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {tip.card}
        </div>
      </div>
    </section>
  );
}
