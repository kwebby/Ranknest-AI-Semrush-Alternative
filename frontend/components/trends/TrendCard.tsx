"use client";

import type { TrendItem } from "@/lib/trends/types";
import type { RowActionItem } from "@/components/actions/actionItems";
import { SiteText } from "@/components/v2/SiteIcon";
import { ItemActions, ItemTitle, Picture, Publisher, isPicked, itemKey, type Picking } from "./parts";
import { timeAgo } from "./timeAgo";
import { WhyPopular } from "./WhyPopular";

/** A trending search as a card: in the Cards layout, and in All's Trends column (without its picture). */
export function TrendCard({
  item,
  country,
  onAnalyze,
  actionItem,
  lane = false,
  selected,
  onSelect,
}: Picking & {
  item: TrendItem;
  country: string;
  onAnalyze: (item: TrendItem) => void;
  actionItem: () => RowActionItem;
  lane?: boolean;
}) {
  const published = timeAgo(item.publishedAt);
  const on = isPicked(item, selected);

  return (
    <article data-key={itemKey(item)} className={`group flex flex-col overflow-hidden rounded-lg border text-xs ${on ? "border-acc bg-tint" : lane ? "border-line bg-sunk" : "border-line bg-panel"}`}>
      {!lane && <Picture src={item.image} className="h-28 w-full" fallback={null} />}
      <div className="flex flex-1 flex-col gap-1.5 px-3 py-2.5">
        {(item.metric || published) && (
          <div className="flex items-center justify-between gap-2 text-[11px] text-ink2">
            {item.metric ? <span className="rn-tag min-w-0 truncate tabular-nums">{item.metric}</span> : <span />}
            {published && <span className="shrink-0">{published}</span>}
          </div>
        )}
        <ItemTitle item={item} selected={selected} onSelect={onSelect} className="line-clamp-3 text-[13px] leading-[18px] font-semibold" />
        {item.subtitle && (
          <div className="flex min-w-0 text-[11px] text-ink2">
            <Publisher name={item.subtitle} url={item.related?.[0]?.url ?? item.url} />
          </div>
        )}
        {item.snippet && (
          <p className="line-clamp-2 leading-[17px] text-ink2">
            <SiteText untrusted>{item.snippet}</SiteText>
          </p>
        )}
        <WhyPopular item={item} country={country} />
        <div className="mt-auto">
          <ItemActions item={item} onAnalyze={onAnalyze} actionItem={actionItem} />
        </div>
      </div>
    </article>
  );
}
