"use client";

import { useMemo } from "react";
import type { SerpReport, SerpRow } from "@/lib/serp/types";
import { Key, Meter, Panel } from "@/components/reports/kit";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { engineLabel } from "./EngineIcon";
import type { Picked } from "./parts";
import { blocksAbove, isGap, isOwn, placesOf, type PlaceGap } from "./places";
import { pickResult } from "./SerpResults";
import { useSiteOption } from "@/lib/geo/useSiteOption";

/**
 * The SERP Analyzer's Page view: every place on the results page, from the top down. A place no
 * result holds was taken by a search feature or an ad. The results don't say which one is where, or
 * how tall anything is, so this counts places and draws no pixels. It uses the report on screen, so
 * opening it costs nothing.
 */

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const DEPTHS = 9;
const ROW = "flex w-full items-center gap-2 rounded border px-2.5 text-left text-xs";

const nameOf = (report: SerpReport, row: SerpRow) =>
  report.engine === "youtube" || report.engine === "amazon" ? row.title || row.url : row.extra.websiteName || row.domain;

/** A place, or a run of them, that something other than a result took. */
const gapPick = (report: SerpReport, from: number, to: number): Picked => ({
  id: `g:${from}`,
  kind: "Not a result",
  note: "A search feature or an ad took this space. The results don’t say which one is where.",
  item: {
    source: "SERP place",
    title: from === to ? `Place ${from}` : `Places ${from} to ${to}`,
    fields: [
      ["Search", report.keyword],
      ["Engine", engineLabel(report.engine)],
      [from === to ? "Place" : "Places", from === to ? from : `${from} to ${to}`],
      ["On this page", report.features.join(", ") || null],
    ],
  },
});

