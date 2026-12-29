"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, CirclePlay, Crown, ExternalLink, ShoppingBag, Star } from "lucide-react";
import type { SerpEngineKey, SerpReport, SerpRow } from "@/lib/serp/types";
import { Markdown, citationKey, type CitationSource } from "@/components/ui/Markdown";
import { RowActions } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { AiModeView } from "./AiModeView";
import { EngineIcon, engineLabel } from "./EngineIcon";
import { OpenLink, Pick, type Picked } from "./parts";
import { isOwn } from "./places";
import { Thumb } from "./Thumb";
import { useSiteOption } from "@/lib/geo/useSiteOption";

/**
 * The left-hand result list of the SERP Analyzer: AI answer, SERP feature chips, then
 * a paginated 10-per-page rank list. Row chrome changes per engine (video thumbnail,
 * product shot, favicon) because the same component renders all seven engines.
 *
 * Picking a result fills the page's details panel. A saved run's preview has no panel, so there a
 * result's title is a plain link, as it always was.
 */

export const PAGE_SIZE = 10;

const priceOf = (x: SerpRow["extra"]): string | null =>
  x.price != null ? `${x.currency && x.currency !== "USD" ? `${x.currency} ` : "$"}${x.price}` : null;

/** A result row for the row actions — the ranking site's title and snippet, so third-party. */
export function resultItem(engine: SerpEngineKey, keyword: string, row: SerpRow): RowActionItem {
  const x = row.extra;
  return {
    source: "SERP result",
    title: row.title || row.url,
    fields: [
      ["Search", keyword],
      ["Engine", engineLabel(engine)],
      ["Rank", row.rank],
      ["Site", x.websiteName || x.breadcrumb || row.domain],
      ["Channel", x.channel],
      ["Views", x.views],
      ["Duration", x.duration],
      ["Price", priceOf(x)],
      [
        "Rating",
        x.rating != null ? `${x.rating}${x.votes != null ? ` (${x.votes.toLocaleString()} ratings)` : ""}` : null,
      ],
      ["Amazon’s Choice", x.isAmazonChoice || null],
      ["Sponsored", x.sponsored || null],
    ],
    url: row.url,
    text: row.description,
    thirdParty: true,
  };
}

/** The same result for the details panel. */
export const pickResult = (report: SerpReport, row: SerpRow): Picked => ({
  id: `r:${row.rank}:${row.url}`,
  kind: report.engine === "ai_mode" ? "Cited source" : "Result",
  site: report.engine === "youtube" || report.engine === "amazon" ? null : row.domain,
  item: resultItem(report.engine, report.keyword, row),
});

