"use client";

import { Award, BookOpen, GitCompareArrows, Hash, Lightbulb, ListChecks, MessageCircleQuestionMark, TriangleAlert, type LucideIcon } from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import { TrendSpark } from "@/components/charts/TrendSpark";
import { Meter } from "@/components/reports/kit";
import { SiteText } from "@/components/v2/SiteIcon";
import type { PromptCard, PromptCategory } from "@/lib/geo/types";
import { compactNumber, formatNumber } from "@/lib/reports/meta";
import { ESTIMATED, difficultyLabel, intentText, promptItem, rowsOf, trendText, volumeText, type Row } from "./model";

/** The prompts as cards, one section for each category. An AI wrote the prompts, so their sites are untrusted. */

const CATEGORY_ICON: Record<string, LucideIcon> = {
  "How-tos": ListChecks,
  Questions: MessageCircleQuestionMark,
  "Pain Points": TriangleAlert,
  Comparisons: GitCompareArrows,
  "Best & Alternatives": Award,
  Definitions: BookOpen,
  "Use Cases": Lightbulb,
};

function Difficulty({ card }: { card: PromptCard }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[11px] leading-4 text-ink2">
        <span>
          Difficulty
          {card.difficulty != null && card.difficultyEstimated && <span title={ESTIMATED}> *</span>}
        </span>
        <span className="text-ink">{card.difficulty == null ? "—" : `${difficultyLabel(card.difficulty)} · ${card.difficulty}`}</span>
      </div>
      <Meter share={card.difficulty == null ? 0 : Math.max(3, Math.min(100, card.difficulty)) / 100} color="var(--s4)" />
    </div>
  );
}

function PromptTile({ row, on, onPick }: { row: Row; on: boolean; onPick: (row: Row) => void }) {
  const { card } = row;
  const trend = trendText(card);
  const last = card.history.length - 1;
  return (
    <li className={`group relative flex min-w-0 flex-col justify-between gap-2.5 rounded-lg border bg-panel p-3 text-xs ${on ? "border-acc bg-tint" : "border-line hover:border-line2"}`}>
      <div className="flex items-start justify-between gap-1.5">
        {/* The whole card picks the prompt. Its row actions stay above that. */}
        <button
          type="button"
          aria-pressed={on}
          onClick={() => onPick(row)}
          className="min-w-0 cursor-pointer text-left text-[13px] leading-[18px] font-semibold text-ink [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-1 focus-visible:after:outline-acc"
        >
          <SiteText untrusted>{card.prompt}</SiteText>
        </button>
        <RowActions className="relative z-[1] -mt-1 -mr-1.5 shrink-0" item={() => promptItem(row)} />
      </div>
      <div className="flex flex-col gap-2.5">
        <div className="flex items-end justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] leading-4 text-ink2">AI search volume</div>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-[20px] leading-[26px] font-semibold text-ink">{volumeText(card.aiSearchVolume)}</span>
              {trend && (
                <span className={`whitespace-nowrap ${(card.trendPct ?? 0) < 0 ? "text-bad" : "text-acc-ink"}`}>
                  {card.trendPct !== 0 && <span aria-hidden>{(card.trendPct ?? 0) > 0 ? "▲" : "▼"} </span>}
                  {trend}
                </span>
              )}
            </div>
          </div>
          {card.history.length >= 2 && (
            <div className="w-20 shrink-0">
              <TrendSpark
                points={card.history}
                tone={(card.trendPct ?? 0) < 0 ? "down" : "up"}
                label={`${card.history.length} months of AI search volume, from ${formatNumber(card.history[0])} to ${formatNumber(card.history[last])} a month`}
              />
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <span className="rn-tag">{intentText(card)}</span>
          <span className="rn-tag">{card.wordCount} words</span>
        </div>
        <Difficulty card={card} />
      </div>
    </li>
  );
}

export function PromptCards({ categories, picked, onPick }: { categories: readonly PromptCategory[]; picked: string | null; onPick: (row: Row) => void }) {
  return (
    <div className="flex flex-col gap-5">
      {categories.map((category) => {
        const Icon = CATEGORY_ICON[category.name] ?? Hash;
        return (
          <section key={category.name} aria-label={category.name} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
              <div className="flex min-w-0 items-center gap-2.5">
                <Icon aria-hidden className="size-4 shrink-0 text-ink2" />
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 text-[13px] leading-[18px] font-semibold text-ink">
                    {category.name} <span className="rn-tag font-normal">{category.count}</span>
                  </h2>
                  {category.description && <p className="text-[11px] leading-4 text-ink2">{category.description}</p>}
                </div>
              </div>
              <span className="text-ink2">
                <span className="font-semibold text-ink">{compactNumber(category.totalAiVolume)}</span> AI vol
              </span>
            </div>
            <ul className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(235px,100%),1fr))]">
              {rowsOf([category]).map((row) => (
                <PromptTile key={row.key} row={row} on={row.key === picked} onPick={onPick} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
