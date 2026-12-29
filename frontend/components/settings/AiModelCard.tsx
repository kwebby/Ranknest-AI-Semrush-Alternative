"use client";

import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { KEYS_SAVED_EVENT, plansApi, type AiEnvState, type AiSourceId, type PlansOverview } from "./api";
import { Button, CARD_WIDTH, Note, Skeleton } from "./ui";
import { ChatGptPlanBody } from "./plans/ChatGptPlan";
import { ClaudePlanBody } from "./plans/ClaudePlan";
import { KeySourceBody } from "./plans/KeySourceBody";
import {
  KEY_ENV,
  SOURCE_LABELS,
  isKeySource,
  isPlanSource,
  looksLikePlanModel,
  modelForSwitch,
  normaliseSource,
  planModelFor,
  readSourceModels,
  rememberSourceModel,
  sourceBadge,
} from "./plans/logic";
import { SourceOption } from "./plans/parts";
import { loadPlanModels, refreshPlans, usePlansState, watchSignIn } from "./plans/store";

/**
 * Settings → API keys & models: WHERE AI RUNS, and on which model.
 *
 * Four choices in one radio group:
 *   OpenRouter key · OpenAI key   pay per request with a key saved above; the provider's live
 *                                 catalogue, searched and picked
 *   My ChatGPT plan               sign in on OpenAI's own page (browser or a short code)
 *   My Claude plan                the user's own Claude Code on this Mac; Terminal opens it
 *                                 to sign in on Anthropic's own screen (macOS only)
 *
 * The choice is AI_PROVIDER + AI_MODEL in .env.local (POST /api/settings/env), which is what the
 * server reads — never localStorage. Choosing a plan writes at once, even before it is ready (the
 * card then says what to do). A key source needs a model, so choosing one writes at once only when
 * its last model is remembered on this computer; otherwise its catalogue opens and picking a row
 * switches. Each source's last model is remembered so switching back restores it.
 *
 * The plans are off until the user asks for them ("Add my own plan"), or already has one signed in or
 * in use. From then on their bodies are always shown, so a user can sign in first and switch after, with no gap
 * where AI is off. No logos; nothing that names a feature after Claude Code or Anthropic.
 */

type SaveState = { kind: "saving" | "saved" | "error"; source: AiSourceId; message: string } | null;

/** "AI is set to … but …": the one warning above the options when the active choice can't run. */
function activeWarning(source: AiSourceId, env: AiEnvState, status: PlansOverview | null): string | null {
  if (isKeySource(source)) {
    // No key: the option's own body says where to add it, right under the choice.
    if (!env.present[KEY_ENV[source]]) return null;
    if (!env.model || looksLikePlanModel(env.model))
      return `Pick a model for your ${SOURCE_LABELS[source].short} key below, or AI features stay off.`;
    return null;
  }
  if (!status) return null;
  if (source === "chatgpt") {
    const st = status.chatgpt.state;
    if (st === "signed-in") return null;
    if (st === "signing-in") return "AI is set to your ChatGPT plan. Finish signing in below — until then AI features are off.";
    return "AI is set to your ChatGPT plan, but you're not signed in, so AI features are off until you sign in below.";
  }
  switch (status.claude.state) {
    case "installed":
    case "ready":
      return null;
    case "not-installed":
      return "AI is set to your Claude plan, but Claude Code isn't installed on this Mac, so AI features are off until it is.";
    case "not-signed-in":
      return "AI is set to your Claude plan, but Claude Code isn't signed in. Open Terminal to sign in below.";
    case "unsupported-platform":
      return "AI is set to your Claude plan, which runs on a Mac only. Choose another source below.";
    default:
      return "AI is set to your Claude plan, and Claude Code needs a look below.";
  }
}

