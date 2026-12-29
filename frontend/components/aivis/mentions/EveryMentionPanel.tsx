"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Database, LoaderCircle, TriangleAlert } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Segmented } from "@/components/v2/Segmented";
import { StatusMark } from "@/components/v2/StatusMark";
import { usd } from "@/lib/dataforseo/prices";
import { BRANDS_MAY_BE_EMPTY, ROW_CHOICES, TWO_SEARCHES_WHY, planMentions, type RowChoice } from "@/lib/geo/mentions/plan";
import { MENTION_PLATFORM_LABEL, MENTION_ROWS_KEPT, type MentionPlatform, type MentionRunInfo } from "@/lib/geo/mentions/types";
import { Panel, btnPrimary, dateOf, linkCls } from "../track/ui";
import type { MentionRuns } from "./useMentionRuns";

/**
 * "Get every mention": the user picks the rows, the platform and the two add-ons, and sees the price
 * as they do. Nothing spends until the one ask card is accepted; the server re-prices from the same plan
 * (lib/geo/mentions/plan) and refuses a stale card, and the real cost DataForSEO returned is shown after.
 */

type PlatformChoice = "google" | "chat_gpt" | "both";

const PLATFORM_CHOICES: { value: PlatformChoice; label: string; platforms: MentionPlatform[] }[] = [
  { value: "google", label: MENTION_PLATFORM_LABEL.google, platforms: ["google"] },
  { value: "chat_gpt", label: MENTION_PLATFORM_LABEL.chat_gpt, platforms: ["chat_gpt"] },
  { value: "both", label: "Both", platforms: ["google", "chat_gpt"] },
];

const n = (v: number) => v.toLocaleString("en-US");

