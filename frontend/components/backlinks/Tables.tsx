"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ExternalLink } from "lucide-react";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { BACKLINK_FILTERS } from "@/lib/backlinks/filters";
import { formatNumber } from "@/lib/gsc/core";
import { EmptyRow, FollowBadge, ScrollTable, TableSkeleton, useTableData } from "@/components/seo/TablePrimitives";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { InspectorSection, Meter, Panel } from "@/components/reports/kit";
import { ChipGroup, FindInput, LoadMore, OpenLink, Pick, PressGroup, SITE_NAME, TIGHT, TableExport, pickedRow, type Picked } from "@/components/serp/parts";
import type {
  AnchorTableRow,
  BacklinkRow,
  DomainPageTableRow,
  ReferringDomainRow,
  ReferringNetworkRow,
} from "@/lib/backlinks/types";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { anchorItem, backlinkItem, bare, bestPageItem, networkItem, referringDomainItem } from "./items";
import { Dr, RiskMark, SpamMark } from "./marks";
import type { PickProps } from "./Overview";
import type { LoadTable } from "./useBacklinks";

/**
 * The Backlink Analyzer's tables.
 *
 * SPENDING: each tab, filter chip, the Networks choice and "Load more" loads its own rows the first
 * time it's opened, as it always has, and then reads them from memory. Nothing else here asks for
 * data: sorting, searching, exporting, opening a row and picking one all use the rows already loaded.
 */

/** A small line above a table: how many rows it shows, or what they mean. */
const Note = ({ children }: { children: ReactNode }) => <p className="text-xs leading-[18px] text-ink2">{children}</p>;

/* --------------------------------------------------- backlinks table --- */

// The chips' presets (BACKLINK_FILTERS) live in lib/backlinks/filters.ts: AI chat's backlinks_list
// asks for the very same rows.

const PAGE = 500;

/** "anchor" as "Anchor". */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const isBroken = (r: BacklinkRow) => r.isBroken || (r.urlToStatus != null && r.urlToStatus >= 400);

function DetailRow({ k, v, site }: { k: string; v: string; site?: string }) {
  return (
    <div className="flex min-w-0 justify-between gap-3">
      <dt className="shrink-0 text-ink2">{k}</dt>
      <dd className="min-w-0 truncate font-medium text-ink">
        {site && <SiteIcon site={site} size={14} className="mr-1.5" />}
        {v}
      </dd>
    </div>
  );
}

function LinkContext({ r }: { r: BacklinkRow }) {
  return r.textPre || r.textPost ? (
    <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">
      …{r.textPre} <b className="rounded-sm bg-tint px-1 font-semibold text-ink">{r.anchor || "[link]"}</b> {r.textPost}…
    </p>
  ) : (
    <p className="text-ink2">No surrounding text captured.</p>
  );
}

/** A backlink for the details panel: its numbers, and the text around the link. */
const pickBacklink = (r: BacklinkRow, id: string): Picked => ({
  id,
  kind: "Backlink",
  site: r.domainFrom,
  sites: ["Target"],
  item: {
    ...backlinkItem(r),
    fields: [
      ...(backlinkItem(r).fields ?? []),
      ["Platform", r.platformTypes.join(", ")],
      ["Target status", r.urlToStatus],
    ],
  },
  more: (
    <InspectorSection title="Link context">
      <LinkContext r={r} />
    </InspectorSection>
  ),
});

