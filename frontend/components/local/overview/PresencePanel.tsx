"use client";

/**
 * "Your local presence over time", on the Overview's Summary tab: a map of the chosen keyword's scan as of
 * the step shown (sized to the grid; pins ease from the step before), and six tiles that count to that
 * step's numbers, each with its change since the step before as an arrow and words and a small line of
 * every step with the one shown marked. The timeline's controls sit in the tab bar; Space plays and pauses
 * while this panel has the focus, and the arrows step.
 */

import Link from "next/link";
import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { sameGrid } from "@/lib/local/grid/metrics";
import type { GridRunData } from "@/lib/local/grid/types";
import type { LocalBusiness } from "@/lib/local/types";
import { GridLayer } from "../grid/GridLayer";
import { RankLegend } from "../grid/rankScale";
import { fmtPct, fmtRank } from "../grid/GridMetrics";
import { LocalMap } from "../map/LocalMap";
import { businessHref } from "../href";
import { FOCUS, LINK } from "../ui";
import { changeOf, type Change } from "../timeline/timeline";
import { useCountUp, useStepTween, type Timeline } from "../timeline/useTimeline";
import type { ScanPoint } from "@/lib/local/grid/tracking";
import type { AiState, ReviewsState } from "./presence";

export interface PresenceAt {
  at: string | null;
  label: string;
  scan: ScanPoint | null;
  ai: AiState | null;
  reviews: ReviewsState;
}

