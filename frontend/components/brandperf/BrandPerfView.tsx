"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { ChartScatter, Clock, FileText, FlaskConical, Link2, LoaderCircle, Plus, RotateCw, Rows3, Sparkles, X } from "lucide-react";
import { About, Notice, NothingPicked } from "@/components/airesponses/parts";
import { useBox } from "@/components/prompts/useBox";
import { useProperty } from "@/components/providers/PropertyProvider";
import { useTopOnChange, useUrlChoice, useWide } from "@/components/reports/kit";
import { SiteInput } from "@/components/settings/primitives";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { downloadCsv } from "@/lib/export";
import { brainScopeOf } from "@/lib/brain/scope";
import { brandFromDomain, normalizeDomain } from "@/lib/geo/aivis-demo";
import { competitorNames } from "@/lib/geo/brandRows";
import type { BrandPerfReport } from "@/lib/geo/types";
import { timeAgo } from "@/lib/gsc/hooks";
import { useLocations } from "@/lib/hooks/useLocations";
import { BrandDetails } from "./BrandDetails";
import { DifferentCompetitors, UsedCompetitors } from "./Competitors";
import { UnsavedReports } from "./Unsaved";
import { CompetitorTable, PositionCard, Report } from "./Report";
import { HistoryMenu, SavedDetails, SavedReports, forProperty, reportHref, useSavedReports } from "./SavedReports";
import { askAbout } from "./SavedReportView";
import { MAX_RIVALS, competitorRows, describeRun, exportName, plottable, priceOf, sameChoices, sameCompetitors, sameSubject, type BrandPick, type Choices, type SavedReport } from "./model";
import { CANT_CHECK, STILL_RUNNING, useBrandPerf, type Following, type Progress } from "./useBrandPerf";

/**
 * Brand Performance — how AI describes a brand against its competitors.
 *
 * The page opens on a built-in sample with made-up numbers, as it always has, so it's never empty. A
 * banner that stays in view says so, and so does every card, the exported file and anything kept or
 * asked about. It's never one of the saved reports, which have a view and pages of their own.
 *
 * SPENDING: a report costs DataForSEO credits and uses the user's AI model. One starts only from
 * Analyze (or Enter in Domain or Brand), "run a live analysis" in the sample's banner, Re-run, and "Run
 * with these competitors", which asks first. All but the last two first look for this property's saved
 * report of the same domain, brand and country, and open that for free. Its competitors can be
 * different, so the page says which ones it used. If that look fails, nothing starts. If only another
 * property has a report (Analyze used to open that one for free), it asks before paying for a new one.
 * Opening the page, its views, a saved report or the sample, saving a report again, adding competitors,
 * and picking or exporting anything never start one. __tests__/spend.test.ts checks this.
 *
 * ONE PROPERTY AT A TIME: only the selected property's reports open here, and picking another property
 * takes the report off the screen. __tests__/property.test.ts checks this.
 *
 * Leaving during a run never leads to paying twice: coming back follows the same run (./useBrandPerf),
 * and the server joins one that's already running. __tests__/leaving.test.ts checks this.
 */

const LAYOUTS = ["report", "position", "saved"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "report", label: "Report", icon: FileText },
  { value: "position", label: "Position", icon: ChartScatter },
  { value: "saved", label: "Saved reports", icon: Rows3 },
];

/** A run's steps, as lib/geo/brandperf.ts names them. */
const STEPS = ["Finding competitors", "Collecting AI mentions", "Analyzing sentiment", "Synthesizing insights", "Building report"];

const COUNTRY = "United States";
/** The form has no language, so it always asks in English. */
const LANGUAGE = "en";

function Running({ progress, following }: { progress: Progress | null; following: Following | null }) {
  const percent = progress && progress.total ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : null;
  const at = STEPS.indexOf(progress?.phase ?? "");
  return (
    <section role="status" aria-label="Analysis in progress" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 font-semibold text-ink">
          <LoaderCircle aria-hidden className="size-4 animate-spin text-acc-ink motion-reduce:animate-none" /> {progress?.phase ?? "Starting…"}
        </span>
        <span className="text-ink2">{percent != null ? `${percent}%` : ""}</span>
      </div>
      <div aria-hidden className="h-1.5 overflow-hidden rounded-sm bg-line">
        <div className="h-full rounded-r-sm bg-acc transition-all motion-reduce:transition-none" style={{ width: `${percent ?? 10}%` }} />
      </div>
      <ol className="grid gap-x-3 gap-y-1 text-ink2 [grid-template-columns:repeat(auto-fit,minmax(150px,1fr))]">
        {STEPS.map((name, i) => (
          <li key={name}>
            <StatusMark tone={i < at ? "ok" : i === at ? "mid" : "off"}>{name}</StatusMark>
          </li>
        ))}
      </ol>
      {following && (
        <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">
          <SiteText untrusted>{`${describeRun(following.choices)}.`}</SiteText>{" "}
          {following.joined && "This analysis was already running, so a second one wasn’t started. "}
          You can leave this page. The analysis keeps running, and it’s shown here when you come back.
        </p>
      )}
    </section>
  );
}

