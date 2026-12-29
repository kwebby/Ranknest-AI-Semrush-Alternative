"use client";

import { useEffect, useRef, useState, type ChangeEvent, type ComponentType, type ReactNode } from "react";
import {
  ArchiveRestore,
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Gauge,
  KeyRound,
  Loader2,
  Plug,
  Rocket,
  Search,
  Bot,
  TrendingUp,
} from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { BrandMark } from "@/components/ui/BrandMark";
import { useModal } from "@/components/kb/useModal";
import { StatusMark } from "@/components/v2/StatusMark";
import { PROVIDER_LINKS } from "@/lib/provider-links";
import { RestoreFlow } from "@/components/settings/backup/RestoreFlow";
import type { PlanSourceId } from "@/lib/ai/plans/types";

/**
 * First-run wizard: welcome → API keys → tour. Shown once, then `seofy.onboarded`
 * is set to "1" and it never returns.
 *
 * The keys step POSTs straight to /api/settings/env (the same endpoint Settings uses)
 * so the values land in .env.local on this machine — nothing is sent anywhere else.
 * Every field is optional; blank keys just mean that feature runs on demo data.
 *
 * Next to the AI keys it offers the two plans ("Use my ChatGPT plan", "Use my Claude plan"):
 * choosing one makes it where AI runs (AI_PROVIDER, with the plan's default model). Signing in
 * happens in Settings → API keys & models, which the last step links to; until then the note
 * says AI is off rather than pretending it works.
 *
 * It covers the whole app, so the keyboard stays inside it. Escape doesn't close it: leaving is
 * always one of its own buttons.
 */

const ONBOARDED_KEY = "seofy.onboarded";

type KeyField =
  | "dataforseoLogin"
  | "dataforseoPassword"
  | "openai"
  | "openrouter"
  | "gscClientId"
  | "gscClientSecret"
  | "googleApiKey";

type Keys = Record<KeyField, string>;

const EMPTY_KEYS: Keys = {
  dataforseoLogin: "",
  dataforseoPassword: "",
  openai: "",
  openrouter: "",
  gscClientId: "",
  gscClientSecret: "",
  googleApiKey: "",
};

const TOUR: { icon: ComponentType<{ className?: string }>; title: string; body: string }[] = [
  {
    icon: TrendingUp,
    title: "Dashboard & Trends",
    body: "See your Search Console performance and what's trending today across Google, News, YouTube & RSS.",
  },
  {
    icon: Search,
    title: "SEO toolkit",
    body: "Keyword research, backlink analysis, competitor/domain research, full site audits and SERP analysis.",
  },
  {
    icon: Gauge,
    title: "GEO & AI visibility",
    body: "Track how AI assistants mention your brand — AI responses, visibility, brand performance and prompt research.",
  },
  {
    icon: Bot,
    title: "AI studio",
    body: "Agentic chat, the content Flow studio, Instagram carousels, an llms.txt generator and a per-site knowledge base.",
  },
  {
    icon: Plug,
    title: "Connect a property",
    body: "Authorize Google Search Console (top-left property picker) to load your real clicks, impressions, CTR & position.",
  },
  {
    icon: Boxes,
    title: "Brand Voice",
    body: "Auto-extract your brand's voice, colors and fonts so every AI generation sounds like you.",
  },
];

