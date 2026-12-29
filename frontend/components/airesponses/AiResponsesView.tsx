"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Columns2, Grid3x3, LoaderCircle, Send, Sparkles } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { HistoryModal, type HistoryRecord } from "@/components/history/HistoryModal";
import { useProperty } from "@/components/providers/PropertyProvider";
import { useUrlChoice, useWide } from "@/components/reports/kit";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { UnsavedResults, useUnsavedResults } from "./Unsaved";
import { LLM_RESPONSES_PRICE, PRICES_CHECKED, usd } from "@/lib/dataforseo/prices";
import { useLocations } from "@/lib/hooks/useLocations";
import type { AiModeLanguageCheck } from "@/lib/serp/aimode-types";
import { AnalysisCard, AnalysisState, Agreement, type AnswerPick } from "./Analysis";
import { AnswerBody, AnswerCard, AnswerFoot, AnswerTags, Problem, StandingMark } from "./Answer";
import { AnswerDetails } from "./AnswerDetails";
import { ModelPicker } from "./ModelPicker";
import { About, Blank, Busy, HistoryButton, NothingPicked } from "./parts";
import { useAiResponses } from "./useAiResponses";
import { madeByChat, useSavedRun } from "./useSavedRun";
import { AI_MODE_MODEL, PROVIDER_ORDER, bundleOf, priceLine, providerMeta, readAnswers, siteRows, spentOf, together, totalPrice, youOf, type AiModeMarket, type ProviderId, type RunRequest } from "./model";
import { useSiteOption } from "@/lib/geo/useSiteOption";

export type { AiAnalysis, AiAnswer, AiBrandMention, AiBundle, AiModel, AiModeMarket, AiRun, AiSource, ProviderId } from "./model";

/**
 * AI Responses — asks one prompt of up to five assistants side by side, then runs a second pass that
 * compares the answers ("Collective AI analysis").
 *
 * Google AI Mode is the fifth answer: a Google Search call (one Live SERP, $0.004), not an LLM, so its
 * card picks a country, a language and a device instead of a model. Search asks first: a free check
 * (GET /api/serp/ai-mode) refuses a language AI Mode does not answer in, then a confirm lists every
 * answer with its price (AI Mode's exact, the LLMs' estimated — DataForSEO passes their token price
 * through) and each card shows what DataForSEO actually charged.
 *
 * SPENDING: only the button in that price question starts a run (without a DataForSEO login, Search
 * shows the free sample answers instead). Opening the page, its views, a saved run or a follow-up,
 * reloading the models and picking anything never do. __tests__/spend.test.ts checks this.
 *
 * Beside the answers, the toolbar has two more views of the same run: Agreement (which answers cite
 * each site and name each brand) and Full answer (one answer to read). The run on screen is in the
 * address (?saved=), so the page's tab comes back to it.
 */

const LAYOUTS = ["side", "agreement", "full"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "side", label: "Side by side", icon: Columns2 },
  { value: "agreement", label: "Agreement", icon: Grid3x3 },
  { value: "full", label: "Full answer", icon: BookOpen },
];

/** What GET /api/serp/ai-mode answers (free) before Search asks to spend. */
interface SpendCheck {
  configured: boolean;
  language: AiModeLanguageCheck;
}

