"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Columns2, LoaderCircle, Monitor, Rows3, Smartphone, Sparkles, SquareStack } from "lucide-react";
import { useTopOnChange } from "@/components/reports/kit";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { HistoryModal } from "@/components/history/HistoryModal";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { downloadCsv } from "@/lib/export";
import { useLocations } from "@/lib/hooks/useLocations";
import { timeAgo } from "@/lib/gsc/hooks";
import { usd } from "@/lib/dataforseo/prices";
import { takePress } from "@/lib/pressed";
import type { AiModeDevice } from "@/lib/serp/aimode-types";
import { dataForSeoReason } from "@/lib/serp/aimode-view";
import {
  SERP_ENGINES,
  type SerpAnalysis as SerpAnalysisData,
  type SerpEngineKey,
  type SerpReport,
  type SerpRequest,
} from "@/lib/serp/types";
import { EngineIcon, engineLabel } from "./EngineIcon";
import { Blank, DemoTag, HistoryButton, KeysLink, Notice, NothingPicked, Working, useDetails, usePropertyHost, type Picked } from "./parts";
import { SerpAnalysis } from "./SerpAnalysis";
import { SerpPlaces } from "./SerpPlaces";
import { PAGE_SIZE, SerpAnswer, SerpResults } from "./SerpResults";
import { besideCount, longSections, resultsHeight } from "./split";
import { useProperty } from "@/components/providers/PropertyProvider";
import { brandUsed } from "@/lib/brand/used";
import { CACHE, cacheKey, useSerp, type AiModeCheck } from "./useSerp";

/**
 * SERP Analyzer — pull a live SERP for a keyword on any of seven engines, then run the
 * AI pass over it.
 *
 * Google AI Mode asks first: a free check (GET /api/serp/ai-mode) says whether AI Mode answers in the
 * chosen language — an unsupported one is explained and nothing is paid — and whether the same search
 * was answered in the last day, which opens free; only then does the confirm show the Live price, and
 * after the run the header shows what DataForSEO actually charged.
 *
 * SPENDING: a run starts only when the user presses Analyze (or Enter in the keyword box), or
 * comes here from a keyword's own SERP button, once (lib/pressed). An address alone, from a link or a
 * reload, only fills in the form (`filledFromUrl`). Choosing an engine, a view or a result never
 * starts one: the views only draw the report on screen. A query already run this session is shown
 * again from memory, free (./useSerp).
 */

type SerpLayout = "results" | "page" | "analysis";

const RESULTS: PageView<SerpLayout> = { value: "results", label: "Results", icon: Columns2 };
const PAGE: PageView<SerpLayout> = { value: "page", label: "Page", icon: Rows3 };
const ANALYSIS: PageView<SerpLayout> = { value: "analysis", label: "AI analysis", icon: SquareStack };

const DEVICES = [
  { value: "desktop", label: "Desktop", icon: Monitor },
  { value: "mobile", label: "Mobile", icon: Smartphone },
] as const;

/** The search itself, for the details panel before a result is picked. */
function searchPick(report: SerpReport): Picked {
  return {
    id: "search",
    kind: "Search",
    note: "Pick a result to see its details.",
    item: {
      source: "SERP Analyzer",
      title: report.keyword,
      fields: [
        ["Engine", engineLabel(report.engine)],
        ["Country", report.locationName],
        ["Language", report.languageCode],
        ["Device", report.engine === "ai_mode" ? (report.device === "mobile" ? "Mobile" : "Desktop") : null],
        [report.engine === "ai_mode" ? "Cited sources" : "Results", report.rows.length],
        ["On this page", report.features.join(", ") || null],
      ],
    },
  };
}

/** What the AI Mode confirm is about to buy, and the saved answer it can open free instead. */
interface PendingAiMode {
  request: SerpRequest;
  check: AiModeCheck;
}