function BacklinkTableRow({ r, id, open, on, onToggle }: { r: BacklinkRow; id: string; open: boolean; on: boolean; onToggle: () => void }) {
  return (
    <>
      {/* The whole row opens its details, which came with the row. The button is the same thing for the keyboard. */}
      <tr className={`group cursor-pointer ${pickedRow(on)}`} onClick={onToggle}>
        <td>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            className="flex cursor-pointer items-center gap-2 rounded py-0.5 text-left hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
          >
            <ChevronDown
              aria-hidden
              className={`size-3.5 shrink-0 text-ink2 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
            />
            <SiteIcon site={r.domainFrom} />
            <span title={r.domainFrom} className="max-w-[140px] truncate">
              {r.domainFrom}
            </span>
          </button>
        </td>
        <td className="max-w-[170px] min-w-[120px]">
          <div className="truncate">{r.anchor || <span className="text-ink2">(no anchor)</span>}</div>
          <div className="flex items-center gap-1.5 text-[11px] text-ink2">
            <SiteIcon site={r.urlTo} size={14} />
            <span className="truncate">{bare(r.urlTo)}</span>
          </div>
        </td>
        <td>
          <span className="flex flex-col items-start gap-0.5">
            <span className="text-ink2">{capital(r.itemType)}</span>
            {r.isNew && <span className="rn-tag">New</span>}
            {r.isLost && <span className="rn-tag">Lost</span>}
            {isBroken(r) && <StatusMark tone="bad">Broken</StatusMark>}
          </span>
        </td>
        <td>
          <FollowBadge dofollow={r.dofollow} />
        </td>
        <td className="text-right">
          <Dr rank={r.domainFromRank} />
        </td>
        <td>
          <SpamMark score={r.spamScore} />
        </td>
        <td className="whitespace-nowrap text-ink2">{r.firstSeen ?? "—"}</td>
        <RowActionsCell item={() => backlinkItem(r)} />
      </tr>

      {open && (
        <tr id={id} className="[&>td]:bg-sunk!">
          <td colSpan={8} className="py-3!">
            <div className="grid gap-4 text-xs md:grid-cols-[2fr_1fr]">
              <div className="min-w-0">
                <div className="mb-1 font-semibold text-ink">Link context</div>
                <LinkContext r={r} />
                <a
                  href={r.urlFrom}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={r.urlFrom}
                  className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-sm text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
                >
                  <SiteIcon site={r.urlFrom} size={14} />
                  <span className="truncate">{bare(r.urlFrom).slice(0, 70)}</span>
                  <ExternalLink aria-hidden className="size-3 shrink-0" />
                </a>
              </div>
              <dl className="flex min-w-0 flex-col gap-1">
                <DetailRow k="Placement" v={r.semanticLocation || "—"} />
                <DetailRow k="Source country" v={r.country || "—"} />
                <DetailRow k="Platform" v={r.platformTypes.join(", ") || "—"} />
                <DetailRow k="Target status" v={r.urlToStatus != null ? String(r.urlToStatus) : "—"} />
                <DetailRow k="Last seen" v={r.lastSeen ?? "—"} />
              </dl>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

const BACKLINK_SORT: SortColumns<BacklinkRow> = {
  source: (r) => r.domainFrom,
  anchor: (r) => r.anchor,
  type: (r) => r.itemType,
  follow: (r) => r.dofollow,
  dr: (r) => r.domainFromRank,
  spam: (r) => r.spamScore,
  firstSeen: (r) => r.firstSeen,
};

export function BacklinksTab({ loadTable, picked, onPick }: { loadTable: LoadTable } & PickProps) {
  const [filter, setFilter] = useState("all");
  const [rows, setRows] = useState<BacklinkRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  // The open detail row is the row itself, not its place in the table, so it stays with its
  // backlink through a sort or a "Load more" that reorders the list.
  const [openRow, setOpenRow] = useState<BacklinkRow | null>(null);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  const def = BACKLINK_FILTERS.find((f) => f.key === filter)!;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setOpenRow(null);
    setOffset(0);
    loadTable("backlinks", {
      ...def.params,
      limit: PAGE,
      offset: 0,
      extraKey: `${filter}-0`,
    }).then((res) => {
      if (!alive) return;
      setRows(res?.view === "backlinks" ? res.rows : []);
      setTotal(res?.view === "backlinks" ? res.total : 0);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, loadTable]);

  const loadMore = async () => {
    setLoadingMore(true);
    const next = offset + PAGE;
    const res = await loadTable("backlinks", {
      ...def.params,
      limit: PAGE,
      offset: next,
      extraKey: `${filter}-${next}`,
    });
    if (res?.view === "backlinks") {
      setRows((prev) => [...prev, ...res.rows]);
      setOffset(next);
      setTotal(res.total);
    }
    setLoadingMore(false);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? rows.filter(
          (r) =>
            r.domainFrom.toLowerCase().includes(q) ||
            r.anchor.toLowerCase().includes(q) ||
            r.urlTo.toLowerCase().includes(q),
        )
      : rows;
  }, [rows, query]);

  // Sorts the rows already loaded. DataForSEO could order them server-side, but every re-order
  // would be a fresh paid request, so a header click never spends credits (the note beside "Load
  // more" says so).
  const sort = useTableSort(filtered, BACKLINK_SORT);
  // A row's arrival number: its React key, stable however the table is sorted.
  const arrival = useMemo(() => new Map(rows.map((r, i) => [r, i])), [rows]);

  const hasMore = rows.length < total;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChipGroup label="Which backlinks" options={BACKLINK_FILTERS} value={def.key} onChange={setFilter} />
        <div className="flex flex-wrap items-center gap-2">
          <FindInput value={query} onChange={setQuery} placeholder="Filter domain / anchor / URL" />
          <TableExport
            name={`backlinks-${def.key}`}
            label="Export backlinks as CSV"
            getData={() => ({
              headers: [
                "source_domain",
                "source_url",
                "target_url",
                "anchor",
                "type",
                "dofollow",
                "dr_0_100",
                "spam_score",
                "first_seen",
                "last_seen",
                "country",
                "placement",
              ],
              rows: filtered.map((r) => [
                r.domainFrom,
                r.urlFrom,
                r.urlTo,
                r.anchor,
                r.itemType,
                r.dofollow ? "follow" : "nofollow",
                Math.round(r.domainFromRank / 10),
                r.spamScore ?? "",
                r.firstSeen ?? "",
                r.lastSeen ?? "",
                r.country,
                r.semanticLocation,
              ]),
            })}
            disabled={!rows.length}
          />
        </div>
      </div>

      {loading ? (
        <TableSkeleton />
      ) : rows.length === 0 ? (
        <EmptyRow label={def.empty} />
      ) : (
        <>
          <Note>
            Showing {formatNumber(filtered.length)}
            {query ? " (filtered)" : ""} of <b className="font-semibold text-ink">{formatNumber(total)}</b>{" "}
            {def.label.toLowerCase()} backlink{total === 1 ? "" : "s"}
          </Note>

          <div className={TIGHT}>
            <ScrollTable
              head={
                <tr>
                  <SortableTh sort={sort} col="source">Source</SortableTh>
                  <SortableTh sort={sort} col="anchor">Anchor / Target</SortableTh>
                  <SortableTh sort={sort} col="type">Type</SortableTh>
                  <SortableTh sort={sort} col="follow">Follow</SortableTh>
                  <SortableTh sort={sort} col="dr" align="right" className="text-right">DR</SortableTh>
                  <SortableTh sort={sort} col="spam">Spam</SortableTh>
                  <SortableTh sort={sort} col="firstSeen">First seen</SortableTh>
                  <RowActionsHeader />
                </tr>
              }
            >
              {sort.rows.map((r) => {
                const id = `backlink-${filter}-${arrival.get(r)}`;
                return (
                  <BacklinkTableRow
                    key={arrival.get(r)}
                    r={r}
                    id={id}
                    open={openRow === r}
                    on={picked === id}
                    onToggle={() => {
                      setOpenRow(openRow === r ? null : r);
                      onPick(pickBacklink(r, id));
                    }}
                  />
                );
              })}
            </ScrollTable>
          </div>

          {hasMore && !query && (
            <LoadMore
              left={formatNumber(total - rows.length)}
              busy={loadingMore}
              sortedOf={sort.key ? formatNumber(rows.length) : null}
              onClick={loadMore}
            />
          )}
        </>
      )}
    </>
  );
}

/* -------------------------------------------- referring domains tabs --- */

const REFERRING = [
  { value: "domains", label: "Referring domains" },
  { value: "networks", label: "Networks · PBN risk" },
] as const;

export function ReferringDomainsTab({ loadTable, ...pick }: { loadTable: LoadTable } & PickProps) {
  const [sub, setSub] = useState<"domains" | "networks">("domains");
  return (
    <>
      {/* Not Segmented: opening Networks loads its rows, so it must take a press and not an arrow key. */}
      <PressGroup label="Referring domains or networks" options={REFERRING} value={sub} onChange={setSub} />
      {sub === "domains" ? <DomainsTable loadTable={loadTable} {...pick} /> : <NetworksTable loadTable={loadTable} {...pick} />}
    </>
  );
}

const REF_DOMAIN_SORT: SortColumns<ReferringDomainRow> = {
  domain: (r) => r.domain,
  dr: (r) => r.rank,
  backlinks: (r) => r.backlinks,
  // The share the cell shows, not the raw dofollow count.
  dofollow: (r) => (r.backlinks ? r.dofollow / r.backlinks : 0),
  spam: (r) => r.spamScore,
  country: (r) => r.country,
  firstSeen: (r) => r.firstSeen,
};

function DomainsTable({ loadTable, picked, onPick }: { loadTable: LoadTable } & PickProps) {
  const { result, loading } = useTableData(loadTable, "referring-domains", {
    limit: 200,
    orderBy: ["rank,desc"],
  });
  const rows: ReferringDomainRow[] = result?.view === "referring-domains" ? result.rows : [];

  const [query, setQuery] = useState("");
  const [dofollowOnly, setDofollowOnly] = useState(false);

  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          (!query || r.domain.toLowerCase().includes(query.trim().toLowerCase())) &&
          (!dofollowOnly || r.dofollow > 0),
      ),
    [rows, query, dofollowOnly],
  );
  const sort = useTableSort(filtered, REF_DOMAIN_SORT);

  if (loading) return <TableSkeleton />;
  if (!rows.length) return <EmptyRow />;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
          <input type="checkbox" checked={dofollowOnly} onChange={(e) => setDofollowOnly(e.target.checked)} className="size-4 accent-acc" />
          Dofollow only
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <FindInput value={query} onChange={setQuery} placeholder="Filter domain" />
          <TableExport
            name="referring-domains"
            label="Export referring domains as CSV"
            getData={() => ({
              headers: [
                "domain",
                "dr_0_100",
                "backlinks",
                "dofollow_pct",
                "spam_score",
                "country",
                "first_seen",
              ],
              rows: filtered.map((r) => [
                r.domain,
                Math.round(r.rank / 10),
                r.backlinks,
                r.backlinks ? Math.round((r.dofollow / r.backlinks) * 100) : 0,
                r.spamScore ?? "",
                r.country,
                r.firstSeen ?? "",
              ]),
            })}
          />
        </div>
      </div>

      <Note>
        {filtered.length} of {rows.length} referring domains
      </Note>

      <ScrollTable
        head={
          <tr>
            <SortableTh sort={sort} col="domain">Domain</SortableTh>
            <SortableTh sort={sort} col="dr" align="right" className="text-right">DR</SortableTh>
            <SortableTh sort={sort} col="backlinks" align="right" className="text-right">Backlinks</SortableTh>
            <SortableTh sort={sort} col="dofollow" align="right" className="text-right">Dofollow</SortableTh>
            <SortableTh sort={sort} col="spam">Spam</SortableTh>
            <SortableTh sort={sort} col="country">Country</SortableTh>
            <SortableTh sort={sort} col="firstSeen">First seen</SortableTh>
            <RowActionsHeader />
          </tr>
        }
      >
        {sort.rows.map((r, i) => {
          const dofollowPct = r.backlinks ? Math.round((r.dofollow / r.backlinks) * 100) : 0;
          const id = `d:${r.domain}`;
          const on = picked === id;
          return (
            <tr key={`${r.domain}-${i}`} className={`group ${pickedRow(on)}`}>
              <td>
                <span className="flex items-center gap-2">
                  <SiteIcon site={r.domain} />
                  <Pick on={on} title={r.domain} onPick={() => onPick({ id, kind: "Referring domain", site: r.domain, item: referringDomainItem(r) })} className={SITE_NAME}>
                    {r.domain}
                  </Pick>
                  <OpenLink url={`https://${r.domain}`} />
                </span>
              </td>
              <td className="text-right">
                <Dr rank={r.rank} />
              </td>
              <td className="text-right">{r.backlinks.toLocaleString()}</td>
              <td className="text-right">{dofollowPct}%</td>
              <td>
                <SpamMark score={r.spamScore} />
              </td>
              <td className="text-ink2">{r.country || "—"}</td>
              <td className="whitespace-nowrap text-ink2">{r.firstSeen ?? "—"}</td>
              <RowActionsCell item={() => referringDomainItem(r)} />
            </tr>
          );
        })}
      </ScrollTable>
      {!filtered.length && <EmptyRow label="No referring domains match these filters." />}
    </>
  );
}

