"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CalendarRange, LoaderCircle, RotateCw, Rows3, Sparkles, Table2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { LLM_MENTIONS_PRICE, usd } from "@/lib/dataforseo/prices";
import { AIVIS_REPORT_CALLS, aiVisComparePrice, aiVisReportPrice } from "@/lib/geo/aivis-price";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { useTopOnChange, useUrlChoice, useWide } from "@/components/reports/kit";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { PromptsTable, promptId, promptPick, useOwnMentions, type PromptsLayout } from "@/components/aivis/PromptsTable";
import { CheckCitedKeywords, CheckFindsLine } from "@/components/aivis/mentions/CheckFinds";
import { FoundSplit } from "@/components/aivis/mentions/FoundSplit";
import { EveryMentionPanel } from "@/components/aivis/mentions/EveryMentionPanel";
import { LocalSearch } from "@/components/aivis/mentions/LocalSearch";
import { MentionDrawer } from "@/components/aivis/mentions/MentionDrawer";
import { NamedWithYouTab, OverTimeTab } from "@/components/aivis/mentions/ExtrasTabs";
import { PickDetails, type PickedRow } from "@/components/aivis/mentions/parts";
import { CitedPagesTab, CompareTab, MentionKeywordsTab, OverviewTab, ShareOfVoiceTab, reportPick } from "@/components/aivis/mentions/ReportTabs";
import { useMentionRuns } from "@/components/aivis/mentions/useMentionRuns";
import { SiteHead, TrackShell } from "@/components/aivis/track/TrackShell";
import { btnGhost, btnPrimary, dateOf as reportDay, linkCls } from "@/components/aivis/track/ui";
import type { Track } from "@/components/aivis/track/useTrack";
import { useProperty } from "@/components/providers/PropertyProvider";
import { useLocations } from "@/lib/hooks/useLocations";
import { timeAgo } from "@/lib/gsc/hooks";
import { brandFromDomain, compact, demoAiVisBundle, normalizeDomain } from "@/lib/geo/aivis-demo";
import type { SavedReportInfo } from "@/lib/geo/mentions/types";
import type { MergedPrompt } from "@/lib/geo/visibility/mentions";
import type { AiVisBundle, AiVisCompare } from "@/lib/geo/types";

/**
 * AI Visibility's Mentions tab — the report's tabs over one bundle (Google AI, ChatGPT, and the merged
 * view), and the tabs "Get every mention" fills. It belongs to AI Visibility's shell, which carries the
 * title and the target (the property picked in the sidebar, or a competitor typed in the shell): there
 * is no second selector here.
 *
 * Results are memoised in module-level Maps keyed by domain+brand+locale so flipping
 * between tabs, or coming back to the page, never re-runs a (slow, paid) analysis.
 * A monotonically increasing runId discards responses from superseded runs.
 *
 * SPENDING: opening the page, its tabs, views and links, searching and picking only read what's saved.
 * A report, a comparison and "Get every mention" each start only from the button in their own price
 * question. __tests__/spend.test.ts checks this.
 */

const reportCache = new Map<string, AiVisBundle>();
const compareCache = new Map<string, AiVisCompare>();

const cacheKey = (domain: string, brand: string, location: string, language: string) =>
  `${domain.trim().toLowerCase()}|${brand.trim().toLowerCase()}|${location}|${language}`;

/** The date, with the time when another report has the same day. */
const reportWhen = (iso: string, all: { at: string }[]) => {
  const day = reportDay(iso);
  return all.some((r) => r.at !== iso && reportDay(r.at) === day) ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : day;
};
const signed = (n: number) => (n > 0 ? `+${compact(n)}` : n < 0 ? `−${compact(-n)}` : "0");

type TabKey = "overview" | "prompts" | "mentions" | "sov" | "pages" | "compare" | "brands" | "months";
type SourceKey = "combined" | "google" | "chatgpt";

const TABS: { key: TabKey; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "prompts", label: "Prompts" },
  { key: "mentions", label: "Mention Keywords" },
  { key: "sov", label: "Share of Voice" },
  { key: "pages", label: "Cited Pages" },
  { key: "compare", label: "Compare" },
  { key: "brands", label: "Named with you" },
  { key: "months", label: "Per month" },
];

/** The tabs fed by "Get every mention", not by the report: the report's source picker means nothing there. */
const FETCHED_TABS: TabKey[] = ["brands", "months"];

const SOURCES: { key: SourceKey; label: string; logos: string[] }[] = [
  { key: "combined", label: "Both", logos: ["googleai", "chatgpt"] },
  { key: "google", label: "Google AI", logos: ["googleai"] },
  { key: "chatgpt", label: "ChatGPT", logos: ["chatgpt"] },
];

