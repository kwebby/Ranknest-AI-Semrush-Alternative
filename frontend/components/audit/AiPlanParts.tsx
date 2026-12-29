"use client";

import { useEffect, useState, type ReactNode } from "react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { LIGHTHOUSE_PRICE, usd } from "@/lib/dataforseo/prices";
import type { AiScopePlan } from "@/lib/audit/mentions/plan";
import type { SectionSuggestion } from "@/lib/audit/mentions/pages";

/**
 * What the AI Visibility settings, the Run confirmation and the report share: platform names and logos,
 * the priced lines of a plan, and what the app knows before a run (whether DataForSEO is set up, the
 * folders and indexed pages of the last audit).
 */

/** "google" → AI Overviews, "chat_gpt" → ChatGPT, as the user reads them. */
export const platformName = (key: string): string => (key === "google" ? "AI Overviews" : key === "chat_gpt" ? "ChatGPT" : key);
/** Their official logos (BrandIcon). */
export const platformLogo = (key: string): string | null => (key === "google" ? "google" : key === "chat_gpt" ? "chatgpt" : null);

export function PlatformLabel({ platform, children, size = 16 }: { platform: string; children?: ReactNode; size?: number }) {
  const logo = platformLogo(platform);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {logo && <BrandIcon name={logo} size={size} showTitle={false} />}
      {children ?? platformName(platform)}
    </span>
  );
}

/** The platforms a plan reads, with their logos. */
export function PlatformsLine({ plan }: { plan: AiScopePlan }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <PlatformLabel platform="google">Google AI Overviews</PlatformLabel>
      {plan.market.chatGpt && <PlatformLabel platform="chat_gpt" />}
      <span className="text-ink2">· {plan.market.locationName} · {plan.market.languageCode}</span>
    </span>
  );
}

/** A plan's lines and its total: what each scope can cost at most. */
export function PlanLines({ plan, compact = false }: { plan: AiScopePlan; compact?: boolean }) {
  return (
    <span className="flex flex-col gap-1.5">
      {plan.lines.map((l) => (
        <span key={l.scope} className="flex items-baseline justify-between gap-3">
          <span className="min-w-0">
            <b className="font-semibold text-ink">{l.label}</b>
            {!compact && <span className="text-ink2">: {l.detail}</span>}
          </span>
          <span className="shrink-0 font-semibold text-ink tabular-nums">{usd(l.price)}</span>
        </span>
      ))}
      <span className="flex items-baseline justify-between gap-3 border-t border-line pt-1.5">
        <span className="font-semibold text-ink">At most</span>
        <span className="shrink-0 font-semibold text-ink tabular-nums">{usd(plan.total)}</span>
      </span>
    </span>
  );
}

/** Why the estimate is a ceiling, in one sentence. */
export const CEILING_NOTE = "DataForSEO bills $0.10 a call plus $0.001 a row it returns, so a run costs this or less. What it really charged shows in the report.";

/** What the app knows before a run (GET /api/audit/ai-plan). */
export interface AiPlanInfo {
  /** null while it's being read, or when it couldn't be. */
  dataforseo: boolean | null;
  sections: SectionSuggestion[];
  indexed: { count: number; source: "gsc" | "crawl" } | null;
  savedAt: string | null;
}

const EMPTY_INFO: AiPlanInfo = { dataforseo: null, sections: [], indexed: null, savedAt: null };

/** Reads it for a domain once the user stops typing it. Free: the app's own history and settings. */
export function useAiPlanInfo(domain: string, siteUrl: string | null): AiPlanInfo {
  const [info, setInfo] = useState<{ key: string; value: AiPlanInfo } | null>(null);
  const key = `${domain}|${siteUrl ?? ""}`;
  useEffect(() => {
    if (!domain) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ target: domain });
      if (siteUrl) params.set("siteUrl", siteUrl);
      void fetch(`/api/audit/ai-plan?${params}`, { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<Partial<AiPlanInfo>>) : null))
        .catch(() => null)
        .then((json) => {
          if (cancelled) return;
          setInfo({
            key,
            value: json
              ? { dataforseo: typeof json.dataforseo === "boolean" ? json.dataforseo : null, sections: Array.isArray(json.sections) ? json.sections : [], indexed: json.indexed ?? null, savedAt: json.savedAt ?? null }
              : EMPTY_INFO,
          });
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [domain, siteUrl, key]);
  return info && info.key === key ? info.value : EMPTY_INFO;
}

/**
 * The Run confirmation: the AI Visibility lines and their total, before anything is spent. The other
 * button runs the same audit with AI Visibility switched off for this run.
 */
export function AiSpendConfirm({
  domain,
  plan,
  cwv,
  onRun,
  onRunWithout,
  onCancel,
}: {
  domain: string;
  plan: AiScopePlan;
  /** Core Web Vitals is on (it is billed by DataForSEO too, outside this total). */
  cwv: boolean;
  onRun: () => void;
  onRunWithout: () => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog
      title={`Audit ${domain} · AI Visibility up to ${usd(plan.total)}`}
      tone="primary"
      confirmLabel={`Run audit · up to ${usd(plan.total)}`}
      onConfirm={onRun}
      onCancel={onCancel}
      detail={
        <span className="flex flex-col gap-2.5">
          <span className="flex items-center gap-1.5 font-medium text-ink">
            <SiteIcon site={domain} size={14} />
            {domain}
          </span>
          <PlatformsLine plan={plan} />
          <PlanLines plan={plan} />
          {plan.readNote && <span>{plan.readNote}</span>}
          {plan.urlNote && <span>{plan.urlNote}</span>}
          <span>{CEILING_NOTE}</span>
          {cwv && <span>Core Web Vitals (Lighthouse on up to 8 pages) is also billed by DataForSEO, outside this total: up to {usd(8 * LIGHTHOUSE_PRICE)}.</span>}
        </span>
      }
    >
      <button type="button" onClick={onRunWithout} className="rn-btn rn-btn-quiet rn-btn-sm -ml-2">
        Run without AI Visibility
      </button>
    </ConfirmDialog>
  );
}
