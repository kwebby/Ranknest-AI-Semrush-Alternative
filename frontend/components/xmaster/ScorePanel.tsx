"use client";

/**
 * The two-lane score readout.
 *
 * Reach and saves are shown side by side and never blended. Most rules invert between them —
 * a single unbroken line is +169.5% reach and -32.4% saves — so one number would hide the
 * trade-off the user is actually choosing.
 *
 * Every factor row carries its own n and confidence interval, and the corpus limitation is
 * rendered in full. The numbers describe posts that ALREADY performed; presenting them as a
 * prediction would be a lie the data cannot support.
 */

import { StatusMark } from "@/components/v2/StatusMark";
import type { XScore } from "@/lib/x/score/types";
import { BAND_TONE, pLabel, signed } from "./logic";

export interface BothScores {
  reach: XScore;
  saves: XScore;
}

function Lane({ score, title, hint }: { score: XScore; title: string; hint: string }) {
  const applied = score.factors.filter((f) => f.applied);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-panel p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold">{title}</h3>
          <p className="text-[11px] leading-4 text-ink2">{hint}</p>
        </div>
        <StatusMark tone={BAND_TONE[score.band] ?? "off"} className="text-[13px] font-semibold">
          {score.band}
        </StatusMark>
      </div>

      {applied.length === 0 ? (
        <p className="text-ink2">No measured features detected in this draft.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {applied.map((f) => (
            <li key={f.key} className="leading-4">
              <div className="flex items-start justify-between gap-2">
                <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{f.label}</span>
                <span className="shrink-0 font-semibold tabular-nums">{signed(f.lift)}</span>
              </div>
              <div className="text-[11px] text-ink2 tabular-nums">
                n={f.n.toLocaleString()}
                {/* The bootstrap CI was fitted on likes. Showing it beside a bookmarks lift
                    would attach the wrong interval to the number, so the saves lane reports the
                    BH-adjusted bookmarks p-value, which is what the corpus actually has. */}
                {score.lane === "reach"
                  ? ` · 95% CI ${f.ciLow.toFixed(0)}% to ${f.ciHigh.toFixed(0)}%`
                  : pLabel(f.savesP)
                    ? ` · ${pLabel(f.savesP)}`
                    : ""}
                {f.tiersTotal > 0 && ` · ${f.tiersPositive}/${f.tiersTotal} follower tiers`}
              </div>
            </li>
          ))}
        </ul>
      )}

      {score.factors.some((f) => !f.applied) && (
        <p className="text-[11px] leading-4 text-ink2 [overflow-wrap:anywhere]">
          Not counted twice:{" "}
          {score.factors.filter((f) => !f.applied).map((f) => `${f.key} (overlaps ${f.supersededBy})`).join(", ")}
        </p>
      )}
    </div>
  );
}

/** What the bands and numbers do and don't say. Goes wherever a score does. */
export function ScoreNote({ reach }: { reach: XScore }) {
  return (
    <p className="rounded-md bg-raise px-3.5 py-3 text-[11px] leading-[17px] text-ink2">
      <span className="font-semibold">How to read this: </span>
      {reach.limitation} Bands compare your draft with posts that already went viral, so “Poor”
      means weak among winners, not that the post will fail. Reach carries a bootstrap
      confidence interval; saves carries a p-value, because the study fitted an interval on
      likes only. Model {reach.modelVersion}, population{" "}
      <code className="font-mono">{reach.population}</code>.
    </p>
  );
}

export function ScorePanel({ reach, saves }: BothScores) {
  return (
    <section aria-label="Score" className="flex flex-col gap-3 text-xs">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-3">
        <Lane score={reach} title="Reach" hint="likes / impressions" />
        <Lane score={saves} title="Saves" hint="bookmarks" />
      </div>
      <ScoreNote reach={reach} />
    </section>
  );
}