/** The report and its tabs, or every saved mention as a feed or by week. */
const LAYOUTS = ["report", "feed", "timeline"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "report", label: "Report", icon: Table2 },
  { value: "feed", label: "Feed", icon: Rows3 },
  { value: "timeline", label: "Timeline", icon: CalendarRange },
];

interface RunInput {
  domain: string;
  brand: string;
  property?: string;
  locationName?: string;
  languageCode?: string;
}

interface SavedReport {
  found: boolean;
  bundle?: AiVisBundle;
  id?: string;
  savedAt?: string;
  reports?: SavedReportInfo[];
  defaultId?: string | null;
}

/**
 * This lookup's saved report, or that there isn't one. null when that isn't certain: the check failed,
 * said it couldn't look, or didn't give a clear answer. Never pay after null.
 */
async function savedReport(input: RunInput, locationName: string, languageCode: string): Promise<SavedReport | null> {
  const sp = new URLSearchParams({ exact: "1", domain: input.domain, brand: input.brand, location: locationName, language: languageCode });
  if (input.property) sp.set("property", input.property);
  try {
    const res = await fetch(`/api/geo/ai-visibility?${sp}`, { cache: "no-store" });
    const json = (await res.json()) as (SavedReport & { error?: unknown; unavailable?: unknown }) | null;
    if (!res.ok || !json || json.error || json.unavailable || typeof json.found !== "boolean" || (json.found && !json.bundle)) return null;
    return json;
  } catch {
    return null;
  }
}

