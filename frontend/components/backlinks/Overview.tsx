"use client";

import { useMemo, type ReactNode } from "react";
import { Rocket, Sparkles, ThumbsUp, TriangleAlert } from "lucide-react";
import { compactNumber, formatNumber } from "@/lib/gsc/core";
import type { BacklinkCompetitorRow, BacklinkNetworkNode, BacklinkOverview } from "@/lib/backlinks/types";
import { RowActions, RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { AreaChart, BarList, DivergingBars, Donut, Funnel, Gauge, Histogram, PALETTE, Radar } from "@/components/charts/Viz";
import { Figure, Figures, Key, Meter, Panel } from "@/components/reports/kit";
import { Blank, Change, OpenLink, Pick, SITE_NAME, SIX, TIGHTER, Working, pickedRow, type Picked } from "@/components/serp/parts";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { MonthTable } from "./Growth";
import { analysisItem, bare, bestPageItem, similarProfileItem } from "./items";
import { SpamMark } from "./marks";
import type { Month } from "./months";
import { NetworkMap, pickNode } from "./NetworkMap";
import { pct, type BacklinkAnalysis } from "./useBacklinks";

/** The Backlink Analyzer's Overview tab. All of it comes with the report, so nothing here loads anything. */

export interface PickProps {
  picked: string | null;
  onPick: (picked: Picked) => void;
}

/** Cards side by side while they're each at least 340 px wide. */
/** Two beside each other where each is wide enough for its chart's dates, and one above the other where they aren't. */
const PAIR = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,380px),1fr))] gap-3";

function Card({ title, info, right, children }: { title: string; info?: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="font-semibold text-ink">{title}</h3>
        <span className="flex items-center gap-3 text-[11px] text-ink2">
          {info && <span>{info}</span>}
          {right}
        </span>
      </div>
      {children}
    </section>
  );
}

function NoData({ children = "No data" }: { children?: string }) {
  return <p className="py-6 text-center text-xs text-ink2">{children}</p>;
}

/* -------------------------------------------------------- AI verdict --- */

function AnalysisList({ icon, title, items, ordered }: { icon: ReactNode; title: string; items: string[]; ordered?: boolean }) {
  const List = ordered ? "ol" : "ul";
  return (
    <div className="flex min-w-0 flex-col gap-2 px-4 py-3">
      <h4 className="flex items-center gap-1.5 font-semibold text-ink [&_svg]:size-3.5">
        {icon}
        {title}
        <span className="rn-tag font-normal">{items.length}</span>
      </h4>
      {items.length === 0 ? (
        <p className="text-ink2">—</p>
      ) : (
        <List className="flex flex-col gap-1.5">
          {items.map((item, i) => (
            <li key={i} className="flex gap-2">
              <span aria-hidden={!ordered} className="shrink-0 text-ink2">
                {ordered ? `${i + 1}.` : "•"}
              </span>
              <span className="min-w-0">
                {/* The user's AI model wrote it. */}
                <SiteText untrusted>{item}</SiteText>
              </span>
            </li>
          ))}
        </List>
      )}
    </div>
  );
}

