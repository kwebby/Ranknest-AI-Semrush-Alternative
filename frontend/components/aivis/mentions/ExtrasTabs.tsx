"use client";

import { useMemo } from "react";
import { TrendingUp, Users } from "lucide-react";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { compact } from "@/lib/geo/aivis-demo";
import { MENTION_PLATFORM_LABEL, type MentionPlatform, type NamedBrand } from "@/lib/geo/mentions/types";
import { Empty, Panel, dateOf } from "../track/ui";
import { MonthlyChart, PLATFORM_COLOR, monthName } from "./MonthlyChart";
import { PlatformLabel } from "./parts";
import type { MentionRuns } from "./useMentionRuns";

/** The two tabs "Get every mention" fills: who is named with you, and the mentions per month. */

const BRAND_SORT: SortColumns<NamedBrand> = {
  brand: (b) => b.brand,
  mentions: (b) => b.mentions,
  volume: (b) => b.aiSearchVolume,
};

/** Who AI names in the ChatGPT answers that name the user's brand. */
export function NamedWithYouTab({ runs, brand }: { runs: MentionRuns; brand: string }) {
  const rows = runs.extras.brands?.rows ?? [];
  const sort = useTableSort(rows, BRAND_SORT);
  // The name these were fetched for, whatever the Brand box says now.
  const asked = runs.extras.brands?.brand || brand;
  if (!runs.extras.brands)
    return (
      <Empty icon={<Users />} title="Who is named with you">
        The brands ChatGPT names in the answers that name you. Tick “Who is named with you” in Get every mention above, on ChatGPT; the card says what it costs. It may come back empty: DataForSEO often has no brand list for these answers.
      </Empty>
    );
  if (!rows.length)
    return (
      <Empty icon={<Users />} title="No brands yet">
        DataForSEO has no brands named next to “{asked}” in ChatGPT&apos;s answers. This is common: it often has no brand list for these answers.
      </Empty>
    );
  return (
    <Panel
      title="Who is named with you"
      action={
        <span className="inline-flex flex-wrap items-center gap-x-1.5 text-[11px] text-ink2">
          <BrandIcon name="chatgpt" size={16} showTitle={false} />
          {`Named with “${asked}” · ChatGPT only · from ${dateOf(runs.extras.brands.at)} · AI search volume is DataForSEO's estimate`}
        </span>
      }
    >
      <div className="overflow-x-auto">
        <table className="rn-tbl">
          <thead>
            <tr>
              <SortableTh sort={sort} col="brand">Brand</SortableTh>
              <SortableTh sort={sort} col="mentions" align="right" className="text-right">Mentions</SortableTh>
              <SortableTh sort={sort} col="volume" align="right" className="text-right">AI search volume</SortableTh>
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((b) => (
              <tr key={b.brand}>
                <td className={`[overflow-wrap:anywhere] ${b.you ? "font-semibold" : ""}`}>
                  {b.brand}
                  {b.you && <span className="rn-tag ml-2 border-acc font-normal">You</span>}
                </td>
                <td className="text-right font-semibold tabular-nums">{compact(b.mentions)}</td>
                <td className="text-right tabular-nums">{compact(b.aiSearchVolume)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

interface MonthRow {
  id: number;
  year: number;
  month: number;
  google: number | null;
  chat_gpt: number | null;
}

/** Mentions of the brand per month, from DataForSEO's Historical data. */
export function OverTimeTab({ runs, brand }: { runs: MentionRuns; brand: string }) {
  const history = runs.extras.history;
  // The name these were fetched for, whatever the Brand box says now.
  const asked = history[0]?.brand || brand;
  const rows = useMemo<MonthRow[]>(() => {
    const byMonth = new Map<number, MonthRow>();
    for (const h of history) {
      for (const m of h.months) {
        const id = m.year * 12 + m.month;
        const row = byMonth.get(id) ?? { id, year: m.year, month: m.month, google: null, chat_gpt: null };
        row[h.platform] = m.mentions;
        byMonth.set(id, row);
      }
    }
    return [...byMonth.values()].sort((a, b) => b.id - a.id);
  }, [history]);
  const platforms = history.map((h) => h.platform) as MentionPlatform[];
  const cols: SortColumns<MonthRow> = { month: { value: (r) => r.id, first: "desc" }, google: (r) => r.google, chat_gpt: (r) => r.chat_gpt };
  const sort = useTableSort(rows, cols);
  if (!history.length)
    return (
      <Empty icon={<TrendingUp />} title="Mentions per month">
        How many AI answers named you each month. Tick “Mentions per month” in Get every mention above; the card says what it costs.
      </Empty>
    );
  if (!rows.length)
    return (
      <Empty icon={<TrendingUp />} title="No months yet">
        DataForSEO has no monthly numbers for “{asked}” in this market.
      </Empty>
    );
  return (
    <>
      <Panel title={`Answers naming “${asked}”, per month`} action={<span className="text-[11px] text-ink2">The answers that name your brand. Answers that only cite your site are not counted here.</span>}>
        <div className="px-4 py-3">
          <MonthlyChart
            label={`Answers naming ${asked}, per month`}
            unit="answers"
            series={history.map((h) => ({ key: h.platform, label: MENTION_PLATFORM_LABEL[h.platform], color: PLATFORM_COLOR[h.platform], points: h.months.map((m) => ({ year: m.year, month: m.month, value: m.mentions })) }))}
          />
        </div>
      </Panel>
      <Panel title="Monthly numbers">
        <div className="overflow-x-auto">
          <table className="rn-tbl">
            <caption className="sr-only">Answers naming the brand per month</caption>
            <thead>
              <tr>
                <SortableTh sort={sort} col="month">Month</SortableTh>
                {platforms.map((p) => (
                  <SortableTh key={p} sort={sort} col={p} align="right" className="text-right">
                    <PlatformLabel label={MENTION_PLATFORM_LABEL[p]} size={14} />
                  </SortableTh>
                ))}
              </tr>
            </thead>
            <tbody>
              {sort.rows.map((r) => (
                <tr key={r.id}>
                  <td>{monthName(r.year, r.month)}</td>
                  {platforms.map((p) => (
                    <td key={p} className="text-right tabular-nums">
                      {r[p] != null ? r[p]!.toLocaleString("en-US") : "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}