export function SerpAnalyzerView() {
  const { report, loading, error, errorMessage, analysis, analyzing, fetchSerp, analyze, showSaved, fail } = useSerp();
  const { countries, languages } = useLocations();

  const [keyword, setKeyword] = useState("");
  const [engine, setEngine] = useState<SerpEngineKey>("google");
  const [location, setLocation] = useState("United States");
  const [language, setLanguage] = useState("en");
  const [device, setDevice] = useState<AiModeDevice>("desktop");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [pending, setPending] = useState<PendingAiMode | null>(null);
  const [openingSaved, setOpeningSaved] = useState(false);
  const keywordRef = useRef<HTMLInputElement>(null);
  const analyzeRef = useRef<HTMLButtonElement>(null);
  const [layout, setLayout] = useState<SerpLayout>("results");
  const [picked, setPicked] = useState<Picked | null>(null);
  const own = usePropertyHost();
  const { whenLoaded } = useProperty();
  /** Whose Brand Voice an analysis is written in. Only read when one starts. */
  const getProperty = () => whenLoaded().then((p) => p?.siteUrl ?? null);

  const countryOptions = countries.length
    ? countries.map((c) => ({ value: c.name, label: c.name }))
    : [{ value: "United States", label: "United States" }];
  const languageOptions = languages.length
    ? languages.map((l) => ({ value: l.code, label: l.name }))
    : [{ value: "en", label: "English" }];

  const fetchAndAnalyze = async (request: SerpRequest) => {
    const rep = await fetchSerp(request);
    if (rep && (rep.rows.length > 0 || rep.aiSummary)) await analyze(rep, getProperty);
  };

  const run = async (override?: {
    engine?: SerpEngineKey;
    keyword?: string;
    location?: string;
    language?: string;
    device?: AiModeDevice;
  }) => {
    const kw = override?.keyword ?? keyword;
    const eng = override?.engine ?? engine;
    const loc = override?.location ?? location;
    const lang = override?.language ?? language;
    const dev = override?.device ?? device;
    if (!kw.trim() || loading || analyzing || checking) return;

    const request: SerpRequest = { engine: eng, keyword: kw, locationName: loc, languageCode: lang, ...(eng === "ai_mode" ? { device: dev } : {}) };
    // A query already answered this session is shown again from memory: free, nothing to ask.
    if (eng !== "ai_mode" || CACHE.get(cacheKey(eng, kw, loc, lang, dev))?.report) return fetchAndAnalyze(request);

    // Google AI Mode: the free check first, so an unsupported language is explained, not paid for.
    setChecking(true);
    let check: AiModeCheck | null = null;
    try {
      const q = new URLSearchParams({ keyword: kw.trim(), location: loc, language: lang, device: dev });
      const res = await fetch(`/api/serp/ai-mode?${q}`, { cache: "no-store" });
      check = res.ok ? ((await res.json()) as AiModeCheck) : null;
    } catch {
      check = null;
    } finally {
      setChecking(false);
    }
    if (!check) return fail("fetch_failed", null);
    if (!check.language.ok) return fail("ai_mode_language", check.language.message);
    // Without a DataForSEO login the sample answer shows, which spends nothing: no confirm.
    if (!check.configured) return fetchAndAnalyze({ ...request, languageCode: check.language.code });
    setPending({ request: { ...request, languageCode: check.language.code }, check });
  };

  // Analyze was disabled while the free check ran, so focus had fallen to <body>: closing the card puts
  // it back — on Analyze after Cancel, in the keyword box once a run starts (Analyze is busy then).
  const refocus = (to: "analyze" | "keyword") =>
    requestAnimationFrame(() => (to === "analyze" ? analyzeRef.current : keywordRef.current)?.focus());

  const cancelAiMode = () => {
    setPending(null);
    refocus("analyze");
  };

  const confirmAiMode = () => {
    if (!pending) return;
    const { request } = pending;
    setPending(null);
    refocus("keyword");
    void fetchAndAnalyze(request);
  };

  /** The answer saved in the last day for this exact search, opened free instead of asking again. */
  const openSavedAiMode = async () => {
    const id = pending?.check.saved?.id;
    if (!id) return;
    setOpeningSaved(true);
    try {
      const res = await fetch(`/api/history/${encodeURIComponent(id)}`, { cache: "no-store" });
      const json = res.ok ? await res.json() : null;
      const data = json?.data as { report?: SerpReport; analysis?: SerpAnalysisData | null } | undefined;
      if (data?.report) {
        setPending(null);
        refocus("keyword");
        showSaved(data.report, data.analysis ?? null, brandUsed(json.meta));
        return;
      }
    } catch {
      // fall through: the confirm stays open, so the user can still ask again
    } finally {
      setOpeningSaved(false);
    }
  };

  /** A follow-up chip: it fills the box (and puts the cursor there); the user runs it. */
  const applyFollowUp = (query: string) => {
    setKeyword(query);
    keywordRef.current?.focus();
    keywordRef.current?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  // Deep link support: /seo/serp-analyzer?keyword=…&engine=…  (read once per mount)
  const params = useSearchParams();
  const filledFromUrl = useRef(false);

  useEffect(() => {
    if (filledFromUrl.current) return;
    const kw = params.get("keyword");
    if (!kw) return;
    filledFromUrl.current = true;
    const eng = (
      SERP_ENGINES.some((e) => e.key === params.get("engine")) ? params.get("engine") : "google"
    ) as SerpEngineKey;
    const loc = params.get("location") || "United States";
    const lang = params.get("language") || "en";
    const dev: AiModeDevice = params.get("device") === "mobile" ? "mobile" : "desktop";
    setKeyword(kw);
    setEngine(eng);
    setLocation(loc);
    setLanguage(lang);
    setDevice(dev);
    if (takePress(params)) run({ engine: eng, keyword: kw, location: loc, language: lang, device: dev });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  // What was picked belongs to the report it came from.
  useEffect(() => setPicked(null), [report]);

  // A Google AI Mode answer isn't a page of results, so it has no Page view.
  const views = report?.engine === "ai_mode" ? [RESULTS, ANALYSIS] : [RESULTS, PAGE, ANALYSIS];
  const view = views.some((v) => v.value === layout) ? layout : "results";
  useTopOnChange(view);

  const busy = loading || analyzing || checking;
  const has = !loading && report;
  const exportCsv = () => {
    if (!report) return;
    downloadCsv(
      `serp-${report.engine}-${report.keyword}`,
      ["rank", "title", "url", "domain", "type", "description"],
      report.rows.map((r) => [r.rank, r.title, r.url, r.domain, r.type, r.description]),
    );
  };

  const inspector = useDetails(
    has ? picked : null,
    () => setPicked(null),
    has ? searchPick(has) : null,
    <NothingPicked title="Result details">A search you already ran in this session opens again for free.</NothingPicked>,
  );

  const analysisTitle = (
    <h2 className="flex min-h-7 items-center gap-2 text-xs font-semibold text-ink">
      <Sparkles aria-hidden className="size-3.5 text-acc-ink" /> AI analysis
      {analysis?.model && analysis.model !== "none" && <span className="rn-tag font-normal">{analysis.model}</span>}
    </h2>
  );
  // Beside the results, the analysis goes as far down as they do, and the rest goes below both.
  const beside = has && analysis ? besideCount(longSections(analysis), resultsHeight(has, PAGE_SIZE)) : 0;
  const analysisBody = (wide: boolean) =>
    analyzing ? (
      <Working>Analyzing the SERP…</Working>
    ) : analysis ? (
      wide ? <SerpAnalysis analysis={analysis} wide /> : <SerpAnalysis analysis={analysis} part="beside" beside={beside} />
    ) : (
      <Blank
        action={
          <button type="button" onClick={() => report && analyze(report, getProperty)} className="rn-btn rn-btn-pri mt-1">
            <Sparkles aria-hidden /> Analyze with AI
          </button>
        }
      >
        Click <b className="font-semibold text-ink">Analyze</b> to generate insights for this SERP.
      </Blank>
    );

  return (
    <>
      {has && (
        <PageTools
          views={views}
          view={view}
          onView={setLayout}
          onExport={has.rows.length ? exportCsv : undefined}
          exportLabel={has.engine === "ai_mode" ? "Export cited sources as CSV" : "Export results as CSV"}
          ask={`What do these ${engineLabel(has.engine)} results for “${has.keyword}” have in common, and how could my page compete?`}
        />
      )}
      <Frame
        title="SERP Analyzer"
        subtitle={
          <>
            Pull a live SERP from any engine, then let AI extract intent, facts, related keywords, topic &amp; social ideas.
          </>
        }
        actions={<HistoryButton onClick={() => setHistoryOpen(true)} />}
        inspector={inspector}
        inspectorLabel="Result details"
      >
        <section aria-label="Search" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="rn-label flex-[1_1_240px]">
              Keyword
              <input
                ref={keywordRef}
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && run()}
                placeholder="e.g. best running shoes"
                className="rn-in"
              />
            </label>
            <div className="rn-label">
              Country
              <SearchableSelect value={location} onChange={setLocation} options={countryOptions} placeholder="Country" />
            </div>
            <div className="rn-label">
              Language
              <SearchableSelect
                value={language}
                onChange={setLanguage}
                options={languageOptions}
                placeholder="Language"
                widthClass="w-32"
              />
            </div>
            <button
              ref={analyzeRef}
              type="button"
              onClick={() => run()}
              disabled={!keyword.trim() || busy}
              aria-busy={busy || undefined}
              className="rn-btn rn-btn-pri"
            >
              {busy && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
              Analyze
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Engine" className="flex flex-wrap gap-1">
              {SERP_ENGINES.map((e) => (
                <button key={e.key} type="button" aria-pressed={engine === e.key} onClick={() => setEngine(e.key)} className="rn-chip h-8 px-2">
                  <EngineIcon engine={e.key} /> {e.label}
                </button>
              ))}
            </div>
            {engine === "ai_mode" && <Segmented label="Google AI Mode device" options={DEVICES} value={device} onChange={setDevice} />}
          </div>
        </section>

        {loading && <Working>Loading the results page…</Working>}

        {!loading && error && (
          <Notice
            tone="bad"
            status={error === "not_configured" ? "Not set up" : error === "ai_mode_language" ? "Not available" : "Failed"}
            action={error === "not_configured" ? <KeysLink /> : undefined}
          >
            {error === "not_configured"
              ? "Add your Keyword & SERP Data credentials in Settings → API Keys."
              : error === "ai_mode_language" && errorMessage
                ? errorMessage
                : dataForSeoReason(errorMessage)
                  ? `Couldn’t load this SERP — DataForSEO said: ${dataForSeoReason(errorMessage)}`
                  : "Couldn’t load this SERP. Try another engine or retry."}
          </Notice>
        )}

        {has && (
          <>
            <section aria-label="Result summary" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-panel px-4 py-2 text-xs">
              <h2 className="flex items-center gap-2 font-semibold text-ink">
                <EngineIcon engine={has.engine} /> {engineLabel(has.engine)} results
              </h2>
              <span className="min-w-0 text-ink2 [overflow-wrap:anywhere]">
                “{has.keyword}” · {has.locationName}
              </span>
              {has.demo && <DemoTag />}
              {!has.demo && typeof has.cost === "number" && (
                <span title="What DataForSEO charged for this answer" className="rn-tag">
                  Cost {usd(has.cost)}
                </span>
              )}
              {has.features.length > 0 && (
                <span className="ml-auto flex flex-wrap gap-1">
                  {has.features.map((f) => (
                    <span key={f} className="rn-tag">
                      {f}
                    </span>
                  ))}
                </span>
              )}
            </section>

            {view === "page" && (
              <>
                <SerpPlaces
                  report={has}
                  own={own}
                  intent={analysis?.intent || null}
                  onAnalysis={analysis && !analyzing ? () => setLayout("analysis") : null}
                  picked={picked?.id ?? null}
                  onPick={setPicked}
                />
                <section aria-label="Results" className="min-w-0 overflow-hidden rounded-lg border border-line bg-panel">
                  <SerpResults key={has.generatedAt} report={has} answer={false} own={own} picked={picked?.id ?? null} onPick={setPicked} />
                </section>
              </>
            )}

            {view === "analysis" && (
              <section className="flex min-w-0 grow flex-col gap-3">
                {analysisTitle}
                {analysisBody(true)}
              </section>
            )}

            {view === "results" && (
              // Side by side while both fit. A wide child, such as a table in an AI Mode answer, scrolls in its own box.
              <div className="flex flex-wrap items-start gap-3">
                <section aria-label="Results" className="min-w-0 flex-[1.2_1_440px] overflow-hidden rounded-lg border border-line bg-panel">
                  <SerpAnswer report={has} onFollowUp={applyFollowUp} />
                  <SerpResults key={has.generatedAt} report={has} answer={false} own={own} picked={picked?.id ?? null} onPick={setPicked} />
                </section>
                <section className="flex min-w-0 flex-[1_1_320px] flex-col gap-2">
                  {analysisTitle}
                  {analysisBody(false)}
                </section>
                {!analyzing && analysis && (
                  <div className="min-w-0 flex-[1_1_100%]">
                    <SerpAnalysis analysis={analysis} wide part="below" beside={beside} />
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {!loading && !report && !error && (
          <Blank title="Pull a live results page">
            Enter a keyword, pick an engine (Google, Bing, Yahoo, Baidu, Google AI Mode, YouTube or Amazon), and hit{" "}
            <b className="font-semibold text-ink">Analyze</b>.
          </Blank>
        )}
      </Frame>

      <HistoryModal tool="serp" open={historyOpen} onClose={() => setHistoryOpen(false)} />

      {pending && (
        <ConfirmDialog
          tone="primary"
          title={`Ask Google AI Mode about “${pending.request.keyword.trim().slice(0, 80)}”?`}
          confirmLabel={`Ask · ${usd(pending.check.price)}`}
          busy={openingSaved}
          onConfirm={confirmAiMode}
          onCancel={cancelAiMode}
          detail={
            <>
              One live Google AI Mode answer from DataForSEO — {pending.request.device === "mobile" ? "mobile" : "desktop"},{" "}
              {pending.request.locationName}, {pending.check.language.ok ? pending.check.language.name : pending.request.languageCode}:{" "}
              <b>{usd(pending.check.price)}</b> from your DataForSEO balance (list price, checked {pending.check.priceChecked}; the
              answer shows what was actually charged). Your AI model then reads the results for the analysis.
            </>
          }
        >
          {pending.check.saved && (
            <button
              type="button"
              onClick={openSavedAiMode}
              disabled={openingSaved}
              className="rn-btn h-auto min-h-8 w-full py-1.5 whitespace-normal"
            >
              Open the answer saved {timeAgo(pending.check.saved.at)} instead — free
            </button>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
