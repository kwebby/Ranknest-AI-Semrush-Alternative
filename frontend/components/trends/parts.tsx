"use client";

import { useState, type ReactNode } from "react";
import { ExternalLink, Info, LoaderCircle, Maximize2, Rss, SlidersHorizontal, Sparkles } from "lucide-react";
import type { TrendItem, TrendSource } from "@/lib/trends/types";
import type { RowActionItem } from "@/components/actions/actionItems";
import { RowActions } from "@/components/actions/RowActions";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Site, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { siteHost } from "@/lib/site-icons/host";
import { trendPicture } from "./picture";
import { httpsUrl, trendActionItem } from "./trendActions";
import { SOURCES } from "./extra";

/**
 * What every Trends source shares: its logo, the title that selects an item, the actions on each
 * item, pictures that never come from another site, and the 320 px column used by "All" and RSS.
 *
 * Titles, posts and descriptions are other people's words, so a site they name is `untrusted`: only
 * an icon the app already has is shown. An item's own address (a story, a feed) isn't.
 */

export const FOCUS = "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

export const sourceLabel = (source: TrendSource): string => SOURCES.find((s) => s.key === source)?.label ?? source;

/** A source's official logo. RSS has none, so it gets an icon. */
export function SourceLogo({ source }: { source: TrendSource }) {
  if (source === "rss") return <Rss className="h-[15px] w-[15px] shrink-0" aria-hidden />;
  return <BrandIcon name={source === "x" || source === "youtube" ? source : "google"} size={18} showTitle={false} />;
}

/** How an item is picked to show in the details panel. */
export interface Picking {
  selected?: string | null;
  onSelect?: (item: TrendItem) => void;
}
/** Ids are only unique within a source. */
export const itemKey = (item: TrendItem): string => `${item.source}:${item.id}`;
export const isPicked = (item: TrendItem, selected: string | null | undefined): boolean => selected === itemKey(item);

/** An item's title. It shows the item in the details panel; every item also has Open. */
export function ItemTitle({ item, selected, onSelect, text, className = "" }: Picking & { item: TrendItem; text?: string; className?: string }) {
  const words = <SiteText untrusted>{text ?? item.title}</SiteText>;
  if (!onSelect) return <span className={`text-ink ${className}`}>{words}</span>;
  return (
    <button type="button" aria-pressed={isPicked(item, selected)} onClick={() => onSelect(item)} className={`cursor-pointer text-left text-ink [overflow-wrap:anywhere] hover:text-acc-ink ${FOCUS} ${className}`}>
      {words}
    </button>
  );
}