const NETWORK_SORT: SortColumns<ReferringNetworkRow> = {
  subnet: (r) => r.network,
  domains: (r) => r.referringDomains,
  backlinks: (r) => r.backlinks,
  tld: (r) => r.topTld,
  platform: (r) => r.topPlatform,
  risk: (r) => r.risk,
};

function NetworksTable({ loadTable, picked, onPick }: { loadTable: LoadTable } & PickProps) {
  const { result, loading } = useTableData(loadTable, "networks", { limit: 100, extraKey: "net" });
  const rows: ReferringNetworkRow[] = result?.view === "networks" ? result.rows : [];
  const sort = useTableSort(rows, NETWORK_SORT);

  if (loading) return <TableSkeleton />;
  if (!rows.length) return <EmptyRow label="No referring networks returned." />;

  return (
    <>
      <Note>
        Many referring domains sharing one subnet — concentrated on a single TLD/platform — is a
        link-network (PBN) signal. Diverse subnets (CDN pools) score low.
      </Note>
      <ScrollTable
        head={
          <tr>
            <SortableTh sort={sort} col="subnet">Subnet</SortableTh>
            <SortableTh sort={sort} col="domains" align="right" className="text-right">Ref. domains</SortableTh>
            <SortableTh sort={sort} col="backlinks" align="right" className="text-right">Backlinks</SortableTh>
            <SortableTh sort={sort} col="tld">Top TLD</SortableTh>
            <SortableTh sort={sort} col="platform">Top platform</SortableTh>
            <SortableTh sort={sort} col="risk" className="w-32">PBN risk</SortableTh>
            <RowActionsHeader />
          </tr>
        }
      >
        {sort.rows.map((r, i) => {
          const id = `net:${r.network}`;
          const on = picked === id;
          return (
            <tr key={`${r.network}-${i}`} className={`group ${pickedRow(on)}`}>
              <td>
                <Pick
                  on={on}
                  onPick={() =>
                    onPick({
                      id,
                      kind: "Subnet",
                      item: networkItem(r),
                      note: r.risk >= 66 ? "Many of its domains share one TLD or platform. Check them before you rely on these links." : null,
                    })
                  }
                  className="font-mono"
                >
                  {r.network}
                </Pick>
              </td>
              <td className="text-right font-medium">{r.referringDomains.toLocaleString()}</td>
              <td className="text-right">{r.backlinks.toLocaleString()}</td>
              <td className="text-ink2">{r.topTld ? `.${r.topTld}` : "—"}</td>
              <td className="text-ink2">{capital(r.topPlatform || "—")}</td>
              <td>
                <RiskMark risk={r.risk} />
              </td>
              <RowActionsCell item={() => networkItem(r)} />
            </tr>
          );
        })}
      </ScrollTable>
    </>
  );
}

