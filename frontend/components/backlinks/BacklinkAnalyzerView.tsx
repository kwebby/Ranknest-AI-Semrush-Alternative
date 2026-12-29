"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChartColumn, FileText, LoaderCircle, RotateCw } from "lucide-react";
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
import type { BacklinkMode, BacklinkOverview } from "@/lib/backlinks/types";
import { CompetitiveTab } from "./Competitive";
import { GrowthChart, MonthTable } from "./Growth";
import { profileItem } from "./items";
import { monthsOf } from "./months";
import { AnalysisCard, OverviewTab } from "./Overview";
import { AnchorsTab, BacklinksTab, PagesTab, ReferringDomainsTab } from "./Tables";
import { MODES, useBacklinks, type BacklinkAnalysis, type BacklinkParams } from "./useBacklinks";

/**
 * Backlink Analyzer — the full link profile for a domain, subdomain or exact URL.
 *
 * SPENDING: a run starts only when the user presses Analyze, Enter or Re-run. An address with
 * ?target= only fills in the form: any website can link to one. Analyze opens a saved report if there is one, and only Re-run
 * always buys a new one. Each section then loads its own rows the first time it's opened (./Tables,
 * ./Competitive). The Growth view, picking a row and the details panel only use what's already loaded.
 */

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "backlinks", label: "Backlinks" },
  { key: "referring-domains", label: "Referring Domains" },
  { key: "anchors", label: "Anchors" },
  { key: "pages", label: "Best Pages" },
  { key: "competitive", label: "Competitive" },
] as const;

type BacklinkLayout = "report" | "growth";

const VIEWS: PageView<BacklinkLayout>[] = [
  { value: "report", label: "Report", icon: FileText },
  { value: "growth", label: "Growth", icon: ChartColumn },
];

/** The profile's headline numbers, for the details panel. */
const pickProfile = (overview: BacklinkOverview): Picked => ({
  id: "profile",
  kind: "Profile",
  site: overview.target,
  item: profileItem(overview),
});

