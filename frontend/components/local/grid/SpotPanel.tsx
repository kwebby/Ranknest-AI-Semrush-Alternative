"use client";

/**
 * Keywords at one place: every tracked keyword's position there (from the latest scan whose grid has
 * that point, or a spot check there, saying which), and "Check a spot", which searches every tracked
 * keyword from a place picked on the map in one paid order. Names come from Google: text only.
 */

import { Crosshair } from "lucide-react";
import { Segmented } from "@/components/v2/Segmented";
import { StatusMark } from "@/components/v2/StatusMark";
import { GOOGLE_MAPS_PRICE } from "@/lib/dataforseo/prices";
import { directionOf } from "@/lib/local/grid/geometry";
import { rankAt } from "@/lib/local/grid/metrics";
import type { GridQueue, GridRunData } from "@/lib/local/grid/types";
import { kmBetween } from "@/lib/local/place";
import type { LocalBusiness, LocalRun } from "@/lib/local/types";
import { Button, InspectorHead, InspectorSection, PriceCard, Spinner, usd, usePaid } from "../ui";
import { shortDate } from "./GridMetrics";
import { RankBadge } from "./Inspector";

export interface KeywordHere {
  keyword: string;
  /** Rank there; null not in the top 20; undefined no result (or that scan's grid has no point here). */
  rank: number | null | undefined;
  /** Who's #1 there. */
  leader: string | null;
  /** "Dec 5 scan" or "Dec 6 spot check". */
  source: string | null;
}

const near = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => kmBetween(a, b) < 0.05;

/**
 * For each keyword, its position at a place: from the newest of its latest scan (when that grid has a
 * point there) and the spot checks within 50 m.
 */
export function keywordsAt(at: { lat: number; lng: number }, keywords: readonly string[], latestScans: Record<string, LocalRun<GridRunData> | undefined>, spots: readonly LocalRun<GridRunData>[], cid: string): KeywordHere[] {
  return keywords.map((keyword) => {
    const k = keyword.toLowerCase();
    let best: { rank: number | null | undefined; leader: string | null; when: string; source: string } | null = null;
    const scan = latestScans[keyword];
    if (scan) {
      const p = scan.data.points.find((q) => near(q, at));
      if (p?.cids) best = { rank: rankAt(p, cid), leader: p.cids[0] ? (scan.data.places[p.cids[0]]?.name ?? null) : null, when: scan.finishedAt ?? scan.createdAt, source: `${shortDate(scan.finishedAt ?? scan.createdAt)} scan` };
    }
    for (const spot of spots) {
      if (!near(spot.data.center, at)) continue;
      const p = spot.data.points.find((q) => (q.keyword ?? "").toLowerCase() === k);
      const when = spot.finishedAt ?? spot.createdAt;
      if (!p?.cids || (best && Date.parse(best.when) >= Date.parse(when))) continue;
      best = { rank: rankAt(p, cid), leader: p.cids[0] ? (spot.data.places[p.cids[0]]?.name ?? null) : null, when, source: `${shortDate(when)} spot check` };
    }
    return { keyword, rank: best?.rank, leader: best?.leader ?? null, source: best?.source ?? null };
  });
}