/** Stays at the top of the page while the sample is on screen, however far down it's scrolled. */
function SampleBanner({ report, fromRun, newest, onRun, boxRef }: { report: BrandPerfReport; /** DataForSEO isn't set up, so a run answered with the sample. */ fromRun: boolean; newest: SavedReport | null; onRun: () => void; boxRef: (el: HTMLElement | null) => (() => void) | undefined }) {
  return (
    <div ref={boxRef} role="note" aria-label="This is a sample report" className="sticky -top-3 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border-2 border-mid bg-panel px-4 py-2 text-xs text-ink">
      <FlaskConical aria-hidden className="size-5 shrink-0" style={{ color: "var(--mid)" }} />
      <p className="min-w-0 flex-[1_1_360px] leading-[18px]">
        <strong className="text-[13px] font-semibold">Sample report.</strong> Enter a domain and{" "}
        <button type="button" onClick={onRun} className="cursor-pointer rounded font-medium text-acc-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
          run a live analysis
        </button>
        . <span className="text-ink2">Every number below is made up. They aren’t results for {report.domain} or any other company, and this isn’t one of your saved reports.</span>
        {fromRun && report.note && <span className="mt-1 block">{report.note}</span>}
      </p>
      {newest && (
        <Link href={reportHref(newest.id)} className="rn-btn rn-btn-sm">
          <SiteIcon site={newest.domain} size={14} untrusted /> Open your newest report
        </Link>
      )}
    </div>
  );
}

