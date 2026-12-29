"use client";

import Link from "next/link";
import { ArrowDown, ArrowUp, Sparkle } from "lucide-react";
import type { InsightCard as Insight } from "@/lib/gsc/insights/types";
import { Skeleton } from "@/components/settings/ui";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { PeriodSpark } from "./PeriodChart";
import { KIND_LABEL, KIND_TONE, causeLabel, changeParts, changeView, showCoverage, sparkLabel, type ChangeView, type KindTone } from "./home";

/**
 * One box of the AI Insights ticker: what kind of news it is, about which keyword or page, how
 * far it moved (an arrow and a sign next to the numbers, so it reads without colour), the last
 * eight weeks as a sparkline, the one line the AI wrote from those numbers, a link to the full
 * list, and "Ask AI", which puts the card's question in the prompt box without sending it.
 *
 * With `onSelect`, the subject is a button that shows the card in the details panel. Everything
 * else works the same without it.
 *
 * Every box has the same anatomy and the bottom row is pushed down, so a row of boxes lines up
 * whatever each one has to say. InsightCardSkeleton is the same box with the same heights, so the
 * grid doesn't jump when the cards arrive.
 *
 * The AI writes the line and the research suggestion, and a keyword is whatever somebody searched
 * for, so any site they name is `untrusted`: it shows only an icon the app already has.
 */

const MARK: Record<KindTone, StatusTone> = { good: "ok", bad: "bad", warn: "mid", neutral: "off" };

/** The card's kind as a shape and a word. */
export function KindMark({ kind }: { kind: Insight["kind"] }) {
  return <StatusMark tone={MARK[KIND_TONE[kind] ?? "neutral"]}>{KIND_LABEL[kind] ?? "Insight"}</StatusMark>;
}

const SHELL = "flex h-full min-h-[11.375rem] min-w-0 flex-col rounded-lg border px-3.5 pt-2.5 pb-3 text-xs";

export function Delta({ view }: { view: ChangeView }) {
  if (view.direction === "new") {
    return (
      <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-acc-ink">
        <Sparkle className="h-3 w-3" aria-hidden />
        New
      </span>
    );
  }
  const Icon = view.direction === "up" ? ArrowUp : view.direction === "down" ? ArrowDown : null;
  const tone = view.good === null ? "text-ink" : view.good ? "text-acc-ink" : "text-danger";
  return (
    <span title={view.label} className={`inline-flex shrink-0 items-center gap-0.5 font-semibold tabular-nums ${tone}`}>
      {Icon && <Icon className="h-3 w-3" aria-hidden />}
      <span aria-hidden>{view.delta}</span>
      <span className="sr-only">{view.label}</span>
    </span>
  );
}

/** "+ 80 more", linked to the full list when there is one. */
export function MoreLink({ card }: { card: Insight }) {
  const more = card.more && card.more > 0 ? card.more : 0;
  if (!more) return null;
  const text = `+ ${more.toLocaleString("en-US")} more`;
  return card.href ? (
    <Link href={card.href} className="shrink-0 rounded-sm text-[11px] text-acc-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc">
      {text}
    </Link>
  ) : (
    <span className="shrink-0 text-[11px] text-ink2">{text}</span>
  );
}

export function InsightCard({
  card,
  onAsk,
  selected = false,
  onSelect,
}: {
  card: Insight;
  onAsk: (prompt: string) => void;
  /** Shown in the details panel. */
  selected?: boolean;
  onSelect?: () => void;
}) {
  const label = KIND_LABEL[card.kind] ?? "Insight";
  const research = card.kind === "research";
  const delta = changeView(card.kind, card.change);
  const parts = changeParts(card.change?.text);
  const cause = causeLabel(card.kind, card.cause);
  // Nothing to draw before there are two days of it. A new keyword or page already says "New"
  // next to its numbers.
  const showSpark = !research && (card.series?.length ?? 0) >= 2;
  const subject = <SiteText untrusted>{card.subject}</SiteText>;

  return (
    <article aria-label={`${label}: ${card.subject}`} data-picked={selected || undefined} className={`${SHELL} ${selected ? "border-acc bg-tint" : "border-line bg-panel"}`}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <KindMark kind={card.kind} />
        <MoreLink card={card} />
      </div>

      {/* The subject gets the full width: it is what the user scans the row for. */}
      <h3
        title={research ? card.subject : (card.url ?? card.subject)}
        className={`mt-1.5 ${research ? "line-clamp-3" : "truncate"} text-[13px] leading-5 font-semibold text-ink`}
      >
        {onSelect ? (
          <button
            type="button"
            aria-pressed={selected}
            onClick={onSelect}
            className="max-w-full cursor-pointer truncate rounded-sm text-left hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc data-[wrap]:whitespace-normal"
            data-wrap={research ? "" : undefined}
          >
            {subject}
          </button>
        ) : (
          subject
        )}
      </h3>
      {(parts || delta || showSpark) && (
        <div className="mt-1 flex h-[34px] min-w-0 items-center gap-3">
          {/* Two lines: the change itself next to its arrow, then the engine's other facts. Each
              line truncates whole; the full text is the title. */}
          <div title={card.change?.text} className="min-w-0 flex-1 text-xs leading-4 tabular-nums">
            {(delta || parts) && (
              <p className="flex min-w-0 items-center gap-1.5">
                {delta && <Delta view={delta} />}
                {parts && <span className="truncate text-ink">{parts.head}</span>}
              </p>
            )}
            {parts?.rest && <p className="truncate text-[11px] text-ink2">{parts.rest}</p>}
          </div>
          {showSpark && (
            <PeriodSpark points={card.series ?? []} invert={card.seriesMetric === "position"} label={sparkLabel(card)} className="h-8 w-[88px] shrink-0" />
          )}
        </div>
      )}

      {showCoverage(card) && (
        <p title={card.coverageState} className="mt-1 truncate text-[11px] text-ink2">
          Google says: {card.coverageState}
        </p>
      )}
      {card.line && (
        <p title={card.line} className="mt-1.5 line-clamp-2 leading-[17px] text-ink2">
          <SiteText untrusted>{card.line}</SiteText>
        </p>
      )}

      <div className="mt-auto flex min-w-0 items-center justify-between gap-2 pt-2">
        {cause ? <span className="rn-tag min-w-0 truncate">{cause}</span> : <span />}
        <button
          type="button"
          onClick={() => onAsk(card.askPrompt)}
          aria-label={`Ask AI about ${research ? "this" : `“${card.subject}”`} (fills the box above)`}
          className="rn-btn rn-btn-sm"
        >
          Ask AI
        </button>
      </div>
    </article>
  );
}

/** The loading stand-in: the same box and the same line heights as InsightCard. */
export function InsightCardSkeleton() {
  return (
    <div aria-hidden className={`${SHELL} border-line bg-panel`}>
      <div className="flex h-[18px] items-center">
        <Skeleton className="h-3 w-24" />
      </div>
      <div className="mt-1.5 flex h-5 items-center">
        <Skeleton className="h-3.5 w-3/4" />
      </div>
      <div className="mt-1 flex h-[34px] items-center gap-3">
        <Skeleton className="h-3 flex-1" />
        <Skeleton className="h-8 w-[88px]" />
      </div>
      <div className="mt-1.5 space-y-1.5">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-2/3" />
      </div>
      <div className="mt-auto flex justify-end pt-2">
        <Skeleton className="h-7 w-16" />
      </div>
    </div>
  );
}