/* ------------------------------------------------------ anchors tab --- */

const ANCHOR_SORT: SortColumns<AnchorTableRow> = {
  anchor: (r) => r.anchor,
  backlinks: (r) => r.backlinks,
  domains: (r) => r.referringDomains,
  dofollow: (r) => r.dofollowDomains,
  spam: (r) => r.spamScore,
};

const pickAnchor = (r: AnchorTableRow, id: string): Picked => ({
  id,
  kind: "Anchor",
  item: anchorItem(r),
  note: r.spammy ? "Many backlinks from very few domains." : r.overOptimized ? "A commercial anchor, repeated more than looks natural." : null,
});

export function AnchorsTab({ loadTable, picked, onPick }: { loadTable: LoadTable } & PickProps) {
  const { result, loading } = useTableData(loadTable, "anchors", { limit: 100 });
  const rows: AnchorTableRow[] = result?.view === "anchors" ? result.rows : [];
  // Only the table re-orders; the distribution bars above stay "by referring domains".
  const sort = useTableSort(rows, ANCHOR_SORT);
  // Two anchors can read the same once they're shown, so a row is known by its place in the list.
  const place = useMemo(() => new Map(rows.map((r, i) => [r, `a:${i}`])), [rows]);

  if (loading) return <TableSkeleton />;
  if (!rows.length) return <EmptyRow />;

  const max = Math.max(1, ...rows.map((r) => r.referringDomains));
  const flagged = rows.filter((r) => r.overOptimized || r.spammy);
  const idOf = (r: AnchorTableRow) => place.get(r) ?? "";

  return (
    <>
      {flagged.length > 0 && (
        <div className="flex flex-wrap items-start gap-x-4 gap-y-1 rounded-lg border border-line bg-panel px-4 py-3 text-xs leading-[18px] text-ink">
          <StatusMark tone="mid" className="font-medium">
            {flagged.length} anchor{flagged.length > 1 ? "s" : ""} flagged.
          </StatusMark>
          <span className="min-w-0 flex-[1_1_320px] text-ink2">
            Over-optimized commercial anchors or huge backlink counts from very few domains (a
            link-farm fingerprint) can look manipulative to search engines.
          </span>
        </div>
      )}

      <Panel title="Distribution — by referring domains">
        <div className="flex flex-col p-2">
          {rows.slice(0, 12).map((r) => {
            const id = idOf(r);
            const on = picked === id;
            const toxic = (r.spamScore ?? 0) >= 20;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={on}
                onClick={() => onPick(pickAnchor(r, id))}
                className={`grid cursor-pointer grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_92px] items-center gap-3 rounded-[5px] px-2 py-1 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${on ? "bg-tint" : "hover:bg-sunk"}`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-ink">{r.anchor || "(empty)"}</span>
                  {r.overOptimized && <span className="rn-tag">over-optimized</span>}
                  {r.spammy && <span className="rn-tag">spam pattern</span>}
                  {toxic && !r.spammy && <span className="rn-tag">spam {r.spamScore}</span>}
                </span>
                <Meter share={Math.max(0.02, r.referringDomains / max)} color={toxic ? "var(--bad)" : "var(--s1)"} className="h-2" />
                <span className="text-right text-ink2">{r.referringDomains.toLocaleString()} domains</span>
              </button>
            );
          })}
        </div>
      </Panel>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-xs font-semibold text-ink">
          Anchor text <span className="rn-tag font-normal">{rows.length}</span>
        </h3>
        <TableExport
          name="anchors"
          label="Export anchors as CSV"
          getData={() => ({
            headers: [
              "anchor",
              "backlinks",
              "referring_domains",
              "dofollow_domains",
              "spam_score",
              "over_optimized",
              "spam_pattern",
            ],
            rows: rows.map((r) => [
              r.anchor,
              r.backlinks,
              r.referringDomains,
              r.dofollowDomains,
              r.spamScore ?? "",
              r.overOptimized ? "yes" : "",
              r.spammy ? "yes" : "",
            ]),
          })}
        />
      </div>

      <ScrollTable
        head={
          <tr>
            <SortableTh sort={sort} col="anchor">Anchor</SortableTh>
            <SortableTh sort={sort} col="backlinks" align="right" className="text-right">Backlinks</SortableTh>
            <SortableTh sort={sort} col="domains" align="right" className="text-right">Ref. domains</SortableTh>
            <SortableTh sort={sort} col="dofollow" align="right" className="text-right">Dofollow domains</SortableTh>
            <SortableTh sort={sort} col="spam">Spam</SortableTh>
            <RowActionsHeader />
          </tr>
        }
      >
        {sort.rows.map((r) => {
          const id = idOf(r);
          const on = picked === id;
          return (
            <tr key={id} className={`group ${pickedRow(on)}`}>
              <td className="max-w-[320px]">
                <span className="flex items-center gap-1.5">
                  <Pick on={on} onPick={() => onPick(pickAnchor(r, id))} className="truncate">
                    {r.anchor || <span className="text-ink2">(empty)</span>}
                  </Pick>
                  {r.overOptimized && <span className="rn-tag shrink-0">over-opt</span>}
                  {r.spammy && <span className="rn-tag shrink-0">spam</span>}
                </span>
              </td>
              <td className="text-right">{r.backlinks.toLocaleString()}</td>
              <td className="text-right font-medium">{r.referringDomains.toLocaleString()}</td>
              <td className="text-right">{r.dofollowDomains.toLocaleString()}</td>
              <td>
                <SpamMark score={r.spamScore} />
              </td>
              <RowActionsCell item={() => anchorItem(r)} />
            </tr>
          );
        })}
      </ScrollTable>
    </>
  );
}

