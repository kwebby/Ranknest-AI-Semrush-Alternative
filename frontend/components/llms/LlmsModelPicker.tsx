"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { LoaderCircle, Lock } from "lucide-react";
import { FOCUS } from "@/components/carousels/parts";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { PlanSourceId } from "@/lib/ai/plans/types";
import { plansApi } from "@/components/settings/api";
import {
  PLAN_DEFAULT_MODEL,
  SOURCE_LABELS,
  isPlanSource,
  normaliseSource,
  planChatModels,
  planReady,
} from "@/components/settings/plans/logic";
import { loadPlanModels, refreshPlans, usePlansState } from "@/components/settings/plans/store";

/**
 * Source + model picker for the AI summary step.
 *
 * A source that can't run is rendered disabled with a lock and a reason, rather than hidden —
 * a greyed row tells the user the option exists and what to do, where a missing row just looks
 * like the feature doesn't exist. The key sources need their key; the plans ("Use my ChatGPT
 * plan", "Use my Claude plan") need a sign-in or Claude Code on this computer. The Claude plan is not
 * offered on a computer that isn't a Mac.
 *
 * A plan runs on its own models only: choosing one lists the plan's models, with its default
 * first (sent as "default", so the run really uses the plan and not the Settings default).
 *
 * Availability comes from `/api/settings/env`, which returns a boolean `present` map
 * and never round-trips the key itself, and from `/api/ai/plans` (token-free statuses).
 */

export type LlmsAiProvider = "openrouter" | "openai" | PlanSourceId;

const KEY_PROVIDERS: { key: "openrouter" | "openai"; label: string; envName: string }[] = [
  { key: "openrouter", label: "OpenRouter", envName: "OPENROUTER_API_KEY" },
  { key: "openai", label: "OpenAI", envName: "OPENAI_API_KEY" },
];

const PLAN_PROVIDERS: { key: PlanSourceId; label: string }[] = [
  { key: "chatgpt", label: SOURCE_LABELS.chatgpt.option },
  { key: "claude", label: SOURCE_LABELS.claude.option },
];

export interface LlmsModelChoice {
  provider: LlmsAiProvider | null;
  model: string;
}

/** A source's logo. A source that can't be used has a lock beside it. */
function Logo({ source }: { source: LlmsAiProvider }) {
  return (
    <span aria-hidden className="flex">
      {source === "openrouter" ? <SiteIcon site="openrouter.ai" size={16} /> : <BrandIcon name={source === "claude" ? "claude" : "chatgpt"} size={16} showTitle={false} />}
    </span>
  );
}

