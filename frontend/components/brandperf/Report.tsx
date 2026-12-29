"use client";

import type { ReactNode } from "react";
import { FlaskConical } from "lucide-react";
import { RowActions, RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { KeysLink, Notice, Pick, Points, pickedRow } from "@/components/airesponses/parts";
import { Figure, Figures, Meter, Panel } from "@/components/reports/kit";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { compact } from "@/lib/geo/aivis-demo";
import type { BrandPerfCompetitor, BrandPerfReport, Urgency } from "@/lib/geo/types";
import { Brand, CitedDomains, DriverList, HeatKey, Heatmap, ScatterNote, ScoreScale, SentimentOverTime, ShareRing, SovScatter, SplitBar, scoreBand } from "./charts";
import { CAPITAL, competitorRows, exportName, itemFor, plottable, type BrandPick } from "./model";

/**
 * The Brand Performance report body — shared by the live view and the saved-report permalink page,
 * which is why it takes a fully-built report. What's picked is kept by the page, for its details panel.
 *
 * The built-in sample (`report.demo`) says so on every card, because its numbers are made up.
 *
 * An AI wrote the insight, drivers, strengths, weaknesses and opportunities, so their sites are untrusted.
 */

interface ReportProps {
  report: BrandPerfReport;
  picked: BrandPick | null;
  onPick: (pick: BrandPick) => void;
}

export function SampleTag({ small = false }: { small?: boolean }) {
  return (
    <span className="rn-tag border-mid! font-medium text-ink!">
      {!small && <FlaskConical aria-hidden className="size-3" />} Sample
    </span>
  );
}

/** A card of the report. The sample's has its label beside the title. */
function Part({ report, title, note, actions, className, children }: { report: BrandPerfReport; title: ReactNode; note?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
  const heading = report.demo ? (
    <>
      {title} <SampleTag />
    </>
  ) : (
    title
  );
  return (
    <Panel label={typeof title === "string" ? title : undefined} title={heading} subtitle={note} actions={actions} className={className}>
      {children}
    </Panel>
  );
}

/** A card's heading that picks the whole card, for its details and actions. */
const PickTitle = ({ pick, picked, onPick, children }: { pick: BrandPick; picked: BrandPick | null; onPick: (pick: BrandPick) => void; children: ReactNode }) => (
  <Pick on={picked?.kind === pick.kind} onPick={() => onPick(pick)} className="py-0.5 font-bold">
    {children}
  </Pick>
);

const PAIR = "grid items-start gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(360px,100%),1fr))]";
const border = (on: boolean) => (on ? "border-acc!" : "");

const URGENCY_TONE: Record<Urgency, "bad" | "mid" | "off"> = { high: "bad", medium: "mid", low: "off" };
/** "High", or with `long`, "High urgency". */
export const UrgencyMark = ({ urgency, long = false }: { urgency: Urgency; long?: boolean }) => (
  <StatusMark tone={URGENCY_TONE[urgency] ?? "off"}>
    {CAPITAL[urgency] ?? urgency}
    {long && " urgency"}
  </StatusMark>
);

/** The scatter chart in its card. */
export function PositionCard({ report, picked, onPick, className }: ReportProps & { className?: string }) {
  if (!plottable(report).length) return null;
  return (
    <Part report={report} title="Share of Voice vs. Sentiment" note={<ScatterNote report={report} />}>
      <div className="px-4 pt-3 pb-2">
        <SovScatter report={report} picked={picked} onPick={onPick} className={className} />
      </div>
    </Part>
  );
}

// Sentiment prints "—" when there is none, so it sorts with the empty cells.
const COMPETITOR_SORT: SortColumns<BrandPerfCompetitor> = {
  brand: (c) => c.brand,
  sov: (c) => c.sov,
  sentiment: (c) => (c.sentiment > 0 ? c.sentiment : null),
  mentions: (c) => c.mentions,
};

/** Every brand in the report: the table behind the two Share of Voice charts. */
export function CompetitorTable({ report, picked, onPick }: ReportProps) {
  const competitors = useTableSort(report.competitors, COMPETITOR_SORT);
  const most = Math.max(1, ...report.competitors.map((c) => c.sov));
  return (
    <Part report={report} title="Competitor comparison" actions={<ExportMenu name={exportName(report)} getData={() => competitorRows(report)} />}>
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[560px]">
          <thead>
            <tr>
              <SortableTh sort={competitors} col="brand">
                Brand
              </SortableTh>
              <SortableTh sort={competitors} col="sov">
                Share of Voice
              </SortableTh>
              <SortableTh sort={competitors} col="sentiment" align="right" className="text-right">
                Sentiment
              </SortableTh>
              <SortableTh sort={competitors} col="mentions" align="right" className="text-right">
                Mentions
              </SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {competitors.rows.map((c) => {
              const on = picked?.kind === "brand" && picked.brand === c.brand;
              return (
                <tr key={c.brand} className={`group ${pickedRow(on)}`}>
                  <td className="max-w-[240px]">
                    <Pick on={on} onPick={() => onPick({ kind: "brand", brand: c.brand })} className={`flex max-w-full py-1 ${c.isYou ? "font-semibold" : ""}`}>
                      <Brand name={c.brand} you={c.isYou} />
                    </Pick>
                  </td>
                  <td className="min-w-[190px]">
                    <span className="flex items-center gap-2">
                      <span className="w-32">
                        <Meter share={c.sov / most} color={c.isYou ? "var(--acc)" : "var(--ref)"} />
                      </span>
                      <span className="tabular-nums">{c.sov}%</span>
                    </span>
                  </td>
                  <td className="text-right">{c.sentiment > 0 ? c.sentiment : "—"}</td>
                  <td className="text-right">{compact(c.mentions)}</td>
                  <RowActionsCell item={() => itemFor(report, { kind: "brand", brand: c.brand })} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Part>
  );
}

export function Report({ report, picked, onPick }: ReportProps) {
  const picks = { picked, onPick };
  const band = scoreBand(report.sentiment.score);
  const actions = (pick: BrandPick) => <RowActions alwaysVisible className="-my-1" item={() => itemFor(report, pick)} />;

  return (
    <div className="flex flex-col gap-3 text-xs text-ink">
      <div>
        <Figures label="Totals">
          <Figure label="Share of Voice" tag={report.demo ? <SampleTag small /> : undefined} hint={`rank #${report.sovRank} of ${report.competitors.length}`}>
            {report.sov}%
          </Figure>
          <Figure label="Sentiment Score" tag={report.demo ? <SampleTag small /> : undefined} hint="0–100 favorability">
            {report.sentiment.score}
          </Figure>
          <Figure label="Mentions" tag={report.demo ? <SampleTag small /> : undefined} hint="AI prompts mentioning you">
            {compact(report.mentions)}
          </Figure>
          <Figure label="Citations" tag={report.demo ? <SampleTag small /> : undefined} hint="answers citing your domain">
            {compact(report.citations)}
          </Figure>
        </Figures>
      </div>

      {report.insight && (
        <section aria-label="Summary" className={`flex flex-wrap items-start gap-x-3 gap-y-1 rounded-lg border bg-panel px-4 py-2.5 ${picked?.kind === "summary" ? "border-acc" : "border-line"}`}>
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="flex flex-wrap items-center gap-2 font-bold">
              <Pick on={picked?.kind === "summary"} onPick={() => onPick({ kind: "summary" })} className="inline-flex max-w-full items-center gap-2 py-0.5">
                <Brand name={report.domain} /> <span className="truncate font-normal text-ink2">{report.brand}</span>
              </Pick>
              {report.demo && <SampleTag />}
            </h2>
            <p className="mt-0.5 text-[13px] leading-5 [overflow-wrap:anywhere]">
              <SiteText untrusted>{report.insight}</SiteText>
            </p>
          </div>
          {actions({ kind: "summary" })}
        </section>
      )}

      {report.tier === "no-ai" && report.note && (
        <Notice tone="off" status="No-AI mode" action={<KeysLink />}>
          {report.note}
        </Notice>
      )}

      <PositionCard report={report} {...picks} />

      <div className="grid items-stretch gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr))]">
        <Part report={report} title="Share of Voice">
          <div className="px-4 py-3">
            <ShareRing competitors={report.competitors} {...picks} />
          </div>
        </Part>
        <Part report={report} title="Overall Sentiment" actions={<StatusMark tone={band.tone}>{band.word}</StatusMark>}>
          <div className="flex flex-col gap-3 px-4 py-3">
            <ScoreScale score={report.sentiment.score} />
            <div className="border-t border-line pt-3">
              <SplitBar split={report.sentiment.split} />
            </div>
          </div>
        </Part>
        <Part report={report} title="Sentiment by platform">
          {report.platformSentiment.length ? (
            <ul className="flex flex-col gap-3.5 px-4 py-3">
              {report.platformSentiment.map((p) => (
                <li key={p.platform} className="flex flex-col gap-1.5" title={`${p.platform}: ${p.favorable}% favorable, ${compact(p.mentions)} mentions`}>
                  <span className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <BrandIcon name={/chatgpt/i.test(p.platform) ? "chatgpt" : "googleai"} size={20} showTitle={false} /> {p.platform}
                    </span>
                    <span>{p.favorable}% favorable</span>
                  </span>
                  <Meter share={p.favorable / 100} className="h-2" />
                  <span className="text-[11px] leading-4 text-ink2">{compact(p.mentions)} mentions</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-8 text-center text-ink2">Needs AI configured</p>
          )}
        </Part>
      </div>

      {report.heatmap.rows.length > 0 && report.heatmap.brands.length > 0 && (
        <Part
          report={report}
          title="Key Business Drivers by Frequency"
          note="How often AI discusses each driver for each brand, 0 to 100. Leads marks the category leader."
          actions={<HeatKey />}
        >
          <Heatmap report={report} {...picks} />
        </Part>
      )}

      {(report.strengths.length > 0 || report.weaknesses.length > 0) && (
        <div className={PAIR}>
          <Part
            report={report}
            className={border(picked?.kind === "strengths")}
            title={
              <StatusMark tone="ok">
                <PickTitle pick={{ kind: "strengths" }} {...picks}>
                  Brand strength factors
                </PickTitle>
              </StatusMark>
            }
            actions={report.strengths.length > 0 && actions({ kind: "strengths" })}
          >
            <div className="px-4 py-3">
              <Points items={report.strengths} />
            </div>
          </Part>
          <Part
            report={report}
            className={border(picked?.kind === "weaknesses")}
            title={
              <StatusMark tone="bad">
                <PickTitle pick={{ kind: "weaknesses" }} {...picks}>
                  Areas for improvement
                </PickTitle>
              </StatusMark>
            }
            actions={report.weaknesses.length > 0 && actions({ kind: "weaknesses" })}
          >
            <div className="px-4 py-3">
              <Points items={report.weaknesses} />
            </div>
          </Part>
        </div>
      )}

      <div className={PAIR}>
        {report.drivers.length > 0 && (
          <Part
            report={report}
            className={border(picked?.kind === "drivers")}
            title={
              <PickTitle pick={{ kind: "drivers" }} {...picks}>
                Sentiment by driver
              </PickTitle>
            }
            note="How often each comes up, 0 to 100"
            actions={actions({ kind: "drivers" })}
          >
            <DriverList report={report} {...picks} />
          </Part>
        )}
        {report.trend.length >= 2 && (
          <Part report={report} title="Favorable sentiment over time" note="web-citation sentiment (monthly)">
            <SentimentOverTime trend={report.trend} />
          </Part>
        )}
      </div>

      <div className={PAIR}>
        {report.topDomains.length > 0 && (
          <Part
            report={report}
            className={border(picked?.kind === "domains")}
            title={
              <PickTitle pick={{ kind: "domains" }} {...picks}>
                Top cited domains
              </PickTitle>
            }
            note="sources AI pulls from for your topic"
            actions={actions({ kind: "domains" })}
          >
            <div className="px-4 py-3">
              <CitedDomains report={report} />
            </div>
          </Part>
        )}
        {report.webSentiment && (
          <Part report={report} title="Web citation sentiment" note={`${compact(report.webSentiment.total)} web mentions analyzed`}>
            <div className="flex flex-col gap-3 px-4 py-3">
              <SplitBar split={report.webSentiment.split} />
              <dl className="grid grid-cols-3 gap-2 text-center">
                {(
                  [
                    ["Happiness", report.webSentiment.emotions.happiness],
                    ["Love", report.webSentiment.emotions.love],
                    ["Sharing", report.webSentiment.emotions.share],
                  ] as [string, number][]
                ).map(([label, value]) => (
                  <div key={label} className="flex flex-col-reverse rounded-md bg-raise p-2">
                    <dt className="text-[11px] leading-4 text-ink2">{label}</dt>
                    <dd className="font-semibold">{compact(value)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </Part>
        )}
      </div>

      {report.opportunities.length > 0 && (
        <Part report={report} title="AI strategic opportunities" note="prioritized by urgency">
          <ul>
            {report.opportunities.map((opp, i) => {
              const on = picked?.kind === "opportunity" && picked.index === i;
              return (
                <li key={i} className={`group flex items-start gap-2 border-t border-line pr-2 first:border-t-0 ${on ? "bg-tint" : "hover:bg-sunk"}`}>
                  <Pick on={on} onPick={() => onPick({ kind: "opportunity", index: i })} className="flex flex-1 flex-wrap gap-x-3 gap-y-1 py-2.5 pl-4 hover:text-ink! focus-visible:-outline-offset-2!">
                    <span className="w-[78px] shrink-0">
                      <UrgencyMark urgency={opp.urgency} />
                    </span>
                    <span className="min-w-0 flex-1 basis-60">
                      <span className="block font-semibold">
                        <SiteText untrusted>{opp.title}</SiteText>
                      </span>
                      <span className="block leading-[18px] text-ink2 [overflow-wrap:anywhere]">
                        <SiteText untrusted>{opp.detail}</SiteText>
                      </span>
                    </span>
                  </Pick>
                  <RowActions className="mt-1 shrink-0" item={() => itemFor(report, { kind: "opportunity", index: i })} />
                </li>
              );
            })}
          </ul>
        </Part>
      )}

      <CompetitorTable report={report} {...picks} />
    </div>
  );
}
