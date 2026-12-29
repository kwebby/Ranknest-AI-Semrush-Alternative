"use client";

/**
 * The composer's other view: where the draft sits among posts that already went viral, and every
 * measured feature with what it did to reach and to saves. Its numbers come from the same score
 * the composer already works out as you type, which is free.
 */

import { useState } from "react";
import { StatusMark } from "@/components/v2/StatusMark";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import type { XPopulation, XScore } from "@/lib/x/score/types";
import { along, axisRange, BAND_TONE, pLabel, signed, stripAt, type Cuts } from "../logic";
import type { BothScores } from "../ScorePanel";
import { Card, FOCUS } from "../ui";
import type { Study, StudyFeature } from "./study";

const BLOCKS = ["Poor", "Weak", "Average", "Strong"] as const;

function Strip({ title, score, cuts }: { title: string; score: XScore; cuts: Cuts }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{title}</span>
        <StatusMark tone={BAND_TONE[score.band] ?? "off"} className="font-semibold">
          {score.band}
        </StatusMark>
      </div>
      <div role="img" aria-label={`${title}: ${score.band}`} title={`This draft: ${score.index.toFixed(2)}`} className="relative flex h-[18px] gap-0.5">
        {BLOCKS.map((b, i) => (
          <span key={b} className="flex-1 rounded" style={{ background: `var(--h${i})` }} />
        ))}
        <span
          className="absolute -top-1 -ml-0.5 h-[26px] w-1 rounded-full bg-ink ring-1 ring-panel transition-[left] duration-200 motion-reduce:transition-none"
          style={{ left: `${stripAt(score.index, cuts)}%` }}
        />
      </div>
      <div aria-hidden className="grid grid-cols-4 text-[11px] text-ink2">
        {BLOCKS.map((b) => (
          <span key={b}>{b}</span>
        ))}
      </div>
      <span className="text-[11px] text-ink2 tabular-nums">
        This draft: {score.index.toFixed(2)}. Blocks start at {[cuts.p25, cuts.p50, cuts.p75].map((c) => c.toFixed(2)).join(", ")}.
      </span>
    </div>
  );
}

/** Where the draft sits: the strips for reach and saves. */
export function ScoreStrips({ study, population, score }: { study: Study; population: XPopulation; score: BothScores | null }) {
  const cuts = study[population].cuts;
  return (
    <Card as="section" aria-labelledby="x-strips" className="flex flex-col gap-4">
      <h2 id="x-strips" className="font-semibold">
        Among posts that already went viral
      </h2>
      {!score ? (
        <p className="text-ink2">Write something and the score appears here.</p>
      ) : !cuts ? (
        <p className="text-ink2">This population has no marks to compare with.</p>
      ) : (
        <>
          <Strip title="Reach" score={score.reach} cuts={cuts.reach} />
          <Strip title="Saves" score={score.saves} cuts={cuts.saves} />
          <p className="text-[11px] leading-4 text-ink2">
            The marks come from {cuts.reach.n.toLocaleString()} posts in the study (population {population}). Each block holds
            about a quarter of them. Edit the draft to see the marker move.
          </p>
        </>
      )}
    </Card>
  );
}

type Row = StudyFeature & { inDraft: boolean };

const SORT: SortColumns<Row> = {
  feature: (f) => f.label,
  draft: { value: (f) => (f.inDraft ? 1 : 0), first: "desc" },
  reach: (f) => f.reach,
  saves: (f) => f.saves,
  posts: (f) => f.n,
};