export function Onboarding() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [keys, setKeys] = useState<Keys>(EMPTY_KEYS);
  const [more, setMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** "Use my ChatGPT plan" / "Use my Claude plan" instead of an AI key; null = keys decide. */
  const [plan, setPlan] = useState<PlanSourceId | null>(null);
  /** The plan that was saved as where AI runs (the tour then links to its sign-in). */
  const [planSaved, setPlanSaved] = useState<PlanSourceId | null>(null);
  // The Claude plan runs the user's own Claude Code on a Mac: only offered there.
  const [mac, setMac] = useState(false);
  // "Restore from a backup" is an alternative path around the wizard, not a step in it:
  // it opens the same RestoreFlow as Settings on top of step 0 and, if the user restarts
  // to finish, marks onboarding done so the restored app doesn't greet them again.
  const [restoring, setRestoring] = useState(false);

  // Deferred to a microtask so the first paint matches the server HTML (localStorage
  // is not available during SSR).
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setMac(/Mac/i.test(window.navigator.userAgent || ""));
      try {
        if (window.localStorage.getItem(ONBOARDED_KEY) !== "1") setOpen(true);
      } catch {
        setOpen(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const finish = () => {
    try {
      window.localStorage.setItem(ONBOARDED_KEY, "1");
    } catch {}
    setOpen(false);
  };

  /**
   * Turn a freshly-saved provider key into a working AI setup.
   *
   * `activeConfig()` needs BOTH a provider key and AI_MODEL (lib/ai/provider.ts:76), and
   * this wizard used to write only the key. The default provider is openrouter, so a user
   * who entered an OpenAI key here ended up with activeConfig() === null and every AI
   * feature silently doing nothing — no error, on most screens not even a hint.
   *
   * The model is resolved from the provider's LIVE catalogue rather than a hard-coded id,
   * which is the rule lib/ai/provider.ts:6 sets out and also means we can never write a
   * model the user's key cannot actually reach.
   */
  const autoSelectModel = async (provider: "openrouter" | "openai"): Promise<string | null> => {
    try {
      const res = await fetch(`/api/settings/models?provider=${provider}`, { cache: "no-store" });
      if (!res.ok) return null;
      const { models = [] } = (await res.json()) as {
        models?: { id: string; tools?: boolean }[];
      };
      if (!models.length) return null;
      // Tool support matters: chat, Flow and the audit analysis all call tools.
      const usable = models.filter((m) => m.tools !== false);
      const pool = usable.length ? usable : models;
      const preferred = pool.find((m) => /gpt-5|claude.*sonnet|gemini.*(pro|flash)|gpt-4\.1/i.test(m.id));
      return (preferred ?? pool[0]).id;
    } catch {
      return null;
    }
  };

  const saveKeys = async () => {
    setSaving(true);
    setNote(null);
    try {
      const res = await fetch("/api/settings/env", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(keys),
      });
      const json = (await res.json()) as { written?: string[] };
      const saved = json?.written?.length ?? 0;

      // OpenRouter wins when both are present — it is the app default and reaches more
      // models on one key.
      const provider = keys.openrouter.trim()
        ? "openrouter"
        : keys.openai.trim()
          ? "openai"
          : null;

      let modelNote = "";
      if (plan) {
        // The user chose a plan over a key for text AI: it wins even when a key was entered
        // (the key still serves embeddings and images).
        const res = await fetch("/api/settings/env", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ aiProvider: plan, aiModel: "default" }),
        }).catch(() => null);
        if (res?.ok) {
          setPlanSaved(plan);
          modelNote =
            plan === "chatgpt"
              ? " AI will run on your ChatGPT plan once you sign in — AI features stay off until then."
              : " AI will run on your Claude plan once Claude Code is signed in on this Mac — AI features stay off until then.";
        } else {
          modelNote = " Couldn't save the plan choice — pick it in Settings → API keys & models.";
        }
      } else if (provider) {
        const model = await autoSelectModel(provider);
        if (model) {
          await fetch("/api/settings/env", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ aiProvider: provider, aiModel: model }),
          }).catch(() => null);
          modelNote = ` AI model set to ${model} — change it any time in Settings → API keys & models.`;
        } else {
          // Never leave this silent: without a model, every AI feature is a no-op.
          modelNote = " Couldn't reach the model list — open Settings → API keys & models and pick one, or AI features stay switched off.";
        }
      }

      setNote(
        saved
          ? `Saved ${saved} key${saved > 1 ? "s" : ""}.${modelNote}`
          : modelNote
            ? modelNote.trim()
            : "No keys entered — you can add them later in Settings.",
      );
      setStep(2);
    } catch {
      setNote("Couldn't save — you can add keys later in Settings.");
      setStep(2);
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const bind = (field: KeyField) => (e: ChangeEvent<HTMLInputElement>) =>
    setKeys((prev) => ({ ...prev, [field]: e.target.value }));

  return (
    <div className="rn-scrim z-[200] flex items-center justify-center p-4">
      <FirstRunDialog step={step} active={!restoring}>
        <ol aria-label="Steps" className="flex shrink-0 items-center gap-2.5 border-b border-line px-6 py-3 text-xs">
          {["Welcome", "API keys", "Tour"].map((label, i) => (
            <li key={label} aria-current={i === step ? "step" : undefined} className={`flex items-center gap-2 ${i === step ? "font-semibold text-ink" : "text-ink2"}`}>
              <span
                className={`flex size-6 items-center justify-center rounded-full border-2 text-[11px] font-semibold ${
                  i < step ? "border-acc bg-acc text-on-acc" : i === step ? "border-acc bg-tint text-acc-ink" : "border-line2 text-ink2"
                }`}
              >
                {i < step ? <Check className="size-3.5" aria-label="Done" /> : i + 1}
              </span>
              {label}
              {i < 2 && <ChevronRight aria-hidden className="size-3 text-ink3" />}
            </li>
          ))}
        </ol>

        {step === 0 && (
          <div className={`${BODY} items-center !gap-3.5 !px-8 !pt-10 !pb-9 text-center`}>
            <BrandMark size={60} decorative />
            <h2 id={TITLE} className="text-[20px] leading-[26px] font-semibold text-ink">
              Welcome to RanknestAI
            </h2>
            <p className="max-w-[460px] text-[13px] leading-[21px] text-pretty text-ink2">
              Your SEO and AI-search tools, on your own computer. Two quick steps: add the API keys that power live
              data, then a 30-second tour. You can skip this, and add keys in Settings when you need one.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2.5">
              <button type="button" onClick={() => setStep(1)} className="rn-btn rn-btn-pri rn-btn-lg">
                Get started <ChevronRight aria-hidden />
              </button>
              <button type="button" onClick={finish} className="rn-btn rn-btn-lg">
                Skip for now
              </button>
            </div>
            <button type="button" aria-haspopup="dialog" onClick={() => setRestoring(true)} className="rn-btn rn-btn-quiet">
              <ArchiveRestore aria-hidden /> Restore from a backup
            </button>
          </div>
        )}

        {step === 1 && (
          <>
            <div className={BODY}>
              <div>
                <h2 id={TITLE} className="flex items-center gap-2 text-[15px] leading-5 font-semibold text-ink">
                  <KeyRound aria-hidden className="size-[18px] text-acc-ink" /> Add your API keys
                </h2>
                <p className="mt-1.5 text-[13px] leading-5 text-ink2">
                  They&apos;re stored on this computer, and go only to the service they belong to. Leave out what you don&apos;t
                  need: until then a tool shows sample data, marked as such, or says which key it needs.
                </p>
              </div>

              {/* The key most tools need, and the step where a first-run user is most likely to stall. So the
                  link is right here. */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-lg border border-line2 bg-raise px-3 py-2">
                <span className="font-semibold text-ink">No DataForSEO account?</span>
                <a href={PROVIDER_LINKS.dataforseo} target="_blank" rel="noreferrer" className="rn-btn rn-btn-sm">
                  Create one free <ExternalLink aria-hidden />
                </a>
                <span className="text-ink2">$1 free credit, pay as you go, no subscription.</span>
              </div>

              <Field
                label="DataForSEO username"
                hint="Keywords, search results, backlinks, competitors, AI answers and Local"
                value={keys.dataforseoLogin}
                onChange={bind("dataforseoLogin")}
              />
              <Field label="DataForSEO password" type="password" value={keys.dataforseoPassword} onChange={bind("dataforseoPassword")} />
              <Field
                logo="chatgpt"
                label="OpenAI API key"
                type="password"
                hint="AI chat, knowledge base, carousels & Brand Voice"
                value={keys.openai}
                onChange={bind("openai")}
                placeholder="sk-…"
              />

              <PlanChoice plan={plan} onPlan={setPlan} offerClaude={mac} />

              <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className="rn-btn rn-btn-quiet -ml-3 self-start">
                <ChevronRight aria-hidden className={`transition-transform motion-reduce:transition-none ${more ? "rotate-90" : ""}`} />
                {more ? "Fewer" : "More integrations (optional)"}
              </button>

              {more && (
                <div className="grid grid-cols-1 gap-3.5 rounded-lg border border-line p-3.5 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <Field
                      label="OpenRouter API key"
                      type="password"
                      hint="Alternative LLM provider"
                      value={keys.openrouter}
                      onChange={bind("openrouter")}
                    />
                  </div>
                  <Field logo="google" label="Google OAuth Client ID" hint="Search Console" value={keys.gscClientId} onChange={bind("gscClientId")} />
                  <Field logo="google" label="Google OAuth Client Secret" type="password" value={keys.gscClientSecret} onChange={bind("gscClientSecret")} />
                  <Field
                    logo="google"
                    label="Google API key"
                    type="password"
                    hint="YouTube trends"
                    value={keys.googleApiKey}
                    onChange={bind("googleApiKey")}
                  />
                </div>
              )}
            </div>

            <div className={FOOT}>
              <button type="button" onClick={() => setStep(0)} className="rn-btn rn-btn-quiet -ml-3">
                <ChevronLeft aria-hidden /> Back
              </button>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setStep(2)} className="rn-btn">
                  Skip
                </button>
                <button type="button" onClick={() => void saveKeys()} disabled={saving} aria-busy={saving || undefined} className="rn-btn rn-btn-pri">
                  {saving ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Check aria-hidden />}
                  Save &amp; continue
                </button>
              </div>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <div className={BODY}>
              <h2 id={TITLE} className="flex items-center gap-2 text-[15px] leading-5 font-semibold text-ink">
                <Rocket aria-hidden className="size-[18px] text-acc-ink" /> {"You're all set — here's the tour"}
              </h2>
              {note && (
                <p role="status" className="rounded-lg border border-line2 bg-raise px-3 py-2.5 text-ink">
                  {/* The same note says what was saved and what wasn't, so it's only marked when nothing was. */}
                  {note.startsWith("Couldn't") ? (
                    <StatusMark tone="bad" wrap>
                      {note}
                    </StatusMark>
                  ) : (
                    note
                  )}
                </p>
              )}

              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {TOUR.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.title} className="rounded-lg border border-line bg-sunk px-4 py-3.5">
                      <h3 className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                        <Icon aria-hidden className="size-4 text-acc-ink" /> {item.title}
                      </h3>
                      <p className="mt-1.5 leading-[18px] text-ink2">{item.body}</p>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className={FOOT}>
              <a href="/settings/keys" onClick={finish} className="rn-btn">
                {planSaved === "chatgpt"
                  ? "Sign in to your ChatGPT plan"
                  : planSaved === "claude"
                    ? "Set up your Claude plan"
                    : "Manage keys in Settings"}
              </a>
              <button type="button" onClick={finish} className="rn-btn rn-btn-pri">
                Start using RanknestAI
              </button>
            </div>
          </>
        )}
      </FirstRunDialog>
      {restoring && (
        <RestoreFlow
          onClose={() => setRestoring(false)}
          onBeforeRestart={() => {
            // Only the flag: closing the wizard here would unmount the flow mid-restart and
            // lose its error if the restart fails.
            try {
              window.localStorage.setItem(ONBOARDED_KEY, "1");
            } catch {}
          }}
        />
      )}
    </div>
  );
}

