"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChartScatter, FileText, Grid3x3, LoaderCircle, RotateCw } from "lucide-react";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { HistoryModal, type HistoryRecord } from "@/components/history/HistoryModal";
import { RowActions } from "@/components/actions/RowActions";
import { useTopOnChange } from "@/components/reports/kit";
import {
  Blank,
  DemoTag,
  Freshness,
  HistoryButton,
  KeysLink,
  NothingPicked,
  Notice,
  SectionTabs,
  TAB_BODY,
  Working,
  useDetails,
  type Picked,
} from "@/components/serp/parts";
import { SiteInput } from "@/components/settings/primitives";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import type { DomainOverview } from "@/lib/domain/types";
import { useLocations } from "@/lib/hooks/useLocations";
import { CompetitorsTab, Positioning } from "./Competitors";
import { overviewItem } from "./items";
import { OverviewTab } from "./Overview";
import { OrganicTab, PagesTab } from "./Tables";
import { useDomain, type DomainParams } from "./useDomain";
import { CompareTab, GapTab, Overlap, type GapRun } from "./Versus";

/**
 * Competitor Analysis — organic traffic, keywords, pages, competitors, head-to-head
 * compare and keyword gaps for any domain.
 *
 * SPENDING: a run starts only when the user presses Analyze, Enter or Re-run. An address with
 * ?target= only fills in the form: any website can link to one. Analyze opens a saved report if there is one, and only Re-run
 * always buys a new one. Each section then loads its own rows the first time it's opened (./Tables,
 * ./Competitors), and Compare and Keyword Gap run from their own buttons (./Versus). The Positioning
 * and Overlap views, picking a row and the details panel only use what's already loaded.
 */

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "organic", label: "Organic Keywords" },
  { key: "pages", label: "Top Pages" },
  { key: "competitors", label: "Competitors" },
  { key: "compare", label: "Compare" },
  { key: "gap", label: "Keyword Gap" },
] as const;

type DomainLayout = "report" | "positioning" | "overlap";

const VIEWS: PageView<DomainLayout>[] = [
  { value: "report", label: "Report", icon: FileText },
  { value: "positioning", label: "Positioning", icon: ChartScatter },
  { value: "overlap", label: "Overlap", icon: Grid3x3 },
];

/** The domain's headline numbers, for the details panel. */
const pickDomain = (overview: DomainOverview): Picked => ({
  id: "domain",
  kind: "Analyzed domain",
  site: overview.target,
  item: overviewItem(overview),
});

