"use client";

import type { InsightCard as Insight } from "@/lib/gsc/insights/types";
import { SiteText } from "@/components/v2/SiteIcon";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { Delta, InsightCard, KindMark, MoreLink } from "./InsightCard";
import { PeriodChart, PeriodKey } from "./PeriodChart";
import { BOARD, KIND_LABEL, cardKey, causeLabel, changeParts, changeView, sparkLabel } from "./home";

/**
 * The Overview's two extra views of the same insight cards. Neither loads anything.
 *
 *  - InsightBoard: 320 px columns by what to do about each card, with the next items of its kind.
 *  - InsightLines: each card's eight weeks as a chart with an axis, over one table of every card.
 */

interface ViewProps {
  cards: Insight[];
  selected: string | null;
  onSelect?: (key: string) => void;
  onAsk: (prompt: string) => void;
}

export function InsightBoard({ cards, selected, onSelect, onAsk }: ViewProps) {
  return (
    <div
      role="group"
      aria-label="Insights by what to do"
      tabIndex={0}
      className="flex min-h-60 flex-1 gap-3 overflow-x-auto rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
    >
      {BOARD.map((lane) => {
        const list = cards.filter((c) => lane.kinds.includes(c.kind));
        const count = list.reduce((sum, c) => sum + (c.more ?? 0) + 1, 0);
        return (
          <section key={lane.label} aria-label={lane.label} className="flex w-80 shrink-0 flex-col overflow-clip rounded-lg border border-line bg-panel">
            <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
              <div className="min-w-0 flex-1">
                <h3 className="text-xs leading-4 font-semibold text-ink">{lane.label}</h3>
                <p className="text-[11px] leading-4 text-ink2">{lane.why}</p>
              </div>
              <span className="text-[11px] text-ink2">{count.toLocaleString("en-US")}</span>
            </header>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5">
              {list.length === 0 && <p className="py-6 text-center text-xs text-ink2">Nothing here today.</p>}
              {list.map((card) => {
                const also = (card.top ?? []).filter((t) => t.subject !== card.subject);
                return (
                  <div key={cardKey(card)} className="shrink-0">
                    {/* A card fills its box, so it needs one of its own: sharing this one, it would cover the list. */}
                    <div className="grid">
                      <InsightCard card={card} onAsk={onAsk} selected={selected === cardKey(card)} onSelect={onSelect && (() => onSelect(cardKey(card)))} />
                    </div>
                    {also.length > 0 && (
                      <ul aria-label={`More: ${KIND_LABEL[card.kind]}`} className="mt-1 flex flex-col gap-1 px-3.5 py-1.5 text-xs">
                        {also.map((item) => (
                          <li key={item.subject} title={item.change.text} className="flex min-w-0 items-center justify-between gap-2">
                            <span className="min-w-0 truncate text-ink">
                              <SiteText untrusted>{item.subject}</SiteText>
                            </span>
                            <span className="shrink-0 tabular-nums text-ink2">{changeParts(item.change.text)?.head}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

const UNIT = { clicks: "clicks", impressions: "impressions", position: "average position", count: "pages not indexed" } as const;

const SORT: SortColumns<Insight> = {
  kind: (c) => KIND_LABEL[c.kind] ?? "",
  subject: (c) => c.subject,
  // Biggest move first, whichever way it went.
  change: (c) => (c.change ? Math.abs(c.change.to - (c.change.from ?? 0)) : null),
  why: (c) => causeLabel(c.kind, c.cause),
};

export function InsightLines({ cards, selected, onSelect, onAsk, through }: ViewProps & { through?: string | null }) {
  const charted = cards.filter((c) => c.kind !== "research" && (c.series?.length ?? 0) >= 2);
  const sort = useTableSort(cards, SORT);

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-3">
        {charted.map((card) => {
          const key = cardKey(card);
          const on = key === selected;
          const metric = card.seriesMetric ?? (card.change?.metric === "pages" ? "count" : card.change?.metric) ?? "clicks";
          const delta = changeView(card.kind, card.change);
          return (
            <section key={key} aria-label={card.subject} className={`flex min-w-0 flex-col gap-3 rounded-lg border bg-panel px-4 py-3.5 text-xs ${on ? "border-acc" : "border-line"}`}>
              <div className="flex min-w-0 items-center justify-between gap-3">
                <button
                  type="button"
                  aria-pressed={on}
                  title={card.url ?? card.subject}
                  onClick={() => onSelect?.(key)}
                  className="min-w-0 cursor-pointer truncate rounded-sm text-left text-[13px] leading-5 font-semibold text-ink hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
                >
                  <SiteText untrusted>{card.subject}</SiteText>
                </button>
                <span className="shrink-0">
                  <KindMark kind={card.kind} />
                </span>
              </div>
              <PeriodChart points={card.series ?? []} invert={metric === "position"} label={sparkLabel(card)} unit={UNIT[metric]} through={through} />
              <p className="flex min-w-0 items-center gap-1.5">
                {delta && <Delta view={delta} />}
                <span className="truncate tabular-nums text-ink2" title={card.change?.text}>
                  {card.change?.text}
                </span>
              </p>
            </section>
          );
        })}
      </div>
      <PeriodKey through={through} />

      <div className="overflow-hidden rounded-lg border border-line bg-panel">
        <div className="overflow-x-auto">
          <table className="rn-tbl min-w-[640px]">
            <thead>
              <tr>
                <SortableTh sort={sort} col="kind">Insight</SortableTh>
                <SortableTh sort={sort} col="subject">Subject</SortableTh>
                <SortableTh sort={sort} col="change">Change</SortableTh>
                <SortableTh sort={sort} col="why">Why</SortableTh>
                <th scope="col">More of this kind</th>
                <th scope="col" className="text-right">Ask AI</th>
              </tr>
            </thead>
            <tbody>
              {sort.rows.map((card) => {
                const key = cardKey(card);
                return (
                  <tr key={key} className={key === selected ? "[&>td]:bg-tint" : undefined}>
                    <td className="whitespace-nowrap">
                      <KindMark kind={card.kind} />
                    </td>
                    <td className="max-w-[320px]">
                      <button
                        type="button"
                        aria-pressed={key === selected}
                        onClick={() => onSelect?.(key)}
                        className="cursor-pointer rounded-sm text-left hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
                      >
                        <SiteText untrusted>{card.subject}</SiteText>
                      </button>
                    </td>
                    <td className="whitespace-nowrap tabular-nums">{card.change?.text ?? "—"}</td>
                    <td className="whitespace-nowrap text-ink2">{causeLabel(card.kind, card.cause) ?? "—"}</td>
                    <td className="whitespace-nowrap">{card.more ? <MoreLink card={card} /> : <span className="text-ink2">—</span>}</td>
                    <td className="text-right">
                      <button type="button" onClick={() => onAsk(card.askPrompt)} aria-label={`Ask AI about ${card.kind === "research" ? "this" : `“${card.subject}”`} (fills the box above)`} className="rn-btn rn-btn-sm">
                        Ask AI
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
