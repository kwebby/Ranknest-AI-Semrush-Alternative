"use client";

import { useEffect, useMemo, type ReactNode } from "react";
import Link from "next/link";
import { Link2, RefreshCw } from "lucide-react";
import type { InsightCard as Insight } from "@/lib/gsc/insights/types";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Delayed } from "@/components/settings/ui";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { timeAgo } from "@/lib/gsc/hooks";
import { usePageContextProvider } from "@/components/aichat/pageContext";
import { InsightCard, InsightCardSkeleton } from "./InsightCard";
import { InsightBoard, InsightLines } from "./InsightViews";
import { PeriodKey } from "./PeriodChart";
import { useInsights } from "./hooks";
import { KIND_LABEL, cardKey, dayLabel, propertyName, stageLabel, tickerView, type InsightLayout, type TickerView } from "./home";

/**
 * AI Insights: what changed on the header's property, as a static grid of boxes (declining and
 * increasing keywords, new keywords and pages, new pages Google hasn't indexed, and one thing to
 * research next). Static on purpose: a scrolling marquee can't be read and never stops moving.
 *
 * It always says which day the data runs to, because Search Console lags two or three days and
 * "today's insights" would otherwise read as today's traffic. While the server works out newer
 * cards, the stored ones stay on screen with a quiet "Updating…" next to the date; only the very
 * first computation for a property shows placeholders, and only until its first cards are stored
 * (the trend lines and AI notes fill in after them).
 *
 * The cards can also be shown as a board (by what to do) or as larger trend lines with a table
 * (InsightViews). Those use the same cards, and every other state looks the same in all three.
 *
 * The grid fits as many 270 px boxes across as there is room for: three at 1440, two at the 980px
 * minimum.
 */

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(270px,100%),1fr))] gap-3";

const NO_CARDS: Insight[] = [];

/** What the Overview's details panel needs to know about the cards on screen. */
export interface ShownInsights {
  cards: Insight[];
  site: string | null;
}

/** How the cards are shown, and which one is selected. All optional: without it, it's the plain grid. */
interface CardView {
  layout?: InsightLayout;
  /** The selected card (cardKey). */
  selected?: string | null;
  onSelect?: (key: string) => void;
  /** The last day of data (YYYY-MM-DD). */
  through?: string | null;
}

function Skeletons() {
  return (
    <div className={GRID}>
      {Array.from({ length: 6 }, (_, i) => (
        <InsightCardSkeleton key={i} />
      ))}
    </div>
  );
}

/** A plain panel for the states with nothing to show: what is missing and the one way on. */
function Notice({ title, detail, extra, action }: { title: string; detail?: string; extra?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-line bg-panel px-5 py-8 text-center text-xs text-ink2">
      <p className="font-semibold text-ink">{title}</p>
      {detail && (
        <p className="max-w-[60ch] leading-[18px]">
          <SiteText>{detail}</SiteText>
        </p>
      )}
      {extra}
      {action && <div className="mt-1 flex justify-center">{action}</div>}
    </div>
  );
}

/** The cards themselves, in the view that was picked. */
function Cards({ cards, onAsk, layout = "home", selected = null, onSelect, through }: CardView & { cards: Insight[]; onAsk: (prompt: string) => void }) {
  if (layout === "board") return <InsightBoard cards={cards} selected={selected} onSelect={onSelect} onAsk={onAsk} />;
  if (layout === "lines") return <InsightLines cards={cards} selected={selected} onSelect={onSelect} onAsk={onAsk} through={through} />;
  return (
    <>
      <div className={GRID}>
        {cards.map((card, i) => (
          <InsightCard
            key={`${card.kind}-${i}`}
            card={card}
            onAsk={onAsk}
            selected={selected === cardKey(card)}
            onSelect={onSelect && (() => onSelect(cardKey(card)))}
          />
        ))}
      </div>
      <PeriodKey through={through} className="mt-2.5" />
    </>
  );
}

const CONNECT_DETAIL =
  "Insights compare your last 28 days with the 28 before: keywords you're losing and gaining, new keywords and pages, and new pages Google hasn't indexed.";