export function SerpPlaces({
  report,
  own,
  intent,
  onAnalysis,
  picked,
  onPick,
}: {
  report: SerpReport;
  own: string | null;
  /** What the AI analysis says searchers want, when there is one. */
  intent: string | null;
  /** Shows the analysis. Null when there isn't one: this view never starts one. */
  onAnalysis: (() => void) | null;
  picked: string | null;
  onPick: (picked: Picked) => void;
}) {
  useSiteOption(own); // so "your site" agrees with the site's option to count its main domain
  const places = useMemo(() => placesOf(report.rows), [report.rows]);
  const above = blocksAbove(report.rows);
  const ranked = useMemo(() => report.rows.filter((r) => r.rank >= 1), [report.rows]);
  const last = ranked.length ? Math.max(...ranked.map((r) => r.rank)) : 1;
  const mine = ranked.find((r) => isOwn(r.domain, own));
  const depths = [...ranked.slice(0, DEPTHS), ...(mine && ranked.indexOf(mine) >= DEPTHS ? [mine] : [])];
  const tone = (row: SerpRow) => (isOwn(row.domain, own) ? "var(--acc)" : row.extra.sponsored ? "var(--s4)" : "var(--s1)");

  const gap = ({ from, to }: PlaceGap) => {
    const pick = gapPick(report, from, to);
    const on = picked === pick.id;
    return (
      <li key={pick.id}>
        <button
          type="button"
          aria-pressed={on}
          onClick={() => onPick(pick)}
          className={`${ROW} min-h-8 cursor-pointer border-dashed py-1 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${on ? "border-acc bg-tint text-ink" : "border-line2 bg-raise text-ink2 hover:text-ink"}`}
        >
          <span aria-hidden className="size-2 shrink-0 rounded-[2px]" style={{ backgroundColor: "var(--ref)" }} />
          <span className="w-6 shrink-0 text-ink2">{from}</span>
          <span className="min-w-0 grow truncate">{from === to ? "Search feature or ad" : `Places ${from} to ${to}: search features or ads`}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="flex flex-wrap items-start gap-3">
      <Panel
        title="The page, place by place"
        className="flex-[3_1_430px]"
        actions={
          <>
            <Key shape="square" color="var(--s1)">Result</Key>
            {ranked.some((r) => r.extra.sponsored) && <Key shape="square" color="var(--s4)">Sponsored</Key>}
            <Key shape="square" color="var(--ref)">Something else</Key>
            {mine && <Key shape="square" color="var(--acc)">Your site</Key>}
          </>
        }
      >
        {places.length ? (
          <ol aria-label="Every place on the page, from the top" className="flex flex-col gap-1 p-3">
            {places.map((item) => {
              if (isGap(item)) return gap(item);
              if (!item.row) return gap({ from: item.place, to: item.place });
              const { row } = item;
              const pick = pickResult(report, row);
              const on = picked === pick.id;
              const yours = isOwn(row.domain, own);
              return (
                <li key={pick.id}>
                  <button
                    type="button"
                    aria-pressed={on}
                    title={row.title || row.url}
                    onClick={() => onPick(pick)}
                    className={`${ROW} min-h-8 cursor-pointer py-1 text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${on || yours ? "border-acc bg-tint" : "border-line2 hover:bg-sunk"}`}
                  >
                    <span aria-hidden className="size-2 shrink-0 rounded-[2px]" style={{ backgroundColor: tone(row) }} />
                    <span className="w-6 shrink-0 font-semibold">{item.place}</span>
                    {report.engine !== "youtube" && report.engine !== "amazon" && <SiteIcon site={row.domain} size={14} />}
                    <span className="min-w-0 grow truncate">{nameOf(report, row)}</span>
                    {yours && <span className="shrink-0 text-ink2">Your site</span>}
                    {row.extra.sponsored && <span className="shrink-0 text-ink2">Sponsored</span>}
                  </button>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="px-4 py-8 text-center text-xs text-ink2">None of these results has a place on the page.</p>
        )}
      </Panel>

      <div className="flex min-w-0 flex-[2_1_280px] flex-col gap-3">
        {above !== null && (
          <Panel title={above ? "Where the first result starts" : "The first result is at the very top"}>
            <div className="flex flex-col gap-2 px-4 py-3 text-xs leading-[18px] text-ink2">
              <span className="text-[20px] leading-6 font-semibold text-ink">Place {above + 1}</span>
              <p>{above ? `Searchers pass ${count(above, "other block", "other blocks")} before it.` : "Nothing sits above it."}</p>
              {report.features.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span>Also on this page, anywhere from top to bottom:</span>
                  <span className="flex flex-wrap gap-1">
                    {report.features.map((f) => (
                      <span key={f} className="rn-tag">
                        {f}
                      </span>
                    ))}
                  </span>
                </div>
              )}
              <p className="text-[11px] leading-4">Places are from this search. The results don’t give each block’s height.</p>
            </div>
          </Panel>
        )}

        {depths.length > 0 && (
          <Panel title="How far down each result is" actions={<span className="text-[11px] text-ink2">top 3 = winners</span>}>
            <ul>
              {depths.map((row) => {
                const pick = pickResult(report, row);
                const on = picked === pick.id;
                return (
                  <li key={pick.id} className="border-t border-line first:border-t-0">
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => onPick(pick)}
                      className={`flex w-full cursor-pointer flex-col gap-1.5 px-4 py-2 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "bg-tint" : "hover:bg-sunk"}`}
                    >
                      <span className="flex w-full items-center justify-between gap-3">
                        <span className="flex min-w-0 items-center gap-1.5 text-ink">
                          {report.engine !== "youtube" && report.engine !== "amazon" && <SiteIcon site={row.domain} size={14} />}
                          <span className="truncate">{nameOf(report, row)}</span>
                        </span>
                        <span className="shrink-0 text-ink2">
                          {isOwn(row.domain, own) && "Your site, "}place {row.rank}
                        </span>
                      </span>
                      <Meter share={row.rank / last} color={tone(row)} className="h-1" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}

        <Panel title="What searchers want">
          <div className="flex flex-col items-start gap-2 px-4 py-3 text-xs leading-[18px] text-ink2">
            {onAnalysis ? (
              <>
                {intent && <p className="text-ink">{intent}</p>}
                <button type="button" onClick={onAnalysis} className="rn-btn w-full">
                  Read the AI analysis
                </button>
              </>
            ) : (
              <p>No AI analysis yet. You can start one in the Results view.</p>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
