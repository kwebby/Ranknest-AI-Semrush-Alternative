"use client";

/**
 * The map grid's side panel: a point's top 20 (you highlighted) when a pin is chosen, otherwise the
 * scan's details and who wins it. Hovering a business shows its rank on every pin; choosing it keeps
 * its grid on the map. Names and the rest come from Google and the businesses: shown as text.
 */

import { Eye } from "lucide-react";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { directionOf, pointName } from "@/lib/local/grid/geometry";
import { competitorStats, rankAt } from "@/lib/local/grid/metrics";
import { NO_CID, type GridPointData, type GridRunData } from "@/lib/local/grid/types";
import { kmBetween } from "@/lib/local/place";
import type { LocalRun } from "@/lib/local/types";
import { Facts, InspectorHead, InspectorSection, timeAgo, usd } from "../ui";
import { CrownIcon, RANK_FILL, RANK_INK, RANK_WORD, levelOf } from "./rankScale";
import { fmtPct, fmtRank, shortDate } from "./GridMetrics";

/** A small square with the rank in its step's colour, a crown on #1; the number carries the meaning. */
export function RankBadge({ rank }: { rank: number | null }) {
  const level = levelOf(rank);
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      {rank === 1 && <CrownIcon title="#1" />}
      <span
        className="inline-flex h-5 min-w-6 items-center justify-center rounded-[5px] px-1 text-[11px] font-semibold tabular-nums"
        style={{ background: RANK_FILL[level], color: RANK_INK[level] }}
        title={RANK_WORD[level]}
      >
        {rank ?? "20+"}
      </span>
    </span>
  );
}

function PlaceRow({
  cid,
  rank,
  name,
  you,
  showing,
  aside,
  onPreview,
  onShow,
}: {
  cid: string;
  rank: number | null;
  name: string;
  you: boolean;
  showing: boolean;
  aside?: React.ReactNode;
  onPreview: (cid: string | null) => void;
  onShow: (cid: string) => void;
}) {
  return (
    <li>
      <button
        type="button"
        onMouseEnter={() => onPreview(cid)}
        onMouseLeave={() => onPreview(null)}
        onFocus={() => onPreview(cid)}
        onBlur={() => onPreview(null)}
        onClick={() => onShow(cid)}
        aria-pressed={showing}
        title={showing ? `Showing ${name}'s ranks on the map` : `Show ${name}'s ranks on the map`}
        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${you ? "bg-tint" : "hover:bg-raise"} ${showing ? "ring-1 ring-ink2" : ""}`}
      >
        <RankBadge rank={rank} />
        <span className={`min-w-0 flex-1 truncate ${you || showing ? "font-semibold text-ink" : "text-ink"}`}>{name}</span>
        {you && <span className="rn-tag shrink-0">You</span>}
        {showing && <Eye className="size-3.5 shrink-0 text-ink2" aria-label="On the map" />}
        {aside}
      </button>
    </li>
  );
}

export function PointInspector({
  data,
  point,
  you,
  subject,
  onPreview,
  onShow,
  onClose,
  extra,
}: {
  /** Shown under the heading: every keyword's position at this point. */
  extra?: React.ReactNode;
  data: GridRunData;
  point: GridPointData;
  you: { cid: string; name: string };
  subject: string;
  onPreview: (cid: string | null) => void;
  onShow: (cid: string) => void;
  onClose: () => void;
}) {
  const km = kmBetween(data.center, point);
  const dir = directionOf(data.center, point);
  const mine = rankAt(point, you.cid);
  const subjectName = data.places[subject]?.name ?? "This business";
  const theirs = subject === you.cid ? mine : rankAt(point, subject);
  return (
    <>
      <InspectorHead
        kicker={`${pointName(point, data.shape)}${point.ring ? ` · ${km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`} ${dir}` : " · your business"}`}
        title={
          theirs === undefined
            ? "No result here"
            : subject === you.cid
              ? theirs === null
                ? "You're not in the top 20 here"
                : `You're #${theirs} here`
              : theirs === null
                ? `${subjectName} isn't in the top 20 here`
                : `${subjectName} is #${theirs} here`
        }
        onClose={onClose}
      />
      {extra}
      {point.cids ? (
        <InspectorSection title={`Top ${Math.min(20, point.cids.length)} on Google Maps here`}>
          {subject !== you.cid && mine !== undefined && (
            <p className="text-ink2">
              You: {mine === null ? "not in the top 20" : `#${mine}`}. Hover a business to see its rank on every pin; choose it to keep its grid on the map.
            </p>
          )}
          {subject === you.cid && <p className="text-ink2">Hover a business to see its rank on every pin; choose it to keep its grid on the map.</p>}
          {point.cids.length ? (
            <ol className="-mx-2 flex flex-col gap-0.5" aria-label="Businesses at this point, in order">
              {point.cids.map((cid, i) =>
                cid === NO_CID ? (
                  // A rank Google filled with a place that can't be matched: it keeps its number.
                  <li key={`rank-${i + 1}`} className="flex items-center gap-2 px-2 py-1.5 text-xs text-ink2">
                    <RankBadge rank={i + 1} />
                    <span className="min-w-0 flex-1 truncate">A place without an id</span>
                  </li>
                ) : (
                  <PlaceRow key={cid} cid={cid} rank={i + 1} name={data.places[cid]?.name ?? "Unknown place"} you={cid === you.cid} showing={cid === subject && subject !== you.cid} onPreview={onPreview} onShow={onShow} />
                ),
              )}
            </ol>
          ) : (
            <p className="text-ink2">Google Maps showed no places for this search here.</p>
          )}
        </InspectorSection>
      ) : (
        <InspectorSection>
          <p className="text-ink2">{point.note ?? "This point's result hasn't come back yet."}</p>
        </InspectorSection>
      )}
    </>
  );
}

