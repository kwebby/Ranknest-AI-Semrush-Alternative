"use client";

import { useState } from "react";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { newsSearchCost, usd } from "@/lib/dataforseo/prices";
import type { RelatedNews, TrendItem } from "@/lib/trends/types";
import { SiteText } from "@/components/v2/SiteIcon";
import { FOCUS, Publisher, safeHref } from "./parts";

/**
 * The "Why it's popular" disclosure under a trending search.
 *
 * Google Trends items usually arrive with `related` news already attached; anything
 * else (or an item whose related list came back empty) lazily searches Google News
 * for the term the first time the row is expanded — never on mount, since a table
 * of 25 rows would fire 25 searches. That search costs money, so its price is on the button.
 */

/** Five stories are shown, and ten results are the least that can be bought. */
const RESULTS = 10;

export function WhyPopular({ item, country }: { item: TrendItem; country: string }) {
  const [open, setOpen] = useState(false);
  const [related, setRelated] = useState<RelatedNews[] | null>(item.related?.length ? item.related : null);
  const [loading, setLoading] = useState(false);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && !related && !loading) {
      setLoading(true);
      try {
        // origin=why: a lookup of the trending headline, not a search the user typed — the
        // server leaves it out of the Brain.
        const params = new URLSearchParams({ source: "news", q: item.title, country, origin: "why", depth: String(RESULTS) });
        const json = await fetch(`/api/trends?${params.toString()}`, { cache: "no-store" }).then((r) => r.json());
        const items: TrendItem[] = json?.items ?? [];
        setRelated(items.slice(0, 5).map((n) => ({ title: n.title, url: n.url, source: n.subtitle })));
      } catch {
        setRelated([]);
      } finally {
        setLoading(false);
      }
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={`Why it's popular: ${item.title}`}
        className={`inline-flex h-6 cursor-pointer items-center gap-1 text-[11px] text-ink2 hover:text-ink ${FOCUS}`}
      >
        Why it&apos;s popular{related || loading ? "" : ` · ${usd(newsSearchCost(RESULTS))}`}
        <ChevronDown className={`h-3 w-3 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open &&
        (loading ? (
          <p role="status" className="flex items-center gap-1.5 py-1 text-[11px] text-ink2">
            <LoaderCircle className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden /> loading news…
          </p>
        ) : related && related.length ? (
          <ul className="mt-0.5 flex max-w-[560px] flex-col gap-1.5">
            {related.map((news, i) => (
              <li key={i} className="flex min-w-0 flex-col gap-0.5 rounded-md bg-raise px-2 py-1.5 text-[11px] leading-4">
                <a href={safeHref(news.url)} target="_blank" rel="noopener noreferrer" className={`text-ink underline-offset-2 [overflow-wrap:anywhere] hover:text-acc-ink hover:underline ${FOCUS}`}>
                  <SiteText untrusted>{news.title}</SiteText>
                </a>
                <Publisher name={news.source} url={news.url} className="text-ink2" />
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-1 text-[11px] text-ink2">No news found for this term.</p>
        ))}
    </div>
  );
}