function ResultRow({
  report,
  row,
  winner,
  own,
  picked,
  onPick,
}: {
  report: SerpReport;
  row: SerpRow;
  winner: boolean;
  own: boolean;
  picked?: string | null;
  onPick?: (picked: Picked) => void;
}) {
  const { engine } = report;
  const extra = row.extra;
  const title = row.title || row.url;
  const price = priceOf(extra);
  const pick = pickResult(report, row);
  const on = !!onPick && picked === pick.id;

  return (
    <li
      className={`group flex gap-3 border-t border-line px-4 py-3 first:border-t-0 max-sm:flex-wrap max-sm:gap-y-1 ${on ? "bg-tint" : onPick ? "hover:bg-sunk" : ""}`}
    >
      <span
        className={`flex size-[26px] shrink-0 items-center justify-center rounded-md border text-xs font-semibold ${winner ? "border-acc bg-tint text-ink" : "border-line2 text-ink2"}`}
      >
        {row.rank}
      </span>

      {engine === "youtube" && <Thumb src={extra.thumbnail} icon={<CirclePlay />} className="h-12 w-20" />}
      {engine === "amazon" && <Thumb src={extra.image} icon={<ShoppingBag />} fit="contain" className="size-14" />}
      {engine !== "youtube" && engine !== "amazon" && <SiteIcon site={row.domain} className="mt-[5px]" />}

      <div className="min-w-0 flex-1 text-xs">
        <div className="flex items-start gap-1">
          {onPick ? (
            <>
              <Pick on={on} onPick={() => onPick(pick)} className="font-medium text-ink">
                <span className="line-clamp-2">{title}</span>
              </Pick>
              <OpenLink url={row.url} />
            </>
          ) : (
            <a
              href={row.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-w-0 items-start gap-1 rounded-sm py-0.5 font-medium text-ink hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
            >
              <span className="line-clamp-2">{title}</span>
              <ExternalLink aria-hidden className="mt-0.5 size-3 shrink-0 text-ink2" />
            </a>
          )}
        </div>

        <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-ink2">
          <span className="min-w-0 truncate text-acc-ink">{extra.websiteName || extra.breadcrumb || row.domain}</span>
          {extra.channel && <span>{extra.channel}</span>}
          {extra.views != null && <span>{extra.views.toLocaleString()} views</span>}
          {extra.duration && <span>{extra.duration}</span>}
          {price && <span className="font-semibold text-ink">{price}</span>}
          {extra.rating != null && (
            <span className="inline-flex items-center gap-1" aria-label={`Rated ${extra.rating}${extra.votes != null ? `, ${extra.votes.toLocaleString()} ratings` : ""}`}>
              <Star aria-hidden className="size-3 fill-mid text-mid" />
              {extra.rating}
              {extra.votes != null && <span>({extra.votes.toLocaleString()})</span>}
            </span>
          )}
          {winner && (
            <span className="rn-tag">
              <Crown aria-hidden className="size-3 text-mid" /> Winner
            </span>
          )}
          {own && <span className="rn-tag border-acc text-acc-ink">Your site</span>}
          {extra.isAmazonChoice && <span className="rn-tag">Amazon’s Choice</span>}
          {extra.sponsored && <span className="rn-tag">Sponsored</span>}
        </div>

        {row.description && <p className="mt-1 line-clamp-2 leading-[18px] text-ink2">{row.description}</p>}
      </div>

      {/* Beside the result from sm up; on a phone its own line under it, so the title keeps its width. */}
      <RowActions item={() => pick.item} className="shrink-0 self-start max-sm:basis-full max-sm:justify-end" />
    </li>
  );
}

/** The engine's answer (Google AI Mode), or the text of an answer saved by an older version. */
export function SerpAnswer({ report, onFollowUp }: { report: SerpReport; onFollowUp?: (query: string) => void }) {
  /**
   * Citation hover cards need a title per cited URL. For ai_mode the mapped rows ARE the
   * AI answer's references, so the lookup comes free — no extra request.
   */
  const citationSources = useMemo(() => {
    const map = new Map<string, CitationSource>();
    for (const row of report.rows) {
      if (!row.url) continue;
      map.set(citationKey(row.url), {
        title: row.title,
        domain: row.domain,
        source: row.extra.websiteName,
      });
    }
    return map;
  }, [report.rows]);

  // Google AI Mode: the whole answer, block by block. An older saved run has only its text.
  if (report.aiMode) return <AiModeView answer={report.aiMode} keyword={report.keyword} device={report.device} onFollowUp={onFollowUp} />;
  if (!report.aiSummary) return null;
  return (
    <section className="border-b border-line">
      <div className="flex min-h-11 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <h3 className="flex items-center gap-2 text-xs font-semibold text-ink">
          <EngineIcon engine={report.engine} />
          {report.engine === "ai_mode" ? "Google AI Mode answer" : "AI summary answer"}
        </h3>
        <RowActions
          alwaysVisible
          className="-my-1.5 ml-auto"
          item={() => ({
            source: report.engine === "ai_mode" ? "Google AI Mode" : "AI summary answer",
            title: report.keyword,
            fields: [
              ["Search", report.keyword],
              ["Engine", engineLabel(report.engine)],
              ["Cited sources", report.rows.length || null],
            ],
            text: report.aiSummary,
            thirdParty: true,
          })}
        />
      </div>
      <div className="max-h-72 overflow-y-auto px-4 py-3">
        {/* An AI wrote this: no picture it names loads from the web. */}
        <Markdown text={report.aiSummary} citations={citationSources} compact images="local" />
      </div>
    </section>
  );
}

export function SerpResults({
  report,
  onFollowUp,
  answer = true,
  own = null,
  picked,
  onPick,
}: {
  report: SerpReport;
  onFollowUp?: (query: string) => void;
  /** False when the page draws the engine's answer and its features itself. */
  answer?: boolean;
  /** The user's own site, to mark its results. */
  own?: string | null;
  /** With `onPick`: the id of the picked result. */
  picked?: string | null;
  onPick?: (picked: Picked) => void;
}) {
  useSiteOption(own); // so "your site" agrees with the site's option to count its main domain
  const [page, setPage] = useState(0);
  const total = report.rows.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const visible = useMemo(
    () => report.rows.slice(PAGE_SIZE * current, PAGE_SIZE * current + PAGE_SIZE),
    [report.rows, current],
  );

  return (
    <div>
      {answer && <SerpAnswer report={report} onFollowUp={onFollowUp} />}

      {answer && report.features.length > 0 && (
        <div className="flex flex-wrap gap-1 border-b border-line px-4 py-2.5">
          {report.features.map((f) => (
            <span key={f} className="rn-tag">
              {f}
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-2 text-xs text-ink2">
        <span>
          {report.aiSummary || report.engine === "ai_mode" ? `Cited sources${total ? ` (${total})` : ""}` : `${total} results`}
          {report.totalResults ? ` · ~${report.totalResults.toLocaleString()} total` : ""}
        </span>
        {total > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <Crown aria-hidden className="size-3 text-mid" /> top 3 = winners
          </span>
        )}
      </div>

      {total === 0 ? (
        <p className="px-4 py-8 text-center text-xs text-ink2">
          {report.engine === "ai_mode" ? "The answer cites no sources." : "No results returned for this query."}
        </p>
      ) : (
        <>
          <ul>
            {visible.map((row, i) => (
              <ResultRow
                key={`${row.url}-${i}`}
                report={report}
                row={row}
                winner={row.rank <= 3}
                own={isOwn(row.domain, own)}
                picked={picked}
                onPick={onPick}
              />
            ))}
          </ul>

          {pages > 1 && (
            <div className="flex items-center justify-center gap-3 border-t border-line px-4 py-2 text-xs">
              <button type="button" onClick={() => setPage(Math.max(0, current - 1))} disabled={current === 0} className="rn-btn rn-btn-sm">
                <ChevronLeft aria-hidden /> Prev
              </button>
              <span className="text-ink2">
                Page {current + 1} / {pages}
              </span>
              <button
                type="button"
                onClick={() => setPage(Math.min(pages - 1, current + 1))}
                disabled={current >= pages - 1}
                className="rn-btn rn-btn-sm"
              >
                Next <ChevronRight aria-hidden />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
