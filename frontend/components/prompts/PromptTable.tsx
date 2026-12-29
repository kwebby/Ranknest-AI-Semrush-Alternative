"use client";

import { useMemo } from "react";
import { Panel } from "@/components/reports/kit";
import { PickTable } from "@/components/reports/PickTable";
import type { Column } from "@/components/ui/DataTable";
import { SiteText } from "@/components/v2/SiteIcon";
import { formatNumber } from "@/lib/reports/meta";
import { ESTIMATED, difficultyText, intentText, promptItem, trendText, type Row } from "./model";
import { useBox } from "./useBox";

/**
 * Every prompt, or every one in the open category, as a table. It's under the treemap, and a view of its
 * own. With less than ROOMY px it wraps two columns and leaves out Words, which the prompt's details have,
 * so every column and the actions fit. That depends on its own width, because the details can be beside it.
 */

/** All of the columns need up to 847 px. The classes below say the same number, because Tailwind can't read this one. */
const ROOMY = 860;

const COLUMNS: Column<Row>[] = [
  { key: "prompt", label: "Prompt", render: (r) => <SiteText untrusted>{r.card.prompt}</SiteText>, sortValue: (r) => r.card.prompt },
  { key: "category", label: "Category", render: (r) => <span className="text-ink2 @min-[860px]:whitespace-nowrap">{r.category}</span>, sortValue: (r) => r.category },
  {
    key: "volume",
    label: "AI volume",
    align: "right",
    render: (r) => (r.card.aiSearchVolume == null ? "—" : formatNumber(r.card.aiSearchVolume)),
    sortValue: (r) => r.card.aiSearchVolume,
  },
  {
    key: "trend",
    label: "Trend",
    align: "right",
    render: (r) => <span className="whitespace-nowrap">{trendText(r.card) ?? "—"}</span>,
    sortValue: (r) => (trendText(r.card) ? r.card.trendPct : null),
    sortFirst: "desc",
  },
  { key: "intent", label: "Intent", render: (r) => <span className="@min-[860px]:whitespace-nowrap">{intentText(r.card)}</span>, sortValue: (r) => intentText(r.card) },
  { key: "words", label: "Words", align: "right", render: (r) => r.card.wordCount, sortValue: (r) => r.card.wordCount },
  {
    key: "difficulty",
    label: "Difficulty",
    align: "right",
    render: (r) => (
      <span className="whitespace-nowrap" title={r.card.difficultyEstimated && r.card.difficulty != null ? ESTIMATED : undefined}>
        {difficultyText(r.card)}
      </span>
    ),
    sortValue: (r) => r.card.difficulty,
    sortFirst: "asc",
  },
];

const NARROW = COLUMNS.filter((c) => c.key !== "words");

export function PromptTable({ rows, picked, turnTo, onPick }: { rows: Row[]; picked: string | null; turnTo: number; onPick: (row: Row) => void }) {
  const { ref, size } = useBox();
  const estimated = useMemo(() => rows.some((r) => r.card.difficultyEstimated && r.card.difficulty != null), [rows]);
  return (
    <>
      <Panel title="Prompts" count={rows.length}>
        <div ref={ref} className="@container">
          <PickTable columns={size.w && size.w < ROOMY ? NARROW : COLUMNS} rows={rows} rowKey={(r) => r.key} picked={picked} turnTo={turnTo} onPick={onPick} emptyMessage="No prompts here." actions={promptItem} />
        </div>
      </Panel>
      {estimated && <p className="text-[11px] leading-4 text-ink2">* {ESTIMATED}</p>}
    </>
  );
}
