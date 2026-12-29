"use client";

import { useEffect, useState } from "react";
import type { TrendItem } from "@/lib/trends/types";
import { useCachedRun } from "@/lib/trends/useCachedRun";
import { SiteText } from "@/components/v2/SiteIcon";
import { Publisher, SourceLogo, TrendBusy, TrendEmpty, isPicked, itemKey, sourceLabel, type Picking } from "./parts";
import { stream } from "./extra";
import { timeAgo } from "./timeAgo";

/**
 * Everything the page already has, in one list, newest first: today's trending searches and each
 * source's saved run. It searches nothing, so it costs nothing.
 */

const PAGE = 20;
const DOT: Record<TrendItem["source"], string> = { trends: "var(--s1)", news: "var(--s2)", x: "var(--s3)", youtube: "var(--s4)", rss: "var(--s5)" };

function Tail({ item }: { item: TrendItem }) {
  if (item.source === "news" || item.source === "rss") return <Publisher name={item.subtitle} url={item.url} />;
  // A post always says whose it is.
  return <span className="truncate">{(item.source === "x" ? item.subtitle : item.metric ?? item.subtitle) ?? ""}</span>;
}

export function StreamView({ trends, loading, selected, onSelect }: Picking & { trends: TrendItem[]; loading: boolean }) {
  const news = useCachedRun("news");
  const x = useCachedRun("x");
  const youtube = useCachedRun("youtube");
  const rss = useCachedRun("rss");
  const [pages, setPages] = useState(1);
  // After mount, as the server's clock isn't the user's.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    void Promise.resolve().then(() => setNow(Date.now()));
  }, []);

  const reading = news.hydrating || x.hydrating || youtube.hydrating || rss.hydrating;
  const all = [...trends, ...news.items, ...x.items, ...youtube.items, ...rss.items];
  if (now === null || ((reading || loading) && all.length === 0)) return <TrendBusy label="Loading saved results" />;
  const { groups, hidden, undated } = stream(all, now, pages * PAGE);
  if (!groups.length) return <TrendEmpty>Nothing to show yet.</TrendEmpty>;

  return (
    <section aria-label="Everything, newest first" className="relative rounded-lg border border-line bg-panel pb-3 text-xs">
      <span aria-hidden className="absolute top-4 bottom-4 left-[80px] w-0.5 bg-line2" />
      {groups.map((group) => (
        <section key={group.label} aria-label={group.label}>
          <h2 className="relative px-4 pt-3.5 pb-1.5 pl-[104px] font-semibold text-ink">
            {group.label} <span className="font-normal text-ink2">{group.items.length}</span>
          </h2>
          <ul>
            {group.items.map((item) => {
              const on = isPicked(item, selected);
              return (
                <li key={itemKey(item)} data-key={itemKey(item)}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => onSelect?.(item)}
                    className={`relative grid w-full cursor-pointer grid-cols-[46px_18px_88px_minmax(0,1fr)_minmax(0,160px)] items-center gap-3 px-4 py-[7px] text-left hover:bg-raise focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "bg-tint hover:bg-tint" : ""}`}
                  >
                    <span className="text-right text-ink2">{timeAgo(item.publishedAt)}</span>
                    <span aria-hidden className="h-3 w-3 justify-self-center rounded-full border-2 border-panel" style={{ background: DOT[item.source] }} />
                    <span className="inline-flex items-center gap-1.5 text-ink2">
                      <SourceLogo source={item.source} /> {sourceLabel(item.source)}
                    </span>
                    <span className="truncate text-ink" title={item.title}>
                      <SiteText untrusted>{item.title}</SiteText>
                    </span>
                    <span className="flex min-w-0 justify-end text-ink2">
                      <Tail item={item} />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {(hidden > 0 || undated > 0) && (
        <div className="relative flex flex-wrap items-center gap-3 px-4 pt-3 pl-[104px] text-[11px] text-ink2">
          {hidden > 0 && (
            <button type="button" onClick={() => setPages((p) => p + 1)} className="rn-btn rn-btn-sm">
              Show older ({hidden.toLocaleString("en-US")} more)
            </button>
          )}
          {undated > 0 && <span>{undated.toLocaleString("en-US")} without an exact date aren&apos;t shown here. They&apos;re in All.</span>}
        </div>
      )}
    </section>
  );
}