export function LlmsModelPicker({
  value,
  onChange,
  disabled,
}: {
  value: LlmsModelChoice;
  onChange: (next: LlmsModelChoice) => void;
  /** The whole control greys out when "Enhance with AI" is off. */
  disabled?: boolean;
}) {
  const plans = usePlansState();
  const [present, setPresent] = useState<Record<string, boolean>>({});
  const [models, setModels] = useState<{ id: string; name?: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [defaults, setDefaults] = useState<{ provider?: string; model?: string }>({});

  // Which sources are usable, and what Settings currently defaults to.
  useEffect(() => {
    void (async () => {
      try {
        const env = await plansApi.env();
        setPresent(env.present);
        setDefaults({ provider: env.provider, model: env.model });
      } catch {
        setPresent({});
      }
    })();
    void refreshPlans();
  }, []);

  const loadModels = useCallback(async (provider: LlmsAiProvider) => {
    setLoading(true);
    try {
      if (isPlanSource(provider)) {
        const list = (await loadPlanModels(provider)) ?? [];
        setModels(planChatModels(provider, list).filter((m) => m.id !== PLAN_DEFAULT_MODEL));
        return;
      }
      const json = (await fetch(`/api/settings/models?provider=${provider}`, {
        cache: "no-store",
      }).then((r) => r.json())) as { models?: { id: string; name?: string }[] };
      setModels(json.models ?? []);
    } catch {
      setModels([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (value.provider) void loadModels(value.provider);
    else setModels([]);
  }, [value.provider, loadModels]);

  const status = plans.status;
  const keyAvailable = (p: (typeof KEY_PROVIDERS)[number]) => present[p.envName] === true;
  const planAvailable = (p: PlanSourceId) => planReady(p, status);
  // The Claude plan runs Claude Code on a Mac: not offered elsewhere (unless it is the default).
  const planOffered = (p: PlanSourceId) =>
    p !== "claude" || !status || status.claude.state !== "unsupported-platform" || value.provider === "claude";
  const defaultSource = defaults.provider ? normaliseSource(defaults.provider) : null;
  const anyAvailable =
    KEY_PROVIDERS.some(keyAvailable) ||
    PLAN_PROVIDERS.some((p) => planAvailable(p.key)) ||
    // Still reading the plans: don't claim nothing is set up when the default is a plan.
    (!status && isPlanSource(defaultSource));

  const defaultTitle = defaults.model
    ? isPlanSource(defaultSource)
      ? `Settings default — ${SOURCE_LABELS[defaultSource].option} (${defaults.model === PLAN_DEFAULT_MODEL ? "plan default" : defaults.model})`
      : `Settings default — ${defaults.provider ?? "openrouter"}:${defaults.model}`
    : "Uses whatever is set in Settings";

  const planReason = (p: PlanSourceId) => {
    if (!status) return `Checking ${SOURCE_LABELS[p].billing}…`;
    if (p === "chatgpt") return "Sign in to your ChatGPT plan in Settings → API keys & models to use it here";
    return status.claude.state === "not-installed"
      ? "Claude Code isn't installed on this Mac — see Settings → API keys & models"
      : "Check your Claude plan in Settings → API keys & models";
  };

  /** On a wrapper, because a button that's off shows no tooltip in some browsers. */
  const choice = (key: LlmsAiProvider | null, label: string, ready: boolean, title: string, pick: () => void) => (
    <span key={key ?? "default"} title={title}>
      <button type="button" aria-pressed={value.provider === key} disabled={disabled || !ready} onClick={pick} className={`rn-chip ${FOCUS}`}>
        {key && <Logo source={key} />}
        {!ready && <Lock aria-label="Not set up:" role="img" />}
        {label}
      </button>
    </span>
  );

  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label="AI summary model" className="flex flex-wrap items-center gap-1.5">
        <span aria-hidden className={`mr-1 text-ink2 ${disabled ? "opacity-50" : ""}`}>
          AI summary model
        </span>
        {/* "Default" keeps using whatever Settings says, so nothing breaks for users
            who never touch this control. */}
        {choice(null, "Default", true, defaultTitle, () => onChange({ provider: null, model: "" }))}

        {KEY_PROVIDERS.map((p) =>
          choice(
            p.key,
            p.label,
            keyAvailable(p),
            keyAvailable(p) ? `Use ${p.label}` : `No ${p.label} API key — add one in Settings → API Keys to enable this`,
            () => onChange({ provider: p.key, model: "" }),
          ),
        )}

        {PLAN_PROVIDERS.filter((p) => planOffered(p.key)).map((p) =>
          choice(p.key, p.label, planAvailable(p.key), planAvailable(p.key) ? `Use ${SOURCE_LABELS[p.key].billing}` : planReason(p.key), () =>
            onChange({ provider: p.key, model: PLAN_DEFAULT_MODEL }),
          ),
        )}

        {value.provider &&
          (loading ? (
            <span role="status" className="flex items-center gap-1.5 text-ink2">
              <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> Loading models…
            </span>
          ) : (
            <select
              value={isPlanSource(value.provider) ? value.model || PLAN_DEFAULT_MODEL : value.model}
              onChange={(e) => onChange({ provider: value.provider, model: e.target.value })}
              disabled={disabled}
              aria-label="AI summary model"
              className="rn-in w-52 disabled:opacity-50"
            >
              {isPlanSource(value.provider) ? (
                <option value={PLAN_DEFAULT_MODEL}>Plan default</option>
              ) : (
                <option value="">Provider default</option>
              )}
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name || m.id}
                </option>
              ))}
            </select>
          ))}
      </div>

      {!anyAvailable && (
        <p className="text-[11px] leading-4 text-ink2">
          No AI source ready. Add an OpenRouter or OpenAI key, or use your ChatGPT or Claude plan, in{" "}
          <Link href="/settings/keys" className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
            Settings → API keys &amp; models
          </Link>{" "}
          — the file still generates without AI, just with a deterministic summary.
        </p>
      )}
    </div>
  );
}