/* -------------------------------------------------- best pages tab --- */

const BEST_PAGE_SORT: SortColumns<DomainPageTableRow> = {
  page: (r) => r.url,
  domains: (r) => r.referringDomains,
  backlinks: (r) => r.backlinks,
  rank: (r) => r.rank,
  spam: (r) => r.spamScore,
  words: (r) => r.wordsCount,
};

export function PagesTab({ loadTable, picked, onPick }: { loadTable: LoadTable } & PickProps) {
  const { result, loading } = useTableData(loadTable, "pages", {
    limit: 100,
    orderBy: ["page_summary.referring_domains,desc"],
  });
  const rows: DomainPageTableRow[] = result?.view === "pages" ? result.rows : [];
  const sort = useTableSort(rows, BEST_PAGE_SORT);

  if (loading) return <TableSkeleton />;
  if (!rows.length) return <EmptyRow />;

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-[1_1_360px]">
          <Note>
            Your most-linked pages — the content that earns links. Double down on what works and point
            internal links from these to your priority pages.
          </Note>
        </div>
        <TableExport
          name="best-pages-by-links"
          label="Export pages as CSV"
          getData={() => ({
            headers: ["url", "referring_domains", "backlinks", "dr_0_100", "spam_score", "words"],
            rows: rows.map((r) => [
              r.url,
              r.referringDomains,
              r.backlinks,
              Math.round(r.rank / 10),
              r.spamScore ?? "",
              r.wordsCount ?? "",
            ]),
          })}
        />
      </div>

      <div className={TIGHT}>
        <ScrollTable
          head={
            <tr>
              <SortableTh sort={sort} col="page">Page</SortableTh>
              <SortableTh sort={sort} col="domains" align="right" className="text-right">Ref. domains</SortableTh>
              <SortableTh sort={sort} col="backlinks" align="right" className="text-right">Backlinks</SortableTh>
              <SortableTh sort={sort} col="rank" align="right" className="text-right">Rank</SortableTh>
              <SortableTh sort={sort} col="spam">Spam</SortableTh>
              <SortableTh sort={sort} col="words" align="right" className="text-right">Words</SortableTh>
              <RowActionsHeader />
            </tr>
          }
        >
          {sort.rows.map((r, i) => {
            const id = `p:${r.url}`;
            const on = picked === id;
            return (
              <tr key={`${r.url}-${i}`} className={`group ${pickedRow(on)}`}>
                <td className="max-w-[360px]">
                  <span className="flex items-center gap-2">
                    <SiteIcon site={r.url} />
                    <Pick on={on} onPick={() => onPick({ id, kind: "Page", site: r.url, item: bestPageItem(r) })} className="truncate">
                      {bare(r.url)}
                    </Pick>
                    <OpenLink url={r.url} />
                  </span>
                  {r.title && <div className="truncate text-[11px] text-ink2">{r.title}</div>}
                </td>
                <td className="text-right font-medium">{r.referringDomains.toLocaleString()}</td>
                <td className="text-right">{r.backlinks.toLocaleString()}</td>
                <td className="text-right">
                  <Dr rank={r.rank} />
                </td>
                <td>
                  <SpamMark score={r.spamScore} />
                </td>
                <td className="text-right text-ink2">{r.wordsCount != null ? r.wordsCount.toLocaleString() : "—"}</td>
                <RowActionsCell item={() => bestPageItem(r)} />
              </tr>
            );
          })}
        </ScrollTable>
      </div>
    </>
  );
}