const ABOUT = (
  <About tool="AI Responses">
    Ask any prompt and see how ChatGPT, Gemini, Claude, Perplexity and Google AI Mode answer it, with their web sources and an AI breakdown of the answers.
  </About>
);

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function AiResponsesView() {
  const { selected: property, loading: propertyLoading } = useProperty();
  const { countries, languages } = useLocations();
  const [layout, setLayout] = useUrlChoice("view", LAYOUTS, "side");
  const wide = useWide();

  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState<AnswerPick | null>(null);
  const [reading, setReading] = useState<ProviderId | null>(null);
  /** AI chat made the run on screen. */
  const [byChat, setByChat] = useState(false);

  const keepRef = useRef<(id: string | null) => void>(() => {});
  const onSaved = useCallback((id: string) => keepRef.current(id), []);
  const site = propertyLoading ? undefined : (property?.siteUrl ?? null);
  const unsaved = useUnsavedResults("airesponses", site, onSaved);
  const { runs, prompt, running, analysis, analysisStatus, models, modelsLoading, samples, loadModels, run, showBundle } = useAiResponses(onSaved, site, unsaved.add);

  const openSaved = useCallback(
    (record: HistoryRecord) => {
      const bundle = bundleOf(record.data);
      if (!bundle) return;
      showBundle(bundle);
      setDraft(bundle.prompt.slice(0, 500));
      setPicked(null);
      setReading(null);
      setByChat(madeByChat(record));
    },
    [showBundle],
  );
  const { opening, keep } = useSavedRun("airesponses", openSaved);
  useEffect(() => {
    keepRef.current = keep;
  }, [keep]);

  const [selected, setSelected] = useState<Record<string, boolean>>({
    chat_gpt: true,
    gemini: false,
    claude: false,
    perplexity: false,
    ai_mode: false,
  });
  // Google AI Mode has one "model" and nothing to load.
  const [model, setModel] = useState<Record<string, string>>({ ai_mode: AI_MODE_MODEL });
  const [aiModeMarket, setAiModeMarket] = useState<AiModeMarket>({ location: "United States", language: "en", device: "desktop" });
  const [checking, setChecking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [pendingAsk, setPendingAsk] = useState<{ question: string; requests: RunRequest[]; languageName: string } | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const [webSearch, setWebSearch] = useState<Record<string, boolean>>({
    chat_gpt: true,
    gemini: true,
    claude: true,
    perplexity: true,
  });
  const [historyOpen, setHistoryOpen] = useState(false);

  useEffect(() => {
    void (async () => {
      const { def } = await loadModels("chat_gpt");
      setModel((prev) => (prev.chat_gpt ? prev : { ...prev, chat_gpt: def }));
    })();
  }, [loadModels]);

  const toggle = async (provider: ProviderId) => {
    const next = !selected[provider];
    setSelected((prev) => ({ ...prev, [provider]: next }));
    setAskError(null);
    if (provider === "ai_mode") return;
    if (next && !models[provider]) {
      const { def } = await loadModels(provider);
      // A model the user already picked stays picked.
      setModel((prev) => (prev[provider] ? prev : { ...prev, [provider]: def }));
    }
  };

  const refreshModels = async (provider: ProviderId) => {
    const { list, def } = await loadModels(provider, true);
    setModel((prev) => (list.some((m) => m.name === prev[provider]) ? prev : { ...prev, [provider]: def }));
  };

  /** What Search would ask: every chosen assistant that has a model. */
  const chosen: RunRequest[] = PROVIDER_ORDER.filter((id) => selected[id] && model[id]).map((id) => {
    if (id === "ai_mode") return { provider: id, model: AI_MODE_MODEL, webSearch: true, market: aiModeMarket };
    const name = model[id];
    const supportsWeb = (models[id] ?? []).find((m) => m.name === name)?.webSearch ?? true;
    return { provider: id, model: name, webSearch: !!webSearch[id] && supportsWeb };
  });
  const activeCount = chosen.length;
  const cannotAsk = !draft.trim() || running || checking || activeCount === 0;

  /** Starts a run. Only from the price question, or when the answers are free samples. */
  const start = (question: string, requests: RunRequest[]) => {
    keep(null);
    setPicked(null);
    setReading(null);
    setByChat(false);
    void run(question, requests);
  };

  const search = async () => {
    // A question that's already open is the one to answer.
    if (cannotAsk || pendingAsk) return;
    const question = draft;
    const requests = chosen;
    setAskError(null);

    // Free, before anything is asked: is DataForSEO set up (else the sample answers, which spend
    // nothing), and does Google AI Mode answer in the chosen language (else say so, pay nothing)?
    setChecking(true);
    let check: SpendCheck | null = null;
    try {
      const q = new URLSearchParams({ location: aiModeMarket.location, language: aiModeMarket.language, device: aiModeMarket.device });
      const res = await fetch(`/api/serp/ai-mode?${q}`, { cache: "no-store" });
      check = res.ok ? ((await res.json()) as SpendCheck) : null;
    } catch {
      check = null;
    } finally {
      setChecking(false);
    }
    const withAiMode = requests.some((r) => r.provider === "ai_mode");
    if (withAiMode && check && !check.language.ok) {
      setAskError(check.language.message);
      return;
    }
    // AI Mode is asked in the code it lists the language under (pt → pt-BR).
    const mapped = requests.map((r) => (r.market && check?.language.ok ? { ...r, market: { ...r.market, language: check.language.code } } : r));
    if (check && !check.configured) {
      start(question, mapped);
      return;
    }
    // A failed check still asks: it could not tell that nothing would be spent.
    setPendingAsk({ question, requests: mapped, languageName: check?.language.ok ? check.language.name : aiModeMarket.language });
  };

  // The Search button was disabled while the free check ran, so focus had fallen to <body>: closing the
  // card puts it back in the prompt box rather than nowhere.
  const closeAsk = () => {
    setPendingAsk(null);
    requestAnimationFrame(() => promptRef.current?.focus());
  };

  const confirmAsk = () => {
    if (!pendingAsk) return;
    const { question, requests } = pendingAsk;
    closeAsk();
    start(question, requests);
  };

  const spendLines = pendingAsk ? pendingAsk.requests.map((r) => priceLine(r, pendingAsk.languageName)) : [];
  const totalText = totalPrice(spendLines);
  const anyLlm = pendingAsk?.requests.some((r) => r.provider !== "ai_mode") ?? false;

  /** A follow-up Google suggested: it fills the prompt box; the user runs it. */
  const applyFollowUp = (query: string) => {
    setDraft(query.slice(0, 500));
    promptRef.current?.focus();
    promptRef.current?.scrollIntoView({ block: "center", behavior: calm() ? "auto" : "smooth" });
  };

  const countryOptions = countries.length ? countries.map((c) => ({ value: c.name, label: c.name })) : [{ value: "United States", label: "United States" }];
  const languageOptions = languages.length ? languages.map((l) => ({ value: l.code, label: l.name })) : [{ value: "en", label: "English" }];

  // Everything below is worked out from the answers on screen.
  // The site's option to count its main domain too: "You" is worked out again once it's read.
  const { option: siteOption } = useSiteOption(property?.siteUrl);
  const who = useMemo(() => youOf(property?.siteUrl), [property?.siteUrl, siteOption?.countMain]); // eslint-disable-line react-hooks/exhaustive-deps
  const reads = useMemo(() => readAnswers(runs, who), [runs, who]);
  const sites = useMemo(() => siteRows(reads, who), [reads, who]);
  const glance = useMemo(() => together(reads, sites), [reads, sites]);
  const total = reads.length;
  const spent = spentOf(runs);
  const has = runs.length > 0;

  // A new view starts at its own top, under the prompt.
  const showView = (next: Layout) => {
    setLayout(next);
    requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ block: "start" }));
  };
  // The reading view follows the answer that's picked, and the other way round.
  const readingRun = runs.find((r) => r.provider === reading) ?? runs.find((r) => picked?.kind === "answer" && r.provider === picked.provider) ?? runs[0];
  const read = (provider: ProviderId) => {
    setReading(provider);
    setPicked({ kind: "answer", provider });
  };
  const pick = (next: AnswerPick) => {
    if (next.kind === "answer" && layout === "full") setReading(next.provider as ProviderId);
    setPicked(next);
  };

  // A wide window starts with the first answer (in the reading view, the one being read).
  const usual: AnswerPick | null = layout === "full" && readingRun ? { kind: "answer", provider: readingRun.provider } : runs[0] ? { kind: "answer", provider: (reads[0] ?? runs[0]).provider } : null;
  const current = has ? (picked ?? (wide ? usual : null)) : null;

  return (
    <>
      {has && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={showView}
          ask={() => `What do these assistants’ answers to “${prompt}” have in common, and how could ${property?.displayName ?? "my site"} be cited in them?`}
        />
      )}
      <Frame
        title="AI Responses"
        subtitle={
          <span className="block max-w-[540px]">
            Ask any prompt and see how ChatGPT, Gemini, Claude, Perplexity &amp; Google AI Mode answer it — rendered natively, with web sources and an AI breakdown of each response.
          </span>
        }
        actions={<HistoryButton onClick={() => setHistoryOpen(true)} />}
        inspector={
          current ? (
            <AnswerDetails
              pick={current}
              runs={runs}
              reads={reads}
              sites={sites}
              analysis={analysis}
              prompt={prompt}
              untrusted={byChat}
              onRead={
                layout === "full" || current.kind !== "answer"
                  ? undefined
                  : () => {
                      read(current.provider as ProviderId);
                      showView("full");
                    }
              }
              onClose={wide ? undefined : () => setPicked(null)}
            />
          ) : wide ? (
            <NothingPicked title="No answers yet" hint="Pick an answer, a site or a brand to see its details." about={ABOUT} />
          ) : null
        }
        inspectorLabel="Answer details"
      >
        <section aria-label="Ask a prompt" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-3 text-[11px] leading-4 text-ink2">
              <label htmlFor="air-prompt">Prompt</label>
              <span>
                {draft.length}/{500}
              </span>
            </div>
            <textarea
              id="air-prompt"
              ref={promptRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value.slice(0, 500))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void search();
              }}
              rows={2}
              placeholder="Ask anything — e.g. “What are the best project management tools for startups in 2026?”"
              className="rn-in min-h-[54px] resize-y text-[13px]! leading-5!"
            />
          </div>

          <ModelPicker
            state={{ selected, model, webSearch, models, modelsLoading }}
            onToggle={toggle}
            onModelChange={(provider, value) => setModel((prev) => ({ ...prev, [provider]: value }))}
            onWebSearchChange={(provider, on) => setWebSearch((prev) => ({ ...prev, [provider]: on }))}
            onRefreshModels={refreshModels}
            aiMode={{
              market: aiModeMarket,
              onChange: (patch) => {
                setAskError(null);
                setAiModeMarket((prev) => ({ ...prev, ...patch }));
              },
              countries: countryOptions,
              languages: languageOptions,
            }}
          />

          <UnsavedResults list={unsaved} what="answers" />

          {askError && (
            <div role="alert" className="rounded-md bg-raise px-2.5 py-2 text-xs leading-[18px] text-ink">
              <StatusMark tone="bad" wrap>
                {askError}
              </StatusMark>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <span className="text-[11px] leading-4 text-ink2">
              {activeCount > 0
                ? `${activeCount} model${activeCount === 1 ? "" : "s"} selected${samples ? "" : ` · ${totalPrice(chosen.map((r) => priceLine(r, "")))}`} · ⌘/Ctrl+Enter to run`
                : "Select at least one model"}
            </span>
            <button type="button" onClick={() => void search()} disabled={cannotAsk} aria-busy={running || checking || undefined} className="rn-btn rn-btn-pri">
              {running || checking ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Send aria-hidden />}
              {running ? "Asking…" : "Search"}
            </button>
          </div>
        </section>

        {opening && !has && <Busy>Opening your saved run…</Busy>}

        {has && (
          <div ref={resultsRef} className="flex -scroll-mt-11 flex-col gap-3">
            <div className="flex justify-end">
              <p className="max-w-[640px] rounded-xl rounded-br-[3px] border border-line bg-tint px-3.5 py-2 text-[13px] leading-5 font-medium text-ink [overflow-wrap:anywhere]">
                <SiteText untrusted>{prompt}</SiteText>
              </p>
            </div>

            {layout === "side" && (
              <>
                <div className="grid items-start gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(380px,100%),1fr))]">
                  {runs.map((entry) => (
                    <AnswerCard
                      key={entry.provider}
                      run={entry}
                      prompt={prompt}
                      standing={reads.find((r) => r.provider === entry.provider)?.you ?? null}
                      picked={current?.kind === "answer" && current.provider === entry.provider}
                      untrusted={byChat}
                      onPick={() => pick({ kind: "answer", provider: entry.provider })}
                      onFollowUp={applyFollowUp}
                    />
                  ))}
                </div>
                {/* After the run: what DataForSEO really charged (the card before it could only estimate). */}
                {!running && spent != null && (
                  <p className="text-right text-[11px] leading-4 text-ink2" data-testid="air-spent">
                    DataForSEO charged {usd(spent)} for these answers.
                  </p>
                )}
                {!running && runs.some((r) => r.demo) && <p className="text-right text-[11px] leading-4 text-ink2">Sample answers. Nothing was charged.</p>}
                <AnalysisState analysis={analysis} status={analysisStatus} total={total} />
                {analysisStatus === "done" && analysis && (
                  <AnalysisCard analysis={analysis} total={total} prompt={prompt} glance={glance} picked={current} onPick={pick} onAgreement={() => showView("agreement")} />
                )}
              </>
            )}

            {layout === "agreement" &&
              (running && !total ? (
                <Busy>Waiting for the first answer…</Busy>
              ) : (
                <Agreement reads={reads} sites={sites} analysis={analysis} status={analysisStatus} prompt={prompt} glance={glance} untrusted={byChat} picked={current} onPick={pick} />
              ))}

            {layout === "full" && readingRun && (
              <>
                <div role="group" aria-label="Answer to read" className="flex flex-wrap gap-1.5">
                  {runs.map((entry) => {
                    const meta = providerMeta(entry.provider);
                    return (
                      <button key={entry.provider} type="button" aria-pressed={entry.provider === readingRun.provider} onClick={() => read(entry.provider)} className="rn-chip h-8 bg-panel px-2">
                        <BrandIcon name={meta.icon} size={18} showTitle={false} /> {meta.label}
                      </button>
                    );
                  })}
                </div>
                <article aria-label={providerMeta(readingRun.provider).label} className="min-w-0 rounded-lg border border-line bg-panel">
                  <div className="mx-auto flex max-w-[760px] flex-col gap-4 px-5 py-6">
                    <header className="flex flex-wrap items-center gap-3">
                      <BrandIcon name={providerMeta(readingRun.provider).icon} size={32} showTitle={false} />
                      <div className="min-w-0 flex-1">
                        <h2 className="text-[16px] leading-[22px] font-semibold text-ink">{providerMeta(readingRun.provider).label}</h2>
                        <p className="text-xs text-ink2 [overflow-wrap:anywhere]">
                          {providerMeta(readingRun.provider).maker}
                          {", "}
                          {readingRun.provider === "ai_mode" ? (readingRun.answer?.market ?? "Google") : (readingRun.answer?.model ?? readingRun.model)}
                        </p>
                      </div>
                      <AnswerTags run={readingRun} />
                    </header>
                    {readingRun.status === "loading" && <Busy>{providerMeta(readingRun.provider).label} is thinking…</Busy>}
                    {readingRun.status === "error" && <Problem run={readingRun} />}
                    {readingRun.status === "done" && readingRun.answer && (
                      <>
                        {reads.map((r) => r.provider === readingRun.provider && r.you && <StandingMark key={r.provider} standing={r.you} />)}
                        <AnswerBody key={readingRun.provider} answer={readingRun.answer} prompt={prompt} full untrusted={byChat} onFollowUp={applyFollowUp} />
                      </>
                    )}
                  </div>
                  {readingRun.status === "done" && readingRun.answer && <AnswerFoot answer={readingRun.answer} prompt={prompt} />}
                </article>
              </>
            )}
          </div>
        )}

        {!has && !opening && (
          <Blank
            note={
              <span className="inline-flex items-center gap-1.5">
                <Sparkles aria-hidden className="size-3.5" /> Models load live from the API — always the latest.
              </span>
            }
          >
            Type a prompt, choose which assistants to ask (and their models + web search), then hit <b className="font-semibold text-ink">Search</b>. Each answers in its native style with sources, and we break down the intent, brands, facts and related topics underneath.
          </Blank>
        )}
      </Frame>

      {pendingAsk && (
        <ConfirmDialog
          tone="primary"
          title={`Ask ${pendingAsk.requests.length === 1 ? providerMeta(pendingAsk.requests[0].provider).label : `${pendingAsk.requests.length} assistants`}?`}
          confirmLabel={`Ask · ${totalText}`}
          onConfirm={confirmAsk}
          onCancel={closeAsk}
          detail={
            <>
              <ul className="mb-2.5 flex flex-col gap-1.5 text-ink">
                {spendLines.map((l) => (
                  <li key={l.provider} className="flex items-start gap-2">
                    <BrandIcon name={providerMeta(l.provider).icon} size={18} showTitle={false} />
                    <span className="min-w-0">{l.text}</span>
                  </li>
                ))}
              </ul>
              <p>
                <b>{totalText[0].toUpperCase() + totalText.slice(1)}</b> from your DataForSEO balance (list prices, checked {PRICES_CHECKED}).
                {anyLlm
                  ? ` An assistant's answer is DataForSEO's ${usd(LLM_RESPONSES_PRICE.liveBase)} fee plus that model's own tokens, which aren't priced before the call — the range assumes a web-searching answer.`
                  : ""}{" "}
                Each card shows what was actually charged; the comparison afterwards uses your AI model.
              </p>
            </>
          }
        />
      )}

      <HistoryModal
        tool="airesponses"
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onOpenReport={(record) => {
          if (!bundleOf(record.data)) return;
          keep(record.id);
          openSaved(record);
        }}
      />
    </>
  );
}