export function BacklinkAnalyzerView() {
  const {
    overview,
    loading,
    error,
    analysis,
    analyzing,
    savedAt,
    run,
    analyze,
    loadReport,
    loadTable,
  } = useBacklinks();

  const [target, setTarget] = useState("");
  const [mode, setMode] = useState<BacklinkMode>("domain");
  const [includeSubdomains, setIncludeSubdomains] = useState(true);
  const [excludeInternal, setExcludeInternal] = useState(true);
  const [tab, setTab] = useState<string>("overview");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [layout, setLayout] = useState<BacklinkLayout>("report");
  const [picked, setPicked] = useState<Picked | null>(null);

  const analyzeTarget = async (
    override?: Partial<BacklinkParams>,
    opts?: { force?: boolean },
  ) => {
    const input: BacklinkParams = {
      target: override?.target ?? target,
      mode: override?.mode ?? mode,
      includeSubdomains: override?.includeSubdomains ?? includeSubdomains,
      excludeInternal: override?.excludeInternal ?? excludeInternal,
    };
    if (!input.target.trim() || loading) return;
    setTab("overview");
    setLayout("report");
    await run(input, opts);
  };

  // Deep link support: /seo/backlinks?target=…&mode=…  (read once per mount)
  const params = useSearchParams();
  const filledFromUrl = useRef(false);

  useEffect(() => {
    if (filledFromUrl.current) return;
    const t = params.get("target");
    if (!t) return;
    filledFromUrl.current = true;
    const m = (
      MODES.some((x) => x.key === params.get("mode")) ? params.get("mode") : "domain"
    ) as BacklinkMode;
    setTarget(t);
    setMode(m);
  }, [params]);

  // What was picked belongs to the report it came from.
  useEffect(() => setPicked(null), [overview]);
  useTopOnChange(layout);

  const months = useMemo(() => (overview ? monthsOf(overview) : []), [overview]);
  const has = !loading && overview ? overview : null;
  const pick = { picked: picked?.id ?? null, onPick: setPicked };
  const profile = has ? pickProfile(has) : null;

  const inspector = useDetails(
    has ? picked : null,
    () => setPicked(null),
    profile,
    <NothingPicked title="Backlink details">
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
          ask={`What are the biggest risks and opportunities in the backlink profile of ${has.target}?`}
        />
      )}
      <Frame
        title="Backlink Analyzer"
        subtitle="Full backlink profile for any domain — authority, trust, referring domains, anchors, top pages, competitor link gaps, and an AI verdict."
        actions={<HistoryButton onClick={() => setHistoryOpen(true)} />}
        inspector={inspector}
        inspectorLabel="Backlink details"
      >
        <section aria-label="Site to analyze" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="rn-label flex-[1_1_260px]">
              Domain or URL
              <SiteInput
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && analyzeTarget()}
                placeholder="e.g. example.com"
                className="block"
              />
            </label>
            <label className="rn-label w-40">
              Analyze as
              <select value={mode} onChange={(e) => setMode(e.target.value as BacklinkMode)} className="rn-in">
                {MODES.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => analyzeTarget()}
              disabled={!target.trim() || loading}
              aria-busy={loading || undefined}
              className="rn-btn rn-btn-pri"
            >
              {loading && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
              Analyze
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-ink">
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={includeSubdomains} onChange={(e) => setIncludeSubdomains(e.target.checked)} className="size-4 accent-acc" />
              Include subdomains
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={excludeInternal} onChange={(e) => setExcludeInternal(e.target.checked)} className="size-4 accent-acc" />
              Exclude internal links
            </label>
          </div>
        </section>

        {loading && <Working>Pulling the backlink profile…</Working>}

        {!loading && error && (
          <Notice tone="bad" status={error === "not_configured" ? "Not set up" : "Failed"} action={error === "not_configured" ? <KeysLink /> : undefined}>
            {error === "not_configured"
              ? "Add your Keyword & SERP Data credentials in Settings → API Keys."
              : "Couldn’t load this backlink profile. Check the domain and try again."}
          </Notice>
        )}

        {has && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-ink2">
                <Freshness savedAt={savedAt} />
                {has.demo && <DemoTag />}
                <span className="min-w-0 [overflow-wrap:anywhere]">{MODES.find((m) => m.key === has.mode)?.label}</span>
              </div>
              <div className="flex items-center gap-2">
                {/* The profile's headline numbers as one row; the tables carry their own row actions. */}
                {tab === "overview" && layout === "report" && (
                  <>
                    <RowActions alwaysVisible item={() => profileItem(has)} />
                    <button type="button" aria-pressed={picked?.id === "profile"} onClick={() => setPicked(profile)} className="rn-btn rn-btn-quiet rn-btn-sm">
                      Profile details
                    </button>
                  </>
                )}
                <button type="button" onClick={() => analyzeTarget(undefined, { force: true })} disabled={loading} className="rn-btn rn-btn-sm">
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

            {layout === "growth" && (
              <div className={TAB_BODY}>
                <GrowthChart months={months} target={has.target} {...pick} />
                <MonthTable months={months} target={has.target} {...pick} />
              </div>
            )}

            {/* Hidden, never closed, while a view is on screen. Opening a section again can ask for its rows
                again, and a link gap that was paid for would be lost. */}
            <div hidden={layout !== "report"} className={TAB_BODY}>
              {tab === "overview" && (
                <>
                  <AnalysisCard
                    analysis={analysis}
                    analyzing={analyzing}
                    onAnalyze={() => overview && analyze(overview)}
                  />
                  <OverviewTab overview={has} months={months} {...pick} />
                </>
              )}
              {tab === "backlinks" && <BacklinksTab loadTable={loadTable} {...pick} />}
              {tab === "referring-domains" && <ReferringDomainsTab loadTable={loadTable} {...pick} />}
              {tab === "anchors" && <AnchorsTab loadTable={loadTable} {...pick} />}
              {tab === "pages" && <PagesTab loadTable={loadTable} {...pick} />}
              {tab === "competitive" && (
                <CompetitiveTab target={has.target} suggested={has.competitors.map((c) => c.domain)} {...pick} />
              )}
            </div>
          </>
        )}

        {!loading && !overview && !error && (
          <Blank title="See who links to a site">
            Enter a domain (or pick <b className="font-semibold text-ink">Exact URL</b> mode for a single page) and hit{" "}
            <b className="font-semibold text-ink">Analyze</b> to pull its full backlink profile.
          </Blank>
        )}
      </Frame>

      <HistoryModal
        tool="backlinks"
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onOpenReport={(record: HistoryRecord) => {
          const data = record.data as
            | { overview?: BacklinkOverview; analysis?: BacklinkAnalysis }
            | undefined;
          if (data?.overview) {
            setTarget(data.overview.target);
            setMode(data.overview.mode);
            setTab("overview");
            setLayout("report");
            loadReport(data.overview, data.analysis ?? null, record.createdAt);
          }
        }}
      />
    </>
  );
}
