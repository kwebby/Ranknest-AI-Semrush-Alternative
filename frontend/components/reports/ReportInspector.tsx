"use client";

import type { ReactNode } from "react";
import type { RowActionItem } from "@/components/actions/actionItems";
import { expectedCtr, formatNumber } from "@/lib/gsc/core";
import type { CannibalGroup, KeywordOpportunity, RankHigherItem, TrendRow } from "@/lib/gsc/types";
import { keepOf, type CannibalPick } from "./charts/Cannibal";
import { TARGET_CTR } from "./charts/MoreClicks";
import type { PageGroup } from "./charts/Strikers";
import { Facts, InspectorActions, InspectorHead, InspectorSection, Meter, PageBlock, pathOf, signed } from "./kit";

/** What's selected in a Search Console report, in the panel beside it. One component for each kind of selection. */

interface Shared {
  item: () => RowActionItem;
  /** Only in small windows, where the panel opens under the page. */
  onClose?: () => void;
  /** More sections before the page and the actions (Bing or Both: the Google and Bing parts). */
  extra?: ReactNode;
}

const PageSection = ({ url, label }: { url: string; label?: string }) =>
  url ? (
    <InspectorSection title="Page">
      <PageBlock url={url} label={label} />
    </InspectorSection>
  ) : null;

