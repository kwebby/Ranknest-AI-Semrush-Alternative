"use client";

import type { ReactNode } from "react";
import { About } from "@/components/airesponses/parts";
import { Facts, InspectorActions, InspectorHead, InspectorSection } from "@/components/reports/kit";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { compact } from "@/lib/geo/aivis-demo";
import type { BrandPerfReport } from "@/lib/geo/types";
import { SampleTag, UrgencyMark } from "./Report";
import { Brand } from "./charts";
import { CAPITAL, itemFor, leaderOf, plottable, type BrandPick } from "./model";
import { layoutScatter } from "./scatter";

/** What's picked in a report. It's all on the page already, so this makes no request. */

const TONE = { positive: "ok", neutral: "off", negative: "bad" } as const;

const Long = ({ label, children }: { label?: string; children: string }) => (
  <div className="rounded-md bg-raise px-2.5 py-2 leading-[18px]">
    {label && <div className="text-[11px] leading-4 text-ink2">{label}</div>}
    <div className="[overflow-wrap:anywhere]">
      <SiteText untrusted>{children}</SiteText>
    </div>
  </div>
);

/** Labels that are brands, with their numbers. */
function BrandFacts({ rows }: { rows: { brand: string; value: ReactNode; strong?: boolean }[] }) {
  return (
    <dl className="flex flex-col gap-2">
      {rows.map((r) => (
        <div key={r.brand} className="flex min-w-0 items-center justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
          <dt className={`min-w-0 ${r.strong ? "font-semibold" : "text-ink2"}`}>
            <Brand name={r.brand} />
          </dt>
          <dd className="shrink-0 tabular-nums">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function BrandDetails({ report, pick, onClose }: { report: BrandPerfReport; pick: BrandPick; onClose?: () => void }) {
  const item = itemFor(report, pick) ?? itemFor(report, { kind: "summary" });
  const kind = (text: string) =>
    report.demo ? (
      <span className="flex items-center gap-1.5">
        {text} <SampleTag />
      </span>
    ) : (
      text
    );

  return (
    <>
      {body(report, itemFor(report, pick) ? pick : { kind: "summary" }, kind, onClose)}
      <InspectorActions item={item ?? (() => null)} />
      <About tool="Brand Performance">
        How AI describes your brand: Share of Voice, sentiment, business drivers and AI-generated opportunities across Google AI and ChatGPT.
      </About>
    </>
  );
}

function body(report: BrandPerfReport, pick: BrandPick, kind: (text: string) => ReactNode, onClose?: () => void): ReactNode {
  switch (pick.kind) {
    case "brand": {
      const c = report.competitors.find((x) => x.brand === pick.brand)!;
      const rank = [...report.competitors].sort((a, b) => b.sov - a.sov).indexOf(c) + 1;
      const onChart = plottable(report).includes(c);
      // Only where leaders begin is needed, and the size doesn't change that.
      const from = layoutScatter(plottable(report), 600, 300, () => 0, () => false)?.leadersFrom ?? null;
      const short = from === null ? 0 : Math.round(10 * (from - c.sov)) / 10;
      return (
        <>
          <InspectorHead kind={kind(c.isYou ? "Your brand" : "Competitor")} site={c.brand} untrusted onClose={onClose}>
            {c.brand}
          </InspectorHead>
          <InspectorSection title="Results">
            <Facts
              rows={[
                ["Share of Voice", `${c.sov}%`],
                ["Rank", `#${rank} of ${report.competitors.length}`],
                ["Sentiment", c.sentiment > 0 ? c.sentiment : "—"],
                ["Mentions", compact(c.mentions)],
                ["Citations", c.isYou ? compact(report.citations) : null],
              ]}
            />
            {onChart && from !== null && (
              <p className="leading-[18px] text-ink2">
                {short <= 0 && c.sentiment >= 50
                  ? "In the leaders area."
                  : short > 0
                    ? `Needs ${short} more points of share to reach the leaders area${c.sentiment < 50 ? ", and a sentiment of 50" : ""}.`
                    : "Needs a sentiment of 50 to reach the leaders area."}
              </p>
            )}
          </InspectorSection>
        </>
      );
    }
    case "driver": {
      const row = report.heatmap.rows.find((r) => r.driver === pick.name);
      const driver = report.drivers.find((d) => d.name === pick.name);
      const leader = row ? leaderOf(row) : null;
      return (
        <>
          <InspectorHead kind={kind("Business driver")} onClose={onClose}>
            {pick.name}
          </InspectorHead>
          <InspectorSection title="How often it comes up">
            {driver && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink2">Sentiment for you</span>
                <StatusMark tone={TONE[driver.sentiment]}>{CAPITAL[driver.sentiment]}</StatusMark>
              </div>
            )}
            {row ? (
              <BrandFacts rows={row.values.map((v) => ({ brand: v.brand, strong: v.brand === leader, value: v.brand === leader ? `${v.frequency}, leads` : v.frequency }))} />
            ) : (
              driver && <Facts rows={[["For you", driver.frequency]]} />
            )}
            {driver?.note && <Long>{driver.note}</Long>}
          </InspectorSection>
        </>
      );
    }
    case "opportunity": {
      const opp = report.opportunities[pick.index];
      return (
        <>
          <InspectorHead kind={kind("Opportunity")} onClose={onClose}>
            <SiteText untrusted>{opp.title}</SiteText>
          </InspectorHead>
          <InspectorSection title="Details">
            <Facts rows={[["Urgency", <UrgencyMark key="urgency" urgency={opp.urgency} />], ["Brand", <Brand key="brand" name={report.brand} />]]} />
            <Long>{opp.detail}</Long>
          </InspectorSection>
        </>
      );
    }
    case "strengths":
    case "weaknesses": {
      const list = report[pick.kind];
      return (
        <>
          <InspectorHead kind={kind("Whole list")} onClose={onClose}>
            {report.brand}: {pick.kind === "strengths" ? "brand strength factors" : "areas for improvement"}
          </InspectorHead>
          <InspectorSection title={pick.kind === "strengths" ? "Strengths" : "Improvements"}>
            {list.map((text, i) => (
              <Long key={i}>{text}</Long>
            ))}
          </InspectorSection>
        </>
      );
    }
    case "drivers":
      return (
        <>
          <InspectorHead kind={kind("Whole list")} onClose={onClose}>
            {report.brand}: sentiment by driver
          </InspectorHead>
          <InspectorSection title="Drivers">
            {report.drivers.map((d) => (
              <Long key={d.name} label={d.name}>
                {`${CAPITAL[d.sentiment]} · ${d.frequency}${d.note ? `. ${d.note}` : ""}`}
              </Long>
            ))}
          </InspectorSection>
        </>
      );
    case "domains":
      return (
        <>
          <InspectorHead kind={kind("Whole list")} onClose={onClose}>
            {report.brand}: top cited domains
          </InspectorHead>
          <InspectorSection title="Citations">
            <dl className="flex flex-col gap-2">
              {report.topDomains.map((d) => (
                <div key={d.domain} className="flex min-w-0 items-center justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
                  <dt className="flex min-w-0 items-center gap-1.5 text-ink2">
                    {/* The same rule as the list on the page (charts.tsx). */}
                    <SiteIcon site={d.domain} size={14} untrusted={d.domain === report.domain || !!report.demo} />
                    <span className="min-w-0 truncate">{d.domain}</span>
                  </dt>
                  <dd className="shrink-0">{compact(d.count)}</dd>
                </div>
              ))}
            </dl>
          </InspectorSection>
        </>
      );
    case "summary":
      return (
        <>
          <InspectorHead kind={kind("Report summary")} site={report.domain} untrusted onClose={onClose}>
            {report.brand} ({report.domain})
          </InspectorHead>
          <InspectorSection title="Details">
            <Facts
              rows={[
                ["Share of Voice", `${report.sov}%`],
                ["Share of Voice rank", `#${report.sovRank} of ${report.competitors.length}`],
                ["Sentiment Score", report.sentiment.score],
                ["Mentions", compact(report.mentions)],
                ["Citations", compact(report.citations)],
                ["Location", report.locationName],
              ]}
            />
            {report.platformSentiment.length > 0 && (
              <dl className="flex flex-col gap-2">
                {report.platformSentiment.map((p) => (
                  <div key={p.platform} className="flex items-center justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
                    <dt className="flex items-center gap-1.5 text-ink2">
                      <BrandIcon name={/chatgpt/i.test(p.platform) ? "chatgpt" : "googleai"} size={18} showTitle={false} /> {p.platform}
                    </dt>
                    <dd>{p.favorable}% favorable</dd>
                  </div>
                ))}
              </dl>
            )}
            <Long label="Overall Sentiment">
              {`${report.sentiment.split.positive}% positive, ${report.sentiment.split.neutral}% neutral, ${report.sentiment.split.negative}% negative`}
            </Long>
            {report.insight && <Long>{report.insight}</Long>}
          </InspectorSection>
        </>
      );
  }
}
