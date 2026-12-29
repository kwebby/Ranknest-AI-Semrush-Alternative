"use client";

/**
 * "Your pages": for each gap keyword shown, whether the business's website already has a page about it
 * (from its Knowledge Base: free, on this computer), only mentions it, or has no page yet: write one.
 * Track and Scan on the map work here as in the opportunity table.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { Check, Grid3x3, Plus } from "lucide-react";
import { SortableTh, useTableSort } from "@/components/ui/SortableTh";
import { Segmented } from "@/components/v2/Segmented";
import type { GapSite, SitePage } from "@/lib/local/kb";
import { LOCAL_WORD, type Opportunity } from "@/lib/local/gaps/types";
import { businessHref } from "../LocalShell";
import { Button, Card, CardHead, Empty } from "../ui";
import { PageCell, pageKey } from "./GapTable";
import { Tiles } from "./Tiles";

type Show = "all" | "none" | "mention" | "page";
const stateOf = (p: SitePage | undefined): Exclude<Show, "all"> => (!p || p.status === "none" || !p.url ? "none" : p.status === "mention" ? "mention" : "page");

export function PagesView({
  rows,
  site,
  businessId,
  tracked,
  onTrack,
  busyKeyword,
}: {
  rows: Opportunity[];
  site: GapSite | null | undefined;
  businessId: string;
  tracked: string[];
  onTrack: (keyword: string) => void;
  busyKeyword: string | null;
}) {
  const [show, setShow] = useState<Show>("all");
  const pages = useMemo(() => (site?.kb ? site.matches : {}), [site]);
  const counts = useMemo(() => {
    const c = { none: 0, mention: 0, page: 0 };
    for (const r of rows) c[stateOf(pages[pageKey(r.keyword)])] += 1;
    return c;
  }, [rows, pages]);
  const shown = useMemo(() => rows.filter((r) => show === "all" || stateOf(pages[pageKey(r.keyword)]) === show), [rows, pages, show]);
  const sort = useTableSort(shown, {
    keyword: (r) => r.keyword.toLowerCase(),
    volume: (r) => r.volume,
    score: (r) => r.score,
    page: (r) => ({ none: 0, mention: 1, page: 2 })[stateOf(pages[pageKey(r.keyword)])],
  });
  const isTracked = new Set(tracked.map((k) => k.toLowerCase()));

  if (!site?.kb) {
    return (
      <Empty title="No Knowledge Base to read yet">
        {site?.note ?? "Sync this business's website in Knowledge Base, then come back: this tab lists which gap keywords already have a page on it."}
      </Empty>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <Tiles
        label="Your pages for the gaps shown"
        items={[
          { label: "No page yet", value: counts.none.toLocaleString("en-US"), note: "write one for each" },
          { label: "Only mentioned", value: counts.mention.toLocaleString("en-US"), note: "a page says it, but isn't about it" },
          { label: "Has a page", value: counts.page.toLocaleString("en-US"), note: "its title, address or headings say it" },
        ]}
      />
      <Card as="section" padded={false} aria-labelledby="pages-head" className="flex min-h-[300px] flex-1 flex-col">
        <CardHead id="pages-head" title="Gap keywords and your website's pages">
          <Segmented
            label="Which keywords"
            size="sm"
            value={show}
            onChange={(v) => setShow(v as Show)}
            options={[
              { value: "all", label: `All (${rows.length})` },
              { value: "none", label: `No page yet (${counts.none})` },
              { value: "mention", label: `Only mentioned (${counts.mention})` },
              { value: "page", label: `Has a page (${counts.page})` },
            ]}
          />
        </CardHead>
        <p className="shrink-0 border-b border-line px-4 py-2 text-[11px] leading-4 text-ink2">{site.note}</p>
        {shown.length ? (
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="rn-tbl min-w-[720px]">
              <thead>
                <tr>
                  <SortableTh sort={sort} col="keyword">Keyword</SortableTh>
                  <SortableTh sort={sort} col="volume" align="right">Searches</SortableTh>
                  <SortableTh sort={sort} col="score" align="right">Score</SortableTh>
                  <SortableTh sort={sort} col="page" title="Your website's page about it, from its Knowledge Base">Your page</SortableTh>
                  <th scope="col" className="text-right"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {sort.rows.map((r) => {
                  const on = isTracked.has(r.keyword.toLowerCase());
                  return (
                    <tr key={r.keyword}>
                      <td className="max-w-[280px]">
                        <span className="font-medium">{r.keyword}</span>
                        {r.local && <span className="rn-tag ml-1.5">{LOCAL_WORD[r.local]}</span>}
                      </td>
                      <td className="text-right tabular-nums">{r.volume.toLocaleString("en-US")}</td>
                      <td className="text-right font-semibold tabular-nums">{r.score.toLocaleString("en-US")}</td>
                      <td className="max-w-[320px]"><PageCell page={pages[pageKey(r.keyword)]} /></td>
                      <td className="text-right whitespace-nowrap">
                        <span className="inline-flex gap-1">
                          <Button size="sm" variant="quiet" disabled={on || busyKeyword !== null || tracked.length >= 50} onClick={() => onTrack(r.keyword)} title={on ? "Tracked: the map grid and Tracking use it" : "Track it: adds it to this business's keywords (free)"}>
                            {on ? <Check className="size-3.5" aria-hidden /> : <Plus className="size-3.5" aria-hidden />}
                            {on ? "Tracked" : busyKeyword === r.keyword ? "Adding…" : "Track"}
                            <span className="sr-only"> {r.keyword}</span>
                          </Button>
                          <Link href={businessHref(businessId, "grid", { keyword: r.keyword })} className="rn-btn rn-btn-sm rn-btn-quiet" title="Scan on the map: opens the map grid with this keyword chosen. Nothing is scanned until you start it.">
                            <Grid3x3 className="size-3.5" aria-hidden /> Scan
                            <span className="sr-only"> {r.keyword} on the map</span>
                          </Link>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="px-4 py-3 text-ink2">No gap keyword shown is in this group.</p>
        )}
      </Card>
    </div>
  );
}