function NowAndThen({ current, potential }: { current: number; potential: number }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span>
        <span className="block text-[11px] text-ink2">Current</span>
        <span className="text-[20px] font-bold leading-[26px]">{formatNumber(current)}</span>
      </span>
      <span aria-hidden className="text-ink3">→</span>
      <span>
        <span className="block text-[11px] text-ink2">Potential</span>
        <span className="text-[20px] font-bold leading-[26px]">{formatNumber(potential)}</span>
      </span>
    </div>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="text-[11px] leading-4 text-ink2">{children}</p>;

/** The same click rate the report's Potential column is built with. */
const topRate = (100 * expectedCtr(1)).toFixed(1);
const STRIKER_NOTE = `Potential is impressions × ${topRate}%, the usual click rate at #1. It's a guide to what to do first, not a promise.`;

export function StrikerDetails({ row, item, onClose, extra }: Shared & { row: KeywordOpportunity }) {
  return (
    <>
      <InspectorHead kind="Keyword" onClose={onClose}>{row.keyword}</InspectorHead>
      <InspectorSection title="If it reaches #1">
        <NowAndThen current={row.currentClicks} potential={row.potentialClicks} />
        <Facts
          rows={[
            ["Uplift", `+${formatNumber(row.uplift)}`],
            ["Position", `#${row.position.toFixed(1)}`],
            ["Places to #1", (row.position - 1).toFixed(1)],
            ["Impressions", formatNumber(row.impressions)],
          ]}
        />
        <Note>{STRIKER_NOTE}</Note>
      </InspectorSection>
      {extra}
      <PageSection url={row.page} />
      <InspectorActions item={item} />
    </>
  );
}

export function StrikerPageDetails({ group, item, onClose, extra }: Shared & { group: PageGroup }) {
  const sum = (key: "currentClicks" | "potentialClicks") => group.items.reduce((s, row) => s + row[key], 0);
  const best = [...group.items].sort((a, b) => b.uplift - a.uplift);
  return (
    <>
      <InspectorHead kind="Page" onClose={onClose}>{pathOf(group.url)}</InspectorHead>
      <InspectorSection title="If its keywords reach #1">
        <NowAndThen current={sum("currentClicks")} potential={sum("potentialClicks")} />
        <Facts
          rows={[
            ["Uplift", `+${formatNumber(group.uplift)}`],
            ["Average position", `#${group.position.toFixed(1)}`],
            ["Places to #1", Math.max(0, group.position - 1).toFixed(1)],
            ["Impressions", formatNumber(group.impressions)],
          ]}
        />
        <Note>{STRIKER_NOTE}</Note>
      </InspectorSection>
      <InspectorSection title="Keywords on this page">
        <ul className="flex flex-col gap-1.5">
          {best.slice(0, 5).map((row) => (
            <li key={row.keyword} className="flex justify-between gap-2 rounded-md bg-raise px-2.5 py-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">{row.keyword}</span>
              <span className="shrink-0 text-ink2">+{formatNumber(row.uplift)}</span>
            </li>
          ))}
        </ul>
        {best.length > 5 && <Note>and {formatNumber(best.length - 5)} more, in the table</Note>}
      </InspectorSection>
      {extra}
      <PageSection url={group.url} />
      <InspectorActions item={item} />
    </>
  );
}

export function MoreClicksDetails({ row, past, item, onClose, extra }: Shared & { row: KeywordOpportunity; /** Keywords that already earn more than their Potential. */ past: number }) {
  const ctr = row.impressions ? (100 * row.currentClicks) / row.impressions : 0;
  const scale = Math.max(10, ctr, TARGET_CTR);
  return (
    <>
      <InspectorHead kind="Keyword" onClose={onClose}>{row.keyword}</InspectorHead>
      <InspectorSection title="If it reaches #5">
        <Facts
          rows={[
            ["Current", formatNumber(row.currentClicks)],
            ["Potential", formatNumber(row.potentialClicks)],
            ["Uplift", `+${formatNumber(row.uplift)}`],
            ["Position", `#${row.position.toFixed(1)}`],
            ["Impressions", formatNumber(row.impressions)],
          ]}
        />
        <div className="flex flex-col gap-1.5">
          <span className="flex justify-between"><span>CTR now</span><span>{ctr.toFixed(2)}%</span></span>
          <Meter share={ctr / scale} color="var(--ref)" />
          <span className="flex justify-between"><span>Usual CTR at #5</span><span>{TARGET_CTR.toFixed(2)}%</span></span>
          <Meter share={TARGET_CTR / scale} />
        </div>
        <Note>
          Potential is impressions × {TARGET_CTR.toFixed(1)}%, the usual click rate at #5.
          {past === 1 ? " One keyword already earns more than that, so its uplift is +0." : past > 1 ? ` ${formatNumber(past)} keywords already earn more than that, so their uplift is +0.` : ""}
        </Note>
      </InspectorSection>
      {extra}
      <PageSection url={row.page} />
      <InspectorActions item={item} />
    </>
  );
}

export function TrendDetails({ row, item, onClose, extra }: Shared & { row: TrendRow }) {
  const up = row.currentClicks > row.prevClicks;
  const most = Math.max(1, row.prevClicks, row.currentClicks);
  return (
    <>
      <InspectorHead kind={up ? "↑ Upward" : "↓ Declining"} onClose={onClose}>{row.query}</InspectorHead>
      <InspectorSection title="Clicks">
        <div className="flex flex-col gap-1.5">
          <span className="flex justify-between"><span className="text-ink2">Previous 28 days</span><span>{formatNumber(row.prevClicks)}</span></span>
          <Meter share={row.prevClicks / most} color="var(--ref)" className="h-2.5" />
          <span className="flex justify-between"><span className="text-ink2">Last 28 days</span><span>{formatNumber(row.currentClicks)}</span></span>
          <Meter share={row.currentClicks / most} color={up ? "var(--s1)" : "var(--s2)"} className="h-2.5" />
        </div>
        <Facts
          rows={[
            ["Change", signed(row.currentClicks - row.prevClicks)],
            ["Percent", `${signed(row.deltaPct)}%`],
          ]}
        />
      </InspectorSection>
      {extra}
      <PageSection url={row.page} />
      <InspectorActions item={item} />
    </>
  );
}

export function RankDetails({ row, item, onClose, extra }: Shared & { row: RankHigherItem }) {
  const end = Math.max(60, Math.ceil(row.position / 10) * 10);
  const at = `${Math.max(0, Math.min(100, (100 * (row.position - 10)) / (end - 10)))}%`;
  const away = Math.max(0, row.position - 10).toFixed(1);
  return (
    <>
      <InspectorHead kind="Keyword" onClose={onClose}>{row.keyword}</InspectorHead>
      <InspectorSection title={`${away} places from page 1`}>
        <div role="img" aria-label={`Position ${row.position.toFixed(1)} on a line from 10 to ${end}`} className="relative mx-2 h-[34px] text-[11px] text-ink3">
          <span className="absolute inset-x-0 top-[7px] h-1 rounded-sm bg-line" />
          <span className="absolute left-0 top-[7px] h-1 rounded-sm bg-s1" style={{ width: at }} />
          <span className="absolute top-0.5 size-3.5 -translate-x-1/2 rounded-full bg-s1" style={{ left: at }} />
          <span className="absolute left-0 top-[18px]">#10</span>
          <span className="absolute right-0 top-[18px]">#{end}</span>
        </div>
        <Facts
          rows={[
            ["Position", `#${row.position.toFixed(1)}`],
            ["Clicks", formatNumber(row.clicks)],
            ["Impressions", formatNumber(row.impressions)],
            ["CTR", `${(row.impressions ? (100 * row.clicks) / row.impressions : 0).toFixed(2)}%`],
          ]}
        />
      </InspectorSection>
      {extra}
      <PageSection url={row.page} />
      <InspectorActions item={item} />
    </>
  );
}

/** A keyword with its pages, one page for one keyword, or a page across all its keywords. */
export function CannibalDetails({
  pick,
  groups,
  branded,
  onPick,
  item,
  onClose,
  extra,
}: Shared & { pick: CannibalPick; groups: CannibalGroup[]; branded: boolean; onPick: (pick: CannibalPick) => void }) {
  const button = "flex w-full cursor-pointer flex-col gap-0.5 rounded-md bg-raise px-2.5 py-2 text-left hover:bg-line focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
  const numbers = (page: { position: number; clicks: number; impressions: number }) =>
    `#${page.position.toFixed(1)}, ${formatNumber(page.clicks)} clicks, ${formatNumber(page.impressions)} impr.`;

  if (pick.kind === "page") {
    const hits = groups.flatMap((group) => group.pages.filter((page) => page.url === pick.url).map((page) => ({ group, page, keep: keepOf(group)?.url === page.url })));
    return (
      <>
        <InspectorHead kind="Page" onClose={onClose}>{pathOf(pick.url)}</InspectorHead>
        <InspectorSection title="Across your keywords">
          <Facts
            rows={[
              ["Keywords", formatNumber(hits.length)],
              ["Keep for", formatNumber(hits.filter((hit) => hit.keep).length)],
              ["Clicks", formatNumber(hits.reduce((sum, hit) => sum + hit.page.clicks, 0))],
            ]}
          />
        </InspectorSection>
        <InspectorSection title="Keywords it competes for">
          {hits.map(({ group, page, keep }) => (
            <button key={group.keyword} type="button" className={button} onClick={() => onPick({ kind: "entry", keyword: group.keyword, url: page.url })}>
              <span className="flex justify-between gap-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">{group.keyword}</span>
                {keep && <span className="shrink-0 font-medium text-acc-ink">Keep</span>}
              </span>
              <span className="text-[11px] text-ink2">{numbers(page)}</span>
            </button>
          ))}
        </InspectorSection>
        {extra}
        <PageSection url={pick.url} />
        <InspectorActions item={item} />
      </>
    );
  }

  const group = groups.find((g) => g.keyword === pick.keyword);
  if (!group) return null;
  const keep = keepOf(group);

  if (pick.kind === "entry") {
    const page = group.pages.find((p) => p.url === pick.url);
    if (!page) return null;
    const isKeep = page.url === keep?.url;
    return (
      <>
        <InspectorHead kind={`Page for “${group.keyword}”`} onClose={onClose}>{pathOf(page.url)}</InspectorHead>
        <InspectorSection title="Result">
          <Facts
            rows={[
              ["Position", `#${page.position.toFixed(1)}`],
              ["Clicks", formatNumber(page.clicks)],
              ["Impressions", formatNumber(page.impressions)],
              ["Share of clicks", `${(group.totalClicks ? (100 * page.clicks) / group.totalClicks : 0).toFixed(1)}%`],
              ["Keep", isKeep ? "Yes, most clicks" : "No"],
            ]}
          />
          <Note>{isKeep ? "Most clicks. Consolidate the others into this page." : "Another page wins more clicks for this keyword."}</Note>
        </InspectorSection>
        <InspectorSection title="Keyword">
          <button type="button" className={button} onClick={() => onPick({ kind: "keyword", keyword: group.keyword })}>
            <span className="[overflow-wrap:anywhere]">{group.keyword}</span>
            <span className="text-[11px] text-ink2">See every competing page</span>
          </button>
        </InspectorSection>
        {extra}
        <PageSection url={page.url} />
        <InspectorActions item={item} />
      </>
    );
  }

  return (
    <>
      <InspectorHead kind={branded ? "Keyword, branded" : "Keyword"} onClose={onClose}>{group.keyword}</InspectorHead>
      <InspectorSection title="Result">
        <Facts
          rows={[
            ["Pages competing", formatNumber(group.pages.length)],
            ["Combined clicks", formatNumber(group.totalClicks)],
            ["Keep", keep ? pathOf(keep.url) : null],
          ]}
        />
        <Note>The page with the most clicks is the one to keep. Consolidate the others into it.</Note>
      </InspectorSection>
      <InspectorSection title="Competing pages">
        {group.pages.map((page) => (
          <button key={page.url} type="button" className={button} onClick={() => onPick({ kind: "entry", keyword: group.keyword, url: page.url })}>
            <span className="flex justify-between gap-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">{pathOf(page.url)}</span>
              {page.url === keep?.url && <span className="shrink-0 font-medium text-acc-ink">Keep</span>}
            </span>
            <span className="text-[11px] text-ink2">{numbers(page)}</span>
          </button>
        ))}
      </InspectorSection>
      {extra}
      {keep && <PageSection url={keep.url} label="Open the page to keep" />}
      <InspectorActions item={item} />
    </>
  );
}
