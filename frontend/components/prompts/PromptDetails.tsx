"use client";

import { AreaChart } from "@/components/charts/Viz";
import { Facts, InspectorActions, InspectorHead, InspectorSection } from "@/components/reports/kit";
import { SiteText } from "@/components/v2/SiteIcon";
import { formatNumber } from "@/lib/reports/meta";
import { ESTIMATED, difficultyText, intentText, promptItem, trendText, type Row } from "./model";

/** The picked prompt. DataForSEO's months arrive without dates, so they're numbered, oldest first. */
export function PromptDetails({ row, onClose }: { row: Row; onClose?: () => void }) {
  const { card } = row;
  const trend = trendText(card);
  const months = card.history.map((volume, i) => ({ date: `M${i + 1}`, volume }));
  return (
    <>
      <InspectorHead kind={card.category || row.category} onClose={onClose}>
        <SiteText untrusted>{card.prompt}</SiteText>
      </InspectorHead>
      <InspectorSection title="AI search volume">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-[20px] leading-[26px] font-semibold">{card.aiSearchVolume == null ? "—" : formatNumber(card.aiSearchVolume)}</span>
          <span className="text-ink2">{trend && months.length > 1 ? `${trend} in ${months.length} months` : "a month"}</span>
        </div>
        {months.length > 1 && (
          <>
            <AreaChart points={months} series={[{ key: "volume", color: "var(--s1)", label: "AI searches" }]} height={130} />
            <dl aria-label="AI searches each month" className="grid grid-cols-3 gap-1">
              {months.map((m) => (
                <div key={m.date} className="flex justify-between gap-1 rounded bg-raise px-1.5 py-0.5 text-[11px] leading-4">
                  <dt className="text-ink2">{m.date}</dt>
                  <dd>{formatNumber(m.volume)}</dd>
                </div>
              ))}
            </dl>
            <p className="text-[11px] leading-4 text-ink2">
              M1 is the oldest month, and M{months.length} the newest.
            </p>
          </>
        )}
      </InspectorSection>
      <InspectorSection title="Details">
        <Facts
          rows={[
            ["Category", card.category || row.category],
            ["Intent", intentText(card)],
            ["Difficulty", difficultyText(card)],
            ["Words", card.wordCount],
          ]}
        />
        {card.difficultyEstimated && card.difficulty != null && <p className="text-[11px] leading-4 text-ink2">* {ESTIMATED}</p>}
      </InspectorSection>
      <InspectorActions item={() => promptItem(row)}>
        <p className="text-[11px] leading-4 text-ink2">Copy takes only the prompt, ready to paste into an assistant.</p>
      </InspectorActions>
    </>
  );
}
