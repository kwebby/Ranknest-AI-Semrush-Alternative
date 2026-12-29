"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { LoaderCircle, Split } from "lucide-react";
import { Panel } from "@/components/aivis/track/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { LLM_SCRAPER_PRICE, llmAnswerRange, usd } from "@/lib/dataforseo/prices";
import { LLM_PROVIDER, type Quote } from "@/lib/geo/fanout/answers";
import type { Market } from "@/lib/geo/fanout/history";
import { DEFAULT_FANOUT_ENGINES, ENGINES, ENGINE_LABEL, PERPLEXITY_MAY_NOT_REPORT } from "@/lib/geo/fanout/model";
import type { FanoutEngine } from "@/lib/geo/fanout/types";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { useLocations } from "@/lib/hooks/useLocations";
import { buyLookup, isRunning, useLookups } from "./lookups";
import { EngineChip, fanoutFetch } from "./ui";

const ENGINE_HINT: Record<FanoutEngine, string> = {
  chatgpt: "Real — the ChatGPT app's own searches (DataForSEO)",
  gemini: "Real — Gemini with web search (DataForSEO)",
  claude: "Real — Claude with web search (DataForSEO)",
  perplexity: "Perplexity with web search (DataForSEO). It may not report its searches",
  google_predicted: "Predicted by your AI model — Google does not show AI Mode's searches",
};

/**
 * Each engine's price for one answer, from the same price tables as the card (lib/dataforseo/prices):
 * ChatGPT's is DataForSEO's flat Live price; Gemini's, Claude's and Perplexity's are estimates for their
 * cheapest web-searching model; Google's prediction is one call to the user's AI model. Nothing is asked
 * for to show them. The card works out the exact price, for the models that would answer, before anything runs.
 */
const priceOf = (e: FanoutEngine): string => {
  if (e === "google_predicted") return "1 AI call";
  if (e === "chatgpt") return usd(LLM_SCRAPER_PRICE.live);
  const r = llmAnswerRange(LLM_PROVIDER[e]);
  return `about ${usd(r.low)}–${usd(r.high)}`;
};
/** "ChatGPT, Gemini, Claude, Perplexity and Google (predicted)": every engine the picker offers. */
const OFFERED = `${ENGINES.slice(0, -1).map((e) => ENGINE_LABEL[e]).join(", ")} and ${ENGINE_LABEL[ENGINES[ENGINES.length - 1]]}`;

/**
 * The fresh lookup of one keyword, on that keyword's page (./KeywordPage): engines, market, and only here
 * the price card. `savedNote` is what the card says is already saved; the run lands on `onRan`.
 *
 * SPENDING: `run` is the only thing here that buys anything, and only the card's own button calls it.
 * It sends the price that was on the card, and the server refuses it if that has changed.
 *
 * The lookup itself is kept outside the page (./lookups): closing this panel doesn't stop it, opening it
 * again can't buy it twice, and the notice on every page (./PaidLookups) keeps paid answers that couldn't
 * be saved. Use it with a `key` of its property and keyword, so the card is never about another one.
 */
