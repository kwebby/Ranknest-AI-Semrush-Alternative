"use client";

import { useMemo, useState } from "react";
import { EmptyRow, ScrollTable, TableSkeleton } from "@/components/seo/TablePrimitives";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { Meter, Panel } from "@/components/reports/kit";
import { Blank, ChipGroup, Hint, Notice, OpenLink, Pick, SITE_NAME, TIGHT, TIGHTER, TableExport, VersusForm, pickedRow, useVersus, type Picked } from "@/components/serp/parts";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { compactNumber, formatNumber } from "@/lib/gsc/core";
import type { DomainCompareRow, GapFootprint, GapKeywordRow, GapQuadrant } from "@/lib/domain/types";
import { compareItem, gapItem } from "./items";
import { HeatCell, HeatKey, Intent } from "./marks";
import type { PickProps } from "./Overview";
import { siteColors } from "./positions";

/**
 * Competitor Analysis' Compare and Keyword Gap tabs, and the Overlap view.
 *
 * SPENDING: Compare and "Find gaps" run theirs, and so does choosing another kind of gap after a run,
 * as it always has. The Overlap view draws the last gap that ran. It has no way to run one.
 */

interface TabProps extends PickProps {
  subject: string;
  locationName: string;
  languageCode: string;
}

/* ------------------------------------------------------------ compare --- */

const DOMAIN_COMPARE_SORT: SortColumns<DomainCompareRow> = {
  domain: (r) => r.domain,
  authority: (r) => r.authority,
  traffic: (r) => r.organicTraffic,
  keywords: (r) => r.organicKeywords,
  paid: (r) => r.paidTraffic,
  backlinks: (r) => r.backlinks,
  domains: (r) => r.referringDomains,
};