export function DomainResearchView() {
  const { overview, loading, error, savedAt, run, loadReport, loadTable, peekTable } = useDomain();
  const { countries, languages } = useLocations();

  const [target, setTarget] = useState("");
  const [location, setLocation] = useState("United States");
  const [language, setLanguage] = useState("en");
  const [tab, setTab] = useState<string>("overview");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [layout, setLayout] = useState<DomainLayout>("report");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [gapRun, setGapRun] = useState<GapRun | null>(null);

  const countryOptions = countries.length
    ? countries.map((c) => ({ value: c.name, label: c.name }))
    : [{ value: "United States", label: "United States" }];
  const languageOptions = languages.length
    ? languages.map((l) => ({ value: l.code, label: l.name }))
    : [{ value: "en", label: "English" }];

  const analyze = async (override?: Partial<DomainParams>, opts?: { force?: boolean }) => {
    const input: DomainParams = {
      target: override?.target ?? target,
      locationName: override?.locationName ?? location,
      languageCode: override?.languageCode ?? language,
    };
    if (!input.target.trim() || loading) return;
    setTab("overview");
    setLayout("report");
    await run(input, opts);
  };

  // Deep link support: /seo/domain?target=…&location=…&language=…  (read once per mount)
  const params = useSearchParams();
  const filledFromUrl = useRef(false);

  useEffect(() => {
    if (filledFromUrl.current) return;
    const t = params.get("target");
    if (!t) return;
    filledFromUrl.current = true;
    const loc = params.get("location") || "United States";
    const lang = params.get("language") || "en";
    setTarget(t);
    setLocation(loc);
    setLanguage(lang);
  }, [params]);

  // What was picked, and the last keyword gap, belong to the report they came from.
  useEffect(() => {
    setPicked(null);
    setGapRun(null);
  }, [overview]);
  useTopOnChange(layout);

  const has = !loading && overview ? overview : null;
  const pick = { picked: picked?.id ?? null, onPick: setPicked };
  const domain = has ? pickDomain(has) : null;
  const you = { domain: has?.target ?? "", keywords: has?.organicKeywords ?? 0, traffic: has?.organicTraffic ?? 0 };

  const inspector = useDetails(
    has ? picked : null,
    () => setPicked(null),
    domain,
    <NothingPicked title="Domain details">
      If you have already analyzed this domain, the saved report opens first. Only Re-run pulls it again.
    </NothingPicked>,
  );

  return (
    <>
      {has && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          ask={`How does ${has.target} get its organic traffic, and what could my site learn from it?`}
        />
      )}
      <Frame
        title="Competitor Analysis"
        subtitle="Organic traffic, keywords, top pages, competitors, head-to-head compare and keyword gaps — for any domain."
        actions={<HistoryButton onClick={() => setHistoryOpen(true)} />}
        inspector={inspector}
        inspectorLabel="Domain details"
      >
        <section aria-label="Domain to analyze" className="flex flex-wrap items-end gap-2 rounded-lg border border-line bg-panel px-4 py-3">
          <label className="rn-label flex-[1_1_240px]">
            Domain
            <SiteInput
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && analyze()}
              placeholder="e.g. example.com"
              className="block"
            />
          </label>
          <div className="rn-label">
            Country
            <SearchableSelect value={location} onChange={setLocation} options={countryOptions} placeholder="Country" />
          </div>
          <div className="rn-label">
            Language
            <SearchableSelect value={language} onChange={setLanguage} options={languageOptions} placeholder="Language" widthClass="w-32" />
          </div>
          <button
            type="button"
            onClick={() => analyze()}
            disabled={!target.trim() || loading}
            aria-busy={loading || undefined}
            className="rn-btn rn-btn-pri"
          >
            {loading && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
            Analyze
          </button>
        </section>

        {loading && <Working>Loading this domain…</Working>}

        {!loading && error && (
          <Notice tone="bad" status={error === "not_configured" ? "Not set up" : "Failed"} action={error === "not_configured" ? <KeysLink /> : undefined}>
            {error === "not_configured"
              ? "Add your Keyword & SERP Data credentials in Settings → API Keys."
              : "Couldn’t load this domain. Check it and try again."}
          </Notice>
        )}

        {has && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-ink2">
                <Freshness savedAt={savedAt} />
                {has.demo && <DemoTag />}
                <span>
                  {has.locationName} · {has.languageCode}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {/* The domain's headline numbers as one row; the tables carry their own row actions. */}
                {tab === "overview" && layout === "report" && (
                  <>
                    <RowActions alwaysVisible item={() => overviewItem(has)} />
                    <button type="button" aria-pressed={picked?.id === "domain"} onClick={() => setPicked(domain)} className="rn-btn rn-btn-quiet rn-btn-sm">
                      Domain details
                    </button>
                  </>
                )}
                <button type="button" onClick={() => analyze(undefined, { force: true })} disabled={loading} className="rn-btn rn-btn-sm">
                  <RotateCw aria-hidden /> Re-run
                </button>
              </div>
            </div>

            <SectionTabs
              tabs={TABS}
              value={layout === "report" ? (tab as (typeof TABS)[number]["key"]) : null}
              onChange={(key) => {
                setLayout("report");
                setTab(key);
              }}
            />

            {layout !== "report" && (
              <div className={TAB_BODY}>
                {layout === "positioning" ? (
                  <Positioning result={peekTable("competitors", "comp")} you={you} {...pick} />
                ) : (
                  <Overlap run={gapRun} {...pick} />
                )}
              </div>
            )}

            {/* Hidden, never closed, while a view is on screen. Opening a section again can ask for its rows
                again, and a comparison or gap that was paid for would be lost. */}
            <div hidden={layout !== "report"} className={TAB_BODY}>
              {tab === "overview" && <OverviewTab overview={has} {...pick} />}
              {tab === "organic" && <OrganicTab loadTable={loadTable} {...pick} />}
              {tab === "pages" && (
                <PagesTab
                  loadTable={loadTable}
                  locationName={has.locationName}
                  languageCode={has.languageCode}
                  {...pick}
                />
              )}
              {tab === "competitors" && <CompetitorsTab loadTable={loadTable} you={you} {...pick} />}
              {tab === "compare" && (
                <CompareTab subject={has.target} locationName={has.locationName} languageCode={has.languageCode} {...pick} />
              )}
              {tab === "gap" && (
                <GapTab
                  subject={has.target}
                  locationName={has.locationName}
                  languageCode={has.languageCode}
                  onRan={setGapRun}
                  {...pick}
                />
              )}
            </div>
          </>
        )}

        {!loading && !overview && !error && (
          <Blank title="Study any site’s organic search">
            Enter a domain and hit <b className="font-semibold text-ink">Analyze</b> to see its organic traffic, keywords, top
            pages and competitors.
          </Blank>
        )}
      </Frame>

      <HistoryModal
        tool="domain"
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onOpenReport={(record: HistoryRecord) => {
          const data = record.data as { overview?: DomainOverview } | undefined;
          if (data?.overview) {
            setTarget(data.overview.target);
            setLocation(data.overview.locationName);
            setLanguage(data.overview.languageCode);
            setTab("overview");
            setLayout("report");
            loadReport(data.overview, record.createdAt);
          }
        }}
      />
    </>
  );
}
