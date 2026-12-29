"use client";

import { Key, Meter } from "@/components/reports/kit";
import { Site, SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { PLATFORM_LABEL, PLATFORM_SHORT, type DomainShare, type GapRow, type RunSummary, type VisPlatform } from "@/lib/geo/visibility/types";
import { gapId, gapLanes, gapsByPlatform, leaders, placeOn, roundTop } from "./competitors";
import { Panel, PlatformIcon, PlatformName, fmt, pct, pickCls, plural } from "./ui";

/** The Competitors page's extra views: who is cited, where you stand, and the gaps as a board. */

const TOP = 10;

export function ShareChart({ summary, platforms, picked, onPick }: { summary: RunSummary; platforms: VisPlatform[]; picked: string | null; onPick: (domain: string) => void }) {
  const rows = leaders(summary.topDomains, TOP);
  const shareTop = roundTop(Math.max(0, ...rows.map((d) => d.share)) * 100) / 100;
  const citesTop = roundTop(Math.max(0, ...rows.flatMap((d) => platforms.map((p) => d.byPlatform[p] ?? 0))));
  const fill = (d: DomainShare) => (d.isYou ? "var(--acc)" : "var(--ref)");
  return (
    <Panel
      title={`The ${Math.min(TOP, summary.topDomains.length)} most-cited sites${rows.length > TOP ? ", and you" : ""}`}
      action={
        <span className="flex flex-wrap gap-4">
          <Key color="var(--acc)" shape="square">
            You
          </Key>
          <Key color="var(--ref)" shape="square">
            Other sites
          </Key>
        </span>
      }
    >
      <div className="overflow-x-auto">
        <div role="table" aria-label="Citations of the most-cited sites" className="px-4 pt-1.5 pb-3 text-xs" style={{ minWidth: 340 + platforms.length * 96 }}>
          <div role="rowgroup">
            <div role="row" className="grid items-end gap-x-4 py-2 text-[11px] text-ink2" style={{ gridTemplateColumns: columns(platforms.length) }}>
              <span role="columnheader">Site</span>
              <span role="columnheader">
                <span className="block font-medium text-ink">All platforms</span>
                Share of {fmt(summary.totalCitations)} citations
              </span>
              {platforms.map((p) => (
                <span key={p} role="columnheader">
                  <span className="flex items-center gap-1 font-medium whitespace-nowrap text-ink">
                    <PlatformIcon platform={p} size={14} /> {PLATFORM_SHORT[p]}
                  </span>
                  Citations
                </span>
              ))}
            </div>
          </div>
          <div role="rowgroup">
            {rows.map((d) => {
              const on = picked === d.domain;
              return (
                <div key={d.domain} role="row" className={`grid min-h-11 items-center gap-x-4 border-t border-line ${on ? "bg-tint" : ""}`} style={{ gridTemplateColumns: columns(platforms.length) }}>
                  <span role="cell" className="min-w-0">
                    <button type="button" aria-pressed={on} onClick={() => onPick(d.domain)} className={`max-w-full ${pickCls} ${d.isYou ? "font-semibold" : ""}`}>
                      <Site site={d.domain} wrap>
                        {d.domain}
                        {d.isYou && " (you)"}
                      </Site>
                    </button>
                  </span>
                  <Bar label={`${d.domain}, all platforms: ${pct(d.share)}, ${plural(d.citations, "citation")}`} value={pct(d.share)} share={d.share / shareTop} color={fill(d)} strong />
                  {platforms.map((p) => {
                    const n = d.byPlatform[p] ?? 0;
                    return <Bar key={p} label={`${d.domain} on ${PLATFORM_LABEL[p]}: ${plural(n, "citation")}`} value={fmt(n)} share={n / citesTop} color={fill(d)} />;
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <p className="px-4 pb-3 text-[11px] leading-4 text-ink2">
        The share bars go from 0 to {Math.round(shareTop * 100)}%. The platform bars all use the same scale, 0 to {fmt(citesTop)} citations. Each answer counts a site once.
      </p>
    </Panel>
  );
}

const columns = (platforms: number) => `minmax(168px, 1.5fr) minmax(104px, 1.1fr) repeat(${platforms}, minmax(76px, 1fr))`;

function Bar({ label, value, share, color, strong }: { label: string; value: string; share: number; color: string; strong?: boolean }) {
  return (
    <span role="cell" title={label} className="flex min-w-0 flex-col gap-1 py-1.5">
      <span className={`text-ink tabular-nums ${strong ? "font-semibold" : ""}`}>{value}</span>
      <Meter share={share} color={color} className="h-2 bg-transparent!" />
    </span>
  );
}

/** Your place on each platform, by citations. */
export function Places({ summary, platforms }: { summary: RunSummary; platforms: VisPlatform[] }) {
  return (
    <Panel title="Your place on each platform" action={<span className="text-[11px] text-ink2">Among the {fmt(summary.topDomains.length)} sites listed, by citations</span>}>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-px bg-line">
        {platforms.map((p) => {
          const at = placeOn(summary.topDomains, p);
          const gap = at.rival ? Math.abs(at.rival.citations - at.you) : 0;
          const place = !at.you ? "Not cited" : at.ahead ? `#${at.ahead + 1}` : at.rival && !gap ? "Tied for #1" : "You lead";
          return (
            <div key={p} className="flex flex-col gap-1 bg-panel px-3.5 py-2.5 text-xs">
              <PlatformName platform={p} />
              <span className="text-[15px] leading-5 font-semibold text-ink">{place}</span>
              <p className="text-ink2">
                {!at.rival ? (
                  at.you ? `${plural(at.you, "citation")}. No other site is cited here.` : "No site is cited here."
                ) : (
                  <>
                    {gap === 0 ? "Level with " : at.ahead ? "" : "Ahead of "}
                    <Site site={at.rival.domain} size={14} className="align-bottom text-ink" />
                    {gap === 0
                      ? ` at ${fmt(at.you)}`
                      : at.ahead
                        ? ` leads by ${plural(gap, "citation")} (${fmt(at.rival.citations)} to ${fmt(at.you)})`
                        : ` by ${plural(gap, "citation")} (${fmt(at.you)} to ${fmt(at.rival.citations)})`}
                  </>
                )}
              </p>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

/** How many gaps each platform has. They add up to the total in the heading. */
export function GapBars({ gaps, platforms }: { gaps: GapRow[]; platforms: VisPlatform[] }) {
  const rows = gapsByPlatform(gaps, platforms);
  const most = Math.max(1, ...rows.map((r) => r.count));
  return (
    <Panel title={`${plural(gaps.length, "gap")}: a competitor is cited, you are not`}>
      <ul className="flex flex-col gap-2 px-4 py-3 text-xs">
        {rows.map((r) => (
          <li key={r.platform} title={`${PLATFORM_LABEL[r.platform]}: ${plural(r.count, "gap")}`} className="grid grid-cols-[11rem_minmax(0,1fr)_4.5rem] items-center gap-2.5">
            <PlatformName platform={r.platform} />
            <Meter share={r.count / most} />
            <span className="text-right tabular-nums">{plural(r.count, "gap")}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** A lane shows this many cards. Its count is always all of them. */
const CARDS = 50;

/** The gaps by the site that's cited first instead of you. */
export function GapBoard({ gaps, picked, onPick }: { gaps: GapRow[]; picked: string | null; onPick: (gap: GapRow) => void }) {
  const lanes = gapLanes(gaps);
  return (
    <div className="border-b border-line">
      <p className="px-4 pt-2 text-[11px] leading-4 text-ink2">The number on each card is the keyword&apos;s impressions. Every gap is in one column: the site cited first instead of you.</p>
      <div className="flex h-[clamp(300px,52vh,540px)] gap-3 overflow-x-auto px-4 py-2.5">
        {lanes.map((lane) => (
          <section key={lane.domain ?? "rest"} aria-label={`${lane.domain ?? "Other sites"}: ${plural(lane.gaps.length, "gap")}`} className="flex w-80 shrink-0 flex-col overflow-hidden rounded-lg border border-line bg-sunk">
            <div className="flex min-h-10 items-center justify-between gap-2 border-b border-line px-3 py-1.5 text-xs">
              <h3 className="min-w-0 font-semibold text-ink">
                {lane.domain ? <Site site={lane.domain} /> : "Other sites"}
                <span className="block text-[11px] font-normal text-ink2">{lane.domain ? "Cited first instead of you" : `${fmt(lane.sites)} more sites, cited first instead of you`}</span>
              </h3>
              <span className="font-semibold text-ink tabular-nums">{fmt(lane.gaps.length)}</span>
            </div>
            <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5">
              {lane.gaps.slice(0, CARDS).map((g) => {
                const on = picked === gapId(g);
                return (
                  <li key={gapId(g)}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => onPick(g)}
                      className={`flex w-full cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${on ? "border-acc bg-tint" : "border-line bg-panel hover:border-line2"}`}
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="font-medium text-ink [overflow-wrap:anywhere]">
                          <SiteText untrusted>{g.keyword}</SiteText>
                        </span>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink2">
                          <PlatformName platform={g.platform} short={PLATFORM_SHORT[g.platform]} />
                          {!lane.domain && g.competitors[0] && (
                            <span className="inline-flex min-w-0 items-center gap-1">
                              <SiteIcon site={g.competitors[0].d} size={14} />
                              <span className="truncate">{g.competitors[0].d}</span>
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] text-ink2 tabular-nums" title={g.impressions != null ? `${fmt(g.impressions)} impressions` : "No impressions known"}>
                        {fmt(g.impressions)}
                      </span>
                    </button>
                  </li>
                );
              })}
              {lane.gaps.length > CARDS && <li className="px-1 py-1 text-[11px] text-ink2">And {fmt(lane.gaps.length - CARDS)} more, in the list below.</li>}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