const TITLE = "first-run-title";
const BODY = "flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-6 py-[22px] text-xs";
const FOOT = "flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line px-6 py-3";

/** The window itself. Each step starts at its top, with the focus in the window, not on a button that's gone. */
function FirstRunDialog({ step, active, children }: { step: number; active: boolean; children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  useModal(box, { active });
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    box.current?.focus();
  }, [step]);
  return (
    <section
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-labelledby={TITLE}
      tabIndex={-1}
      className="rn-dialog flex max-h-[calc(100dvh-48px)] w-full max-w-[680px] flex-col overflow-hidden focus:outline-none"
    >
      {children}
    </section>
  );
}

/**
 * "Already pay for ChatGPT or Claude?": the two plans next to the AI keys. A toggle, not a
 * sign-in: signing in is Settings' job (the tour links to it), so this step stays one screen.
 */
function PlanChoice({
  plan,
  onPlan,
  offerClaude,
}: {
  plan: PlanSourceId | null;
  onPlan: (next: PlanSourceId | null) => void;
  offerClaude: boolean;
}) {
  const options: { id: PlanSourceId; label: string }[] = [
    { id: "chatgpt", label: "Use my ChatGPT plan" },
    ...(offerClaude ? [{ id: "claude" as const, label: "Use my Claude plan" }] : []),
  ];
  return (
    <div className="flex flex-col gap-2 rounded-md bg-raise p-3">
      <p className="font-semibold text-ink">
        Already pay for ChatGPT{offerClaude ? " or Claude" : ""}?{" "}
        <span className="font-normal text-ink2">Text AI can run on your plan instead of an AI key.</span>
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Run text AI on a plan">
        {options.map((o) => {
          const on = plan === o.id;
          return (
            <button key={o.id} type="button" aria-pressed={on} onClick={() => onPlan(on ? null : o.id)} className="rn-chip">
              {on && <Check aria-hidden />}
              {o.label}
            </button>
          );
        })}
      </div>
      {plan && (
        <p className="leading-[18px] text-ink2">
          {plan === "chatgpt"
            ? "You'll sign in on OpenAI's page from Settings after this step."
            : "RanknestAI runs Claude Code on this Mac; you'll sign in on Anthropic's page from Settings after this step."}{" "}
          Your plan&apos;s own limits apply, and knowledge-base search and images still need an OpenAI or OpenRouter
          key. Beta. Whether you may use a plan this way is between you and the provider, so read{" "}
          {plan === "chatgpt" ? (
            <a href="https://openai.com/policies/" target="_blank" rel="noreferrer" className="underline">OpenAI&rsquo;s</a>
          ) : (
            <a href="https://www.anthropic.com/legal/consumer-terms" target="_blank" rel="noreferrer" className="underline">Anthropic&rsquo;s</a>
          )}{" "}
          terms first.
        </p>
      )}
    </div>
  );
}

function Field({
  label,
  hint,
  logo,
  value,
  onChange,
  type = "text",
  placeholder,
}: {
  label: string;
  hint?: string;
  /** Whose key it is, where the app has its logo. */
  logo?: string;
  value: string;
  onChange: (e: ChangeEvent<HTMLInputElement>) => void;
  type?: string;
  placeholder?: string;
}) {
  return (
    <label className="rn-label">
      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
        <span className="flex items-center gap-1.5 text-xs font-medium text-ink">
          {logo && <BrandIcon name={logo} size={16} showTitle={false} />}
          {label}
        </span>
        {hint && <span className="text-ink2">{hint}</span>}
      </span>
      <input
        type={type}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        className="rn-in"
      />
    </label>
  );
}
