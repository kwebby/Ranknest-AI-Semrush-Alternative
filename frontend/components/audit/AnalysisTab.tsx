"use client";

import Link from "next/link";
import { Sparkles } from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Panel } from "@/components/reports/kit";
import { Note, ProgressBar } from "@/components/settings/ui";
import { Mascot } from "@/components/ui/Mascot";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { AuditAnalysis } from "@/lib/audit/types";
import { EmptySection, PickButton, rowPick } from "./reportParts";
import { useReport } from "./reportState";

/**
 * The AI Analysis section: two written verdicts (SEO and GEO) plus a prioritized fix list.
 * Deliberately opt-in — the analysis costs a model call, so nothing runs until the user asks for it.
 *
 * An AI wrote all of this from the user's own audit. So a site it names only ever gets an icon the
 * app already has (`untrusted`): the app never contacts a site because an AI named it.
 */

const IMPACT: Record<AuditAnalysis["priorities"][number]["impact"], { label: string; tone: StatusTone }> = {
  high: { label: "High", tone: "bad" },
  medium: { label: "Medium", tone: "mid" },
  low: { label: "Low", tone: "ok" },
};

export function AnalysisTab() {
  const { analysis, analyzing, analysisFailed, analyze, pickedKey } = useReport();

  if (analyzing)
    return (
      <section role="status" className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-line bg-panel px-5 py-12 text-center">
        <Mascot size={40} state="thinking" decorative />
        <h2 className="text-xs font-semibold text-ink">Two analysts reviewing your audit…</h2>
        <div className="w-64 max-w-full">
          <ProgressBar pct={null} label="Writing the analysis" />
        </div>
      </section>
    );

  if (!analysis)
    return (
      <>
        {analysisFailed && (
          <Note
            tone="error"
            action={
              <Link href="/settings/keys" className="rn-btn rn-btn-sm">
                Open API keys &amp; models
              </Link>
            }
          >
            The analysis didn&rsquo;t come back. Check the AI model in Settings, then try again.
          </Note>
        )}
        <EmptySection
          title="Get a verdict on this audit"
          action={
            <button type="button" onClick={analyze} className="rn-btn rn-btn-pri">
              <Sparkles aria-hidden /> Analyze with AI
            </button>
          }
        >
          Get an AI verdict on both your technical SEO and AI-search readiness, with a prioritized fix list.
        </EmptySection>
      </>
    );

  /**
   * RanknestAI's own read of the user's audit — their report, not somebody else's words, so
   * nothing here is thirdParty (the Brain may remember a fix's title).
   */
  const item = (title: string, extra: Partial<RowActionItem> = {}): RowActionItem => ({
    source: "Site audit (AI analysis)",
    title,
    ...extra,
    fields: [["Site", analysis.target], ...(extra.fields ?? [])],
    url: /^https?:\/\//i.test(analysis.target) ? analysis.target : null,
  });

  const verdicts = [
    { title: "SEO Verdict", text: analysis.seoVerdict, item: item("SEO verdict", { text: analysis.seoVerdict }) },
    { title: "GEO Verdict", text: analysis.geoVerdict, item: item("GEO verdict", { text: analysis.geoVerdict }) },
  ];
  const row = (on: boolean) => `group flex items-start gap-3 border-t border-line px-4 py-2.5 text-xs first:border-t-0 ${on ? "bg-tint" : "hover:bg-raise"}`;

  return (
    <>
      {analysis.note && (
        <Note
          tone="info"
          action={
            <Link href="/settings/keys" className="rn-btn rn-btn-sm">
              Open API keys &amp; models
            </Link>
          }
        >
          {analysis.note}
        </Note>
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-3">
        {verdicts.map((v) => (
          <section
            key={v.title}
            aria-label={v.title}
            className={`flex flex-col gap-1.5 rounded-lg border bg-panel px-4 py-3 ${pickedKey === `row:analysis:${v.title}` ? "border-acc" : "border-line"}`}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-ink">
                <PickButton id={`row:analysis:${v.title}`} make={() => rowPick("analysis", v.title, v.item)} className="font-semibold">
                  {v.title}
                </PickButton>
              </h2>
              <RowActions alwaysVisible className="-mr-1.5" item={v.item} />
            </div>
            <p className="text-[13px] leading-5 text-ink">
              <SiteText untrusted>{v.text}</SiteText>
            </p>
          </section>
        ))}
      </div>

      <Panel title="Prioritized Fixes" actions={<span className="text-[11px] text-ink2">Model: {analysis.model}</span>}>
        <ul>
          {analysis.priorities.map((priority, i) => {
            const key = `fix ${i}`;
            const fix = item(priority.title, { fields: [["Impact", IMPACT[priority.impact].label]], text: priority.detail });
            return (
              <li key={key} className={row(pickedKey === `row:analysis:${key}`)}>
                <StatusMark tone={IMPACT[priority.impact].tone} className="w-[74px] shrink-0">
                  {IMPACT[priority.impact].label}
                </StatusMark>
                <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <PickButton id={`row:analysis:${key}`} make={() => rowPick("analysis", key, fix)} className="font-medium">
                    <SiteText untrusted>{priority.title}</SiteText>
                  </PickButton>
                  <span className="leading-[18px] text-ink2">
                    <SiteText untrusted>{priority.detail}</SiteText>
                  </span>
                </div>
                <RowActions className="-my-1 shrink-0" item={fix} />
              </li>
            );
          })}
        </ul>
      </Panel>

      {analysis.geoActions.length > 0 && (
        <Panel title="GEO Improvements">
          <ul>
            {analysis.geoActions.map((action, i) => {
              const key = `geo ${i}`;
              const improvement = item(action, { fields: [["Kind", "GEO improvement"]] });
              return (
                <li key={key} className={row(pickedKey === `row:analysis:${key}`)}>
                  <PickButton id={`row:analysis:${key}`} make={() => rowPick("analysis", key, improvement)} className="flex-1 leading-[18px]">
                    <SiteText untrusted>{action}</SiteText>
                  </PickButton>
                  <RowActions className="-my-1 shrink-0" item={improvement} />
                </li>
              );
            })}
          </ul>
        </Panel>
      )}
    </>
  );
}
