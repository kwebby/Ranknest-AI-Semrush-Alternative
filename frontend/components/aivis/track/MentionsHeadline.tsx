"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, AtSign } from "lucide-react";
import { Figure, Figures } from "@/components/reports/kit";
import { LLM_MENTIONS_PRICE, usd } from "@/lib/dataforseo/prices";
import { FoundSplit, foundSplit } from "@/components/aivis/mentions/FoundSplit";
import { compact } from "@/lib/geo/aivis-demo";
import { ROW_CHOICES } from "@/lib/geo/mentions/plan";
import type { SavedReportInfo } from "@/lib/geo/mentions/types";
import { dateOf, fmt, linkCls } from "./ui";
import type { Track } from "./useTrack";

/**
 * The top of the Overview: the headline mention numbers whenever any exist, from the newest saved report
 * or from what "Get every mention" fetched, plus what the keyword checks found on top of them, linking to
 * the Mentions tab. With nothing on file, a calm line with the action and its price. Free (reads only),
 * and independent of the keyword checks: it shows with none at all. The checks' finds say how many cite
 * you and how many only name you: a cited answer is a mention even when it never names the brand.
 */

interface Headline {
  report: SavedReportInfo | null;
  stored: { rows: number; cited: number; pages: number; volume: number; mentions: number; lastAt: string | null };
  own: { total: number; totalCited?: number; fresh: number; freshCited?: number; database: boolean } | null;
}

/** What one platform's cheapest "Get every mention" costs, for the empty line: two searches and 100 rows. */
const FROM_PRICE = 2 * LLM_MENTIONS_PRICE.perRequest + ROW_CHOICES[0] * LLM_MENTIONS_PRICE.perRow;

const LINK = `inline-flex items-center gap-1 ${linkCls}`;

export function MentionsHeadline({ track }: { track: Track }) {
  const [data, setData] = useState<Headline | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const qs = track.qs({ view: "headline", run: "" });
  const hasSite = !!(track.property || track.target);
  useEffect(() => {
    if (!hasSite) return;
    let live = true;
    setData(null);
    setState("loading");
    fetch(`/api/geo/ai-visibility/mentions?${qs}`, { cache: "no-store" })
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!live) return;
        if (res.ok && json?.stored) setData(json as Headline);
        setState(res.ok && json ? "ready" : "failed");
      })
      .catch(() => live && setState("failed"));
    return () => {
      live = false;
    };
  }, [qs, hasSite]);

  if (!hasSite) return null;
  const href = track.href("/geo/ai-visibility/mentions", { tab: "prompts", run: "" });
  if (state === "failed")
    return (
      <p className="text-xs text-ink2" role="status">
        Your mention numbers could not be read just now.{" "}
        <Link href={href} className={linkCls}>
          Open Mentions
        </Link>
      </p>
    );
  if (state === "loading") return <div role="status" aria-label="Loading your mention numbers" className="h-[138px] animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />;
  if (!data) return null;

  const { report, stored, own } = data;
  const split = foundSplit(own);
  const more = split.total;
  const numbers = report
    ? { mentions: report.mentions, citations: report.citations, pages: report.citedPages, volume: report.audience }
    : stored.rows
      ? { mentions: stored.mentions, citations: stored.cited, pages: stored.pages, volume: stored.volume }
      : null;

  if (!numbers && !more)
    return (
      <section aria-label="Mentions" className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
        <AtSign aria-hidden className="size-4 text-ink3" />
        <p className="min-w-0 flex-[1_1_320px] text-ink2">No mentions on file for this site yet. Get them from the AI mentions database, from {usd(FROM_PRICE)} on one platform; it asks first.</p>
        <Link href={track.href("/geo/ai-visibility/mentions", { run: "" })} className={LINK}>
          Go to Mentions <ArrowRight aria-hidden className="size-3.5" />
        </Link>
      </section>
    );

  return (
    <section aria-labelledby="aivis-mentions" className="overflow-hidden rounded-lg border border-line bg-panel text-xs">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-1.5">
        <h2 id="aivis-mentions" className="font-semibold text-ink">
          Mentions
        </h2>
        <Link href={href} className={LINK}>
          See them in Mentions <ArrowRight aria-hidden className="size-3.5" />
        </Link>
      </div>
      {numbers && (
        <div className="[&>section]:rounded-none [&>section]:border-0">
          <Figures label="Mention numbers">
            <Figure label="Mentions" hint="Answers that name or cite you">{compact(numbers.mentions)}</Figure>
            <Figure label="Citations" hint="Answers with a link to your site">{compact(numbers.citations)}</Figure>
            <Figure label="Cited pages" hint="Your pages in those answers">{compact(numbers.pages)}</Figure>
            <Figure label="AI search volume" hint="DataForSEO's estimate">{compact(numbers.volume)}</Figure>
          </Figures>
        </div>
      )}
      <div className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 ${numbers ? "border-t border-line" : ""}`}>
        {more > 0 && (
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-ink">
              <b>{fmt(more)}</b> {numbers ? "more" : `mention${more === 1 ? "" : "s"}`} found by your keyword checks and searches
            </span>
            <FoundSplit {...split} className="text-ink2" />
          </span>
        )}
        {report ? (
          <span className="text-[11px] text-ink2">
            From your report of {dateOf(report.at)} ({report.brand}, {report.locationName}). AI search volume is DataForSEO&apos;s estimate.
          </span>
        ) : stored.rows && stored.lastAt ? (
          <span className="text-[11px] text-ink2">From the {fmt(stored.rows)} rows you fetched on {dateOf(stored.lastAt)}. AI search volume is DataForSEO&apos;s estimate.</span>
        ) : null}
      </div>
    </section>
  );
}