function useAiVisibility() {
  const [bundle, setBundle] = useState<AiVisBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  // Every saved report of this domain (the "Report from" picker) and the one on screen.
  const [reports, setReports] = useState<SavedReportInfo[]>([]);
  const [reportId, setReportId] = useState<string | null>(null);
  // The report a page opens: the newest with something in it.
  const [defaultId, setDefaultId] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [compare, setCompare] = useState<AiVisCompare | null>(null);
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const lastInput = useRef<RunInput | null>(null);
  const runId = useRef(0);

  const loadDemo = useCallback((domain: string, brand: string) => {
    setError(null);
    setSavedAt(null);
    setCompare(null);
    setReportId(null);
    lastInput.current = { domain, brand };
    setBundle(demoAiVisBundle(domain, brand, "United States", "en", new Date().toISOString()));
  }, []);

  /**
   * Paint a report this domain actually produced, without spending an analysis: the newest,
   * whatever brand or market it was saved under, or the one picked (`id`). Only reads history (GET),
   * so it is safe on mount. "none": nothing was ever saved, the caller may show the sample.
   * "unavailable": the saved reports could not be read, and a sample would pass for the answer.
   */
  const loadSaved = useCallback(async (domain: string, property: string, id?: string): Promise<"found" | "none" | "unavailable"> => {
    const seq = ++runId.current;
    setOpening(true);
    const sp = new URLSearchParams({ domain });
    if (property) sp.set("property", property);
    if (id) sp.set("id", id);
    try {
      const saved = await fetch(`/api/geo/ai-visibility?${sp}`, { cache: "no-store" }).then((r) => r.json());
      if (seq !== runId.current) return "found"; // superseded by a real run; leave its state alone
      setReports(saved?.reports ?? []);
      setDefaultId(saved?.defaultId ?? null);
      if (saved?.unavailable) return "unavailable";
      if (!saved?.found || !saved.bundle) return "none";
      setError(null);
      setCompare(null);
      const b = saved.bundle as AiVisBundle;
      lastInput.current = { domain, brand: b.brand, locationName: b.locationName, languageCode: b.languageCode };
      setBundle(b);
      setReportId(saved.id ?? null);
      setSavedAt(saved.savedAt ?? b.generatedAt ?? null);
      return "found";
    } catch {
      return seq === runId.current ? "unavailable" : "found";
    } finally {
      if (seq === runId.current) setOpening(false);
    }
  }, []);

  /** The domain's reports again, after a run saved one (the run keeps its bundle on screen). */
  const refreshReports = useCallback(async (domain: string, property: string) => {
    const sp = new URLSearchParams({ domain, list: "1" });
    if (property) sp.set("property", property);
    try {
      const listed = await fetch(`/api/geo/ai-visibility?${sp}`, { cache: "no-store" }).then((r) => r.json());
      const list: SavedReportInfo[] = listed?.reports ?? [];
      setReports(list);
      setDefaultId(listed?.defaultId ?? null);
      return list;
    } catch {
      return [];
    }
  }, []);

  const run = useCallback(async (input: RunInput, opts?: { force?: boolean }) => {
    const id = ++runId.current;
    lastInput.current = input;
    const locationName = input.locationName || "United States";
    const languageCode = input.languageCode || "en";
    const key = cacheKey(input.domain, input.brand, locationName, languageCode);

    setLoading(true);
    setError(null);
    setBundle(null);
    setSavedAt(null);
    setCompare(null);

    // A run that failed took nothing away: what was saved goes back on screen, with the error over it.
    const keepSaved = async (code: string) => {
      if (id !== runId.current) return;
      const found = await loadSaved(input.domain, input.property ?? "");
      if (found === "none") loadDemo(input.domain, brandFromDomain(input.domain));
      setError(code);
      setLoading(false);
    };

    try {
      if (!opts?.force) {
        // The same lookup already saved opens free (the exact key: another brand or market is another lookup).
        // Without a clear answer, it may be saved, so nothing is paid for.
        const saved = await savedReport(input, locationName, languageCode);
        if (!saved) {
          await keepSaved("saved_unchecked");
          return;
        }
        if (saved.found && saved.bundle) {
          if (id !== runId.current) return;
          setBundle(saved.bundle);
          reportCache.set(key, saved.bundle);
          setSavedAt(saved.savedAt ?? null);
          setReportId(saved.id ?? null);
          setReports(saved.reports ?? []);
          setDefaultId(saved.defaultId ?? null);
          setLoading(false);
          return;
        }
        const cached = reportCache.get(key);
        if (cached) {
          if (id !== runId.current) return;
          setBundle(cached);
          setSavedAt(cached.generatedAt);
          setLoading(false);
          return;
        }
      }

      const res = await fetch("/api/geo/ai-visibility", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The property shown when it was approved, even if another has been picked since.
        body: JSON.stringify({ property: input.property || undefined, domain: input.domain, brand: input.brand, locationName, languageCode }),
      });
      const json = await res.json();
      if (id !== runId.current) return;
      if (json?.demo && (await refreshReports(input.domain, input.property ?? "")).length) {
        // No DataForSEO login: the server answers with a sample, which must never replace a real report.
        await keepSaved("not_configured");
      } else if (json?.nothingFound) {
        // A lookup that found nothing is said, not filed: what was saved goes back on screen.
        await keepSaved(json.failed ? "nothing_found_partly" : "nothing_found");
      } else if (json && !json.error) {
        setBundle(json);
        reportCache.set(key, json);
        setSavedAt(null);
        // The run is saved next to the earlier ones: the picker lists it, on top.
        const list = await refreshReports(input.domain, input.property ?? "");
        if (id === runId.current) setReportId(list.find((r) => r.key.startsWith(`${input.domain}::`) && Date.parse(r.at) >= Date.parse(json.generatedAt))?.id ?? list[0]?.id ?? null);
      } else {
        await keepSaved(json?.error ?? "fetch_failed");
      }
    } catch {
      if (id === runId.current) await keepSaved("fetch_failed");
    } finally {
      setLoading((still) => (id === runId.current ? false : still));
    }
  }, [refreshReports, loadSaved, loadDemo]);

  /** `property`: the one shown when it was approved. */
  const runCompare = useCallback(async (competitors: string[], property: string) => {
    const input = lastInput.current;
    if (!input) return;
    const locationName = input.locationName || "United States";
    const languageCode = input.languageCode || "en";
    const key = `${input.domain.trim().toLowerCase()}|${[...competitors].sort().join(",")}|${locationName}|${languageCode}`;
    const cached = compareCache.get(key);
    if (cached) {
      setCompare(cached);
      setCompareError(null);
      return;
    }

    setComparing(true);
    setCompareError(null);
    try {
      const res = await fetch("/api/geo/ai-visibility/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          property: property || undefined,
          you: input.domain,
          brand: input.brand,
          competitors,
          locationName,
          languageCode,
        }),
      });
      const json = await res.json();
      if (json && !json.error) {
        setCompare(json);
        compareCache.set(key, json);
      } else {
        setCompareError(json?.error ?? "fetch_failed");
      }
    } catch {
      setCompareError("fetch_failed");
    } finally {
      setComparing(false);
    }
  }, []);

  return { bundle, loading, opening, error, setError, savedAt, reports, reportId, defaultId, compare, comparing, compareError, run, loadDemo, loadSaved, runCompare };
}

/** What the ask cards say first: you may not need to pay. */
const localLine = (rows: number | null | undefined): string =>
  rows ? `You already have ${compact(rows)} mention${rows === 1 ? "" : "s"} of this site saved here, free to search.` : "You have no mentions of this site saved here yet.";