export function KeywordRows({ rows, current, onPick, label }: { rows: KeywordHere[]; current?: string; onPick?: (keyword: string) => void; label: string }) {
  return (
    <ul className="-mx-2 flex flex-col gap-0.5" aria-label={label}>
      {rows.map((r) => {
        const inner = (
          <>
            {r.rank === undefined ? <span className="inline-flex h-5 min-w-6 items-center justify-center rounded-[5px] border border-dashed border-line2 px-1 text-[11px] text-ink2">–</span> : <RankBadge rank={r.rank} />}
            <span className="min-w-0 flex-1">
              <span className={`block truncate ${r.keyword === current ? "font-semibold" : ""}`}>{r.keyword}</span>
              <span className="block truncate text-[11px] text-ink2">
                {r.rank === undefined ? "Not checked here yet" : r.leader ? `#1: ${r.leader}` : "Nobody listed"}
                {r.source ? ` · ${r.source}` : ""}
              </span>
            </span>
          </>
        );
        return (
          <li key={r.keyword}>
            {onPick ? (
              <button
                type="button"
                onClick={() => onPick(r.keyword)}
                title={`Show the “${r.keyword}” grid`}
                aria-current={r.keyword === current ? "true" : undefined}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-raise focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${r.keyword === current ? "bg-raise" : ""}`}
              >
                {inner}
              </button>
            ) : (
              <div className="flex items-center gap-2 px-2 py-1.5 text-xs">{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const SPEEDS = [
  { value: "standard" as const, label: "Standard", title: "Queued: results within about 45 minutes, a third of the price" },
  { value: "live" as const, label: "Live", title: "Results in seconds" },
];

/** Where a spot is, in words: "1.2 km NE of you". */
export function spotWords(business: LocalBusiness, at: { lat: number; lng: number }): string {
  if (business.lat === null || business.lng === null) return "";
  const here = { lat: business.lat, lng: business.lng };
  const km = kmBetween(here, at);
  if (km < 0.03) return "at your business";
  return `${km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`} ${directionOf(here, at)} of you`;
}

/** A spot picked on the map: check every tracked keyword there (paid), or a spot check's results. */
export function SpotPanel({
  business,
  pick,
  run,
  queue,
  onQueue,
  onStarted,
  onClose,
  onPickKeyword,
  current,
}: {
  business: LocalBusiness;
  pick: { lat: number; lng: number } | null;
  run: LocalRun<GridRunData> | null;
  queue: GridQueue;
  onQueue: (q: GridQueue) => void;
  onStarted: (runId: string) => void;
  onClose: () => void;
  onPickKeyword: (keyword: string) => void;
  current: string;
}) {
  const paid = usePaid((reply) => {
    const started = reply.run as { id?: string } | undefined;
    if (started?.id) onStarted(started.id);
  });
  const at = run ? run.data.center : pick;
  if (!at) return null;
  const words = spotWords(business, at);
  const coords = `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}`;

  if (run && !pick) {
    const rows: KeywordHere[] = run.data.points.map((p) => ({
      keyword: p.keyword ?? "",
      rank: rankAt(p, run.data.cid),
      leader: p.cids?.[0] ? (run.data.places[p.cids[0]]?.name ?? null) : null,
      source: p.cids ? null : p.status === "failed" || p.status === "skipped" || p.status === "unconfirmed" ? (p.note ?? "No result") : "Waiting for the result",
    }));
    const running = run.status === "running";
    return (
      <>
        <InspectorHead kicker={`Spot check · ${shortDate(run.createdAt)} · ${words}`} title={coords} onClose={onClose} />
        <InspectorSection title={`${rows.length} keyword${rows.length === 1 ? "" : "s"} from this spot`}>
          {running && (
            <p role="status" className="flex items-center gap-2 text-ink2">
              <Spinner className="size-3.5" /> {run.data.points.filter((p) => p.cids).length} of {rows.length} back
            </p>
          )}
          {!running && run.status !== "done" && <StatusMark tone="bad">{run.note ?? "Didn't finish"}</StatusMark>}
          <KeywordRows rows={rows} current={current} onPick={onPickKeyword} label="Keywords checked from this spot" />
          <p className="text-[11px] text-ink2">Cost {run.cost === null ? "not reported yet" : usd(run.cost)}. Choose a keyword to show its grid.</p>
        </InspectorSection>
      </>
    );
  }

  const n = business.keywords.length;
  return (
    <>
      <InspectorHead kicker={<span className="inline-flex items-center gap-1.5"><Crosshair className="size-3.5" aria-hidden /> Check a spot · {words}</span>} title={coords} onClose={onClose} />
      <InspectorSection>
        {n ? (
          <>
            <p className="text-ink2">
              Search Google Maps for every tracked keyword ({n}) from this spot, as a phone there would. The results are saved and pinned on the map.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented label="Speed" size="sm" options={SPEEDS} value={queue} onChange={onQueue} />
              <span className="text-[11px] text-ink2 tabular-nums">about {usd(n * GOOGLE_MAPS_PRICE[queue])}</span>
            </div>
            <Button variant="primary" onClick={() => void paid.ask("/api/local/spot", { business: business.id, lat: at.lat, lng: at.lng, keywords: business.keywords, queue })} disabled={paid.busy !== null || !!paid.quote}>
              {paid.busy === "quote" ? <Spinner className="size-3.5" /> : <Crosshair className="size-3.5" aria-hidden />} Check {n} keyword{n === 1 ? "" : "s"} here
            </Button>
            <PriceCard paid={paid} what="Check">
              <p className="text-ink2">Every tracked keyword, from {coords} ({words}).</p>
            </PriceCard>
          </>
        ) : (
          <p className="text-ink2">Track a keyword first: scan one on this page and it's tracked from then on.</p>
        )}
      </InspectorSection>
    </>
  );
}