export function OpenLink({ item, className = "" }: { item: TrendItem; className?: string }) {
  const href = safeHref(item.url);
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title="Open" aria-label={`Open: ${item.title}`} className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink2 hover:bg-raise hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${className}`}>
      <ExternalLink className="h-3.5 w-3.5" aria-hidden />
    </a>
  );
}

/** Analyze, Open, and the row actions (notes, copy, Ask AI). Analyze uses the user's AI, only when pressed. */
export function ItemActions({ item, onAnalyze, actionItem, before }: { item: TrendItem; onAnalyze: (item: TrendItem) => void; actionItem?: () => RowActionItem; before?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        {before}
        <button type="button" onClick={() => onAnalyze(item)} aria-label={`Analyze: ${item.title}`} className="rn-btn rn-btn-sm">
          <Sparkles aria-hidden /> Analyze
        </button>
      </div>
      <div className="flex shrink-0 items-center">
        <OpenLink item={item} />
        <RowActions item={actionItem ?? (() => trendActionItem(item))} className="-mr-1.5" />
      </div>
    </div>
  );
}

/** A picture, or a plain stand-in when there's none to show. `fallback={null}` shows nothing instead. */
export function Picture({ src, className, fallback }: { src: string | null | undefined; className: string; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  const shown = trendPicture(src);
  if (shown && failed !== shown) {
    // eslint-disable-next-line @next/next/no-img-element -- held in the page itself, never fetched
    return <img src={shown} alt="" loading="lazy" onError={() => setFailed(shown)} className={`object-cover ${className}`} />;
  }
  return fallback === null ? null : (
    <span aria-hidden className={`flex items-center justify-center bg-raise text-ink3 ${className}`}>
      {fallback}
    </span>
  );
}

/** A publisher's name with its site's icon, when its address is known. */
export function Publisher({ name, url, className = "" }: { name?: string; url?: string; className?: string }) {
  if (!name) return null;
  const host = siteHost(url);
  // Google Trends' own address is the list, not the publisher.
  if (!host || host === "trends.google.com") return <span className={`truncate ${className}`}>{name}</span>;
  return (
    <Site site={host} className={className}>
      {name}
    </Site>
  );
}

export function TrendNotice({ children }: { children: string }) {
  return (
    <p role="status" className="flex gap-2 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs leading-[18px] text-ink">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink2" aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <SiteText>{children}</SiteText>
      </span>
    </p>
  );
}

export function TrendError({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs text-ink">
      <StatusMark tone="bad" wrap>
        {children}
      </StatusMark>
    </div>
  );
}

export function TrendEmpty({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-line bg-panel px-5 py-8 text-center text-xs text-ink2">{children}</p>;
}

export function TrendBusy({ label = "Loading this source" }: { label?: string }) {
  return (
    <p role="status" className="flex items-center justify-center gap-2 py-10 text-xs text-ink2">
      <LoaderCircle className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {label}
    </p>
  );
}

/** `price`: what the next ones cost, when they cost something by themselves. */
export function LoadMoreButton({ busy, onClick, wide = false, price }: { busy: boolean; onClick: () => void; wide?: boolean; price?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={busy} className={`rn-btn ${wide ? "w-full" : "self-center"}`}>
      {busy && <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />} Load more{price ? `, ${price}` : ""}
    </button>
  );
}

/**
 * One 320 px column. Its heading and controls stay put, and its items scroll. It clips rather than
 * hides: a hidden box can still be scrolled by scrollIntoView, which would cut off its heading. It can hide its
 * filters and open its source on its own.
 */
export function Lane({
  source,
  count,
  controls,
  filters,
  onOpen,
  children,
}: {
  source: TrendSource;
  count?: number;
  controls?: ReactNode;
  filters?: ReactNode;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const label = sourceLabel(source);
  return (
    <section aria-label={label} className="flex w-80 shrink-0 flex-col overflow-clip rounded-lg border border-line bg-panel text-xs">
      <header className="flex min-h-10 shrink-0 items-center gap-2 border-b border-line py-1 pr-1.5 pl-3">
        <h2 className="flex min-w-0 flex-1 items-center gap-2 font-semibold text-ink">
          <SourceLogo source={source} /> {label}
        </h2>
        {!!count && <span className="text-[11px] text-ink2 tabular-nums">{count.toLocaleString("en-US")}</span>}
        <span className="flex items-center">
          {filters && (
            <button type="button" aria-expanded={open} aria-label={`${label} filters`} title="Filters" onClick={() => setOpen((o) => !o)} className={`rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm ${open ? "bg-tint text-acc-ink" : ""}`}>
              <SlidersHorizontal aria-hidden />
            </button>
          )}
          {onOpen && (
            <button type="button" aria-label={`Open ${label} on its own`} title="Open on its own" onClick={onOpen} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
              <Maximize2 aria-hidden />
            </button>
          )}
        </span>
      </header>
      {(controls || (open && filters)) && (
        <div className="flex shrink-0 flex-col gap-2 border-b border-line px-2.5 py-2">
          {controls}
          {open && filters}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5 [&>*]:shrink-0">{children}</div>
    </section>
  );
}

/** Links only when the address is a web page, for text that came from somewhere else. */
export const safeHref = (url: string | null | undefined): string | undefined => httpsUrl(url) ?? (/^http:\/\//i.test(url ?? "") ? (url ?? undefined) : undefined);