/** "14:32": when the ticker checks again by itself. A time of day, so the words never go stale. */
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function TickerBody({
  view,
  site,
  stage,
  busy = false,
  recheckAt = null,
  onAsk,
  onRetry,
  ...cardView
}: CardView & {
  view: TickerView;
  site: string | null;
  /** What the recompute is doing now, e.g. "Drawing the trend lines". */
  stage: string | null;
  /** A retry is under way: the button says so and can't be pressed again. */
  busy?: boolean;
  /** When the ticker checks again by itself after an engine failure (epoch ms). */
  recheckAt?: number | null;
  onAsk: (prompt: string) => void;
  onRetry: () => void;
}) {
  switch (view.view) {
    case "loading":
      return (
        <Delayed>
          <Skeletons />
        </Delayed>
      );
    case "computing":
      return (
        <>
          <p role="status" className="mb-3 text-xs text-ink2">
            Working out today&apos;s insights for <SiteText>{site ?? "this property"}</SiteText>. The first time can take up to a minute.
            {stage && <span className="font-semibold text-ink"> {stage}…</span>}
          </p>
          <Skeletons />
        </>
      );
    case "connect":
      return (
        <Notice
          title="Connect Search Console to see what changed"
          detail={view.message ?? CONNECT_DETAIL}
          action={
            <Link href="/properties" className="rn-btn rn-btn-pri">
              <Link2 aria-hidden /> Connect Search Console
            </Link>
          }
        />
      );
    case "choose":
      return (
        <Notice
          title="No property selected"
          detail="Pick a property with the picker at the top of the sidebar, and its insights show here."
          action={
            <Link href="/properties" className="rn-btn">
              <Link2 aria-hidden /> Manage properties
            </Link>
          }
        />
      );
    case "demo":
      return (
        <Notice
          title="Insights are hidden for demo data"
          detail="They would describe a made-up site. Connect Search Console and they describe yours."
          action={
            <Link href="/properties" className="rn-btn rn-btn-pri">
              <Link2 aria-hidden /> Connect Search Console
            </Link>
          }
        />
      );
    case "quiet": {
      // The engine's research suggestion, when it sent one, is the thing to look at next; its
      // prompt carries the property's numbers as quoted data, so Ask AI uses it as it stands.
      const { research } = view;
      return (
        <Notice
          title="Nothing moved enough to call out"
          detail={`No keyword or page on ${site ?? "this property"} changed much between the last 28 days and the 28 before.`}
          extra={
            research && (
              <p title={research.subject} className="line-clamp-2 max-w-[60ch] leading-[18px] text-ink">
                <span className="font-semibold">Worth a look next:</span> <SiteText untrusted>{research.subject}</SiteText>
              </p>
            )
          }
          action={
            <button
              type="button"
              onClick={() =>
                onAsk(
                  research?.askPrompt ??
                    `Nothing big moved on ${site ?? "my site"} in the last 28 days. What should I look into next to grow its search traffic?`,
                )
              }
              className="rn-btn"
            >
              {research ? "Ask AI about it" : "Ask AI what to look at next"}
            </button>
          }
        />
      );
    }
    case "failed": {
      // The server waits ten minutes after a failed recompute before it asks Google again, so a
      // button pressed in that time only gets the same error back: while the ticker is going to
      // check by itself, it says when instead of offering one.
      const waiting = view.cause === "engine" && recheckAt !== null;
      return (
        <>
          <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs text-ink">
            <StatusMark tone="bad">{view.cause === "slow" ? "Still working" : view.cards.length > 0 ? "Not updated" : "Couldn't load"}</StatusMark>
            <span className="min-w-[240px] flex-1">
              {view.message}
              {view.cards.length > 0 && " These are the last ones that worked out."}
              {waiting && ` It checks again by itself at ${clock(recheckAt)}.`}
            </span>
            {!waiting && (
              <button type="button" onClick={onRetry} disabled={busy} className="rn-btn rn-btn-sm">
                <RefreshCw className={busy ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden />
                {busy ? "Checking…" : view.cause === "engine" ? "Check again" : "Try again"}
              </button>
            )}
          </div>
          {view.cards.length > 0 && (
            <div className={cardView.layout === "board" ? "mt-3 flex min-h-60 flex-1 flex-col" : "mt-3"}>
              <Cards cards={view.cards} onAsk={onAsk} {...cardView} />
            </div>
          )}
        </>
      );
    }
    case "cards":
      return <Cards cards={view.cards} onAsk={onAsk} {...cardView} />;
  }
}

export function InsightsTicker({
  onAsk,
  onShown,
  layout = "home",
  selected,
  onSelect,
}: Omit<CardView, "through"> & {
  onAsk: (prompt: string) => void;
  /** Told which cards are on screen, and only when they change. Pass a function that doesn't change. */
  onShown?: (shown: ShownInsights) => void;
}) {
  const { selected: property, connected, loading: propertiesLoading } = useProperty();
  const siteUrl = property?.siteUrl ?? null;
  const { data, loading, failed, slow, stage, recheckAt, retry } = useInsights(siteUrl);
  // Kept while nothing it depends on changes: onShown below makes the page render again, and a new
  // view on every render would tell it again, forever.
  const view = useMemo(
    () => tickerView({ propertiesLoading, connected, siteUrl, response: data, loading, failed, slow }),
    [propertiesLoading, connected, siteUrl, data, loading, failed, slow],
  );
  const site = propertyName(property);
  const cards = view.view === "cards" || view.view === "failed" ? view.cards : NO_CARDS;

  useEffect(() => {
    onShown?.({ cards, site });
  }, [onShown, cards, site]);

  // Dates only beside cards worked out from this property's data: useInsights drops the previous
  // property's answer on a switch, and demo data's dates describe a site that doesn't exist.
  const dated = view.view === "cards" || view.view === "quiet" || (view.view === "failed" && view.cards.length > 0);
  const through = dated && data ? dayLabel(data.dataThrough) : null;
  const updating = view.view === "cards" && view.updating;

  // "Include this page": the cards on screen, as the user reads them — offered to AI chat
  // only when the user turns the chip on (components/aichat/pageContext.ts).
  usePageContextProvider(() => {
    const cards = view.view === "cards" || view.view === "failed" ? view.cards : view.view === "quiet" && view.research ? [view.research] : [];
    if (!cards.length) return null;
    return {
      href: "/dashboard",
      title: `AI Insights · ${site ?? "this property"}`,
      facts: [
        ["Property", site ?? ""],
        ["Data through", through ?? ""],
        ["Compares", "the last 28 days with the 28 before"],
      ],
      table: {
        columns: ["Insight", "Subject", "Change", "Note", "More of this kind"],
        rows: cards.map((c) => [KIND_LABEL[c.kind] ?? "Insight", c.subject, c.change?.text ?? "", c.line ?? "", c.more ?? 0]),
      },
    };
  }, [view, site, through]);

  return (
    <section aria-labelledby="ai-insights" className={layout === "board" ? "flex min-h-72 flex-1 flex-col" : "shrink-0"}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="ai-insights" className="text-xs leading-4 font-semibold text-ink">
          AI Insights
        </h2>
        <p className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] leading-4 text-ink2">
          {/* Always mounted, so a screen reader hears "Updating…" arrive rather than a region appear. */}
          <span role="status" title={updating ? (stageLabel(stage) ?? undefined) : undefined} className={updating ? "inline-flex items-center gap-1 font-medium text-ink" : "sr-only"}>
            {updating && (
              <>
                <RefreshCw className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden />
                Updating…
              </>
            )}
          </span>
          <span title="Search Console lags two or three days; the cards compare the 28 days up to this day with the 28 before.">Data through {through ?? "—"}</span>
          {dated && data?.computedAt && <span>Worked out {timeAgo(data.computedAt)}</span>}
        </p>
      </div>
      <TickerBody
        view={view}
        site={site}
        stage={stageLabel(stage)}
        busy={loading}
        recheckAt={recheckAt}
        onAsk={onAsk}
        onRetry={retry}
        layout={layout}
        selected={selected}
        onSelect={onSelect}
        through={dated ? data?.dataThrough : null}
      />
    </section>
  );
}