export function AnalysisCard({ analysis, analyzing, onAnalyze }: { analysis: BacklinkAnalysis | null; analyzing: boolean; onAnalyze: () => void }) {
  if (analyzing) return <Working>Analyzing this backlink profile…</Working>;

  if (!analysis) {
    return (
      <Blank
        title="Let AI read this profile"
        action={
          <button type="button" onClick={onAnalyze} className="rn-btn rn-btn-pri mt-1">
            <Sparkles aria-hidden /> Analyze with AI
          </button>
        }
      >
        Get a health verdict, the real risks (toxic links, anchor over-optimization, link-velocity drops), and a prioritized list of
        link-building opportunities.
      </Blank>
    );
  }

  const found = !!analysis.verdict || analysis.strengths.length > 0 || analysis.risks.length > 0 || analysis.opportunities.length > 0;
  return (
    <section aria-label="AI analysis" className="rounded-lg border border-line bg-panel text-xs leading-[18px] text-ink">
      <div className="flex min-h-11 items-center gap-2 border-b border-line px-4 py-2">
        <Sparkles aria-hidden className="size-3.5 text-acc-ink" />
        <h3 className="font-semibold">AI analysis</h3>
        {analysis.model && analysis.model !== "none" && <span className="rn-tag">{analysis.model}</span>}
        {found && <RowActions alwaysVisible className="-my-1 ml-auto" item={() => analysisItem(analysis)} />}
      </div>
      {analysis.verdict && (
        <p className="border-b border-line px-4 py-3 text-[13px] leading-5">
          <SiteText untrusted>{analysis.verdict}</SiteText>
        </p>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
        <AnalysisList icon={<ThumbsUp aria-hidden className="text-ok" />} title="Strengths" items={analysis.strengths} />
        <AnalysisList icon={<TriangleAlert aria-hidden className="text-bad" />} title="Risks" items={analysis.risks} />
        <AnalysisList icon={<Rocket aria-hidden className="text-acc-ink" />} title="Opportunities" items={analysis.opportunities} ordered />
      </div>
      {analysis.note && (
        <p className="flex items-start gap-2 border-t border-line px-4 py-3">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-mid" />
          {analysis.note}
        </p>
      )}
    </section>
  );
}

/* ---------------------------------------------------------- overview --- */

const NODE_SORT: SortColumns<BacklinkNetworkNode> = {
  domain: (n) => n.domain,
  dr: (n) => n.rank,
  spam: (n) => n.spam,
};

/** The map of top referring domains, with its table beside it. */
function NetworkGraph({ target, nodes, picked, onPick }: { target: string; nodes: BacklinkNetworkNode[] } & PickProps) {
  const sort = useTableSort(nodes, NODE_SORT);
  return (
    <Panel title="Network Graph" actions={<span className="text-[11px] text-ink2">top referring domains</span>}>
      {nodes.length === 0 ? (
        <NoData />
      ) : (
        // The gap is the line between them, beside or below.
        <div className="flex flex-wrap items-stretch gap-px bg-line">
          <div className="min-w-0 flex-[1.2_1_400px] bg-panel">
            <NetworkMap target={target} nodes={nodes} picked={picked} onPick={onPick} />
          </div>
          <div className="min-w-0 flex-[1_1_360px] bg-panel">
            <div className="max-h-[340px] overflow-y-auto">
              <table className="rn-tbl">
                <thead>
                  <tr>
                    <SortableTh sort={sort} col="domain">Domain</SortableTh>
                    <SortableTh sort={sort} col="dr" align="right" className="text-right">DR</SortableTh>
                    <SortableTh sort={sort} col="spam">Spam</SortableTh>
                  </tr>
                </thead>
                <tbody>
                  {sort.rows.map((n) => {
                    const pick = pickNode(n);
                    const on = picked === pick.id;
                    return (
                      <tr key={n.domain} className={pickedRow(on)}>
                        <td>
                          <Pick on={on} title={n.domain} onPick={() => onPick(pick)} className="flex items-center gap-2">
                            <SiteIcon site={n.domain} />
                            <span className={SITE_NAME}>{n.domain}</span>
                          </Pick>
                        </td>
                        <td className="text-right font-medium">{n.rank}</td>
                        <td>
                          <SpamMark score={n.spam} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}

const SIMILAR_SORT: SortColumns<BacklinkCompetitorRow> = {
  domain: (c) => c.domain,
  shared: (c) => c.intersections,
  competition: (c) => c.competition,
};

const NEW_LOST = (
  <>
    <Key shape="square" color="var(--s1)">New</Key>
    <Key shape="square" color="var(--bad)">Lost</Key>
  </>
);

export function OverviewTab({ overview, months, picked, onPick }: { overview: BacklinkOverview; months: Month[] } & PickProps) {
  const authority = Math.round((overview.rank ?? 0) / 10);

  const radar = overview.radar ?? {
    linkPower: authority,
    trust: overview.spamScore != null ? Math.max(0, 100 - overview.spamScore) : 80,
    dofollow: pct(overview.dofollow, overview.dofollow + overview.nofollow),
    editorial: overview.health?.editorialPct ?? 0,
    diversity: overview.referringSubnets
      ? Math.min(100, Math.round((overview.referringDomains / (4 * overview.referringSubnets)) * 100))
      : 0,
  };
  const axes = [
    { label: "Link Power", value: radar.linkPower },
    { label: "Trust", value: radar.trust },
    { label: "Dofollow", value: radar.dofollow },
    { label: "Editorial", value: radar.editorial },
    { label: "Diversity", value: radar.diversity },
  ];

  const nodes = overview.networkNodes ?? [];
  const similar = useTableSort(overview.competitors, SIMILAR_SORT);
  const { health } = overview;

  // Year-over-year deltas read off the trailing 13 history points.
  const { blDelta, rdDelta, hist12 } = useMemo(() => {
    const h = overview.history;
    const deltaOf = (key: "backlinks" | "referringDomains") => {
      if (h.length < 2) return null;
      const now = h[h.length - 1][key];
      const then = (h.length > 12 ? h[h.length - 13] : h[0])[key];
      return then ? Math.round(((now - then) / then) * 100) : null;
    };
    return {
      blDelta: deltaOf("backlinks"),
      rdDelta: deltaOf("referringDomains"),
      // The trend is kept as 0 to 1,000. The score beside it, and everywhere else, is out of 100.
      hist12: h.slice(-12).map((p) => ({ ...p, authority: Math.round(p.rank / 10) })),
    };
  }, [overview.history]);
  const flow = overview.newLost.slice(-12);

  return (
    <>
      <div className={SIX}>
        <Figures label="Totals">
          <Figure label="Referring domains" hint={<Change delta={rdDelta} since="Over the last 12 months" />}>
            {compactNumber(overview.referringDomains)}
          </Figure>
          <Figure label="Backlinks" hint={<Change delta={blDelta} since="Over the last 12 months" />}>
            {compactNumber(overview.backlinks)}
          </Figure>
          <Figure label="Referring pages">{compactNumber(overview.referringPages)}</Figure>
          <Figure label="Referring IPs" hint={`${compactNumber(overview.referringSubnets)} subnets`}>
            {compactNumber(overview.referringIps)}
          </Figure>
          <Figure label="Spam score" hint="lower is better">
            {`${overview.spamScore ?? "—"}`}
          </Figure>
          <Figure label="First seen" hint={overview.info.country ? `host ${overview.info.country}` : undefined}>
            {overview.firstSeen ? overview.firstSeen.slice(0, 7) : "—"}
          </Figure>
        </Figures>
      </div>

      <div className={PAIR}>
        <Card
          title="Authority Score"
          info={authority >= 60 ? "Industry leader" : authority >= 40 ? "Reputable" : authority >= 20 ? "Growing" : "New"}
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="min-w-0 flex-[1_1_240px]">
              <Radar axes={axes} />
              <p className="-mt-1 text-center text-ink2">
                <span className="text-[20px] leading-6 font-semibold text-ink">{authority}</span> / 100
              </p>
            </div>
            <dl className="flex flex-[1_1_104px] flex-col gap-1.5">
              {axes.map((a) => (
                <div key={a.label} className="flex justify-between gap-3">
                  <dt className="text-ink2">{a.label}</dt>
                  <dd className="font-medium text-ink">{Math.round(a.value)}</dd>
                </div>
              ))}
            </dl>
          </div>
        </Card>

        <Card title="Authority Score Trend" info="last 12 months">
          {hist12.length > 1 ? (
            <AreaChart points={hist12} series={[{ key: "authority", color: PALETTE[0], label: "Authority" }]} height={240} />
          ) : (
            <NoData>Not enough history.</NoData>
          )}
        </Card>
      </div>

      <NetworkGraph target={overview.target} nodes={nodes} picked={picked} onPick={onPick} />

      <div className={PAIR}>
        <Card title="Profile Health" info="composite">
          <div className="flex items-center gap-4">
            <div role="img" aria-label={`Profile health ${health.score} out of 100, ${health.grade}`} className="w-36 shrink-0">
              <Gauge value={health.score} />
            </div>
            <div className="flex min-w-0 grow flex-col gap-2">
              <StatusMark tone={health.score >= 66 ? "ok" : health.score >= 40 ? "mid" : "bad"} className="font-medium text-ink">
                {health.grade}
              </StatusMark>
              <dl className="flex flex-col gap-1.5">
                {[
                  ["Dofollow", `${pct(overview.dofollow, overview.dofollow + overview.nofollow)}%`],
                  ["Editorial links", `${health.editorialPct}%`],
                  ["Broken backlinks", compactNumber(overview.brokenBacklinks)],
                  ["Domains / subnet", overview.referringSubnets ? (overview.referringDomains / overview.referringSubnets).toFixed(1) : "—"],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3">
                    <dt className="text-ink2">{k}</dt>
                    <dd className="font-medium text-ink">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </Card>

        <Card title="Link Profile distribution">
          <Funnel
            steps={[
              { label: "Ref. Domains", value: overview.referringDomains },
              { label: "Ref. IPs", value: overview.referringIps },
              { label: "Ref. Subnets", value: overview.referringSubnets },
            ]}
          />
        </Card>
      </div>

      <div className={PAIR}>
        <Card title="Referring Domains" info="last 12 months" right={<Change delta={rdDelta} since="Over the last 12 months" />}>
          <AreaChart points={hist12} series={[{ key: "referringDomains", color: PALETTE[0], label: "Referring domains" }]} />
        </Card>
        <Card title="Backlinks" info="last 12 months" right={<Change delta={blDelta} since="Over the last 12 months" />}>
          <AreaChart points={hist12} series={[{ key: "backlinks", color: PALETTE[0], label: "Backlinks" }]} />
        </Card>
      </div>

      <div className={PAIR}>
        <Card title="New & Lost Referring Domains" right={NEW_LOST}>
          <div role="group" aria-label="New and lost referring domains each month. The table below has the numbers.">
            <DivergingBars points={flow} posKey="newReferringDomains" negKey="lostReferringDomains" />
          </div>
        </Card>
        <Card title="New & Lost Backlinks" right={NEW_LOST}>
          <div role="group" aria-label="New and lost backlinks each month. The table below has the numbers.">
            <DivergingBars points={flow} posKey="newBacklinks" negKey="lostBacklinks" />
          </div>
        </Card>
      </div>

      <MonthTable months={months} target={overview.target} picked={picked} onPick={onPick} />

      <div className={PAIR}>
        <Card title="Categories of Referring Domains">
          <BarList data={overview.platformTypes} color={PALETTE[0]} />
        </Card>
        <Panel title="Top Anchors" count={overview.topAnchors.length} actions={<span className="text-[11px] text-ink2">by referring domains</span>}>
          {overview.topAnchors.length === 0 ? (
            <NoData />
          ) : (
            <ul tabIndex={0} aria-label="Top anchors" className="max-h-[260px] overflow-y-auto text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc">
              {overview.topAnchors.map((a, i) => (
                <li key={`${a.anchor}-${i}`} title={`${formatNumber(a.referringDomains)} referring domains · spam ${a.spamScore ?? 0}`} className="flex min-h-[34px] items-center gap-3 border-t border-line px-4 py-1.5 first:border-t-0">
                  <span className="min-w-0 grow truncate text-ink">{a.anchor || "(empty)"}</span>
                  {(a.spamScore ?? 0) >= 20 && <StatusMark tone="bad">spam {a.spamScore}</StatusMark>}
                  <span className="shrink-0 text-ink2">{formatNumber(a.referringDomains)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className={PAIR}>
        <Card title="Referring Domains by Authority" info="top 1,000 sample">
          <Histogram data={overview.authorityBuckets} />
        </Card>
        <Card title="Backlink Types & Attributes">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <h4 className="text-[11px] text-ink2">Types</h4>
              <BarList data={overview.linkTypes} color={PALETTE[0]} />
            </div>
            <div className="flex flex-col gap-2">
              <h4 className="text-[11px] text-ink2">Attributes</h4>
              <BarList data={overview.linkAttributes} color={PALETTE[0]} />
            </div>
          </div>
        </Card>
      </div>

      <div className={PAIR}>
        <Card title="TLD Distribution">
          {/* The chart capitalizes its labels, and a TLD is always lowercase. */}
          <div className="[&_.capitalize]:normal-case">
            <Donut data={overview.tld.map((t) => ({ ...t, label: t.label.startsWith(".") ? t.label : `.${t.label}` }))} />
          </div>
        </Card>
        <Card title="Top Countries">
          <BarList data={overview.countries} color={PALETTE[0]} />
        </Card>
      </div>

      <div className={`${PAIR} items-start`}>
        <Panel title="Similar Profiles" actions={<span className="text-[11px] text-ink2">shared referring domains</span>}>
          {overview.competitors.length === 0 ? (
            <NoData />
          ) : (
            <div className={`overflow-x-auto ${TIGHTER}`}>
              <table className="rn-tbl min-w-[400px]">
                <thead>
                  <tr>
                    <SortableTh sort={similar} col="domain">Domain</SortableTh>
                    <SortableTh sort={similar} col="shared" align="right" className="text-right">Shared</SortableTh>
                    <SortableTh sort={similar} col="competition" className="w-28">Competition</SortableTh>
                    <RowActionsHeader />
                  </tr>
                </thead>
                <tbody>
                  {similar.rows.map((c) => {
                    const id = `s:${c.domain}`;
                    const on = picked === id;
                    const share = Math.round(100 * c.competition);
                    return (
                      <tr key={c.domain} className={`group ${pickedRow(on)}`}>
                        <td>
                          <Pick
                            on={on}
                            title={c.domain}
                            onPick={() =>
                              onPick({ id, kind: "Similar profile", site: c.domain, item: similarProfileItem(c), note: "Competition compares this number with the closest profile in the list." })
                            }
                            className="flex items-center gap-2"
                          >
                            <SiteIcon site={c.domain} />
                            <span className="max-w-[140px] truncate">{c.domain}</span>
                          </Pick>
                        </td>
                        <td className="text-right">{compactNumber(c.intersections)}</td>
                        <td>
                          <span className="flex items-center gap-2">
                            <Meter share={c.competition} />
                            <span className="w-8 shrink-0 text-right">{share}%</span>
                          </span>
                        </td>
                        <RowActionsCell item={() => similarProfileItem(c)} />
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel title="Top Pages" actions={<span className="text-[11px] text-ink2">by referring domains</span>}>
          {overview.topPages.length === 0 ? (
            <NoData />
          ) : (
            <ul className="text-xs">
              {overview.topPages.map((p) => {
                const id = `p:${p.url}`;
                const on = picked === id;
                return (
                  <li key={p.url} className={`group flex items-center gap-2 border-t border-line py-1 pl-4 pr-2 first:border-t-0 ${on ? "bg-tint" : ""}`}>
                    <SiteIcon site={p.url} />
                    <Pick on={on} onPick={() => onPick({ id, kind: "Page", site: p.url, item: bestPageItem(p) })} className="truncate text-ink">
                      {bare(p.url)}
                    </Pick>
                    <OpenLink url={p.url} />
                    <span className="ml-auto shrink-0 font-medium text-ink">{formatNumber(p.referringDomains)}</span>
                    <RowActions item={() => bestPageItem(p)} />
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