export function CompareTab({ subject, locationName, languageCode, picked, onPick }: TabProps) {
  const versus = useVersus({ usual: subject, initial: () => [], refuseYou: true });
  const [rows, setRows] = useState<DomainCompareRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const sort = useTableSort(rows ?? [], DOMAIN_COMPARE_SORT);

  const run = async (you: string, competitors: string[]) => {
    setLoading(true);
    setFailed(false);
    setRows(null);
    try {
      const res = await fetch("/api/domain/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targets: [you, ...competitors], locationName, languageCode }),
      });
      const json = await res.json();
      if (json && !json.error) setRows(json.rows ?? []);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const most = Math.max(1, ...(rows ?? []).map((x) => Number(x.organicTraffic) || 0));

  return (
    <>
      <VersusForm versus={versus} analyzed={subject} run="Compare" busy={loading} onRun={() => run(versus.you, versus.competitors)} />

      {failed && (
        <Notice tone="bad" status="Failed">
          Couldn’t run the comparison. Try again.
        </Notice>
      )}
      {loading && <TableSkeleton />}

      {rows &&
        !loading &&
        (rows.length === 0 ? (
          <EmptyRow />
        ) : (
          <div className={TIGHT}>
            <ScrollTable
              head={
                <tr>
                  <SortableTh sort={sort} col="domain">Domain</SortableTh>
                  <SortableTh sort={sort} col="authority" align="right" className="text-right">Authority</SortableTh>
                  <SortableTh sort={sort} col="traffic" align="right" className="text-right">Organic Traffic</SortableTh>
                  <SortableTh sort={sort} col="keywords" align="right" className="text-right">Keywords</SortableTh>
                  <SortableTh sort={sort} col="paid" align="right" className="text-right">Paid Traffic</SortableTh>
                  <SortableTh sort={sort} col="backlinks" align="right" className="text-right">Backlinks</SortableTh>
                  <SortableTh sort={sort} col="domains" align="right" className="text-right">Ref. Domains</SortableTh>
                  <RowActionsHeader />
                </tr>
              }
            >
              {/* Your domain comes back first; once sorted it can sit anywhere, so "You" follows the
                  row itself rather than its position. */}
              {sort.rows.map((r) => {
                const you = r === rows[0];
                const id = `c:${r.domain}`;
                const on = picked === id;
                return (
                  <tr key={r.domain} className={`group ${pickedRow(on)}`}>
                    <td>
                      <span className="flex items-center gap-2">
                        <SiteIcon site={r.domain} />
                        <Pick
                          on={on}
                          title={r.domain}
                          onPick={() => onPick({ id, kind: you ? "You" : "Competitor", site: r.domain, item: compareItem(r, you) })}
                          className={SITE_NAME}
                        >
                          {r.domain}
                        </Pick>
                        {you && <span className="rn-tag border-acc text-acc-ink">You</span>}
                      </span>
                    </td>
                    <td className="text-right font-medium">{r.authority ?? "—"}</td>
                    <td>
                      <span className="flex items-center justify-end gap-2">
                        <span className="w-16 shrink-0">
                          <Meter share={r.organicTraffic / most} />
                        </span>
                        <span className="w-12 text-right font-medium">{compactNumber(r.organicTraffic)}</span>
                      </span>
                    </td>
                    <td className="text-right">{compactNumber(r.organicKeywords)}</td>
                    <td className="text-right">{compactNumber(r.paidTraffic)}</td>
                    <td className="text-right">{r.backlinks != null ? compactNumber(r.backlinks) : "—"}</td>
                    <td className="text-right">{r.referringDomains != null ? compactNumber(r.referringDomains) : "—"}</td>
                    <RowActionsCell item={() => compareItem(r, you)} />
                  </tr>
                );
              })}
            </ScrollTable>
          </div>
        ))}

      {!rows && !loading && (
        <Hint>
          Pick <b className="font-semibold text-ink">You</b>, add competitors, and click{" "}
          <b className="font-semibold text-ink">Compare</b> for a side-by-side of traffic, keywords, authority and backlinks.
        </Hint>
      )}
    </>
  );
}

/* -------------------------------------------------------- keyword gap --- */

const QUADRANTS: { key: GapQuadrant; label: string; hint: string }[] = [
  { key: "missing", label: "Missing", hint: "All competitors rank, you don’t — your biggest gaps" },
  { key: "weak", label: "Weak", hint: "You rank, but worse than a competitor" },
  { key: "strong", label: "Strong", hint: "You out-rank every competitor" },
  { key: "shared", label: "Shared", hint: "You and ≥1 competitor both rank" },
  { key: "untapped", label: "Untapped", hint: "Some (not all) competitors rank, you don’t" },
];

const quadrantOf = (key: GapQuadrant) => QUADRANTS.find((q) => q.key === key)!;

/** A gap that has run, for the Overlap view to draw again. */
export interface GapRun {
  you: string;
  quadrant: GapQuadrant;
  columns: string[];
  rows: GapKeywordRow[];
  footprint: GapFootprint[];
}

const LARGEST = 88;

function Footprint({ data, picked, onPick }: { data: GapFootprint[] } & PickProps) {
  const max = Math.max(1, ...data.map((d) => d.keywords));
  // Your site first, as it's listed, then up to four competitors: five colours at most.
  const colors = useMemo(() => siteColors(data.map((d) => d.domain)), [data]);

  return (
    <Panel title="Keyword footprint — you vs competitors" subtitle="Circle area is how many organic keywords each domain ranks for.">
      <div role="group" aria-label="Organic keywords each domain ranks for" className="flex flex-wrap items-end justify-around gap-3 px-4 py-3">
        {data.map((d) => {
          const id = `f:${d.domain}`;
          const on = picked === id;
          const size = Math.max(6, Math.round(Math.sqrt(d.keywords / max) * LARGEST));
          return (
            <button
              key={d.domain}
              type="button"
              aria-pressed={on}
              aria-label={`${d.domain}${d.you ? ", you" : ""}: ${formatNumber(d.keywords)} organic keywords`}
              title={`${formatNumber(d.keywords)} organic keywords`}
              onClick={() =>
                onPick({
                  id,
                  kind: d.you ? "You" : "Competitor",
                  site: d.domain,
                  item: {
                    source: "Keyword footprint",
                    title: d.you ? `${d.domain} (you)` : d.domain,
                    fields: [["Organic keywords", d.keywords]],
                    url: `https://${d.domain}`,
                  },
                })
              }
              className={`flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-md border px-3 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${on ? "border-acc bg-tint" : "border-transparent hover:bg-sunk"}`}
            >
              <span
                aria-hidden
                className={`rounded-full ${d.you ? "outline-2 outline-offset-2 outline-ink3" : ""}`}
                style={{ width: size, height: size, backgroundColor: colors.get(d.domain) }}
              />
              <span className="mt-1 font-semibold text-ink">{compactNumber(d.keywords)}</span>
              <span className="flex max-w-[170px] items-center gap-1.5 text-ink">
                <SiteIcon site={d.domain} size={14} />
                <span className="truncate">{d.domain}</span>
              </span>
              <span className="text-[11px] text-ink2">{d.you ? "you" : "competitor"}</span>
            </button>
          );
        })}
      </div>
    </Panel>
  );
}

const gapExport = (run: GapRun) => ({
  headers: ["keyword", "volume", "kd", "intent", "cpc", "you", ...run.columns],
  rows: run.rows.map((r) => [
    r.keyword,
    r.volume,
    r.kd ?? "",
    r.intent,
    r.cpc ?? "",
    r.you ?? "",
    ...run.columns.map((c) => r.positions[c] ?? ""),
  ]),
});

const pickGap = (r: GapKeywordRow, run: GapRun): Picked => {
  const { label, hint } = quadrantOf(run.quadrant);
  return { id: `k:${r.keyword}`, kind: "Keyword gap", item: gapItem(r, `${label} — ${hint}`, run.columns), note: `You are ${run.you}.` };
};

/** Keywords down the side, sites along the top, and every position as a heatmap cell. */
function GapTable({ run, picked, onPick }: { run: GapRun } & PickProps) {
  const { rows, columns } = run;
  // One position column per competitor the gap came back with, so the columns follow the run.
  // Positions sort #1-first on the first click; a domain that does not rank sorts last.
  const sortColumns = useMemo(() => {
    const out: SortColumns<GapKeywordRow> = {
      keyword: (r) => r.keyword,
      volume: (r) => r.volume,
      kd: (r) => r.kd,
      intent: (r) => r.intent,
      cpc: (r) => r.cpc,
      you: { value: (r) => r.you, first: "asc" },
    };
    for (const c of columns) out[`c:${c}`] = { value: (r) => r.positions[c] ?? null, first: "asc" };
    return out;
  }, [columns]);
  const sort = useTableSort(rows, sortColumns);

  if (rows.length === 0) return <EmptyRow label="No keywords in this quadrant — try another quadrant or different competitors." />;

  return (
    <div className={TIGHTER}>
      <ScrollTable
        head={
          <tr>
            <SortableTh sort={sort} col="keyword">Keyword</SortableTh>
            <SortableTh sort={sort} col="volume" align="right" className="text-right">Volume</SortableTh>
            <SortableTh sort={sort} col="kd" align="right" className="text-right">KD</SortableTh>
            <SortableTh sort={sort} col="intent">Intent</SortableTh>
            <SortableTh sort={sort} col="cpc" align="right" className="text-right">CPC</SortableTh>
            <SortableTh sort={sort} col="you" title={run.you}>
              <SiteIcon site={run.you} size={14} /> You
            </SortableTh>
            {columns.map((c) => (
              <SortableTh key={c} sort={sort} col={`c:${c}`} title={c}>
                <SiteIcon site={c} size={14} />
                <span className="max-w-[58px] truncate">{c}</span>
              </SortableTh>
            ))}
            <RowActionsHeader />
          </tr>
        }
      >
        {sort.rows.map((r, i) => {
          const pick = pickGap(r, run);
          const on = picked === pick.id;
          const url = r.youUrl || Object.values(r.urls)[0];
          return (
            <tr key={`${r.keyword}-${i}`} className={`group ${pickedRow(on)}`}>
              <td className="max-w-[260px] min-w-[170px]">
                <span className="flex items-center gap-1">
                  <Pick on={on} onPick={() => onPick(pick)} className="font-medium [overflow-wrap:anywhere]">
                    {r.keyword}
                  </Pick>
                  {url && <OpenLink url={url} />}
                </span>
              </td>
              <td className="text-right">{formatNumber(r.volume)}</td>
              <td className="text-right">{r.kd ?? "—"}</td>
              <td>
                <Intent intent={r.intent} />
              </td>
              <td className="text-right text-ink2">{r.cpc != null ? `$${r.cpc.toFixed(2)}` : "—"}</td>
              <td className="min-w-16">
                <HeatCell position={r.you} />
              </td>
              {columns.map((c) => (
                <td key={c} className="min-w-16">
                  <HeatCell position={r.positions[c] ?? null} />
                </td>
              ))}
              <RowActionsCell item={() => pick.item} />
            </tr>
          );
        })}
      </ScrollTable>
    </div>
  );
}

export function GapTab({ subject, locationName, languageCode, picked, onPick, onRan }: TabProps & { /** Keeps the last gap for the Overlap view. */ onRan: (run: GapRun) => void }) {
  const versus = useVersus({ usual: subject, initial: () => [], refuseYou: true });
  const [you, setYou] = useState("");
  const [competitors, setCompetitors] = useState<string[]>([]);
  const [quadrant, setQuadrant] = useState<GapQuadrant>("missing");
  const [rows, setRows] = useState<GapKeywordRow[] | null>(null);
  const [columns, setColumns] = useState<string[]>([]);
  const [footprint, setFootprint] = useState<GapFootprint[]>([]);
  const [loading, setLoading] = useState(false);
  /**
   * NOTE: `failed` is set but not rendered: a failed run leaves the table empty, with no error row.
   */
  const [, setFailed] = useState(false);

  const run = async (q: GapQuadrant, yourDomain: string, comps: string[]) => {
    if (!yourDomain || !comps.length) return;
    setLoading(true);
    setFailed(false);
    setRows(null);
    try {
      const res = await fetch("/api/domain/keyword-gap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          you: yourDomain,
          competitors: comps,
          quadrant: q,
          locationName,
          languageCode,
        }),
      });
      const json = await res.json();
      if (json && !json.error) {
        const found: GapKeywordRow[] = json.rows ?? [];
        const sites: string[] = json.competitors ?? comps;
        const sizes: GapFootprint[] = Array.isArray(json.footprint) && json.footprint.length ? json.footprint : footprint;
        setRows(found);
        setColumns(sites);
        setFootprint(sizes);
        onRan({ you: yourDomain, quadrant: q, columns: sites, rows: found, footprint: sizes });
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const hasRun = !!you && competitors.length > 0;
  const { hint } = quadrantOf(quadrant);
  const shown: GapRun | null = rows ? { you, quadrant, columns, rows, footprint } : null;

  return (
    <>
      <VersusForm
        versus={versus}
        analyzed={subject}
        run="Find gaps"
        busy={loading}
        onRun={() => {
          setYou(versus.you);
          setCompetitors(versus.competitors);
          run(quadrant, versus.you, versus.competitors);
        }}
      />

      {hasRun && footprint.length > 0 && <Footprint data={footprint} picked={picked} onPick={onPick} />}

      {hasRun && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ChipGroup
              label="Which keywords"
              options={QUADRANTS}
              value={quadrant}
              onChange={(q) => {
                setQuadrant(q);
                if (you && competitors.length) run(q, you, competitors);
              }}
            />
            {shown && shown.rows.length > 0 && (
              <TableExport name={`keyword-gap-${you}`} label="Export keyword gap as CSV" getData={() => gapExport(shown)} />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <p className="text-xs text-ink2">{hint}.</p>
            <HeatKey />
          </div>

          {loading ? <TableSkeleton /> : shown ? <GapTable run={shown} picked={picked} onPick={onPick} /> : null}
        </>
      )}

      {!hasRun && !loading && (
        <Hint>
          Pick <b className="font-semibold text-ink">You</b>, add competitors, and click{" "}
          <b className="font-semibold text-ink">Find gaps</b> to see the keywords your competitors rank for — split into
          Missing, Weak, Strong, Shared and Untapped.
        </Hint>
      )}
    </>
  );
}

/** The Overlap view: the last keyword gap that ran for this report, drawn again from memory. */
export function Overlap({ run, picked, onPick }: { run: GapRun | null } & PickProps) {
  if (!run) {
    return (
      <Blank title="No keyword gap yet">
        Run one in the <b className="font-semibold text-ink">Keyword Gap</b> tab. This view then shows who ranks for each
        keyword, and how well. Looking here never uses your DataForSEO balance.
      </Blank>
    );
  }
  const { label, hint } = quadrantOf(run.quadrant);
  return (
    <>
      {run.footprint.length > 0 && <Footprint data={run.footprint} picked={picked} onPick={onPick} />}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-xs text-ink2">
          <b className="font-semibold text-ink">{label}</b>: {hint}. {formatNumber(run.rows.length)}{" "}
          {run.rows.length === 1 ? "keyword" : "keywords"} from the last gap you ran. Choose another kind in the Keyword Gap tab.
        </p>
        <span className="flex flex-wrap items-center gap-3">
          <HeatKey />
          {run.rows.length > 0 && <TableExport name={`keyword-gap-${run.you}`} label="Export keyword gap as CSV" getData={() => gapExport(run)} />}
        </span>
      </div>
      <GapTable run={run} picked={picked} onPick={onPick} />
    </>
  );
}