export function EveryMentionPanel({
  domain,
  brand,
  country,
  language,
  runs,
  localLine,
  onDone,
}: {
  domain: string;
  /** What is already saved here: the card says it first, so the user can see they may not need to pay. */
  localLine: string;
  brand: string;
  country: string;
  language: string;
  runs: MentionRuns;
  /** A run finished: the table and the counts load again. */
  onDone: () => void;
}) {
  const [rows, setRows] = useState<RowChoice>(100);
  // Both by default: each has been checked on a real call (Google's rows on 2026-10-30, with the scope plan.ts sends).
  const [choice, setChoice] = useState<PlatformChoice>("both");
  // The add-ons are off until ticked: the plain card is the searches alone.
  const [brands, setBrands] = useState(false);
  const [history, setHistory] = useState(false);
  // The run just made, cost included, even if its record could not be saved.
  const [justRan, setJustRan] = useState<MentionRunInfo | null>(null);
  const [asking, setAsking] = useState(false);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const platforms = PLATFORM_CHOICES.find((c) => c.value === choice)!.platforms;
  const plan = useMemo(
    () => planMentions({ domain, brand, rows, platforms, locationName: country, languageCode: language, brands, history }),
    [domain, brand, rows, platforms, country, language, brands, history],
  );
  const empty = !plan.calls.length;
  // Each add-on's own price, beside its box: what ticking it adds.
  const addOn = useMemo(() => {
    const base = { domain, brand, rows, platforms, locationName: country, languageCode: language };
    const plain = planMentions(base).total;
    return { brands: planMentions({ ...base, brands: true }).total - plain, history: planMentions({ ...base, history: true }).total - plain };
  }, [domain, brand, rows, platforms, country, language]);
  const last = justRan && (!runs.last || justRan.at >= runs.last.at) ? justRan : runs.last;

  const run = async () => {
    setAsking(false);
    setRunning(true);
    setProblem(null);
    try {
      const res = await fetch("/api/geo/ai-visibility/mentions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ property: runs.property, target: domain, brand, rows, platforms, locationName: country, languageCode: language, brands, history, approved: plan.total }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.run) setJustRan(json.run as MentionRunInfo);
      if (!res.ok) {
        setProblem(json.error === "price_changed" ? `The price changed to ${usd(Number(json.total) || 0)}. Nothing was spent: review it and ask again.` : json.message || "It could not run. Nothing was spent.");
      }
    } catch {
      setProblem("Could not reach the app's server. If DataForSEO was already asked, the result shows here once it is saved.");
    } finally {
      setRunning(false);
      await runs.reload();
      onDone();
    }
  };

  return (
    <Panel title="Get every mention" action={<span className="text-[11px] text-ink2">{localLine}</span>}>
      {asking && (
        <ConfirmDialog
          title={`Get every mention of ${plan.domain} · up to ${usd(plan.total)}`}
          tone="primary"
          confirmLabel={`Get them · up to ${usd(plan.total)}`}
          onConfirm={() => void run()}
          onCancel={() => setAsking(false)}
          detail={
            <span className="flex flex-col gap-2">
              <span className="font-semibold text-ink">{localLine}</span>
              <span>
                {`Brand “${plan.brand}” · ${plan.locationName} · ${plan.languageCode}. `}
                DataForSEO bills for the rows it returns, so this can only come in lower. The cost it reports is shown afterwards.
              </span>
              <span className="flex flex-col gap-1">
                {plan.lines.map((l) => (
                  <span key={l.label} className="flex items-baseline justify-between gap-3">
                    <span>
                      <b className="text-ink">{l.label}</b>: {l.detail}
                      {l.estimate ? " (estimate: DataForSEO doesn't say how it counts rows here)" : ""}
                    </span>
                    <span className="shrink-0 font-semibold text-ink tabular-nums">{usd(l.price)}</span>
                  </span>
                ))}
              </span>
              <span>{TWO_SEARCHES_WHY}</span>
              {plan.leftOut && <span>{plan.leftOut}</span>}
            </span>
          }
        />
      )}
      <div className="flex flex-col gap-2.5 px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="flex items-center gap-2">
            <span className="text-ink2">Rows per platform</span>
            <Segmented label="Rows per platform" options={ROW_CHOICES.map((c) => ({ value: String(c), label: n(c) }))} value={String(rows)} onChange={(v) => setRows(Number(v) as RowChoice)} />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-ink2">Platform</span>
            <Segmented label="Platform" options={PLATFORM_CHOICES} value={choice} onChange={setChoice} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div role="group" aria-label="Also" className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span aria-hidden className="text-ink2">
              Also
            </span>
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={brands} onChange={(e) => setBrands(e.target.checked)} className="size-3.5 accent-acc" />
              <span>
                Who is named with you{addOn.brands > 0 && <span className="text-ink2"> · up to {usd(addOn.brands)}</span>}
              </span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} className="size-3.5 accent-acc" />
              <span>
                Mentions per month{addOn.history > 0 && <span className="text-ink2"> · up to {usd(addOn.history)}</span>}
              </span>
            </label>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <span className="text-[15px] leading-5 font-semibold text-ink tabular-nums">{empty ? "—" : `Up to ${usd(plan.total)}`}</span>
            <button type="button" disabled={running || empty || !runs.dfs || !domain} onClick={() => setAsking(true)} className={btnPrimary}>
              {running ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Database aria-hidden />}
              {running ? "Getting them…" : "Get every mention"}
            </button>
          </div>
        </div>

        {plan.leftOut && (
          <p className="flex items-start gap-2 rounded-lg border border-line2 bg-raise px-3 py-2 text-ink" role="note">
            <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0 text-mid" /> {plan.leftOut}
          </p>
        )}
        {brands && !plan.brandsIncluded && !plan.leftOut && !empty && <p className="text-ink2">Who is named with you needs ChatGPT: DataForSEO has no brand data for Google, so it is left out of this run.</p>}
        {!runs.dfs && (
          <p className="text-ink">
            This needs DataForSEO credentials.{" "}
            <Link href="/settings/keys" className={linkCls}>
              Add them in Settings → API Keys
            </Link>
            .
          </p>
        )}
        {running && (
          <p className="flex items-center gap-1.5 text-ink2" role="status">
            <LoaderCircle aria-hidden className="size-3.5 shrink-0 motion-safe:animate-spin" /> Asking DataForSEO. Each search can take up to two minutes; you can leave this page and the rows are saved when they arrive.
          </p>
        )}
        {problem && (
          <p className="font-medium text-danger" role="alert">
            {problem}
          </p>
        )}
        {last && !running && (
          <div className="flex flex-col gap-1 text-ink2" role="status">
            <StatusMark tone={last.failed.length || last.unsaved ? "mid" : "ok"} wrap>
              <b className="text-ink">{dateOf(last.at)}</b>: {n(last.rowsGot)} rows from {last.platforms.map((p) => MENTION_PLATFORM_LABEL[p]).join(" and ")}, {n(last.rowsNew)} new. DataForSEO reported <b className="text-ink">{usd(last.cost)}</b> (the card said up to {usd(last.price)}).
            </StatusMark>
            {last.matched.some((m) => m.total > m.got) && (
              <p>
                DataForSEO has more:{" "}
                {last.matched
                  .filter((m) => m.total > m.got)
                  .map((m) => `${n(m.total)} for your ${m.search === "domain" ? "domain" : "brand name"} on ${MENTION_PLATFORM_LABEL[m.platform]}`)
                  .join(", ")}
                . You have the ones with the most AI search volume.
              </p>
            )}
            {last.capped > 0 && (
              <p>
                This site&apos;s list is full ({n(MENTION_ROWS_KEPT)} rows): {n(last.capped)} rows least recently returned made way.
              </p>
            )}
            {last.unsaved && (
              <p className="font-medium text-danger" role="alert">
                {last.unsaved}
              </p>
            )}
            {last.failed.length > 0 && <p className="font-medium text-danger">Not everything answered: {last.failed.join(" · ")}</p>}
          </div>
        )}
        <details>
          <summary className="w-fit cursor-pointer rounded-sm text-[11px] text-ink2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">What it gets and covers</summary>
          <div className="mt-1.5 flex flex-col gap-1 text-[11px] leading-4 text-ink2">
            <p>Each prompt where AI cites or names you, with its answer, its sources and the searches it ran. It joins the table below.</p>
            <p>
              The AI mentions database only covers Google AI Overviews and ChatGPT, and ChatGPT only for United States / English; your keyword checks cover the other platforms. It asks {plan.locationName} · {plan.languageCode}, set above
              {plan.worldwide ? " (it has no worldwide view)" : ""}. AI search volume is DataForSEO&apos;s estimate. Rows stay here for free and a later run refreshes them, up to {n(MENTION_ROWS_KEPT)} per site. {BRANDS_MAY_BE_EMPTY}
            </p>
          </div>
        </details>
      </div>
    </Panel>
  );
}
