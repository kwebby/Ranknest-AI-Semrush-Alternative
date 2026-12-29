"use client";

import type { ReactNode } from "react";
import { ExternalLink, Sparkles, X } from "lucide-react";
import type { TrendItem } from "@/lib/trends/types";
import type { FieldValue } from "./fields";
import { RowActions } from "@/components/actions/RowActions";
import { SiteText } from "@/components/v2/SiteIcon";
import { AuthorLink, ViewOnX } from "@/components/xmaster/XLinks";
import { FOCUS, Publisher, SourceLogo, safeHref } from "./parts";
import { detailFields } from "./fields";
import { trendActionItem, trendSourceLabel, type TrendContext } from "./trendActions";

/**
 * The details panel: everything the app knows about the picked item, from the same fields its row
 * actions use, so the two can't disagree. Nothing is loaded to show it.
 */

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-b border-line px-4 py-3 last:border-b-0">
      <h2 className="font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

export function TrendDetails({
  item,
  context,
  rank,
  onAnalyze,
  onClose,
}: {
  item: TrendItem;
  context: TrendContext;
  rank?: number;
  onAnalyze: (item: TrendItem) => void;
  onClose: () => void;
}) {
  const action = () => trendActionItem(item, context, rank);
  const fields: [string, FieldValue][] = detailFields(action());
  const related = item.related ?? [];
  return (
    <div className="text-xs">
      <section className="border-b border-line px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 text-[11px] text-ink2">
            <SourceLogo source={item.source} /> {trendSourceLabel(item)}
          </span>
          <button type="button" onClick={onClose} aria-label="Close this panel" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2">
            <X aria-hidden />
          </button>
        </div>
        <p className="text-[13px] leading-5 font-semibold whitespace-pre-line text-ink [overflow-wrap:anywhere]">
          {/* A post is shown whole, in its author's words. */}
          <SiteText untrusted>{(item.source === "x" && item.snippet) || item.title}</SiteText>
        </p>
      </section>

      <Section title="Details">
        <dl className="flex flex-col gap-2">
          {fields.map(([label, value]) => (
            <div key={label} className="flex min-w-0 justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
              <dt className="shrink-0 text-ink2">{label}</dt>
              <dd className="flex min-w-0 justify-end text-right text-ink tabular-nums [overflow-wrap:anywhere]">
                {label === "Publisher" ? (
                  <Publisher name={String(value)} url={item.url} />
                ) : (
                  <AuthorLink handle={item.source === "x" && label === "Author" ? item.subtitle : null}>
                    <span>{String(value)}</span>
                  </AuthorLink>
                )}
              </dd>
            </div>
          ))}
        </dl>
        {item.snippet && item.source !== "x" && (
          <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">
            <SiteText untrusted>{item.snippet}</SiteText>
          </p>
        )}
      </Section>

      {related.length > 0 && (
        <Section title="Why it's popular">
          <ul className="flex flex-col gap-1.5">
            {related.map((news, i) => (
              <li key={i} className="flex min-w-0 flex-col gap-0.5 rounded-md bg-raise px-2.5 py-2 leading-[17px]">
                <a href={safeHref(news.url)} target="_blank" rel="noopener noreferrer" className={`text-ink underline-offset-2 [overflow-wrap:anywhere] hover:text-acc-ink hover:underline ${FOCUS}`}>
                  <SiteText untrusted>{news.title}</SiteText>
                </a>
                <Publisher name={news.source} url={news.url} className="text-[11px] text-ink2" />
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Actions">
        <button type="button" onClick={() => onAnalyze(item)} className="rn-btn rn-btn-pri w-full">
          <Sparkles aria-hidden /> Analyze
        </button>
        {item.source === "x" && <ViewOnX url={item.url} />}
        {item.url && item.source !== "x" && (
          <a href={safeHref(item.url)} target="_blank" rel="noopener noreferrer" className="rn-btn w-full">
            <ExternalLink aria-hidden /> Open
          </a>
        )}
        <RowActions alwaysVisible size="md" className="-ml-2" item={action} />
      </Section>
    </div>
  );
}