export function GetFanout({ data, property, keyword, lookupKey, savedNote, engines: lastEngines, onRan }: { data: { market: Market; site: string }; property: string; keyword: string; /** The keyword as the app compares it. */ lookupKey: string; savedNote?: string | null; engines?: FanoutEngine[]; onRan: (runId: string) => void }) {
  // Asking again means the engines asked last time, so the runs compare; else the default.
  const [engines, setEngines] = useState<FanoutEngine[]>(() => (lastEngines?.length ? ENGINES.filter((e) => lastEngines.includes(e)) : [...DEFAULT_FANOUT_ENGINES]));
  const [quote, setQuote] = useState<Quote | null>(null);
  // The card's token: with it, the server can tell whether this lookup has been bought since it was shown.
  const [card, setCard] = useState<string | undefined>(undefined);
  // The market the card showed: what the run is sent with (the server prices and runs that one).
  const [cardMarket, setCardMarket] = useState<Market | null>(null);
  // Default: the market of the property's newest AI Visibility run (the overview's), the user can change it.
  const [location, setLocation] = useState(data.market.locationName);
  const [language, setLanguage] = useState(data.market.languageCode);
  const { countries, languages } = useLocations();
  const languageName = (code: string) => languages.find((l) => l.code === code)?.name ?? (code === "en" ? "English" : code);
  const [pricing, setPricing] = useState(false);
  const lookups = useLookups();
  const running = isRunning(lookups, { property, key: lookupKey });
  // The card covers the notice that has them, so it says so too.
  const waiting = lookups.waiting.some((w) => w.answers.length + w.unreadable.length > 0 && w.property === property && keywordKey(w.keyword) === lookupKey);
  /** The last price that was answered yes. Each one's yes works once, whenever it's pressed. */
  const answered = useRef<Quote | null>(null);
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const [error, setError] = useState<string | null>(null);
  const noSite = !data.site || !property;

  const toggle = (e: FanoutEngine) => setEngines((list) => (list.includes(e) ? list.filter((x) => x !== e) : ENGINES.filter((x) => x === e || list.includes(x))));

  const ask = async () => {
    setError(null);
    if (pricing || running || !keyword.trim() || !engines.length) return;
    setPricing(true);
    try {
      const json = await fanoutFetch<{ quote: Quote; market: Market; card?: string }>(
        `/api/geo/query-fan-out/answer?${new URLSearchParams({ ...(property ? { property } : {}), engines: engines.join(","), locationName: location, languageCode: language })}`,
      );
      setCardMarket(json.market);
      setCard(json.card);
      setQuote(json.quote);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPricing(false);
    }
  };

  const run = async () => {
    if (!quote || answered.current === quote) return;
    answered.current = quote;
    setError(null);
    try {
      const bought = await buyLookup(
        {
          property,
          site: data.site,
          keyword: keyword.trim(),
          key: lookupKey,
          // The ones on the card: the engines can be changed while it's being priced.
          engines: quote.lines.map((l) => l.engine),
          approved: { approvedHigh: quote.high, approvedAi: quote.aiCalls > 0, ...(quote.aiCalls > 0 ? { approvedModel: quote.ai.label } : {}), locationName: cardMarket?.locationName, languageCode: cardMarket?.languageCode, card },
        },
        () => open.current,
      );
      // The panel was closed: the notice says how it ended, and nothing here may open a page.
      if (!open.current) return;
      setQuote(null);
      // Answers that couldn't be saved are in the notice: the run's page can only show what was saved.
      if (bought?.allSaved) onRan(bought.runId);
    } catch (err) {
      if (!open.current) return;
      const e = err as Error & { code?: string; detail?: { quote?: Quote; card?: string } };
      // A stale card: show the new price instead of sending anything.
      if (e.code === "price_changed" && e.detail?.quote) {
        setQuote(e.detail.quote);
        setCard(e.detail.card);
      } else setQuote(null);
      setError(e.message);
    }
  };

  const blocked = quote?.lines.find((l) => !l.ready);

  return (
    // The lists open below their buttons, so this card lets them out (Panel clips its children by default).
    <Panel title="Get fresh fan-out" icon={<Split aria-hidden className="size-3.5 text-ink3" />} className="overflow-visible!">
      <form
        className="flex flex-col gap-3 px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] leading-4 text-ink2">
            <span className="font-medium text-ink">Which AIs to ask.</span> {ENGINES.length} are available: {OFFERED}.{lastEngines?.length ? " Ticked: the same as your last lookup of this keyword, so the runs compare." : ""}
          </span>
          <div role="group" aria-label="Engines" className="flex flex-wrap gap-2">
            {ENGINES.map((e) => (
              <button key={e} type="button" aria-pressed={engines.includes(e)} title={ENGINE_HINT[e]} disabled={running} onClick={() => toggle(e)} className="rn-chip h-8">
                <EngineChip engine={e} />{" "}
                <span className="text-[11px] whitespace-nowrap text-ink2 tabular-nums">{priceOf(e)}</span>
              </button>
            ))}
          </div>
          <p className="max-w-[110ch] text-[11px] leading-4 text-ink2">
            ChatGPT, Gemini and Claude show the searches they really ran. {PERPLEXITY_MAY_NOT_REPORT} Google AI Mode shows nobody its searches, so its list is predicted by your own AI model and marked Predicted. Prices are for one answer: ChatGPT, Gemini, Claude and Perplexity are paid to DataForSEO (Gemini, Claude and Perplexity are estimates), and Google&apos;s prediction is one call to your AI model. You see the exact price before anything runs.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <div role="group" aria-label="Country">
            <span className="mb-1 block text-[11px] leading-4 text-ink2">Country</span>
            <SearchableSelect value={location} onChange={setLocation} options={countries.length ? countries.map((c) => ({ value: c.name, label: c.name })) : [{ value: location, label: location }]} placeholder="Country" widthClass="w-60" />
          </div>
          <div role="group" aria-label="Language">
            <span className="mb-1 block text-[11px] leading-4 text-ink2">Language</span>
            <SearchableSelect value={language} onChange={setLanguage} options={languages.length ? languages.map((l) => ({ value: l.code, label: l.name })) : [{ value: language, label: languageName(language) }]} placeholder="Language" widthClass="w-44" />
          </div>
          <p className="max-w-[60ch] flex-[1_1_15rem] text-[11px] leading-4 text-ink2">ChatGPT and the Google prediction use the market; Gemini, Claude and Perplexity answer without a location.</p>
        </div>
        {noSite && <p className="text-xs font-medium text-danger">Pick a property at the top first: the answers are checked for its brand.</p>}
        {running && (
          <p className="text-xs text-ink2" role="status">
            <LoaderCircle aria-hidden className="mr-1.5 inline size-3.5 motion-safe:animate-spin" />
            Asking {engines.length} engine{engines.length === 1 ? "" : "s"} for “{keyword.trim()}”. A web-searching answer can take up to two minutes.
          </p>
        )}
        {error && (
          <p className="text-xs font-medium text-danger" role="alert">
            {error}
          </p>
        )}
        {/* Not disabled while the card is priced: a disabled button drops focus to <body>, and closing the
            card (Cancel, Escape) must hand focus back here. A second press while pricing does nothing. */}
        <button type="submit" className="rn-btn rn-btn-pri self-start" aria-busy={pricing} disabled={noSite || running || !keyword.trim() || !engines.length}>
          {pricing || running ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Split aria-hidden />}
          {running ? "Asking…" : "Get fresh fan-out"}
        </button>
      </form>

      {quote && (
        <ConfirmDialog
          title={`Get the fan-out for “${keyword.trim().slice(0, 80)}”?`}
          tone="primary"
          busy={running}
          confirmLabel={blocked ? "Can't run yet" : quote.high > 0 ? `Run · up to ${usd(quote.high)}${quote.aiCalls ? ` + ${quote.aiCalls} AI call` : ""}` : `Run · ${quote.aiCalls} AI call`}
          onConfirm={() => (blocked ? setQuote(null) : void run())}
          onCancel={() => setQuote(null)}
          detail={
            <span className="block text-left">
              <span className="block">One answer per engine; each answer and its searches are kept.</span>
              {savedNote && <span className="mt-1 block">{savedNote}</span>}
              {waiting && <span className="mt-1 block font-medium text-ink">You already paid for answers to this keyword that aren&apos;t saved yet. They&apos;re in the notice on this page: save, copy or discard them first. The same lookup can't be bought until you do.</span>}
              {cardMarket && (
                <span className="mt-1 block font-medium text-ink">
                  Market: {cardMarket.locationName} · {languageName(cardMarket.languageCode)}
                </span>
              )}
              <span className="mt-2 block">
                {quote.lines.map((l) => (
                  <span key={l.engine} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line py-1.5 last:border-0">
                    <EngineChip engine={l.engine} />
                    <span className={`text-xs ${l.ready ? "font-medium text-ink" : "text-danger"}`}>{l.ready ? l.price : l.why}</span>
                  </span>
                ))}
              </span>
              {quote.high > 0 && (
                <span className="mt-2 block">
                  DataForSEO: {quote.low === quote.high ? usd(quote.high) : `${usd(quote.low)}–${usd(quote.high)} (an estimate: the model's own price is passed through; you approve the high end)`}. After the run you see what DataForSEO actually reported.
                </span>
              )}
              {quote.aiCalls > 0 && <span className="mt-1 block">Google (predicted): one call to your AI model; nothing is searched.</span>}
              {engines.includes("perplexity") && <span className="mt-1 block">{PERPLEXITY_MAY_NOT_REPORT}</span>}
            </span>
          }
        >
          {blocked && (
            <Link href="/settings/keys" className="rn-btn rn-btn-sm">
              Open API keys
            </Link>
          )}
        </ConfirmDialog>
      )}
    </Panel>
  );
}
