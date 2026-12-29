"use client";

import { useMemo, useState } from "react";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { compactNumber } from "@/lib/gsc/core";
import { EmptyRow, ScrollTable, TableSkeleton } from "@/components/seo/TablePrimitives";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Panel } from "@/components/reports/kit";
import { Hint, Notice, OpenLink, Pick, PressGroup, SITE_NAME, TIGHT, TableExport, VersusForm, pickedRow, usePropertyHost, useVersus } from "@/components/serp/parts";
import type { BacklinkGapLevel, GapDomainRow, GapPageRow } from "@/lib/backlinks/types";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { bare, compareItem, gapDomainItem, gapPageItem } from "./items";
import { Dr, SpamMark } from "./marks";
import type { PickProps } from "./Overview";
import type { BacklinkCompareRow } from "./useBacklinks";

/**
 * The Backlink Analyzer's Competitive tab: you beside your competitors, and who links to them but not
 * to you.
 *
 * SPENDING: "Find link gaps" runs it. Root domains and Source URLs are separate lists, so the first
 * time the other one is chosen after a run, it loads, as it always has. Nothing else here does.
 */

function LinksTo({ to }: { to: string[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {to.map((d) => (
        <span key={d} className="rn-tag">
          <SiteIcon site={d} size={14} />
          {d}
        </span>
      ))}
    </span>
  );
}

// "Links to" sorts by how many of the competitors a prospect already links to: the more, the
// likelier it links to you too.
const GAP_DOMAIN_SORT: SortColumns<GapDomainRow> = {
  domain: (r) => r.domain,
  dr: (r) => r.rank,
  backlinks: (r) => r.backlinks,
  spam: (r) => r.spamScore,
  linksTo: (r) => r.linksTo.length,
  firstSeen: (r) => r.firstSeen,
};

function GapDomainTable({ rows, picked, onPick }: { rows: GapDomainRow[] | null } & PickProps) {
  const sort = useTableSort(rows ?? [], GAP_DOMAIN_SORT);
  if (!rows) return <TableSkeleton />;
  if (!rows.length)
    return (
      <EmptyRow label="No gap domains found — you already match these competitors’ links, or try different competitors." />
    );

  return (
    <ScrollTable
      head={
        <tr>
          <SortableTh sort={sort} col="domain">Prospect domain</SortableTh>
          <SortableTh sort={sort} col="dr" align="right" className="text-right">DR</SortableTh>
          <SortableTh sort={sort} col="backlinks" align="right" className="text-right">Backlinks</SortableTh>
          <SortableTh sort={sort} col="spam">Spam</SortableTh>
          <SortableTh sort={sort} col="linksTo">Links to</SortableTh>
          <SortableTh sort={sort} col="firstSeen">First seen</SortableTh>
          <RowActionsHeader />
        </tr>
      }
    >
      {sort.rows.map((r, i) => {
        const id = `g:${r.domain}`;
        const on = picked === id;
        return (
          <tr key={`${r.domain}-${i}`} className={`group ${pickedRow(on)}`}>
            <td>
              <span className="flex items-center gap-2">
                <SiteIcon site={r.domain} />
                <Pick
                  on={on}
                  title={r.domain}
                  onPick={() => onPick({ id, kind: "Prospect", site: r.domain, item: gapDomainItem(r), note: "It doesn’t link to you yet." })}
                  className={SITE_NAME}
                >
                  {r.domain}
                </Pick>
                <OpenLink url={`https://${r.domain}`} />
              </span>
            </td>
            <td className="text-right">
              <Dr rank={r.rank} />
            </td>
            <td className="text-right">{compactNumber(r.backlinks)}</td>
            <td>
              <SpamMark score={r.spamScore} />
            </td>
            <td>
              <LinksTo to={r.linksTo} />
            </td>
            <td className="whitespace-nowrap text-ink2">{r.firstSeen ?? "—"}</td>
            <RowActionsCell item={() => gapDomainItem(r)} />
          </tr>
        );
      })}
    </ScrollTable>
  );
}

const GAP_PAGE_SORT: SortColumns<GapPageRow> = {
  page: (r) => r.url,
  type: (r) => r.itemType,
  dr: (r) => r.domainRank,
  spam: (r) => r.spamScore,
  linksTo: (r) => r.linksTo.length,
  firstSeen: (r) => r.firstSeen,
};

function GapPageTable({ rows, picked, onPick }: { rows: GapPageRow[] | null } & PickProps) {
  const sort = useTableSort(rows ?? [], GAP_PAGE_SORT);
  if (!rows) return <TableSkeleton />;
  if (!rows.length)
    return <EmptyRow label="No gap pages found — try the Root domains view or different competitors." />;

  return (
    <ScrollTable
      head={
        <tr>
          <SortableTh sort={sort} col="page">Source page (link placement)</SortableTh>
          <SortableTh sort={sort} col="type">Type</SortableTh>
          <SortableTh sort={sort} col="dr" align="right" className="text-right">DR</SortableTh>
          <SortableTh sort={sort} col="spam">Spam</SortableTh>
          <SortableTh sort={sort} col="linksTo">Links to</SortableTh>
          <SortableTh sort={sort} col="firstSeen">First seen</SortableTh>
          <RowActionsHeader />
        </tr>
      }
    >
      {sort.rows.map((r, i) => {
        const id = `u:${r.url}`;
        const on = picked === id;
        return (
          <tr key={`${r.url}-${i}`} className={`group ${pickedRow(on)}`}>
            <td className="max-w-[260px]">
              <span className="flex items-start gap-2">
                <SiteIcon site={r.domain} className="mt-1" />
                <span className="min-w-0">
                  <span className="flex items-center gap-1">
                    <Pick on={on} onPick={() => onPick({ id, kind: "Prospect page", site: r.domain, item: gapPageItem(r) })} className="truncate">
                      {bare(r.url)}
                    </Pick>
                    <OpenLink url={r.url} />
                  </span>
                  {r.anchor && <span className="block truncate text-[11px] text-ink2">anchor: “{r.anchor}”</span>}
                </span>
              </span>
            </td>
            <td className="whitespace-nowrap">
              <span className="inline-flex items-center gap-1.5">
                <span className="text-ink2">{r.itemType.charAt(0).toUpperCase() + r.itemType.slice(1)}</span>
                {!r.dofollow && <span className="rn-tag">nofollow</span>}
              </span>
            </td>
            <td className="text-right">
              <Dr rank={r.domainRank} />
            </td>
            <td>
              <SpamMark score={r.spamScore} />
            </td>
            <td>
              <LinksTo to={r.linksTo} />
            </td>
            <td className="whitespace-nowrap text-ink2">{r.firstSeen ?? "—"}</td>
            <RowActionsCell item={() => gapPageItem(r)} />
          </tr>
        );
      })}
    </ScrollTable>
  );
}

const COMPARE_SORT: SortColumns<BacklinkCompareRow> = {
  domain: (r) => r.domain,
  dr: (r) => r.rank,
  // Missing counts print as 0, so they sort as 0.
  backlinks: (r) => r.backlinks ?? 0,
  domains: (r) => r.referringDomains ?? 0,
  spam: (r) => r.spamScore,
};

const LEVELS = [
  { value: "domain", label: "Root domains" },
  { value: "page", label: "Source URLs" },
] as const;

export function CompetitiveTab({ target, suggested, picked, onPick }: { target: string; suggested: string[] } & PickProps) {
  const { properties } = useProperty();
  const property = usePropertyHost();

  // You are the property chosen in the sidebar. Without one, you are the analyzed site.
  const versus = useVersus({
    usual: properties.length && property ? property : target,
    initial: () => suggested.filter((d) => d.toLowerCase() !== target.toLowerCase()).slice(0, 3),
    refuseYou: false,
  });
  const { you: yours, competitors } = versus;

  const [level, setLevel] = useState<BacklinkGapLevel>("domain");
  const [domainRows, setDomainRows] = useState<GapDomainRow[] | null>(null);
  const [pageRows, setPageRows] = useState<GapPageRow[] | null>(null);
  const [compare, setCompare] = useState<BacklinkCompareRow[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasRun = compare !== null;
  const compareSort = useTableSort(compare ?? [], COMPARE_SORT);
  const shownRows = useMemo(() => (level === "page" ? pageRows : domainRows), [level, pageRows, domainRows]);

  const runGap = async (lvl: BacklinkGapLevel, withCompare: boolean) => {
    if (!yours || !competitors.length) return;
    setRunning(true);
    setError(null);
    try {
      const res = await fetch("/api/backlinks/gap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target: yours,
          mode: "domain",
          competitors,
          level: lvl,
          compare: withCompare,
          limit: 100,
        }),
      });
      const json = await res.json();
      if (json && !json.error) {
        if (lvl === "page") setPageRows(json.pageRows ?? []);
        else setDomainRows(json.rows ?? []);
        if (withCompare) setCompare(json.compare ?? []);
      } else {
        setError(json?.error ?? "failed");
      }
    } catch {
      setError("failed");
    } finally {
      setRunning(false);
    }
  };

  return (
    <>
      <VersusForm
        versus={versus}
        analyzed={target}
        run="Find link gaps"
        busy={running}
        onRun={() => {
          setDomainRows(null);
          setPageRows(null);
          setCompare(null);
          runGap(level, true);
        }}
      />

      {error && (
        <Notice tone="bad" status="Failed">
          Couldn’t run the comparison. Try again or check your domains.
        </Notice>
      )}

      {compare && compare.length > 0 && (
        <Panel title="You vs competitors">
          <div className="overflow-x-auto">
            <table className="rn-tbl min-w-[560px]">
              <thead>
                <tr>
                  <SortableTh sort={compareSort} col="domain">Domain</SortableTh>
                  <SortableTh sort={compareSort} col="dr" align="right" className="text-right">DR</SortableTh>
                  <SortableTh sort={compareSort} col="backlinks" align="right" className="text-right">Backlinks</SortableTh>
                  <SortableTh sort={compareSort} col="domains" align="right" className="text-right">Ref. domains</SortableTh>
                  <SortableTh sort={compareSort} col="spam">Spam</SortableTh>
                  <RowActionsHeader />
                </tr>
              </thead>
              <tbody>
                {/* The API puts your domain first; once sorted it can sit anywhere, so "You" follows the
                    row itself rather than its position. */}
                {compareSort.rows.map((row) => {
                  const you = row === compare[0];
                  const id = `c:${row.domain}`;
                  const on = picked === id;
                  return (
                    <tr key={row.domain} className={`group ${pickedRow(on)}`}>
                      <td>
                        <span className="flex items-center gap-2">
                          <SiteIcon site={row.domain} />
                          <Pick
                            on={on}
                            title={row.domain}
                            onPick={() => onPick({ id, kind: you ? "You" : "Competitor", site: row.domain, item: compareItem(row, you) })}
                            className={SITE_NAME}
                          >
                            {row.domain}
                          </Pick>
                          {you && <span className="rn-tag border-acc text-acc-ink">You</span>}
                        </span>
                      </td>
                      <td className="text-right">
                        <Dr rank={row.rank} />
                      </td>
                      <td className="text-right">{(row.backlinks ?? 0).toLocaleString()}</td>
                      <td className="text-right">{(row.referringDomains ?? 0).toLocaleString()}</td>
                      <td>
                        <SpamMark score={row.spamScore} />
                      </td>
                      <RowActionsCell item={() => compareItem(row, you)} />
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {hasRun && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-ink">
              Link gap <span className="font-normal text-ink2">— link to your competitors, not you</span>
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              {/* Not Segmented: the other list loads when it's chosen, so it must take a press and not an arrow key. */}
              <PressGroup
                label="Link gap level"
                options={LEVELS}
                value={level}
                onChange={(lvl) => {
                  setLevel(lvl);
                  const cached = lvl === "page" ? pageRows : domainRows;
                  if (hasRun && cached === null) runGap(lvl, false);
                }}
              />
              <TableExport
                name={`backlink-gap-${yours}-${level}`}
                label="Export link gap as CSV"
                getData={() =>
                  level === "page"
                    ? {
                        headers: [
                          "url",
                          "domain",
                          "anchor",
                          "type",
                          "dr_0_100",
                          "spam_score",
                          "first_seen",
                          "links_to",
                        ],
                        rows: (pageRows ?? []).map((r) => [
                          r.url,
                          r.domain,
                          r.anchor,
                          r.itemType,
                          Math.round(r.domainRank / 10),
                          r.spamScore ?? "",
                          r.firstSeen ?? "",
                          r.linksTo.join("; "),
                        ]),
                      }
                    : {
                        headers: [
                          "domain",
                          "dr_0_100",
                          "backlinks",
                          "spam_score",
                          "first_seen",
                          "links_to",
                        ],
                        rows: (domainRows ?? []).map((r) => [
                          r.domain,
                          Math.round(r.rank / 10),
                          r.backlinks,
                          r.spamScore ?? "",
                          r.firstSeen ?? "",
                          r.linksTo.join("; "),
                        ]),
                      }
                }
                disabled={!shownRows?.length}
              />
            </div>
          </div>

          <div className={TIGHT}>
            {running ? (
              <TableSkeleton />
            ) : level === "domain" ? (
              <GapDomainTable rows={domainRows} picked={picked} onPick={onPick} />
            ) : (
              <GapPageTable rows={pageRows} picked={picked} onPick={onPick} />
            )}
          </div>
        </>
      )}

      {!hasRun && running && <TableSkeleton />}

      {!hasRun && !running && (
        <Hint>
          Pick <b className="font-semibold text-ink">You</b>, add competitors, and click{" "}
          <b className="font-semibold text-ink">Find link gaps</b> to discover high-authority domains — and the exact pages —
          linking to them but not to you.
        </Hint>
      )}
    </>
  );
}
