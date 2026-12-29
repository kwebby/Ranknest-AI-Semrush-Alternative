"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LayoutGrid, LoaderCircle, Search, SquareStack, Table2, X } from "lucide-react";
import { About, Blank, Busy, HistoryButton, KeysLink, Notice, NothingPicked } from "@/components/airesponses/parts";
import { UnsavedResults, useUnsavedResults } from "@/components/airesponses/Unsaved";
import { useSavedRun } from "@/components/airesponses/useSavedRun";
import { HistoryModal, type HistoryItem, type HistoryRecord } from "@/components/history/HistoryModal";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Figure, Figures, useTopOnChange, useUrlChoice, useWide } from "@/components/reports/kit";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { SiteText } from "@/components/v2/SiteIcon";
import { brandUsed } from "@/lib/brand/used";
import { downloadCsv } from "@/lib/export";
import { siteRefusal } from "@/lib/gsc/refusal";
import type { PromptResearchReport, PromptResearchRequest } from "@/lib/geo/types";
import { useLocations } from "@/lib/hooks/useLocations";
import { compactNumber } from "@/lib/reports/meta";
import { PromptCards } from "./PromptCards";
import { PromptDetails } from "./PromptDetails";
import { PromptMap } from "./PromptMap";
import { PromptTable } from "./PromptTable";
import { difficultyLabel, exportData, rowsOf, savedQuery, type Row } from "./model";

export { CATEGORY_DESCRIPTIONS, CATEGORY_NAMES } from "./model";

/**
 * Prompt Research — the prompts people actually ask AI assistants about a topic,
 * bucketed into categories and scored with AI volume, intent and difficulty.
 *
 * Cards are the default. The toolbar also has a treemap with its table, and the table by itself. A
 * category can be opened on its own from the chips or the map, in any view, and the exports always
 * have every prompt.
 *
 * SPENDING: each research costs DataForSEO credits and uses the user's AI model. It starts only from
 * Research, or Enter in the topic box, and never while one is running. Opening the page, its views, a
 * category or a saved research, and picking or exporting anything, never start one.
 * __tests__/spend.test.ts checks this. It's written in the selected property's Brand Voice, which is
 * only read when one starts: changing the property never starts one. The research on screen is in the address (?saved=), so the
 * page's tab comes back to it without paying again.
 */

const LAYOUTS = ["cards", "map", "table"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "cards", label: "Cards", icon: LayoutGrid },
  { value: "map", label: "Treemap", icon: SquareStack },
  { value: "table", label: "Table", icon: Table2 },
];

const LOADING_MESSAGES = [
  "Researching the queries people ask…",
  "Generating categorized prompts…",
  "Scoring AI volume, difficulty & intent…",
  "Building your prompt map…",
];

const ABOUT = (
  <About tool="Prompt Research">
    The prompts people ask AI assistants about a topic, grouped by category. Each one has its AI search volume, intent and ranking difficulty.
  </About>
);