/** Every measured feature, and whether the draft has it. */
export function FeatureTable({ study, population, score }: { study: Study; population: XPopulation; score: BothScores | null }) {
  const found = new Set([...(score?.reach.factors ?? []), ...(score?.saves.factors ?? [])].map((f) => f.key));
  const rows: Row[] = study[population].features.map((f) => ({ ...f, inDraft: found.has(f.key) }));
  const sort = useTableSort(rows, SORT);
  const [pick, setPick] = useState<string | null>(null);
  const picked = rows.find((f) => f.key === pick) ?? rows[0];
  const [lo, hi] = axisRange(rows.flatMap((f) => [f.reach, f.saves ?? 0, f.ciLow, f.ciHigh]), 10);
  const at = (v: number) => `${along(v, lo, hi)}%`;

  return (
    <section aria-labelledby="x-features" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel text-xs">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-line px-4 py-2.5">
        <h2 id="x-features" className="font-semibold">
          Every measured feature, and what it did to reach and saves
        </h2>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink2">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-full bg-s1" /> Reach (circle)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2 rotate-45 bg-s2" /> Saves (diamond)
          </span>
          <span>Thin line: 95% CI for reach. Upright line: no change.</span>
        </div>
      </div>
      {picked && (
        <p className="shrink-0 border-b border-line px-4 py-2.5 leading-[18px] text-ink2 tabular-nums">
          {picked.label}: reach {signed(picked.reach)} (95% CI {picked.ciLow.toFixed(0)}% to {picked.ciHigh.toFixed(0)}%)
          {picked.saves === null ? ", saves not measured" : `, saves ${signed(picked.saves)}${pLabel(picked.savesP) ? ` (${pLabel(picked.savesP)})` : ""}`}. Measured
          on {picked.n.toLocaleString()} posts.
          {picked.tiersTotal > 0 && ` The reach effect held in ${picked.tiersPositive} of ${picked.tiersTotal} follower tiers.`}
        </p>
      )}
      <div className="min-h-0 overflow-x-auto">
        <table className="rn-tbl min-w-[720px]">
          <thead>
            <tr>
              <SortableTh sort={sort} col="feature">Feature</SortableTh>
              <SortableTh sort={sort} col="draft">Draft</SortableTh>
              <th scope="col" className="w-[240px]">
                <span className="flex justify-between gap-2 tabular-nums">
                  <span>{signed(lo, 0)}</span>
                  <span>{signed((lo + hi) / 2, 0)}</span>
                  <span>{signed(hi, 0)}</span>
                </span>
              </th>
              <SortableTh sort={sort} col="reach" align="right" className="text-right">Reach</SortableTh>
              <SortableTh sort={sort} col="saves" align="right" className="text-right">Saves</SortableTh>
              <SortableTh sort={sort} col="posts" align="right" className="text-right">Posts</SortableTh>
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((f) => {
              const on = picked?.key === f.key;
              const words = `Reach ${signed(f.reach)}, saves ${f.saves === null ? "not measured" : signed(f.saves)}`;
              return (
                <tr key={f.key} className={on ? "[&>td]:!bg-tint" : undefined}>
                  <td>
                    <button type="button" aria-pressed={on} onClick={() => setPick(f.key)} className={`cursor-pointer rounded-sm text-left hover:text-acc-ink ${FOCUS}`}>
                      {f.label}
                    </button>
                  </td>
                  <td>
                    <StatusMark tone={f.inDraft ? "ok" : "off"}>{f.inDraft ? "In draft" : "No"}</StatusMark>
                  </td>
                  <td>
                    <div role="img" aria-label={words} title={words} className="relative h-[22px]">
                      <span className="absolute -inset-y-1.5 w-px bg-line2" style={{ left: at(0) }} />
                      <span className="absolute top-1.5 h-0.5 bg-s1" style={{ left: at(f.ciLow), width: `${along(f.ciHigh, lo, hi) - along(f.ciLow, lo, hi)}%` }} />
                      <span className="absolute top-0.5 -ml-[5px] size-2.5 rounded-full bg-s1" style={{ left: at(f.reach) }} />
                      {f.saves !== null && <span className="absolute top-[13px] -ml-1 size-2 rotate-45 bg-s2" style={{ left: at(f.saves) }} />}
                    </div>
                  </td>
                  <td className="text-right tabular-nums">{signed(f.reach)}</td>
                  <td className="text-right tabular-nums">{f.saves === null ? "—" : signed(f.saves)}</td>
                  <td className="text-right tabular-nums">{f.n.toLocaleString()}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
