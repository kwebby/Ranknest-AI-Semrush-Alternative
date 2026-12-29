"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ExternalLink, Loader2, X } from "lucide-react";
import { RowActions, type RowActionItem } from "@/components/actions/RowActions";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { pageKey, queryKey } from "@/lib/search/keys";
import type { BingMetricsResponse, BingPagePart } from "@/lib/bing/types";
import type { SearchMetricsResponse } from "@/lib/search/types";
import { pagePath } from "../home";
import { dayName } from "../performance";
import { FOCUS } from "./parts";
import { ctrOf, mergedPage, mergedQuery, percent, position, position1, whole, type BingPicked } from "./bing";

/**
 * The details panel for a picked query, page or day: its numbers on Google, on Bing and both added
 * together, side by side (each engine named with its logo and word), Bing's pages for a top query,
 * and the row's actions.
 */

export interface Side {
  clicks: number;
  impressions: number;
  ctr: number | null;
  position: number | null;
}

/** Clicks, impressions, CTR and position for each engine and both: one column each. null: none for it; undefined: no column. */
export function CompareTable({ google, bing, both, label, note }: { google: Side | null | undefined; bing: Side | null | undefined; both?: Side | null; label: string; note?: string }) {
  const cols: { key: string; head: ReactNode; side: Side | null | undefined; pos: (n: number | null) => string }[] = [
    ...(google !== undefined ? [{ key: "google", head: <><BrandIcon name="google" size={12} showTitle={false} /> Google</>, side: google, pos: position1 }] : []),
    { key: "bing", head: <><BrandIcon name="bing" size={12} showTitle={false} /> Bing</>, side: bing, pos: position },
    ...(both !== undefined ? [{ key: "both", head: <>Both</>, side: both, pos: position1 }] : []),
  ];
  const rows: [string, (s: Side, pos: (n: number | null) => string) => string][] = [
    ["Clicks", (s) => whole(s.clicks)],
    ["Impr.", (s) => whole(s.impressions)],
    ["CTR", (s) => percent(s.ctr, 1)],
    ["Position", (s, pos) => pos(s.position)],
  ];
  return (
    <div>
      <table aria-label={label} className="w-full table-fixed text-xs">
        <thead data-sticky="off">
          <tr className="text-[11px] text-ink2">
            <th scope="col" className="w-[64px] pb-1 text-left font-normal">
              <span className="sr-only">Measure</span>
            </th>
            {cols.map((c) => (
              <th key={c.key} scope="col" className="pb-1 text-right font-medium">
                <span className="inline-flex items-center gap-1 [&>span:first-child]:shrink-0">{c.head}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, read]) => (
            <tr key={name} className="border-t border-line">
              <th scope="row" className="py-1.5 text-left font-normal text-ink2">
                {name}
              </th>
              {cols.map((c) => (
                <td key={c.key} className={`py-1.5 text-right tabular-nums ${c.key === "both" ? "font-medium text-ink" : "text-ink"}`}>
                  {c.side ? read(c.side, c.pos) : <span className="text-ink3">—</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {note && <p className="mt-2 text-[11px] text-ink2">{note}</p>}
    </div>
  );
}

const sum = (a: Side | null | undefined, b: Side | null | undefined): Side | null => {
  if (!a && !b) return null;
  const clicks = (a?.clicks ?? 0) + (b?.clicks ?? 0);
  const impressions = (a?.impressions ?? 0) + (b?.impressions ?? 0);
  const weighted = [a, b].filter((s): s is Side => !!s && s.position !== null && s.position > 0 && s.impressions > 0);
  const w = weighted.reduce((t, s) => t + s.impressions, 0);
  return { clicks, impressions, ctr: ctrOf(clicks, impressions), position: w > 0 ? weighted.reduce((t, s) => t + s.position! * s.impressions, 0) / w : null };
};

function Head({ kind, children, onClose, site }: { kind: string; children: ReactNode; onClose?: () => void; site?: string }) {
  return (
    <section className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="text-[11px] text-ink2">{kind}</p>
        <p className="flex items-start gap-1.5 text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">
          {site && <SiteIcon site={site} className="mt-0.5" />}
          <span className="min-w-0">{children}</span>
        </p>
      </div>
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Close this panel" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2">
          <X aria-hidden />
        </button>
      )}
    </section>
  );
}

function PageList({ pages }: { pages: BingPagePart[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {pages.slice(0, 8).map((p) => (
        <li key={p.page}>
          <a href={p.page} target="_blank" rel="noreferrer" title={p.page} className={`flex items-center gap-1.5 rounded-md bg-raise px-2 py-1.5 text-ink hover:text-acc-ink ${FOCUS}`}>
            <SiteIcon site={p.page} size={14} />
            <span className="min-w-0 flex-1 truncate">{pagePath(p.page)}</span>
            <span className="shrink-0 text-[11px] text-ink2 tabular-nums">
              {whole(p.clicks)} clicks · pos. {position(p.position)}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

export function BingDetails({
  picked,
  bing,
  both,
  onClose,
}: {
  picked: BingPicked;
  bing: BingMetricsResponse;
  both: SearchMetricsResponse | null;
  onClose?: () => void;
}) {
  const period = bing.window.label;
  const wrap = "text-xs [&>section]:border-b [&>section]:border-line [&>section]:px-4 [&>section]:py-3 [&>section:last-child]:border-b-0";

  if (picked.kind === "day") {
    const day = bing.daily.find((d) => d.date === picked.key) ?? null;
    const gDay = both?.daily.find((d) => d.date === picked.key)?.google ?? null;
    const b: Side | null = day ? { clicks: day.clicks, impressions: day.impressions, ctr: ctrOf(day.clicks, day.impressions), position: null } : null;
    const g: Side | null = gDay ? { clicks: gDay.clicks, impressions: gDay.impressions, ctr: ctrOf(gDay.clicks, gDay.impressions), position: null } : null;
    const item = (): RowActionItem => ({
      source: "Bing performance",
      title: dayName(picked.key, true),
      fields: [
        ["Bing clicks", b ? whole(b.clicks) : "—"],
        ["Bing impressions", b ? whole(b.impressions) : "—"],
        ["Google clicks", g ? whole(g.clicks) : "—"],
      ],
    });
    return (
      <div className={wrap}>
        <Head kind="Day" onClose={onClose}>{dayName(picked.key, true)}</Head>
        <section>
          <h2 className="mb-2 font-semibold text-ink">Google and Bing</h2>
          <CompareTable label="This day on each engine" google={g} bing={b} both={both ? sum(g, b) : undefined} note="Bing's daily totals include Copilot chat. Days have no position." />
        </section>
        <section>
          <h2 className="mb-1.5 font-semibold text-ink">Actions</h2>
          <RowActions alwaysVisible size="md" className="-ml-2" item={item} />
        </section>
      </div>
    );
  }

  if (picked.kind === "page") {
    const row = bing.topPages.find((p) => pageKey(p.page) === pageKey(picked.key)) ?? null;
    const merged = mergedPage(both, picked.key);
    const g = merged?.parts.google ?? null;
    const b: Side | null = row ? { clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position } : null;
    const item = (): RowActionItem => ({
      source: "Bing top pages",
      title: picked.key,
      url: picked.key,
      fields: [
        ["Bing clicks", b ? whole(b.clicks) : "—"],
        ["Bing impressions", b ? whole(b.impressions) : "—"],
        ["Bing position", b ? position(b.position) : "—"],
        ["Google clicks", g ? whole(g.clicks) : "—"],
        ["Google position", g ? position1(g.position) : "—"],
        ["Range", period],
      ],
    });
    return (
      <div className={wrap}>
        <Head kind="Page" site={picked.key} onClose={onClose}>{pagePath(picked.key)}</Head>
        <section>
          <h2 className="mb-2 font-semibold text-ink">Google and Bing</h2>
          <CompareTable label="This page on each engine" google={g} bing={b} both={both ? sum(g, b) : undefined} note={`${period}. ${both ? "" : "Google's numbers aren't loaded."}`.trim()} />
          {row && (
            <p className="mt-1.5 text-[11px] text-ink2">
              Bing click position {position(row.clickPosition)} · {whole(row.previous.clicks)} clicks the 28 days before
            </p>
          )}
        </section>
        <section>
          <a href={picked.key} target="_blank" rel="noreferrer" className={`flex items-start gap-2 rounded-md bg-raise px-2.5 py-2 text-ink hover:text-acc-ink ${FOCUS}`}>
            <SiteIcon site={picked.key} className="mt-px" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{picked.key}</span>
            <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
          </a>
        </section>
        <section>
          <h2 className="mb-1.5 font-semibold text-ink">Actions</h2>
          <RowActions alwaysVisible size="md" className="-ml-2" item={item} />
        </section>
      </div>
    );
  }

  const row = bing.topQueries.find((q) => queryKey(q.query) === queryKey(picked.key)) ?? null;
  const merged = mergedQuery(both, picked.key);
  const g = merged?.parts.google ?? null;
  const b: Side | null = row ? { clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position } : merged?.parts.bing ?? null;
  const item = (): RowActionItem => ({
    source: "Bing top queries",
    title: picked.key,
    fields: [
      ["Bing clicks", b ? whole(b.clicks) : "—"],
      ["Bing impressions", b ? whole(b.impressions) : "—"],
      ["Bing position", b ? position(b.position) : "—"],
      ["Google clicks", g ? whole(g.clicks) : "—"],
      ["Google position", g ? position1(g.position) : "—"],
      ["Range", period],
    ],
  });
  return (
    <div className={wrap}>
      <Head kind="Query" onClose={onClose}>
        <SiteText untrusted>{row?.query ?? merged?.query ?? picked.key}</SiteText>
      </Head>
      <section>
        <h2 className="mb-2 font-semibold text-ink">Google and Bing</h2>
        <CompareTable
          label="This query on each engine"
          google={g}
          bing={b}
          both={both ? (merged ? { clicks: merged.clicks, impressions: merged.impressions, ctr: merged.ctr, position: merged.position } : sum(g, b)) : undefined}
          note={`${period}. ${!both ? "Google's numbers aren't loaded." : !g ? "Not in Google's top queries." : !b ? "Not in Bing's top queries." : "Bing's position is a whole number from Bing."}`}
        />
        {row && (
          <p className="mt-1.5 text-[11px] text-ink2">
            Bing click position {position(row.clickPosition)} · {whole(row.previous.clicks)} clicks the 28 days before
          </p>
        )}
      </section>
      <section>
        <h2 className="mb-2 font-semibold text-ink">Pages on Bing</h2>
        {row?.pages?.length ? (
          <PageList pages={row.pages} />
        ) : bing.queryPages === "loading" ? (
          <p className="flex items-center gap-1.5 text-ink2">
            <Loader2 aria-hidden className="size-3 animate-spin motion-reduce:animate-none" /> Loading pages from Bing…
          </p>
        ) : (
          <p className="text-ink2">{row ? "Bing names pages only for its top 25 queries." : "Not in Bing's top queries for this period."}</p>
        )}
        {merged?.page && (
          <p className="mt-2 flex items-center gap-1.5 text-[11px] text-ink2">
            Most clicks on <SiteIcon site={merged.page} size={12} /> <span className="truncate">{pagePath(merged.page)}</span>
          </p>
        )}
      </section>
      <section>
        <h2 className="mb-1.5 font-semibold text-ink">Actions</h2>
        <RowActions alwaysVisible size="md" className="-ml-2" item={item} />
        <Link href={`/geo/query-fan-out/keyword?q=${encodeURIComponent(picked.key)}`} className="rn-btn mt-2 w-full">
          Open in Query Fan-Out
        </Link>
      </section>
    </div>
  );
}