/** What one analysis costs, for the card the user approves first (every paid run asks). */
const { low: REPORT_LOW, high: REPORT_HIGH } = aiVisReportPrice();
/** The Compare tab: one cross-brand LLM Mentions call. */
const COMPARE_PRICE = aiVisComparePrice();

const NOTICE = "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5 text-xs";

/**
 * `initialTab`: the tab to open on (the Overview's "more found by your checks" opens Prompts).
 * `initialQuery`: a search to open with. Neither can start anything paid.
 */
export function AiVisibilityView({ track, initialTab, initialQuery = "" }: { track: Track; initialTab?: string | null; initialQuery?: string }) {
  const { target } = track;
  const { selected, loading: propertiesLoading } = useProperty();
  const { bundle, loading, opening, error, setError, savedAt, reports, reportId, defaultId, compare, comparing, compareError, run, loadDemo, loadSaved, runCompare } =
    useAiVisibility();
  const { countries, languages } = useLocations();
  const [layout, setLayout] = useUrlChoice("view", LAYOUTS, "report");
  useTopOnChange(layout);
  const wide = useWide();

  const [brandInput, setBrandInput] = useState<string | null>(null);
  const [country, setCountry] = useState("United States");
  const [language, setLanguage] = useState("en");
  const [tab, setTab] = useState<TabKey>(initialQuery ? "prompts" : TABS.some((t) => t.key === initialTab) ? (initialTab as TabKey) : "overview");
  const [query, setQuery] = useState(initialQuery);
  // A search shows its rows at once, whichever tab the user was on.
  const search = useCallback((q: string) => {
    setQuery(q);
    if (q) setTab("prompts");
  }, []);
  const [source, setSource] = useState<SourceKey>("combined");
  const openedFor = useRef<string | null>(null);
  const [picked, setPicked] = useState<PickedRow | null>(null);
  const [openMention, setOpenMention] = useState<MergedPrompt | null>(null);

  const countryOptions = useMemo(
    () => [
      { value: "Worldwide", label: "Worldwide (all countries)" },
      ...(countries.length
        ? countries.map((c) => ({ value: c.name, label: c.name }))
        : [{ value: "United States", label: "United States" }]),
    ],
    [countries],
  );

  const languageOptions = useMemo(
    () =>
      languages.length
        ? languages.map((l) => ({ value: l.code, label: l.name }))
        : [{ value: "en", label: "English" }],
    [languages],
  );

  const isWorldwide = country === "Worldwide";
  const propertyDomain = useMemo(() => (selected ? normalizeDomain(selected.siteUrl) : ""), [selected]);
  // The site the page is about: the property picked in the sidebar, or the competitor opened in the shell.
  const domain = normalizeDomain(target) || propertyDomain;
  const hasSite = !!normalizeDomain(domain);
  const brand = brandInput ?? brandFromDomain(domain);
  const propertyUrl = selected?.siteUrl ?? "";

  // Show the newest report this domain actually produced, under any brand or market, whenever the
  // site changes. The sample appears only when nothing was ever run for it, and never when the saved
  // reports could not be read (they may well exist).
  const openSaved = useCallback(
    async (seed: string, id?: string) => {
      setError(null);
      const found = await loadSaved(seed, propertyUrl, id);
      if (found === "none") loadDemo(seed, brandFromDomain(seed));
      if (found === "unavailable") setError("reports_unavailable");
    },
    [loadSaved, loadDemo, propertyUrl, setError],
  );
  useEffect(() => {
    if (propertiesLoading) return;
    const seed = domain || "example.com";
    if (openedFor.current === seed) return;
    // A search typed about the last site isn't about this one; one from the link is about this one.
    if (openedFor.current !== null) setQuery("");
    openedFor.current = seed;
    setBrandInput(null);
    setPicked(null);
    setOpenMention(null);
    void openSaved(seed);
  }, [propertiesLoading, domain, openSaved]);

  // Every paid analysis asks first, with its price; a saved report of the same key still opens free.
  const [ask, setAsk] = useState<{ force: boolean } | null>(null);
  const [askCompare, setAskCompare] = useState<string[] | null>(null);
  const analyze = (force = false) => {
    if (!hasSite) return;
    setAsk({ force });
  };
  const runAnalysis = (force = false) => {
    const domainToRun = normalizeDomain(domain);
    if (!domainToRun) return;
    setTab("overview");
    setPicked(null);
    run(
      {
        domain: domainToRun,
        brand: brand.trim() || brandFromDomain(domainToRun),
        property: propertyUrl,
        locationName: country,
        languageCode: language,
      },
      { force },
    );
  };

  const isDemo = bundle?.demo ?? true;
  const report = bundle ? (source === "google" ? bundle.google : source === "chatgpt" ? bundle.chatgpt : bundle.combined) : null;
  // What the user's own keyword checks found (free): merged into Prompts, shown even without a paid report.
  const own = useOwnMentions(normalizeDomain(domain));
  const runs = useMentionRuns(normalizeDomain(domain));
  const [fetchedAt, setFetchedAt] = useState(0);
  // How many keywords the checks still find you cited in, for the report's Mention Keywords (null while loading).
  const [checkCited, setCheckCited] = useState<number | null>(null);
  const shownReport = reports.find((r) => r.id === reportId) ?? null;
  // No report, but real rows (fetched, or found by checks): they open first, not the sample's numbers.
  const openedRows = useRef(false);
  useEffect(() => {
    if (openedRows.current || initialTab || !isDemo || !bundle) return;
    if ((own.counts?.fetched ?? 0) > 0 || (own.counts?.own ?? 0) > 0) {
      openedRows.current = true;
      setTab("prompts");
    }
  }, [initialTab, isDemo, bundle, own.counts?.fetched, own.counts?.own]);
  // The report on screen was saved under another brand or market than the one chosen above: say which.
  const savedUnder =
    bundle && !bundle.demo && (bundle.brand.trim().toLowerCase() !== brand.trim().toLowerCase() || bundle.locationName !== country || (!isWorldwide && bundle.languageCode !== language))
      ? `${bundle.brand} · ${bundle.locationName} · ${bundle.languageCode}`
      : null;

  // The feed and the timeline are two more ways to see the Prompts tab.
  const shownTab: TabKey = layout === "report" ? tab : "prompts";
  const hasSource = shownTab !== "compare" && !FETCHED_TABS.includes(shownTab);
  const openTab = (key: TabKey) => {
    setLayout("report");
    setTab(key);
    setPicked(null);
  };
  const openLayout = (next: Layout) => {
    setLayout(next);
    // So going back to the report doesn't land on another tab.
    if (next !== "report") setTab("prompts");
  };
  // A wide window starts with the first mention, or the whole report. A narrow one shows nothing until
  // something is picked.
  const [first, setFirst] = useState<MergedPrompt | null>(null);
  const usual = !report ? null : shownTab === "prompts" ? (first ? promptPick(first, report.brand) : null) : reportPick(report, isDemo);
  const shown = picked ?? (wide ? usual : null);
  const mention = shown?.prompt?.hasDetail ? shown.prompt : null;
  const picking = { picked: shown?.id ?? null, onPick: setPicked };

  return (
    <>
      {ask && (
        <ConfirmDialog
          title={`AI mentions report for ${normalizeDomain(domain)} · about ${usd(REPORT_LOW)}–${usd(REPORT_HIGH)}`}
          detail={`${AIVIS_REPORT_CALLS} DataForSEO LLM Mentions calls at ${usd(LLM_MENTIONS_PRICE.perRequest)} each, plus ${usd(LLM_MENTIONS_PRICE.perRow)} per question, count or top list returned, and one AI search volume call. Brand “${brand.trim() || brandFromDomain(domain)}”, ${country}${isWorldwide ? "" : ` · ${language}`}. ${localLine(own.counts?.rows)} ${ask.force ? "Your earlier reports stay: pick them under “Report from”." : "A saved report for the same domain, brand and market opens free instead."}`}
          confirmLabel={`Run · about ${usd(REPORT_LOW)}+`}
          tone="primary"
          onConfirm={() => {
            const force = ask.force;
            setAsk(null);
            runAnalysis(force);
          }}
          onCancel={() => setAsk(null)}
        />
      )}
      {askCompare && (
        <ConfirmDialog
          title={`Compare with ${askCompare.join(", ")} · about ${usd(COMPARE_PRICE)}`}
          detail={`One DataForSEO LLM Mentions call (${usd(LLM_MENTIONS_PRICE.perRequest)} plus one row at ${usd(LLM_MENTIONS_PRICE.perRow)}). It counts all of you together.`}
          confirmLabel={`Compare · about ${usd(COMPARE_PRICE)}`}
          tone="primary"
          onConfirm={() => {
            const list = askCompare;
            setAskCompare(null);
            void runCompare(list, propertyUrl);
          }}
          onCancel={() => setAskCompare(null)}
        />
      )}
      {bundle && report && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={openLayout}
          ask={`Where does AI mention ${report.brand} (${report.domain}), which questions name or cite it, and how can I get cited more?`}
        />
      )}
      <TrackShell
        track={track}
        subtitle="Every prompt where AI cites or names you: what your own keyword checks and searches found, saved here as they find it, next to the AI mentions database (Google AI Overviews and ChatGPT). Add the ones you like to your tracked keywords."
        aside={
          bundle && report && !loading ? (
            <>
              <ExportMenu
                name={`ai-visibility-${bundle.domain}-${source}`}
                getData={() => ({
                  headers: ["Rank", "Domain", "Mentions", "AI volume", "Citation share", "You"],
                  rows: report.sov.map((s) => [
                    s.rank,
                    s.domain,
                    s.mentions,
                    s.volume,
                    `${Math.round(100 * s.share)}%`,
                    s.isYou ? "yes" : "",
                  ]),
                })}
              />
              <button type="button" onClick={() => analyze(true)} className={`${btnGhost} rn-btn-sm`}>
                <RotateCw aria-hidden /> Re-run
              </button>
            </>
          ) : null
        }
        inspector={
          shown ? (
            <PickDetails pick={shown} onOpen={mention ? () => setOpenMention(mention) : undefined} onClose={picked ? () => setPicked(null) : undefined}>
              {shown.prompt && (
                <Link href={track.href("/geo/ai-visibility/keywords")} className={`${btnGhost} w-full`}>
                  Add questions to your keywords
                </Link>
              )}
            </PickDetails>
          ) : wide ? (
            <SiteHead track={track} />
          ) : null
        }
      >
        {hasSite && <LocalSearch value={query} onChange={search} rows={own.loading ? null : (own.counts?.rows ?? 0)} dropped={own.counts?.dropped ?? 0} catchingUp={own.catchingUp} loading={own.loading} />}

        {/* While a search is on, its rows come first: the paid steps wait until the box is cleared. The
            feed and the timeline leave them out too. They stay mounted, so a run that's going keeps its place. */}
        <div className={query || layout !== "report" ? "hidden" : "flex flex-col gap-3"}>
          <section aria-label="Analyze a brand or topic" className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-end gap-2">
              <label className="rn-label min-w-0 flex-[1_1_200px]">
                Brand / topic
                <input
                  value={brand}
                  onChange={(e) => setBrandInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !loading && analyze()}
                  placeholder="example brand"
                  className="rn-in border-line2 bg-panel"
                />
              </label>
              <div className="rn-label">
                <span>Country</span>
                <SearchableSelect value={country} onChange={setCountry} options={countryOptions} placeholder="Country" widthClass="w-48" />
              </div>
              {!isWorldwide && (
                <div className="rn-label">
                  <span>Language</span>
                  <SearchableSelect value={language} onChange={setLanguage} options={languageOptions} placeholder="Language" widthClass="w-36" />
                </div>
              )}
              <button type="button" onClick={() => analyze()} disabled={loading || !domain.trim()} className={btnPrimary}>
                {loading ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Sparkles aria-hidden />}
                {loading ? "Analyzing…" : "Analyze"}
              </button>
            </div>
            <p className="text-[11px] leading-4 text-ink2">
              Reports combine <span className="font-medium text-ink">Google AI Overviews + ChatGPT</span>. Country &amp; language apply to Google AI ({isWorldwide ? "Worldwide spans all countries & languages" : "pick a country + language"}) — ChatGPT is indexed for US/English only.
            </p>
          </section>

          {error && (
            <div className={`${NOTICE} ${error === "nothing_found" || error === "nothing_found_partly" ? "border-line2 bg-raise text-ink" : "border-bad bg-panel text-danger"}`} role="alert">
              <p className="min-w-0 flex-1">
                {error === "nothing_found" ? (
                  <>
                    This lookup found nothing for “{brand.trim() || brandFromDomain(domain)}” in {country}, so no report was saved. Your saved reports are untouched. Check the spelling, or try a broader brand or topic.
                  </>
                ) : error === "nothing_found_partly" ? (
                  <>
                    Some of this lookup&apos;s searches didn&apos;t answer, and the rest found nothing for “{brand.trim() || brandFromDomain(domain)}” in {country}, so no report was saved. Your saved reports are untouched. Try again in a few minutes.
                  </>
                ) : error === "all_failed" ? (
                  <>DataForSEO didn&apos;t answer any of this report&apos;s lookups, so no report was saved and nothing changed. Your saved reports are untouched. Try again in a few minutes.</>
                ) : error === "reports_unavailable" ? (
                  <>Your saved reports could not be read just now. Nothing is lost.</>
                ) : error === "saved_unchecked" ? (
                  <>The app couldn&apos;t check whether you already have this report, so it didn&apos;t run a new one. Nothing was charged.</>
                ) : error === "not_configured" ? (
                  <>
                    AI Visibility needs DataForSEO credentials. Add them in{" "}
                    <Link href="/settings/keys" className={linkCls}>
                      Settings → API Keys
                    </Link>
                    .
                  </>
                ) : (
                  <>Analysis failed: {error}. Try again or adjust the brand/topic term.</>
                )}
              </p>
              {error === "reports_unavailable" && (
                <button type="button" onClick={() => void openSaved(domain || "example.com")} className={`${btnGhost} rn-btn-sm`}>
                  Try again
                </button>
              )}
              {error === "saved_unchecked" && (
                // It asks again first: the last yes was for a report that wasn't run.
                <button type="button" onClick={() => analyze()} className={`${btnGhost} rn-btn-sm`}>
                  Try again
                </button>
              )}
            </div>
          )}

          {!loading &&
            bundle &&
            (isDemo ? (
              <div className={`${NOTICE} border-line2 bg-raise text-ink`}>
                <p className="min-w-0 flex-[1_1_340px]">
                  Sample report: no report has been saved for this site yet. Run a live analysis, or get every mention below.
                  {own.loading ? (
                    <span className="text-ink2"> Looking for mentions in your keyword checks…</span>
                  ) : own.error ? (
                    <span className="text-danger"> Your saved mentions could not be loaded: {own.error}</span>
                  ) : (own.counts?.total ?? 0) > 0 ? (
                    <>
                      {` Your checks and searches found you in ${own.counts!.total} prompt${own.counts!.total === 1 ? "" : "s"}, free.`}
                      <FoundSplit total={own.counts!.total} cited={own.counts!.totalCited ?? 0} className="ml-2 align-middle" />
                    </>
                  ) : null}
                </p>
                {!own.loading && !own.error && (own.counts?.total ?? 0) > 0 && (
                  <button type="button" onClick={() => openTab("prompts")} className={`${btnGhost} rn-btn-sm`}>
                    See them under Prompts
                  </button>
                )}
                <button type="button" onClick={() => analyze()} className={`${btnGhost} rn-btn-sm`}>
                  Run a live analysis
                </button>
              </div>
            ) : (
              <div role="group" aria-label="The report on screen" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                <span className="rn-tag border-acc text-ink">{savedAt ? `Saved report · ${timeAgo(savedAt)}` : "Fresh analysis"}</span>
                {reports.length > 1 && (
                  <label className="flex max-w-full min-w-0 items-center gap-2 text-ink2">
                    <span className="shrink-0">Report from</span>
                    <select
                      value={reportId ?? ""}
                      disabled={opening}
                      onChange={(e) => {
                        setPicked(null);
                        void openSaved(normalizeDomain(domain), e.target.value);
                      }}
                      className="rn-in w-72 min-w-0"
                    >
                      {reports.map((r) => (
                        <option key={r.id} value={r.id}>
                          {reportWhen(r.at, reports)} · {r.empty ? "found nothing" : `${compact(r.mentions)} mentions · ${compact(r.citations)} citations`} · {r.brand} · {r.locationName}
                          {r.byChat ? " · AI chat" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <span className="text-[11px] text-ink2">
                  Google AI + ChatGPT · {bundle.locationName} · {bundle.languageCode} · brand: {bundle.brand}
                </span>
                {shownReport?.change && (
                  <span className={`text-[11px] ${shownReport.change.mentions || shownReport.change.citations ? "font-medium text-ink" : "text-ink2"}`}>
                    {shownReport.change.mentions || shownReport.change.citations ? `${signed(shownReport.change.mentions)} mentions, ${signed(shownReport.change.citations)} citations` : "No change"} since the report of {reportDay(shownReport.change.since)}
                    {shownReport.change.sameLookup ? "" : `, which was for ${shownReport.change.brand} · ${shownReport.change.locationName}`}
                  </span>
                )}
                {bundle.failed && (
                  <p className="basis-full font-medium text-ink" role="note">
                    {`${bundle.failed.calls} of ${bundle.failed.of} lookups didn't answer when this report ran, so its numbers may be low. Re-run for a full one; this report stays.`}
                  </p>
                )}
                {savedUnder && (
                  <div className={`${NOTICE} basis-full border-line2 bg-raise text-ink`} role="note">
                    <p className="min-w-0 flex-[1_1_300px]">
                      Saved under {savedUnder}. Your choice above is {brand.trim() || brandFromDomain(domain)} · {country}
                      {isWorldwide ? "" : ` · ${language}`}: Analyze asks for that one, this report stays.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setBrandInput(bundle.brand);
                        setCountry(bundle.locationName);
                        if (bundle.locationName !== "Worldwide") setLanguage(bundle.languageCode);
                      }}
                      className={`${btnGhost} rn-btn-sm`}
                    >
                      Use the report&apos;s
                    </button>
                  </div>
                )}
              </div>
            ))}

          {hasSite && (
            <EveryMentionPanel
              domain={normalizeDomain(domain)}
              localLine={localLine(own.counts?.rows)}
              brand={brand.trim() || brandFromDomain(domain)}
              country={country}
              language={language}
              runs={runs}
              onDone={() => {
                own.retry();
                setFetchedAt(Date.now());
              }}
            />
          )}
        </div>

        {!bundle && (loading || (!error && opening)) && (
          <p className="flex items-center justify-center gap-1.5 py-10 text-xs text-ink2" role="status">
            <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> {loading ? "Analyzing…" : "Opening your saved report…"}
          </p>
        )}

        {bundle && report && (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div role="group" aria-label="Report sections" className="flex min-w-0 flex-wrap gap-1.5">
                {TABS.map(({ key, label }) => (
                  <button key={key} type="button" aria-pressed={shownTab === key} onClick={() => openTab(key)} className="rn-chip">
                    {label}
                  </button>
                ))}
              </div>
              {hasSource && (
                <div className="ml-auto flex items-center gap-2 text-xs">
                  <span aria-hidden className="text-[11px] text-ink2">
                    Source
                  </span>
                  <div role="group" aria-label="Source" className="inline-flex gap-0.5 rounded-lg bg-line p-[3px]">
                    {SOURCES.map((s) => (
                      <button
                        key={s.key}
                        type="button"
                        aria-pressed={source === s.key}
                        onClick={() => {
                          setSource(s.key);
                          setPicked(null);
                        }}
                        className={`inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-md px-2.5 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${source === s.key ? "bg-panel text-acc-ink" : "text-ink2 hover:text-ink"}`}
                      >
                        {s.logos.map((logo) => (
                          <BrandIcon key={logo} name={logo} size={16} showTitle={false} />
                        ))}
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {hasSource && source === "chatgpt" && report.mentions === 0 && (
              <p className={`${NOTICE} border-line2 bg-raise text-ink2`}>No ChatGPT mentions found for “{bundle.brand}”. ChatGPT is indexed for US/English only.</p>
            )}

            {shownTab === "overview" && (
              <OverviewTab
                report={report}
                demo={isDemo}
                // A sample report's numbers aren't yours: its notice above says what your checks found.
                more={!isDemo && <CheckFindsLine domain={report.domain} family={source === "combined" ? "all" : source} onOpen={() => openTab("prompts")} />}
                {...picking}
              />
            )}
            {shownTab === "prompts" && (
              <PromptsTable
                report={report}
                own={own}
                demo={isDemo}
                source={source}
                reportId={reportId}
                query={query}
                olderReport={reportId && defaultId && reportId !== defaultId && shownReport ? reportWhen(shownReport.at, reports) : null}
                version={`${bundle.domain}:${bundle.generatedAt}:${reportId ?? ""}:${fetchedAt}`}
                layout={(layout === "report" ? "table" : layout) satisfies PromptsLayout}
                onOpen={setOpenMention}
                onFirst={setFirst}
                {...picking}
              />
            )}
            {shownTab === "mentions" && (
              <MentionKeywordsTab
                report={report}
                checksFound={checkCited}
                checks={
                  <CheckCitedKeywords
                    domain={report.domain}
                    family={source === "combined" ? "all" : source}
                    brand={report.brand}
                    version={`${bundle.domain}:${bundle.generatedAt}:${reportId ?? ""}:${fetchedAt}`}
                    onCount={setCheckCited}
                    {...picking}
                  />
                }
                {...picking}
              />
            )}
            {shownTab === "sov" && <ShareOfVoiceTab report={report} {...picking} />}
            {shownTab === "pages" && <CitedPagesTab report={report} {...picking} />}
            {shownTab === "brands" && <NamedWithYouTab runs={runs} brand={brand.trim() || brandFromDomain(domain)} />}
            {shownTab === "months" && <OverTimeTab runs={runs} brand={brand.trim() || brandFromDomain(domain)} />}
            {shownTab === "compare" && (
              <CompareTab
                report={bundle.combined}
                compare={compare}
                comparing={comparing}
                compareError={compareError}
                onCompare={(list) => setAskCompare(list)}
                {...picking}
              />
            )}
          </>
        )}
      </TrackShell>
      {openMention?.fkey && report && (
        <MentionDrawer
          key={promptId(openMention)}
          question={openMention.question}
          fkey={openMention.fkey}
          fam={openMention.fam ?? ""}
          property={propertyUrl}
          target={report.domain}
          brands={[report.brand, runs.last?.brand ?? "", brandFromDomain(report.domain)]}
          onClose={() => setOpenMention(null)}
        />
      )}
    </>
  );
}