function ChangeLine({ change, since, unit, digits = 0, pct = false }: { change: Change | null; since: string | null; unit?: [string, string]; digits?: number; pct?: boolean }) {
  if (!change || !since) return null;
  if (change.dir === "same" || (pct && Math.round(Math.abs(change.delta) * 100) === 0)) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 text-ink2">
        <Minus className="size-3 shrink-0" aria-hidden /> <span className="truncate">Same as {since}</span>
      </span>
    );
  }
  const size = Math.abs(pct ? change.delta * 100 : change.delta);
  const shown = pct ? `${Math.round(size)} pts` : `${size.toFixed(digits)}${unit ? ` ${size === 1 && !digits ? unit[0] : unit[1]}` : ""}`;
  const Icon = change.dir === "up" ? ArrowUp : ArrowDown;
  const word = change.better === null ? (change.dir === "up" ? "up" : "down") : change.better ? "better" : "worse";
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 ${change.better === null ? "text-ink2" : change.better ? "text-ok" : "text-bad"}`}>
      <Icon className="size-3 shrink-0" aria-hidden />
      <span className="truncate">
        {shown} {word} than {since}
      </span>
    </span>
  );
}

/** Every step's value as a small line, the step shown marked. Decoration: the tile's words say it. */
function StepLine({ values, index, lowerIsBetter = false }: { values: (number | null)[]; index: number; lowerIsBetter?: boolean }) {
  const known = values.filter((v): v is number => v !== null);
  if (values.length < 2 || known.length < 1) return <span className="block min-h-7 flex-1" aria-hidden />;
  let lo = Math.min(...known), hi = Math.max(...known);
  if (hi === lo) {
    lo -= 1;
    hi += 1;
  }
  const x = (i: number) => (values.length < 2 ? 50 : 2 + (i / (values.length - 1)) * 96);
  const y = (v: number) => {
    const t = (v - lo) / (hi - lo);
    return 4 + (lowerIsBetter ? t : 1 - t) * 22;
  };
  // A missing step breaks the line.
  const runs: string[] = [];
  let d = "";
  values.forEach((v, i) => {
    if (v === null) {
      if (d) runs.push(d);
      d = "";
      return;
    }
    d += `${d ? "L" : "M"} ${x(i).toFixed(2)} ${y(v).toFixed(2)} `;
  });
  if (d) runs.push(d);
  const at = values[index];
  return (
    <span className="relative mt-1 block min-h-7 flex-1" aria-hidden>
      <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
        {runs.map((r, i) => (
          <path key={i} d={r} fill="none" stroke="var(--s1)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        ))}
        <line x1={x(index)} x2={x(index)} y1={0} y2={30} stroke="var(--acc)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      </svg>
      {at !== null && at !== undefined && (
        <span className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-panel bg-acc transition-[left,top] duration-300 motion-reduce:transition-none" style={{ left: `${x(index)}%`, top: `${(y(at) / 30) * 100}%` }} />
      )}
    </span>
  );
}

function Tile({ label, value, format, reduced, children, note, line }: { label: string; value: number | null; format: (v: number) => string; reduced: boolean; children?: React.ReactNode; note?: React.ReactNode; line?: React.ReactNode }) {
  const shown = useCountUp(value, reduced, 650);
  return (
    <div className="flex min-w-0 flex-col gap-0.5 bg-panel px-3 py-2">
      <span className="truncate text-[11px] leading-4 text-ink2" title={label}>
        {label}
      </span>
      <b className="text-xl leading-6 font-semibold text-ink tabular-nums">{shown === null ? "—" : format(shown)}</b>
      <span className="flex min-h-4 min-w-0 text-[11px] leading-4 text-ink2">{children || note}</span>
      {line}
    </div>
  );
}

function MiniMap({ data, from, keyword, cid, label, reduced, runId, corner }: { data: GridRunData; from: GridRunData | null; keyword: string; cid: string; label: string; reduced: boolean; runId: string; corner?: React.ReactNode }) {
  const t = useStepTween(runId, reduced);
  const compare = from && from !== data && sameGrid(from, data) && t < 1 ? { from, t } : null;
  return (
    <LocalMap
      label={label}
      center={data.center}
      // Fitted to the grid with a little room (the map box is square, like the grid), so there are no wide empty margins.
      spanKm={data.radiusKm * 1.16}
      fitKey={`${keyword}|${data.size}|${data.radiusKm}|${data.shape}`}
      corner={corner}
      className="h-full min-h-0 w-full"
    >
      {(map) => <GridLayer map={map} data={data} subject={cid} subjectName="You" dropKey={keyword} interactive={false} compare={compare} />}
    </LocalMap>
  );
}

export function PresencePanel({
  business,
  tl,
  keywords,
  keyword,
  onKeyword,
  now,
  before,
  series = [],
  index = 0,
  data,
  fromData,
  loadingScan,
}: {
  business: LocalBusiness;
  tl: Timeline;
  /** Keywords with at least one scan. */
  keywords: string[];
  keyword: string | null;
  onKeyword: (k: string) => void;
  now: PresenceAt;
  /** The step before (for the changes), or null on the first. */
  before: PresenceAt | null;
  /** Every step's state, oldest first, for the tiles' small lines; and the one shown. */
  series?: PresenceAt[];
  index?: number;
  /** The scan the map shows, and the one it eases from. */
  data: GridRunData | null;
  fromData: GridRunData | null;
  loadingScan: boolean;
}) {
  const { reduced } = tl;
  const m = now.scan?.m ?? null, was = before?.scan?.m ?? null;
  const since = before ? before.label : null;
  const few = tl.count < 2;
  const id = business.id;
  const mapLabel = keyword ? `Map of your ranks for “${keyword}”${now.scan ? ` as of ${now.label}` : ""}` : "Map";
  const line = (pick: (p: PresenceAt) => number | null | undefined, lowerIsBetter = false) => <StepLine values={series.map((p) => pick(p) ?? null)} index={index} lowerIsBetter={lowerIsBetter} />;
  const picker = keywords.length > 0 && (
    <label className="flex items-center gap-1.5 rounded-md bg-panel/90 py-0.5 pl-2 text-[11px] text-ink2">
      <span className="max-[1100px]:sr-only">Map for</span>
      <select className="rn-in min-h-7 w-auto max-w-[200px] py-[5px]" title="The keyword the map shows" value={keyword ?? ""} onChange={(e) => onKeyword(e.target.value)}>
        {keywords.map((k) => (
          <option key={k} value={k}>
            {k}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <section aria-label="Your local presence over time" tabIndex={0} onKeyDown={tl.onKeyDown} className={`flex min-w-0 flex-col gap-2 rounded-lg ${FOCUS}`}>
      {few && (
        <p className="rounded-lg border border-line2 bg-raise px-3 py-2 leading-[18px] text-ink">
          {tl.count === 0 ? "Nothing has been measured for this business yet, so there's no history to play." : "There's one moment so far, so this shows where things stand now."} To build history:{" "}
          <Link href={businessHref(id, "grid")} className={LINK}>scan the map again</Link>,{" "}
          <Link href={businessHref(id, "reviews")} className={LINK}>pull reviews</Link> or{" "}
          <Link href={businessHref(id, "ai")} className={LINK}>check AI answers</Link>. Each finished run adds a moment you can play through.
        </p>
      )}
      <div className="grid min-w-0 grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-stretch gap-3 max-[760px]:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-1.5">
          {/* Square, like the grid it shows: no wide empty margins. */}
          <div className="relative aspect-square h-[clamp(240px,calc(var(--page-h,900px)-330px),520px)] self-start overflow-hidden rounded-lg border border-line max-[1100px]:h-[min(320px,46vw)] max-[760px]:aspect-auto max-[760px]:h-[300px] max-[760px]:w-full max-[760px]:self-stretch [@media(max-height:700px)]:h-[min(300px,46vw)]">
            {data && now.scan && keyword ? (
              <MiniMap data={data} from={fromData} keyword={keyword} cid={business.cid} label={mapLabel} reduced={reduced} runId={now.scan.runId} corner={picker} />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 bg-sunk px-6 text-center text-ink2">
                {picker}
                {!keyword ? (
                  <span>
                    No map scan yet. <Link href={businessHref(id, "grid")} className={LINK}>Scan the map</Link> to see where you rank around you.
                  </span>
                ) : loadingScan ? (
                  "Loading the scan…"
                ) : (
                  <span>No scan of “{keyword}” by {now.label}. Step forward to the first one.</span>
                )}
              </div>
            )}
          </div>
          {/* The legend wraps to the map's width instead of widening the column. */}
          <div className="w-0 min-w-full">
            <RankLegend />
          </div>
        </div>
        <div className="grid min-w-0 auto-rows-fr grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line max-[520px]:grid-cols-1">
          <Tile label={keyword ? `Top 3 share, “${keyword}”` : "Top 3 share"} value={m?.solv ?? null} format={(v) => fmtPct(v)} reduced={reduced} note={keyword ? "No scan by then" : "No scan yet"} line={line((p) => p.scan?.m.solv)}>
            {m && (before ? <ChangeLine change={changeOf(m.solv, was?.solv)} since={since} pct /> : `${m.top3} of ${m.points} points`)}
          </Tile>
          <Tile label="Average rank (ARP)" value={m?.arp ?? null} format={fmtRank} reduced={reduced} note="Where you show in the top 20" line={line((p) => p.scan?.m.arp, true)}>
            {m && before && <ChangeLine change={changeOf(m.arp, was?.arp, { lowerIsBetter: true, epsilon: 0.05 })} since={since} digits={1} />}
          </Tile>
          <Tile label="#1 points" value={m?.top1 ?? null} format={(v) => `${Math.round(v)}${m ? ` of ${m.points}` : ""}`} reduced={reduced} note="Points where you're first" line={line((p) => p.scan?.m.top1)}>
            {m && before && <ChangeLine change={changeOf(m.top1, was?.top1)} since={since} unit={["point", "points"]} />}
          </Tile>
          <Tile label="Google rating" value={now.reviews.rating} format={(v) => v.toFixed(1)} reduced={reduced} note="Not known for then" line={line((p) => p.reviews.rating)}>
            {now.reviews.rating !== null && before && <ChangeLine change={changeOf(Math.round(now.reviews.rating * 10) / 10, before.reviews.rating === null ? null : Math.round(before.reviews.rating * 10) / 10)} since={since} digits={1} />}
          </Tile>
          <Tile label="Google reviews" value={now.reviews.count} format={(v) => Math.round(v).toLocaleString("en-US")} reduced={reduced} note="Not known for then" line={line((p) => p.reviews.count)}>
            {now.reviews.count !== null && before && <ChangeLine change={changeOf(now.reviews.count, before.reviews.count)} since={since} unit={["review", "reviews"]} />}
          </Tile>
          <Tile label="AI answers naming you" value={now.ai?.share ?? null} format={(v) => fmtPct(v)} reduced={reduced} note={now.ai ? "No answers came back" : "No AI check by then"} line={line((p) => p.ai?.share)}>
            {now.ai?.share != null && (before?.ai?.share != null && before.ai.runId !== now.ai.runId ? <ChangeLine change={changeOf(now.ai.share, before.ai.share)} since={since} pct /> : `${now.ai.mentioned ?? 0} of ${now.ai.answers ?? 0} answers`)}
          </Tile>
        </div>
      </div>
      <p className="sr-only" aria-live={tl.playing ? "off" : "polite"}>
        {now.label}: {m ? `top 3 at ${fmtPct(m.solv)} of points for ${keyword}, average rank ${fmtRank(m.arp)}, #1 at ${m.top1} points` : "no map scan yet"}
        {now.reviews.rating !== null ? `, rating ${now.reviews.rating.toFixed(1)}` : ""}
        {now.reviews.count !== null ? ` from ${now.reviews.count} reviews` : ""}
        {now.ai?.share != null ? `, named in ${fmtPct(now.ai.share)} of AI answers` : ""}.
      </p>
    </section>
  );
}
