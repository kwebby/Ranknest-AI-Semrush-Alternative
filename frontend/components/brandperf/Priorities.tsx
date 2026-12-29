"use client";

import { RowActions } from "@/components/actions/RowActions";
import { KeysLink, Pick } from "@/components/airesponses/parts";
import { SiteText } from "@/components/v2/SiteIcon";
import type { BrandPerfReport, Urgency } from "@/lib/geo/types";
import { UrgencyMark } from "./Report";
import { itemFor, type BrandPick } from "./model";

/** The report's opportunities in a lane for each urgency. The report page has the same ones as a list. */

const LANES: readonly { urgency: Urgency; name: string }[] = [
  { urgency: "high", name: "High urgency" },
  { urgency: "medium", name: "Medium urgency" },
  { urgency: "low", name: "Low urgency" },
];

export function Priorities({ report, picked, onPick }: { report: BrandPerfReport; picked: BrandPick | null; onPick: (pick: BrandPick) => void }) {
  if (!report.opportunities.length) {
    const noAi = report.tier === "no-ai";
    return (
      <div className="p-4">
        <section className="flex flex-col items-center gap-2.5 rounded-lg border border-line bg-panel px-6 py-10 text-center text-xs">
          <h2 className="text-[13px] leading-5 font-semibold text-ink">{noAi ? "Needs AI configured" : "No opportunities in this report"}</h2>
          {noAi && report.note && <p className="max-w-[60ch] leading-[18px] text-ink2">{report.note}</p>}
          {noAi && <KeysLink />}
        </section>
      </div>
    );
  }
  return (
    <div role="group" aria-label="AI strategic opportunities by urgency" className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 pb-(--tools-room) text-xs">
      {LANES.map((lane) => {
        const mine = report.opportunities.map((opp, index) => ({ opp, index })).filter(({ opp }) => opp.urgency === lane.urgency);
        return (
          <section key={lane.urgency} aria-label={lane.name} className="flex max-h-full min-w-56 max-w-80 flex-1 flex-col self-start rounded-lg border border-line bg-panel">
            <div className="flex min-h-11 items-center justify-between gap-2 border-b border-line px-3">
              <h2 className="font-bold text-ink">
                <UrgencyMark urgency={lane.urgency} long />
              </h2>
              <span className="rn-tag">{mine.length}</span>
            </div>
            <div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-2">
              {mine.length === 0 && <p className="px-2 py-4 text-center text-ink2">Nothing here.</p>}
              {mine.map(({ opp, index }) => {
                const on = picked?.kind === "opportunity" && picked.index === index;
                return (
                  <article key={index} className={`group flex flex-col gap-1 rounded-md border py-2 pr-1 pl-2.5 ${on ? "border-acc bg-tint" : "border-line bg-raise"}`}>
                    <Pick on={on} onPick={() => onPick({ kind: "opportunity", index })} className="pr-1.5">
                      <span className="block font-semibold">
                        <SiteText untrusted>{opp.title}</SiteText>
                      </span>
                      <span className="mt-1 block leading-[18px] text-ink2 [overflow-wrap:anywhere]">
                        <SiteText untrusted>{opp.detail}</SiteText>
                      </span>
                    </Pick>
                    <RowActions className="self-end" item={() => itemFor(report, { kind: "opportunity", index })} />
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
