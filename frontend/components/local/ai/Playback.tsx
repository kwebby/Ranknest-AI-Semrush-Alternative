"use client";

/**
 * AI visibility over time: the finished checks as a timeline to play through, each check's saved answers
 * (read once each, free, from GET /api/local/runs/<id>), and the share of answers naming the business by
 * engine as lines with the timeline's cursor. Nothing here is asked on a timer, and nothing is paid.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { AiAnalysis } from "@/lib/local/ai/analyse";
import { ENGINE_LABEL, type AiEngine, type AiRunData } from "@/lib/local/ai/types";
import type { LocalRun } from "@/lib/local/types";
import { TimeLines, type TimeSeries } from "../timeline/TimeLines";
import type { Timeline } from "../timeline/useTimeline";
import { Button, Card, CardHead, Spinner } from "../ui";

/** The most checks the timeline goes back over. */
export const MAX_CHECKS = 12;
/** Fetched at once. */
const AT_ONCE = 2;

/** Finished checks' saved answers, by run id. `seed` (a run the page already has) is used as it is. */
export function useAiRuns(ids: readonly string[], seed: LocalRun<AiRunData> | null): Record<string, LocalRun<AiRunData>> {
  const [runs, setRuns] = useState<Record<string, LocalRun<AiRunData>>>({});
  const asked = useRef(new Set<string>());
  const queue = useRef<string[]>([]);
  const active = useRef(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (!seed || seed.status !== "done" || !Array.isArray(seed.data?.tasks)) return;
    asked.current.add(seed.id);
    setRuns((r) => (r[seed.id] === seed ? r : { ...r, [seed.id]: seed }));
  }, [seed]);

  const pump = useCallback(() => {
    while (active.current < AT_ONCE && queue.current.length) {
      const id = queue.current.shift()!;
      active.current++;
      fetch(`/api/local/runs/${encodeURIComponent(id)}`, { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<{ run?: LocalRun<AiRunData> }>) : null))
        .then((j) => {
          const run = j?.run;
          if (live.current && run && run.kind === "ai" && Array.isArray(run.data?.tasks)) setRuns((r) => ({ ...r, [id]: run }));
        })
        .catch(() => undefined)
        .finally(() => {
          active.current--;
          if (live.current) pump();
        });
    }
  }, []);

  const key = ids.join(",");
  useEffect(() => {
    let added = false;
    for (const id of key ? key.split(",") : []) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      queue.current.push(id);
      added = true;
    }
    if (added) pump();
  }, [key, pump]);

  return runs;
}

/**
 * The Summary tab's "over time" card: every finished check's share of answers naming you and your average
 * place, with the timeline's cursor (its controls are in the tab bar). With fewer than two checks, how to
 * build that history, and the existing "Ask all … again" button.
 */
export function OverTime({
  tl,
  checks,
  cursor,
  domain,
  tracked,
  onAskAll,
  busy,
  disabled,
}: {
  tl: Timeline;
  checks: { id: string; at: string; a: AiAnalysis }[];
  cursor: string | null;
  domain: [string, string] | null;
  tracked: number;
  onAskAll: () => void;
  busy: boolean;
  disabled: boolean;
}) {
  const few = tl.count < 2;
  const places = checks.map((c) => c.a.avgPosition).filter((v): v is number => v !== null);
  const top = Math.max(5, Math.ceil(Math.max(0, ...places)));
  return (
    <section aria-labelledby="ai-time-head" tabIndex={0} onKeyDown={tl.onKeyDown} className="min-w-0 rounded-lg border border-line bg-panel text-xs text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc">
      <div className="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-1 border-b border-line px-4 py-2">
        <h2 id="ai-time-head" className="text-xs font-semibold text-ink">
          AI answers over time
        </h2>
        <span className="text-[11px] text-ink2">{few ? "Every check adds a moment" : "Play is in the tab bar · Space plays and pauses, ← and → step"}</span>
      </div>
      <div className="flex flex-col gap-2.5 px-4 py-3">
        {few && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line2 bg-raise px-3 py-2 leading-[18px]">
            <span>{tl.count === 0 ? "No check has finished yet." : "There's one finished check, so there's nothing to play yet."} Ask your tracked questions again to see how the answers change.</span>
            <Button size="sm" variant="primary" onClick={onAskAll} disabled={disabled || busy || !tracked} title="One order for every tracked question. You see the price first.">
              {busy ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" aria-hidden />} Ask all {tracked} tracked question{tracked === 1 ? "" : "s"} again
            </Button>
          </div>
        )}
        <div className="grid grid-cols-2 gap-4 max-[760px]:grid-cols-1">
          <div className="min-w-0">
            <h3 className="mb-1 text-[11px] text-ink2">Answers naming you, all engines</h3>
            <TimeLines
              series={[{ key: "share", label: "Named you", points: checks.map((c) => ({ at: c.at, value: c.a.share, note: `${c.a.mentioned} of ${c.a.answers}` })) }]}
              max={1}
              format={(v) => `${Math.round(v * 100)}%`}
              label="Share of answers naming you, each check"
              cursor={cursor}
              domain={domain}
              height={150}
              empty="The first finished check starts this line."
            />
          </div>
          <div className="min-w-0">
            <h3 className="mb-1 text-[11px] text-ink2">Your average place when named (lower is better)</h3>
            <TimeLines
              series={[{ key: "place", label: "Average place", points: checks.map((c) => ({ at: c.at, value: c.a.avgPosition, note: c.a.avgPosition === null ? "not named" : `in ${c.a.mentioned} answers` })) }]}
              min={1}
              max={top}
              format={(v) => `#${Math.round(v * 10) / 10}`}
              label="Your average place in the answers naming you, each check"
              cursor={cursor}
              domain={domain}
              height={150}
              empty="The first check that names you starts this line."
            />
          </div>
        </div>
      </div>
    </section>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Each engine's share of answers naming you, check by check, with the timeline's cursor. */
export function EngineTrend({ checks, cursor, domain }: { checks: { id: string; at: string; a: AiAnalysis }[]; cursor: string | null; domain: [string, string] | null }) {
  const engines: AiEngine[] = [];
  for (const c of checks) for (const e of c.a.engines) if (!engines.includes(e.engine)) engines.push(e.engine);
  const series: TimeSeries[] = engines.map((engine) => ({
    key: engine,
    label: ENGINE_LABEL[engine],
    points: checks.map((c) => {
      const e = c.a.engines.find((x) => x.engine === engine);
      return { at: c.at, value: e?.share ?? null, note: e ? `${e.mentioned} of ${e.answers}` : undefined };
    }),
  }));
  return (
    <Card as="section" padded={false} aria-labelledby="eng-trend-head">
      <CardHead id="eng-trend-head" title="Named you, by engine">
        <span className="text-[11px] text-ink2">Share of each engine's answers, each check</span>
      </CardHead>
      <div className="p-4">
        <TimeLines series={series} max={1} format={pct} label="Share of answers naming you, by engine, over the checks" cursor={cursor} domain={domain} empty="The first finished check starts these lines." />
      </div>
    </Card>
  );
}