/** Whether a plan can run right now (null while its status is unknown). Key sources always can. */
function planReady(source: AiSourceId, status: PlansOverview | null): boolean | null {
  if (!isPlanSource(source)) return true;
  if (!status) return null;
  if (source === "chatgpt") return status.chatgpt.state === "signed-in";
  return status.claude.state === "installed" || status.claude.state === "ready";
}

/** The line under a source after switching to it: never "now runs" for a plan that can't run yet. */
function switchedMessage(source: AiSourceId, status: PlansOverview | null): string {
  const on = SOURCE_LABELS[source].billing;
  const ready = planReady(source, status);
  if (ready) return `Saved. AI now runs on ${on}.`;
  if (ready === null) return `Saved. AI is set to ${on}.`;
  return source === "chatgpt"
    ? "Saved. AI will run on your ChatGPT plan once you sign in below."
    : "Saved. AI will run on your Claude plan once Claude Code is ready below.";
}

const isMacLike = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent || "");

export function AiModelCard() {
  const plans = usePlansState();
  const status = plans.status;
  const [env, setEnv] = useState<AiEnvState | null>(null);
  const [envError, setEnvError] = useState<string | null>(null);
  /** A key source being set up (its model not picked yet); AI keeps running on `env.provider`. */
  const [pending, setPending] = useState<AiSourceId | null>(null);
  const [save, setSave] = useState<SaveState>(null);
  const [mac, setMac] = useState(true);
  /** "Add my own plan" was pressed. */
  const [plansOpen, setPlansOpen] = useState(false);
  const name = useId();

  const loadEnv = useCallback(async () => {
    setEnvError(null);
    try {
      setEnv(await plansApi.env());
    } catch (err) {
      setEnvError(err instanceof Error ? err.message : "Couldn't read the AI settings.");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setMac(isMacLike());
      void loadEnv();
      void refreshPlans();
    });
    return () => {
      cancelled = true;
    };
  }, [loadEnv]);
  useEffect(() => watchSignIn(), []);
  // A key saved in the API Keys card above: read which keys exist again, so the key option offers
  // its models without a page reload.
  useEffect(() => {
    const again = () => void loadEnv();
    window.addEventListener(KEYS_SAVED_EVENT, again);
    return () => window.removeEventListener(KEYS_SAVED_EVENT, again);
  }, [loadEnv]);

  const active = env ? normaliseSource(env.provider) : null;
  const chatgptState = status?.chatgpt.state;
  const claudeState = status?.claude.state;
  useEffect(() => {
    if (chatgptState === "signed-in") void loadPlanModels("chatgpt");
  }, [chatgptState]);
  useEffect(() => {
    if (claudeState === "installed" || claudeState === "ready" || claudeState === "not-signed-in")
      void loadPlanModels("claude");
  }, [claudeState]);

  // What AI ran on before a switch: remembered so switching back restores it.
  const rememberCurrent = useCallback(() => {
    if (!env || !active || !env.model) return;
    if (isPlanSource(active) ? !env.model.includes("/") : !looksLikePlanModel(env.model)) rememberSourceModel(active, env.model);
  }, [env, active]);

  const write = useCallback(
    async (source: AiSourceId, model: string) => {
      setSave({ kind: "saving", source, message: "Saving…" });
      try {
        await plansApi.setSource(source, model);
        rememberCurrent();
        rememberSourceModel(source, model);
        setEnv((prev) => (prev ? { ...prev, provider: source, model } : prev));
        setPending(null);
        const on = SOURCE_LABELS[source].billing;
        setSave({
          kind: "saved",
          source,
          message:
            source === active
              ? `Saved. AI uses ${model === "default" ? "the plan's default model" : model} on ${on}.`
              : switchedMessage(source, status),
        });
        if (isPlanSource(source)) void loadPlanModels(source);
        void refreshPlans();
      } catch (err) {
        setSave({ kind: "error", source, message: err instanceof Error ? err.message : "Couldn't save the AI choice." });
      }
    },
    [active, rememberCurrent, status],
  );

  const choose = (source: AiSourceId) => {
    // One write at a time. The radios stay enabled while it saves: disabling the focused radio (an
    // arrow key checks and writes at once) would drop keyboard focus to <body>.
    if (!env || save?.kind === "saving") return;
    if (source === active) {
      setPending(null);
      return;
    }
    const model = modelForSwitch(source, readSourceModels());
    if (model === null) {
      // A key source with no remembered model: open its catalogue, switch on the pick.
      setPending(source);
      setSave(null);
      return;
    }
    void write(source, model);
  };

  const pickModel = (source: AiSourceId, model: string) => {
    if (!model) return;
    void write(source, model);
  };

  useEffect(() => {
    if (!save || save.kind !== "saved") return;
    const t = setTimeout(() => setSave((s) => (s === save ? null : s)), 4000);
    return () => clearTimeout(t);
  }, [save]);

  const header = (
    <div className="border-b border-line px-4 py-2.5">
      <h2 id={`${name}-title`} className="text-[13px] font-semibold leading-5 text-ink">
        Where AI runs
      </h2>
      <p className="text-[11px] leading-4 text-ink2">
        Chat, Flow, audits, SERP, GEO and every other AI feature run on your choice: an API key you pay per request,
        or, if you add it, a plan of your own.
      </p>
    </div>
  );
  const card = `${CARD_WIDTH} scroll-mt-[-44px] rounded-lg border border-line bg-panel`;

  if (!env)
    return (
      <section id="where-ai-runs" aria-labelledby={`${name}-title`} className={card}>
        {header}
        <div className="px-4 py-3.5">
        {envError ? (
          <Note
            tone="error"
            action={
              <Button size="sm" onClick={() => void loadEnv()}>
                Try again
              </Button>
            }
          >
            Couldn&rsquo;t read the AI settings: {envError}
          </Note>
        ) : (
          <div className="space-y-2.5" aria-hidden>
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-[4.25rem] w-full" />
            ))}
          </div>
        )}
        </div>
      </section>
    );

  const current = active ?? "openrouter";
  const selected = pending ?? current;
  const warning = pending ? null : activeWarning(current, env, status);
  const offerClaude = status ? status.claude.state !== "unsupported-platform" || current === "claude" : mac;
  const showPlans =
    plansOpen || isPlanSource(current) || chatgptState === "signed-in" || chatgptState === "signing-in";
  const saveLine = (source: AiSourceId): ReactNode =>
    save && save.source === source ? (
      save.kind === "error" ? (
        <Note tone="error">{save.message}</Note>
      ) : (
        <p role="status" className="text-xs font-medium text-ink">
          {save.message}
        </p>
      )
    ) : null;

  const planModel = (source: "chatgpt" | "claude") =>
    current === source ? planModelFor(source, env.model, plans.models[source] ?? null) : "default";

  const option = (source: AiSourceId, description: ReactNode, body: ReactNode, beta = false) => (
    <SourceOption
      key={source}
      name={name}
      value={source}
      label={SOURCE_LABELS[source].option}
      checked={selected === source}
      inUse={current === source && selected !== source}
      beta={beta}
      badge={sourceBadge(source, status, env.present)}
      description={description}
      onChoose={() => choose(source)}
    >
      {body}
      {saveLine(source)}
    </SourceOption>
  );

  return (
    <section id="where-ai-runs" aria-labelledby={`${name}-title`} className={card}>
      {header}
      <div className="px-4 py-3.5">
      {warning && (
        <Note tone="warn" className="mb-3">
          {warning}
        </Note>
      )}
      {plans.loadError && !status && (
        <Note
          tone="error"
          className="mb-3"
          action={
            <Button size="sm" busy={plans.loading} onClick={() => void refreshPlans()}>
              Try again
            </Button>
          }
        >
          Couldn&rsquo;t read the plans&rsquo; status: {plans.loadError}
        </Note>
      )}

      <div
        role="radiogroup"
        aria-labelledby={`${name}-title`}
        aria-busy={save?.kind === "saving" || undefined}
        className="space-y-2.5"
      >
        {option(
          "openrouter",
          "Pay per request with your OpenRouter key. Reaches hundreds of models.",
          selected === "openrouter" ? (
            <KeySourceBody
              provider="openrouter"
              hasKey={!!env.present[KEY_ENV.openrouter]}
              active={current === "openrouter"}
              model={current === "openrouter" ? env.model : ""}
              onModel={(id) => pickModel("openrouter", id)}
            />
          ) : null,
        )}
        {option(
          "openai",
          "Pay per request with your OpenAI key.",
          selected === "openai" ? (
            <KeySourceBody
              provider="openai"
              hasKey={!!env.present[KEY_ENV.openai]}
              active={current === "openai"}
              model={current === "openai" ? env.model : ""}
              onModel={(id) => pickModel("openai", id)}
            />
          ) : null,
        )}
        {showPlans && option(
          "chatgpt",
          <>
            Sign in on OpenAI&rsquo;s page. Requests count against your ChatGPT plan&rsquo;s Codex limits. OpenAI&rsquo;s
            page may name Codex, the app this sign-in was made for.
          </>,
          <ChatGptPlanBody
            status={status?.chatgpt ?? null}
            loadError={plans.loadError}
            active={current === "chatgpt"}
            model={planModel("chatgpt")}
            onModel={(id) => pickModel("chatgpt", id)}
            onUse={() => void write("chatgpt", modelForSwitch("chatgpt", readSourceModels()) ?? "default")}
          />,
          true,
        )}
        {showPlans && offerClaude &&
          option(
            "claude",
            <>
              Runs Claude Code on this Mac with your own Claude account. Requests count against your Claude plan&rsquo;s
              limits. RanknestAI never sees or stores your Claude login.
            </>,
            <ClaudePlanBody
              status={status?.claude ?? null}
              loadError={plans.loadError}
              active={current === "claude"}
              model={planModel("claude")}
              onModel={(id) => pickModel("claude", id)}
              onUse={() => void write("claude", modelForSwitch("claude", readSourceModels()) ?? "default")}
            />,
            true,
          )}
      </div>

      {!showPlans && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Button size="sm" onClick={() => setPlansOpen(true)}>
            Add my own plan
          </Button>
          <span className="text-[11px] leading-4 text-ink2">
            Optional: run text AI on a ChatGPT{offerClaude ? " or Claude" : ""} plan you already pay for.
          </span>
        </div>
      )}

      {showPlans && <ul className="mt-4 space-y-1.5 border-t border-line pt-3.5 text-[11px] leading-4 text-ink2">
        <li>
          <b className="font-semibold text-ink">Check the terms first.</b> Whether you may use your plan in another app is
          between you and the provider: read <a href="https://openai.com/policies/" target="_blank" rel="noreferrer" className="underline">OpenAI&rsquo;s</a> or <a href="https://www.anthropic.com/legal/consumer-terms" target="_blank" rel="noreferrer" className="underline">Anthropic&rsquo;s</a> terms. An API key is the
          way both offer for other apps.
        </li>
        <li>
          <b className="font-semibold text-ink">A plan covers text only.</b> Knowledge-base search (embeddings)
          and image generation still use your OpenAI or OpenRouter key.
        </li>
        <li>
          <b className="font-semibold text-ink">Your plan&rsquo;s own limits apply.</b> When one is reached, AI
          features say so and wait — RanknestAI never switches to a paid key by itself.
        </li>
        <li>
          <b className="font-semibold text-ink">On your Claude plan, AI chat runs tools one at a time,</b> so
          answers that look things up (Search Console, keywords, SERPs, the web) take a little longer. The Flow writer and
          every other AI feature work as usual.
        </li>
        <li>Plan sign-in is in beta. RanknestAI is not affiliated with OpenAI or Anthropic.</li>
      </ul>}
      </div>
    </section>
  );
}