const STATUS: Record<string, [StatusTone, string]> = { running: ["mid", "Running"], done: ["ok", "Done"], failed: ["bad", "Failed"], interrupted: ["bad", "Stopped"] };

export function ScanPanel({
  run,
  you,
  subject,
  onPreview,
  onShow,
}: {
  run: LocalRun<GridRunData>;
  you: { cid: string; name: string };
  subject: string;
  onPreview: (cid: string | null) => void;
  onShow: (cid: string) => void;
}) {
  const data = run.data;
  const back = data.points.filter((p) => p.cids).length;
  const [tone, word] = STATUS[run.status] ?? ["off", run.status];
  const stats = competitorStats(data).slice(0, 12);
  return (
    <>
      <InspectorHead kicker={`Scan · ${shortDate(run.createdAt)}, ${timeAgo(run.createdAt)}`} title={`“${data.keyword}”`} />
      <InspectorSection>
        <Facts
          rows={[
            ["Status", <StatusMark key="s" tone={tone}>{word}</StatusMark>],
            ["Grid", `${data.size} × ${data.size} ${data.shape === "circle" ? "circle" : "square"}`],
            ["Radius", `${data.radiusKm} km`],
            ["Points back", `${back} of ${data.points.length}`],
            ["Speed", data.queue === "live" ? "Live" : "Standard"],
            ["Searched as", `Mobile, zoom ${data.zoom}`],
            ["Cost", run.cost === null ? "—" : usd(run.cost)],
          ]}
        />
        {run.note && <p className="text-ink2 [overflow-wrap:anywhere]">{run.note}</p>}
      </InspectorSection>
      {stats.length > 0 && (
        <InspectorSection title="Who wins this scan">
          <p className="text-ink2">Best average total rank first. Hover to see a business on every pin.</p>
          <ol className="-mx-2 flex flex-col gap-0.5" aria-label="Businesses by average total rank">
            {stats.map((s) => (
              <PlaceRow
                key={s.cid}
                cid={s.cid}
                rank={s.atrp === null ? null : Math.round(s.atrp)}
                name={data.places[s.cid]?.name ?? "Unknown place"}
                you={s.cid === you.cid}
                showing={s.cid === subject && subject !== you.cid}
                onPreview={onPreview}
                onShow={onShow}
                aside={
                  <span className="flex shrink-0 items-center gap-2 text-[11px] text-ink2 tabular-nums" title={`#1 at ${s.top1} points, top 3 share ${fmtPct(s.solv)}, average total rank ${fmtRank(s.atrp)}`}>
                    {s.top1 > 0 && (
                      <span className="inline-flex items-center gap-0.5" aria-label={`#1 at ${s.top1} point${s.top1 === 1 ? "" : "s"}`}>
                        <CrownIcon />
                        {s.top1}
                      </span>
                    )}
                    {fmtPct(s.solv)}
                  </span>
                }
              />
            ))}
          </ol>
          <p className="text-[11px] text-ink2">The badge is the average total rank, rounded; on the right, the points where it's #1 (crown) and its top 3 share.</p>
        </InspectorSection>
      )}
    </>
  );
}