function LoadingState() {
  const [step, setStep] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setStep((s) => (s + 1) % LOADING_MESSAGES.length), 1600);
    return () => clearInterval(timer);
  }, []);

  const block = "animate-pulse rounded-lg bg-raise motion-reduce:animate-none";
  return (
    <>
      <Busy>{LOADING_MESSAGES[step]}</Busy>
      {[0, 1].map((section) => (
        <div key={section} aria-hidden className="flex flex-col gap-2">
          <div className={`h-6 w-48 ${block}`} />
          <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(235px,100%),1fr))]">
            {[0, 1, 2].map((card) => (
              <div key={card} className={`h-44 ${block}`} />
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

/**
 * The id this search was just saved under. The route doesn't send it, so it's read from History, which is
 * free. Another property's run of the same search isn't it (an older run doesn't say whose it is).
 */
async function savedId(input: PromptResearchRequest): Promise<string | null> {
  const query = savedQuery(input.seed, input.locationName, input.languageCode);
  const list = await fetch("/api/history?tool=promptresearch", { cache: "no-store" })
    .then((r) => r.json() as Promise<{ items?: (HistoryItem & { meta?: Record<string, unknown> | null })[] }>)
    .catch(() => null);
  const ours = (meta?: Record<string, unknown> | null) => [undefined, input.property].includes(brandUsed(meta));
  return list?.items?.find((item) => item.query === query && ours(item.meta))?.id ?? null;
}

function usePromptResearch(onSaved: (id: string | null) => void, onNotSaved: (kept: { id: string; onDisk: boolean } | null, seed: string) => void) {
  const [report, setReport] = useState<PromptResearchReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The route's own words when it refused the property. */
  const [refused, setRefused] = useState<string | null>(null);
  /** Which search or saved one is on screen. Only the newest may change it. */
  const screen = useRef(0);

  const run = useCallback(
    async (input: PromptResearchRequest) => {
      if (!input.seed.trim()) return;
      const mine = ++screen.current;
      const onScreen = () => mine === screen.current;
      setLoading(true);
      setError(null);
      try {
        const res = await fetch("/api/geo/prompt-research", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
        const json = await res.json();
        if (!onScreen()) return;
        if (json && !json.error) {
          setReport(json);
          // Samples aren't saved.
          // Paid for, but it couldn't be saved: the server keeps it, and the page says so.
          if (json.saveFailed) onNotSaved(json.unsaved ?? null, input.seed);
          else if (!json.demo) void savedId(input).then((id) => onScreen() && id && onSaved(id));
        } else {
          setError(json?.error ?? "fetch_failed");
          setRefused(siteRefusal(json));
          setReport(null);
        }
      } catch {
        if (!onScreen()) return;
        setError("fetch_failed");
        setRefused(null);
        setReport(null);
      } finally {
        if (onScreen()) setLoading(false);
      }
    },
    [onSaved],
  );

  const show = useCallback((saved: PromptResearchReport) => {
    screen.current += 1;
    setReport(saved);
    setError(null);
    setLoading(false);
  }, []);

  return { report, loading, error, refused, run, show };
}

/** The research in a saved run, or null when it doesn't hold one. */
function researchOf(data: unknown): PromptResearchReport | null {
  const research = (data as { research?: PromptResearchReport } | null | undefined)?.research;
  return research && Array.isArray(research.categories) ? research : null;
}

export function PromptResearchView() {
  const keepRef = useRef<(id: string | null) => void>(() => {});
  const onSaved = useCallback((id: string | null) => keepRef.current(id), []);
  const { selected, loading: propertyLoading } = useProperty();
  const unsaved = useUnsavedResults("promptresearch", propertyLoading ? undefined : (selected?.siteUrl ?? null), onSaved);
  const { report, loading, error, refused, run, show } = usePromptResearch(onSaved, unsaved.add);
  const { countries, languages } = useLocations();

  const [seed, setSeed] = useState("");
  const [country, setCountry] = useState("United States");
  const [language, setLanguage] = useState("en");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [layout, setLayout] = useUrlChoice("view", LAYOUTS, "cards");
  useTopOnChange(layout);
  const wide = useWide();

  /** The category open on its own, in every view. */
  const [only, setOnly] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  /** Adds one when the map picks a prompt, so the table turns to its page. */
  const [turnTo, setTurnTo] = useState(0);

  // What was open and picked belongs to the research it came from.
  useEffect(() => {
    void Promise.resolve().then(() => {
      setOnly(null);
      setPicked(null);
    });
  }, [report]);

  const openSaved = useCallback(
    (record: HistoryRecord) => {
      const research = researchOf(record.data);
      if (!research) return;
      show(research);
      setSeed(research.seed);
      setCountry(research.locationName);
      setLanguage(research.languageCode);
    },
    [show],
  );
  const { opening, keep } = useSavedRun("promptresearch", openSaved);
  useEffect(() => {
    keepRef.current = keep;
  }, [keep]);

  const countryOptions = countries.length ? countries.map((c) => ({ value: c.name, label: c.name })) : [{ value: "United States", label: "United States" }];
  const languageOptions = languages.length ? languages.map((l) => ({ value: l.code, label: l.name })) : [{ value: "en", label: "English" }];

  const research = () => {
    if (!seed.trim() || loading) return;
    keep(null);
    void run({ seed, locationName: country, languageCode: language, property: selected?.siteUrl ?? null });
  };

  const shown = !loading && report ? report : null;
  const open = shown?.categories.find((c) => c.name === only) ?? null;
  const categories = useMemo(() => (open ? [open] : (shown?.categories ?? [])), [open, shown]);
  const rows = useMemo(() => rowsOf(categories), [categories]);
  // A wide window starts with the biggest prompt.
  const usual = rows.length ? rows.reduce((a, b) => ((b.card.aiSearchVolume ?? -1) > (a.card.aiSearchVolume ?? -1) ? b : a)) : null;
  const current = rows.find((r) => r.key === picked) ?? (wide ? usual : null);

  const pick = (row: Row) => setPicked(row.key);
  const name = shown ? `prompt-research-${shown.seed}` : "";

  return (
    <>
      {shown && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          onExport={() => {
            const { headers, rows: all } = exportData(shown);
            downloadCsv(name, headers, all);
          }}
          exportLabel="Export all prompts as CSV"
          ask={() => `Which of these prompts about “${shown.seed}” should I write for first, and why?${usual ? ` The biggest one is “${usual.card.prompt}”.` : ""}`}
        />
      )}
      <Frame
        title="Prompt Research"
        subtitle={
          <span className="block max-w-[540px]">Discover the prompts people actually ask AI assistants about a topic — bucketed by category, each with AI search volume, intent and ranking difficulty.</span>
        }
        actions={<HistoryButton onClick={() => setHistoryOpen(true)} />}
        inspector={
          current ? (
            <PromptDetails key={current.key} row={current} onClose={wide ? undefined : () => setPicked(null)} />
          ) : wide ? (
            <NothingPicked title="No prompt selected" hint="Research a topic, then pick a prompt to see its volume, intent and difficulty." about={ABOUT} />
          ) : null
        }
        inspectorLabel="Selected prompt"
      >
        <section aria-label="Research a topic" className="flex flex-wrap items-end gap-2 rounded-lg border border-line bg-panel px-4 py-3">
          <label className="rn-label flex-[1_1_220px]">
            Topic
            <input value={seed} onChange={(e) => setSeed(e.target.value)} onKeyDown={(e) => e.key === "Enter" && research()} placeholder="e.g. generative engine optimization" className="rn-in" />
          </label>
          <div className="rn-label">
            Country
            <SearchableSelect value={country} onChange={setCountry} options={countryOptions} placeholder="Country" />
          </div>
          <div className="rn-label">
            Language
            <SearchableSelect value={language} onChange={setLanguage} options={languageOptions} placeholder="Language" widthClass="w-32" />
          </div>
          <button type="button" onClick={research} disabled={!seed.trim() || loading} aria-busy={loading || undefined} className="rn-btn rn-btn-pri">
            {loading ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Search aria-hidden />}
            Research
          </button>
        </section>

        <UnsavedResults list={unsaved} what="research results" />

        {loading && <LoadingState />}
        {opening && !loading && !report && <Busy>Opening your saved research…</Busy>}

        {!loading && error && (
          <Notice tone="bad" status={error === "not_configured" ? "Not set up" : "Failed"} action={error === "not_configured" ? <KeysLink /> : undefined}>
            {error === "not_configured"
              ? "Keyword data isn’t configured. Add your Keyword & SERP Data (DataForSEO) credentials in Settings → API Keys."
              : (refused ?? "Couldn’t run prompt research. Please try again.")}
          </Notice>
        )}

        {shown && (
          <>
            {shown.note && (
              <Notice tone="mid" status={shown.demo ? "Sample data" : "Note"} action={shown.demo ? <KeysLink /> : undefined}>
                {shown.note}
              </Notice>
            )}

            {layout !== "map" && (
              <Figures label="Totals">
                <Figure label="Prompts">{shown.totals.prompts}</Figure>
                <Figure label="Categories">{shown.totals.categories}</Figure>
                <Figure label="Total AI volume">{compactNumber(shown.totals.totalAiVolume)}</Figure>
                <Figure label="Avg difficulty">
                  {shown.totals.avgDifficulty == null ? (
                    "—"
                  ) : (
                    <>
                      {shown.totals.avgDifficulty} <span className="text-xs font-normal text-ink2">· {difficultyLabel(shown.totals.avgDifficulty)}</span>
                    </>
                  )}
                </Figure>
              </Figures>
            )}

            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-xs">
              <p className="min-w-0 text-ink2 [overflow-wrap:anywhere]">
                <b className="font-semibold text-ink">{shown.totals.prompts}</b> prompts for{" "}
                <b className="font-semibold text-ink">
                  “<SiteText untrusted>{shown.seed}</SiteText>”
                </b>
                {" · "}
                {shown.locationName}
              </p>
              <ExportMenu name={name} getData={() => exportData(shown)} />
            </div>

            <div role="group" aria-label="Show one category" className="flex flex-wrap gap-1.5">
              <button type="button" aria-pressed={!open} onClick={() => setOnly(null)} className="rn-chip bg-panel">
                All categories <span className="text-ink2">{shown.totals.prompts}</span>
              </button>
              {shown.categories.map((c) => (
                <button key={c.name} type="button" aria-pressed={open === c} onClick={() => setOnly(open === c ? null : c.name)} className="rn-chip bg-panel">
                  {c.name} <span className="text-ink2">{c.count}</span>
                  {open === c && <X aria-hidden />}
                </button>
              ))}
            </div>

            {layout === "cards" && <PromptCards categories={categories} picked={current?.key ?? null} onPick={pick} />}
            {layout === "map" && (
              <PromptMap
                categories={categories}
                zoomed={!!open}
                picked={current?.key ?? null}
                onPick={(row) => {
                  pick(row);
                  setTurnTo((n) => n + 1);
                }}
                onCategory={setOnly}
              />
            )}
            {layout !== "cards" && <PromptTable rows={rows} picked={current?.key ?? null} turnTo={turnTo} onPick={pick} />}
          </>
        )}

        {!loading && !opening && !report && !error && (
          <Blank>
            Enter a topic and hit <b className="font-semibold text-ink">Research</b> to surface the real prompts people ask AI assistants — grouped into How-tos, Questions, Pain Points, Comparisons and more, each scored with AI search volume, intent and difficulty.
          </Blank>
        )}
      </Frame>

      <HistoryModal
        tool="promptresearch"
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onOpenReport={(record) => {
          if (!researchOf(record.data)) return;
          keep(record.id);
          openSaved(record);
        }}
      />
    </>
  );
}