export function BrandPerfView() {
  const { selected, loading: propertiesLoading } = useProperty();
  const { countries } = useLocations();
  const everyone = useSavedReports();
  const reload = everyone.reload;
  const onFinished = useCallback(() => void reload(), [reload]);
  const [layout, setLayout] = useUrlChoice("view", LAYOUTS, "report");
  useTopOnChange(layout);
  const wide = useWide();
  const banner = useBox();

  const [domainInput, setDomainInput] = useState<string | null>(null);
  const [brandInput, setBrandInput] = useState<string | null>(null);
  const [competitors, setCompetitors] = useState<string[]>([]);
  const [competitorDraft, setCompetitorDraft] = useState("");
  const [country, setCountry] = useState(COUNTRY);
  /** What a run last put in the form. Until someone changes it, it isn't something they typed. */
  const [filled, setFilled] = useState<Choices | null>(null);
  /** The analysis "Run with these competitors" is asking about, for the property it was asked for. */
  const [asking, setAsking] = useState<{ choices: Choices; property: string } | null>(null);
  const [picked, setPicked] = useState<BrandPick | null>(null);
  const [pickedSaved, setPickedSaved] = useState<string | null>(null);
  /** The property (its Brain and its site) the page was last set up for. */
  const sampleFor = useRef<string | null>(null);

  const countryOptions = useMemo(
    () =>
      countries.length
        ? countries.map((c) => ({ value: c.name, label: c.name }))
        : [{ value: COUNTRY, label: COUNTRY }],
    [countries],
  );

  const propertyDomain = useMemo(() => (selected ? normalizeDomain(selected.siteUrl) : ""), [selected]);
  const domain = domainInput ?? propertyDomain;
  const brand = brandInput ?? brandFromDomain(domain);

  const target = normalizeDomain(domain);
  const named = brand.trim() || brandFromDomain(target);
  // The brand itself is never one of its own competitors, as in the analysis.
  const form: Choices = { domain: target, brand: named, competitors: competitorNames(competitors, named), locationName: country, languageCode: LANGUAGE };
  const asFilled = filled !== null && !competitorDraft && sameChoices(form, filled);
  const typed = !asFilled && (domainInput !== null || brandInput !== null || competitors.length > 0 || competitorDraft !== "" || country !== COUNTRY);

  const fill = (choices: Choices): boolean => {
    // AI chat can run one in another language, which this form can't ask for.
    if (choices.languageCode !== LANGUAGE) return false;
    if (sameChoices(form, choices)) return true;
    if (typed) return false;
    setDomainInput(choices.domain);
    setBrandInput(choices.brand);
    setCompetitors(choices.competitors);
    setCountry(choices.locationName);
    setFilled(choices);
    return true;
  };

  const property = selected?.siteUrl ?? "";
  const brain = brainScopeOf(property);
  const list = useMemo(() => forProperty(everyone, brain, !propertiesLoading), [everyone, brain, propertiesLoading]);
  const {
    report, loading, progress, error, savedAt, reportId, builtIn, used, following, lost, refused, ask, unsaved, unsavedId, saving, saveFailed,
    run, loadDemo, dismissLost, dismissAsk, saveUnsaved, openUnsaved,
  } = useBrandPerf({ property, ready: !propertiesLoading, onFinished, fill });

  // What a run put in the form was for the property it ran for. What someone typed stays.
  const formFor = useRef(property);
  useEffect(() => {
    if (propertiesLoading || formFor.current === property) return;
    formFor.current = property;
    if (!asFilled) return;
    void Promise.resolve().then(() => {
      setDomainInput(null);
      setBrandInput(null);
      setCompetitors([]);
      setCountry(COUNTRY);
      setFilled(null);
    });
  }, [propertiesLoading, property, asFilled]);

  // Seed the page with the sample report for the selected property (or example.com) so
  // the layout is never empty on first paint. It follows the sidebar's picker, and takes another
  // property's report off the screen. That report is saved, or kept until it is.
  useEffect(() => {
    if (propertiesLoading) return;
    const first = sampleFor.current === null;
    const at = `${brain} ${propertyDomain}`;
    if (sampleFor.current === at) return;
    sampleFor.current = at;
    // Only a run that was started before the properties were known can be on screen already.
    if (!first || !report || builtIn) loadDemo(propertyDomain || "example.com", brandFromDomain(propertyDomain || "example.com"));
  }, [propertiesLoading, brain, propertyDomain, report, builtIn, loadDemo]);

  // A yes is only for the property it was asked for.
  useEffect(() => {
    void Promise.resolve().then(() => setAsking(null));
  }, [property]);

  // What was picked belongs to the report it came from.
  useEffect(() => {
    void Promise.resolve().then(() => setPicked(null));
  }, [report]);

  const addCompetitor = () => {
    const value = competitorDraft.trim();
    if (value && !competitors.some((c) => c.toLowerCase() === value.toLowerCase()) && competitors.length < MAX_RIVALS) {
      setCompetitors((prev) => [...prev, value]);
    }
    setCompetitorDraft("");
  };

  const analyze = (force = false) => {
    if (!target) return;
    void run(form, { force });
  };
  // Pressing a button or Enter twice must not pay twice.
  const analyzeOnce = () => {
    if (!loading) analyze();
  };

  const shown = loading ? null : report;
  const isDemo = !!shown?.demo;
  // When nobody knows what it used, it only matters if they've chosen some.
  const differs = !!shown && !isDemo && sameSubject(shown, form) && (used ? !sameCompetitors(used, form.competitors) : form.competitors.length > 0);
  /** The banner only opens this property's own, never one that isn't filed under any. */
  const newest = list.saved.find((r) => r.scope === brain) ?? null;
  /** What's being asked about, and what happens with a yes. */
  const question = asking
    ? { ...asking, no: () => setAsking(null), yes: () => void run(asking.choices, { force: true, approved: true, only: asking.property }), why: "The saved report stays as it is." }
    : ask
      ? {
          ...ask,
          no: dismissAsk,
          yes: () => void run(ask.choices, { approved: true, force: ask.force, only: ask.property }),
          why:
            ask.reason !== "price"
              ? "There’s no saved report of this for the selected property."
              : ask.force
                ? "Re-run doesn’t reuse a saved report."
                : "There’s no saved report of this yet.",
        }
      : null;
  const permalink = reportId && (list.state !== "ready" || list.saved.some((r) => r.id === reportId)) ? reportId : null;

  const showView = (next: Layout) => {
    setLayout(next);
    setPicked(null);
    setPickedSaved(null);
    if (next === "saved") void reload();
  };

  const savedPick = layout === "saved" ? (list.saved.find((r) => r.id === pickedSaved) ?? (wide ? (list.saved[0] ?? null) : null)) : null;
  const usual: BrandPick | null = !shown
    ? null
    : layout === "position" && plottable(shown).length
      ? { kind: "brand", brand: (shown.competitors.find((c) => c.brand === shown.brand) ?? shown.competitors.find((c) => c.isYou) ?? plottable(shown)[0]).brand }
      : { kind: "summary" };
  const current = picked ?? (wide ? usual : null);

  const about = (
    <About tool="Brand Performance">
      How AI describes your brand: Share of Voice, sentiment, business drivers and AI-generated opportunities across Google AI and ChatGPT.
    </About>
  );

  return (
    <>
      <PageTools
        views={VIEWS}
        view={layout}
        onView={showView}
        onExport={
          shown && layout !== "saved"
            ? () => {
                const { headers, rows } = competitorRows(shown);
                downloadCsv(exportName(shown), headers, rows);
              }
            : undefined
        }
        exportLabel={isDemo ? "Export the sample comparison as CSV" : "Export the competitor comparison as CSV"}
        ask={() => (shown && !shown.demo && layout !== "saved" ? askAbout(shown) : `How can I improve the way AI describes ${brand || "my brand"}?`)}
      />
      <Frame
        title="Brand Performance"
        subtitle={
          <span className="block max-w-[500px]">
            How AI engines portray your brand — Share of Voice, sentiment, business drivers, and AI-generated strategic opportunities across Google AI + ChatGPT.
          </span>
        }
        actions={
          <>
            <HistoryMenu list={list} />
            {shown && (
              <button type="button" onClick={() => analyze(true)} className="rn-btn">
                <RotateCw aria-hidden /> Re-run
              </button>
            )}
          </>
        }
        inspector={
          layout === "saved" ? (
            savedPick ? (
              <SavedDetails report={savedPick} ask={list.ask} onClose={wide ? undefined : () => setPickedSaved(null)} />
            ) : wide ? (
              <NothingPicked title="No report selected" hint="Your saved reports are listed here once you run one." about={about} />
            ) : null
          ) : shown && current ? (
            <BrandDetails report={shown} pick={current} onClose={wide ? undefined : () => setPicked(null)} />
          ) : wide ? (
            <NothingPicked title={loading ? "Analyzing" : "No report yet"} hint="Pick a brand, driver or opportunity in a report to see its details." about={about} />
          ) : null
        }
        inspectorLabel="Report details"
      >
        <section aria-label="New report" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel px-4 py-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="rn-label flex-[2_1_170px]">
              Domain
              <SiteInput value={domain} onChange={(e) => setDomainInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && analyzeOnce()} placeholder="example.com" />
            </label>
            <label className="rn-label flex-[2_1_150px]">
              Brand
              <input value={brand} onChange={(e) => setBrandInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && analyzeOnce()} placeholder="example brand" className="rn-in" />
            </label>
            <div className="rn-label">
              Country
              <SearchableSelect value={country} onChange={setCountry} options={countryOptions} placeholder="Country" widthClass="w-44" />
            </div>
            <button type="button" onClick={analyzeOnce} disabled={loading || !domain.trim()} aria-busy={loading || undefined} className="rn-btn rn-btn-pri">
              {loading ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Sparkles aria-hidden />}
              {loading ? "Analyzing…" : "Analyze"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span id="bp-rivals" className="text-[11px] leading-4 text-ink2">
              Competitors
            </span>
            {competitors.length > 0 && (
              <ul aria-labelledby="bp-rivals" className="contents">
                {competitors.map((c) => (
                  <li key={c} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-line2 pl-2 text-ink">
                    <SiteIcon site={c} size={14} />
                    <span className="truncate">{c}</span>
                    <button type="button" onClick={() => setCompetitors((prev) => prev.filter((x) => x !== c))} aria-label={`Remove ${c}`} title="Remove" className="rn-btn rn-btn-quiet rn-btn-icon h-6! w-6!">
                      <X aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {competitors.length < MAX_RIVALS && (
              <div className="flex items-center gap-1">
                <div className="w-48">
                  <SiteInput
                    aria-label="Add a competitor brand"
                    value={competitorDraft}
                    onChange={(e) => setCompetitorDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        addCompetitor();
                      }
                    }}
                    placeholder="add competitor brand"
                  />
                </div>
                <button type="button" onClick={addCompetitor} aria-label="Add this competitor" title="Add" className="rn-btn rn-btn-icon">
                  <Plus aria-hidden />
                </button>
              </div>
            )}
            <span className="text-[11px] leading-4 text-ink2">{competitors.length ? `${competitors.length} of ${MAX_RIVALS}` : "leave empty to auto-detect"}</span>
          </div>

          <p className="text-[11px] leading-4 text-ink2">Sentiment, drivers &amp; opportunities are AI-analyzed from the actual AI answers. Multi-step — takes ~30–60s.</p>
        </section>

        {loading && <Running progress={progress} following={following} />}

        {lost && (
          <Notice
            tone="bad"
            status="Not running"
            action={
              <span className="flex flex-wrap gap-2">
                <button type="button" onClick={() => showView("saved")} className="rn-btn rn-btn-sm">
                  Saved reports
                </button>
                <button type="button" onClick={dismissLost} className="rn-btn rn-btn-sm">
                  Dismiss
                </button>
              </span>
            }
          >
            <SiteText untrusted>{`${describeRun(lost.choices)}:`}</SiteText>{" "}
            this analysis isn’t running any more, and no saved report from it was found. The app probably restarted. It may already have cost money, and it hasn’t been started again. Check your saved reports before you run it again.
          </Notice>
        )}

        {refused && (
          <Notice tone="bad" status="Not started">
            {refused}
          </Notice>
        )}

        <UnsavedReports reports={unsaved} saving={saving} failed={saveFailed} busy={loading} onSave={(r) => void saveUnsaved(r)} onOpen={(r) => void openUnsaved(r)} />

        {error === CANT_CHECK ? (
          <Notice tone="bad" status="Couldn’t check">
            RanknestAI couldn’t check on this analysis. It may still be running, or already be saved, so check your saved reports before you run it again.
          </Notice>
        ) : (
          error &&
          (error === STILL_RUNNING ? (
            <Notice tone="mid" status="Still running">
              This is taking longer than 3 minutes. It’s still running, and the report will be in your saved reports when it finishes, so there’s no need to run it again.
            </Notice>
          ) : (
            <Notice tone="bad" status="Failed">
              Analysis failed: {error}. Try again or adjust the brand/competitors.
            </Notice>
          ))
        )}

        {layout === "saved" ? (
          <SavedReports list={list} picked={savedPick?.id ?? null} onPick={setPickedSaved} />
        ) : (
          shown && (
            <>
              {isDemo ? (
                <SampleBanner report={shown} fromRun={!builtIn} newest={newest} onRun={analyzeOnce} boxRef={banner.ref} />
              ) : (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={`rn-tag ${savedAt ? "" : "border-acc! text-ink!"}`}>
                    <Clock aria-hidden className="size-3" /> {unsavedId ? "Not saved yet" : savedAt ? `Saved · ${timeAgo(savedAt)}` : "Fresh analysis"}
                  </span>
                  <span className="rn-tag">
                    <SiteIcon site={shown.domain} size={14} untrusted /> {shown.brand} · {shown.locationName}
                  </span>
                  {shown.tier === "no-ai" && <span className="rn-tag">No-AI mode</span>}
                  <UsedCompetitors used={used} />
                  {permalink && (
                    <Link href={reportHref(permalink)} className="inline-flex items-center gap-1 rounded font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
                      <Link2 aria-hidden className="size-3.5" /> Permalink
                    </Link>
                  )}
                </div>
              )}

              {differs && <DifferentCompetitors used={used} chosen={form.competitors} onAsk={() => setAsking({ choices: form, property })} />}

              {/* The sample's banner covers the top of the page, so table headers and anything focused stop below it. */}
              <div
                className={isDemo ? "flex flex-col gap-3 [&_[data-table-scroll=fits]_thead]:top-[calc(var(--thead-top,0px)+var(--sample-h))]! [&_:is(a,button)]:scroll-mt-(--sample-h)" : "flex flex-col gap-3"}
                style={isDemo ? ({ "--sample-h": `${banner.size.h + 4}px` } as CSSProperties) : undefined}
              >
                {layout === "position" ? (
                  <>
                    <PositionCard report={shown} picked={current} onPick={setPicked} className="h-[max(280px,calc(var(--page-h)-560px))]" />
                    <CompetitorTable report={shown} picked={current} onPick={setPicked} />
                  </>
                ) : (
                  <Report report={shown} picked={current} onPick={setPicked} />
                )}
              </div>
            </>
          )
        )}
      </Frame>
      {list.question}
      {question && (
        <ConfirmDialog
          tone="primary"
          title="Run a new analysis?"
          confirmLabel="Run it"
          detail={
            <>
              <SiteText untrusted>{`${describeRun(question.choices)}.`}</SiteText>{" "}
              {question.why} A new one uses {priceOf(question.choices)}
              {brain ? (
                <>
                  , and is saved for <SiteText untrusted>{brain}</SiteText>
                </>
              ) : null}
              .
            </>
          }
          onConfirm={() => {
            question.no();
            // Never beside one that's running. The hook only uses it for the property it was asked for.
            if (!loading) question.yes();
          }}
          onCancel={question.no}
        />
      )}
    </>
  );
}
