"use client";

import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Columns2, Map as MapIcon, Network, Plus, RefreshCw, Rows3 } from "lucide-react";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { LinkDetails } from "@/components/internal-links/LinkDetails";
import { LinkMapView, type MapView } from "@/components/internal-links/linkmap/LinkMapView";
import { NewAuditDialog } from "@/components/internal-links/NewAuditDialog";
import { AnchorsTab, OpportunitiesTab, OrphansTab, OverviewTab, PagesTab, exportOf } from "@/components/internal-links/tabs";
import { SOURCE_LABEL, host, plural, shortDate, type IlRun, type Picked, type TabKey } from "@/components/internal-links/parts";
import { useProperty } from "@/components/providers/PropertyProvider";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { downloadCsv } from "@/lib/export";
import { askRoute, postJson, type Problem } from "@/lib/gsc/ask";
import { noteSiteError } from "@/lib/siteData";
import { demoMap } from "@/lib/internal-links/demo";
import type { IlBuiltMap } from "@/lib/internal-links/build";
import { buildLinkMapModel, findPage, pathFromHome, type LinkScope } from "@/lib/internal-links/linkmap";
import type { IlSource } from "@/lib/internal-links/types";

/**
 * The /seo/internal-links screen: a gallery of past audits, then a seven-tab
 * report over one crawl (overview, map, pages, orphans, opportunities, anchors,
 * AI auto-linker), with what's picked in the details panel beside it.
 *
 * The crawl is a polled background job (POST /job → GET /status), not a single
 * request — a big site takes minutes and would blow any HTTP timeout. A site that
 * has never been crawled shows the built-in demo dataset, labelled as such. A site
 * that's refused, or saved crawls that can't be read, show why instead: never the demo.
 *
 * What's on screen and whose it is are one value (useReport), so one site's crawl
 * never shows under another's name, and a crawl's progress and errors only show on
 * its own site's report.
 *
 * The address holds the open section (and the crawl, when it isn't simply the sidebar property's
 * latest), so a browser tab comes back to it. Opening one only reads what's saved: it never crawls.
 */

/** BlockNote pulls in a very large editor bundle, so it only loads on this tab, client-side. */
const AutoLinker = dynamic(() => import("./AutoLinker"), {
  ssr: false,
  loading: () => <div className="h-96 animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />,
});

const TABS: { key: TabKey; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "map", label: "Link Map" },
  { key: "pages", label: "Pages" },
  { key: "orphans", label: "Orphans" },
  { key: "opportunities", label: "Opportunities" },
  { key: "anchors", label: "Anchors" },
  { key: "ailinker", label: "AI Auto-Link" },
];

const MAP_VIEWS: readonly MapView[] = ["both", "map", "clicks"];
const MAP_VIEW_TOOLS: PageView<MapView>[] = [
  { value: "both", label: "Map and table", icon: Rows3 },
  { value: "map", label: "Map", icon: MapIcon },
  { value: "clicks", label: "Clicks", icon: Columns2 },
];

type Progress = { phase: string; done: number; total: number };

/**
 * What the report shows, and whose it is. They only ever change together, so one site's crawl can
 * never show under another's name.
 */
interface Report {
  /** The site it's for. null: the demo opened by itself, or a crawl opened by its id, until it loads. */
  site: string | null;
  /** null while it loads, or when it couldn't be (`problem`). The demo, when the site has no saved crawl. */
  map: IlBuiltMap | null;
  problem: Problem | null;
  /** The saved crawl on screen. null: the site's latest, one that isn't saved, or the demo. */
  runId: string | null;
  /** The one in the address. After a crawl that wasn't saved, it's still the one from before. */
  addressRun: string | null;
  /** Opened with "View demo". It has no address. */
  demo: boolean;
  /** The crawl on screen was made here, and wasn't saved ("no") or may not have been ("unknown"). */
  unsaved: "no" | "unknown" | null;
}
const EMPTY: Report = { site: null, map: null, problem: null, runId: null, addressRun: null, demo: false, unsaved: null };

/** The crawl this page is following, whichever report is open. `progress` is null once it's over. */
interface Crawl {
  site: string;
  progress: Progress | null;
  problem: Problem | null;
}

interface JobStatus extends Progress {
  status: "running" | "done" | "error";
  error: string | null;
  map: IlBuiltMap | null;
  runId: string | null;
  saved: "yes" | "no" | "unknown";
}

const isMap = (m: IlBuiltMap | null): m is IlBuiltMap => !!m && Array.isArray(m.pages) && Array.isArray(m.edges) && !!m.stats;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Answers in a row that can be missed before this page stops following a crawl. */
const MISSES = 4;

/** Loads a site's report, or a saved crawl, and follows a live crawl by polling its job. Only the newest choice counts. */
function useReport() {
  const [report, setReport] = useState<Report>(EMPTY);
  const [crawl, setCrawl] = useState<Crawl | null>(null);
  const [runs, setRuns] = useState<IlRun[] | null>(null);
  const [runsProblem, setRunsProblem] = useState<Problem | null>(null);
  const shown = useRef(report);
  const openToken = useRef(0);
  const crawlToken = useRef(0);
  const runsToken = useRef(0);
  useEffect(() => {
    shown.current = report;
  });
  // Nothing is followed or shown once the page has gone.
  useEffect(
    () => () => {
      openToken.current += 1;
      crawlToken.current += 1;
    },
    [],
  );

  const loadRuns = useCallback(async () => {
    const mine = ++runsToken.current;
    const { data, problem } = await askRoute<{ runs: IlRun[] }>("/api/internal-links/runs", "Your saved crawls couldn't be loaded. Nothing was changed.", {
      valid: (json) => Array.isArray(json.runs),
    });
    if (runsToken.current === mine) {
      if (data) setRuns(data.runs);
      setRunsProblem(problem ?? null);
    }
    return data?.runs ?? null;
  }, []);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  const openSaved = useCallback(async (next: Report, query: Record<string, string>, otherwise: string, missing: (site: string | null) => Partial<Report>) => {
    const mine = ++openToken.current;
    setReport(next);
    const { data, problem } = await askRoute<{ map: IlBuiltMap | null }>(`/api/internal-links/saved?${new URLSearchParams(query)}`, otherwise, {
      valid: (json) => json.map === null || isMap(json.map),
    });
    if (openToken.current !== mine) return null;
    noteSiteError(problem?.code, next.site);
    // The crawl's own site, whatever is selected now.
    if (data?.map) setReport({ ...next, site: data.map.property, map: data.map });
    else setReport({ ...next, ...(problem ? { problem } : missing(next.site)) });
    return data?.map ?? null;
  }, []);

  /** A site's latest crawl. With none saved it's the demo, labelled as one. That's never for a site that was refused, or a crawl that couldn't be read. */
  const showLatest = useCallback(
    async (site: string | null) => {
      const now = shown.current;
      // A crawl just made here stays: it may not be saved.
      if (site && now.site === site && now.map && !now.map.demo && !now.runId) return;
      if (!site) {
        openToken.current += 1;
        setReport({ ...EMPTY, map: demoMap() });
        return;
      }
      await openSaved({ ...EMPTY, site }, { property: site }, "This site's saved crawl couldn't be loaded. Nothing was changed.", () => ({ map: demoMap() }));
    },
    [openSaved],
  );

  /** One saved crawl. `site` is null when only its id is known. */
  const showRun = useCallback(
    (id: string, site: string | null) =>
      openSaved({ ...EMPTY, site, runId: id, addressRun: id }, { id }, "Couldn't open that report. Try again.", () => ({
        problem: { text: "That crawl isn't saved any more. The last 10 of each site are kept.", code: null, again: false },
      })),
    [openSaved],
  );

  const showDemo = useCallback(() => {
    openToken.current += 1;
    setReport({ ...EMPTY, map: demoMap(), demo: true });
  }, []);

  const startCrawl = useCallback(
    async (site: string, source: IlSource) => {
      const mine = ++crawlToken.current;
      const current = () => crawlToken.current === mine;
      openToken.current += 1;
      // This site's own report stays while it's crawled again. Any other one, and the demo, isn't this site's.
      setReport((r) => (r.site === site && r.map && !r.map.demo ? { ...r, problem: null } : { ...EMPTY, site, addressRun: r.site === site ? r.addressRun : null }));
      setCrawl({ site, progress: { phase: "Starting", done: 0, total: 0 }, problem: null });
      const fail = (problem: Problem) => setCrawl({ site, progress: null, problem });
      const ended = (text: string): Problem => ({ text, code: null, again: true });

      const started = await askRoute<{ jobId: string }>("/api/internal-links/job", "Could not start analysis. Try again.", {
        ...postJson({ property: site, source }),
        valid: (json) => typeof json.jobId === "string" && !!json.jobId,
      });
      if (!current()) return; // a newer crawl superseded this one
      if (started.problem) {
        noteSiteError(started.problem.code, site);
        return fail(started.problem);
      }
      const { jobId } = started.data;
      const ask = () =>
        askRoute<JobStatus>(`/api/internal-links/status?id=${encodeURIComponent(jobId)}`, "", {
          valid: (json) => json.status === "running" || json.status === "error" || (json.status === "done" && isMap(json.map)),
        });

      let missed = 0;
      for (let i = 0; i < 900; i++) {
        await pause(1500);
        if (!current()) return;
        const { data: job, problem } = await ask();
        if (!current()) return;
        if (problem) {
          // The job list is kept in memory.
          if (problem.code === "not_found") return fail(ended("The app no longer has this crawl. It may have restarted before it finished. Start it again."));
          if (++missed === MISSES) return fail({ ...ended("The app stopped answering, so this page can't tell whether the crawl finished. If it did, it's under Properties."), again: false });
          continue;
        }
        missed = 0;
        if (job.status === "running") {
          setCrawl({ site, progress: { phase: job.phase, done: job.done, total: job.total }, problem: null });
          continue;
        }
        if (job.status === "error") return fail(ended(/\s/.test(job.error ?? "") ? job.error! : "Analysis failed. Try again."));

        const done = job.map!;
        /** Only onto this site's own report: another one may be open by now. Its exact id comes from its own job, never from the newest crawl of the site. */
        const finish = ({ saved, runId }: Pick<JobStatus, "saved" | "runId">, first: boolean) => {
          const is: Partial<Report> = saved === "yes" && runId ? { runId, addressRun: runId, unsaved: null } : { runId: null, unsaved: saved === "no" ? "no" : "unknown" };
          setReport((r) => (first ? r.site === site && !r.demo : r.map === done) ? { ...r, ...is, map: done, problem: null } : r);
          if (is.runId) void loadRuns();
        };
        // A saved crawl that was still opening for this site would replace the new one.
        if (shown.current.site === site) openToken.current += 1;
        setCrawl(null);
        finish(job, true);
        // Its save can outlast its limit and still end. This looks twice, then leaves it as it is.
        let { saved } = job;
        for (let again = 0; saved === "unknown" && again < 2; again++) {
          await pause(10_000);
          if (!current()) return;
          const { data: later } = await ask();
          if (!current()) return;
          if (later?.status === "done" && later.saved !== "unknown") {
            saved = later.saved;
            finish(later, false);
          }
        }
        return;
      }
      fail({ ...ended("This crawl is taking longer than expected, so this page stopped checking it. Once it's done, it's under Properties."), again: false });
    },
    [loadRuns],
  );

  return { report, shown, crawl, runs, runsProblem, loadRuns, showLatest, showRun, showDemo, startCrawl };
}

const NO_RUNS: IlRun[] = [];

/** Every crawl kept for a property, newest first. If they can't be loaded, the last ones loaded for it stay, with why. */
function useCrawls(property: string | null, runs: readonly IlRun[] | null) {
  const [held, setHeld] = useState<{ property: string; runs: IlRun[]; problem: Problem | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!property) return;
    let alive = true;
    void askRoute<{ runs: IlRun[] }>(`/api/internal-links/runs?property=${encodeURIComponent(property)}`, "Its earlier crawls couldn't be loaded.", {
      valid: (json) => Array.isArray(json.runs),
    }).then(({ data, problem }) => {
      if (!alive) return;
      setHeld((was) => ({
        property,
        runs: data ? data.runs.filter((r) => r.property === property) : was?.property === property ? was.runs : NO_RUNS,
        problem: problem ?? null,
      }));
    });
    return () => {
      alive = false;
    };
    // `runs` changes when a crawl finishes, and then there's one more.
  }, [property, runs, attempt]);
  const mine = held && held.property === property ? held : null;
  return { crawls: mine?.runs ?? NO_RUNS, crawlsProblem: mine?.problem ?? null, retryCrawls: () => setAttempt((n) => n + 1) };
}

/** Puts the open section in the address, without loading the page again. */
function writeAddress(next: { tab: TabKey | null; run: string | null }): void {
  const url = new URL(window.location.href);
  const set = (name: string, value: string | null) => (value ? url.searchParams.set(name, value) : url.searchParams.delete(name));
  set("tab", next.tab);
  set("run", next.tab ? next.run : null);
  url.searchParams.delete("page");
  if (next.tab !== "map") url.searchParams.delete("view");
  if (url.href !== window.location.href) window.history.replaceState(null, "", url.pathname + url.search);
}

const addressKey = (tab: string | null, run: string | null, page: string | null) => `${tab ?? ""}\n${run ?? ""}\n${page ?? ""}`;

export function InternalLinksView() {
  const { selected, properties, loading: propertiesLoading } = useProperty();
  const propertyUrl = selected?.siteUrl ?? null;
  const { report, crawl, runs, runsProblem, loadRuns, showLatest, showRun, showDemo, startCrawl } = useReport();
  /** The report's own site: the title, Refresh, AI Auto-Link and Analyze all use it, never the sidebar's. */
  const site = report.site;
  const map = report.map;
  const isDemo = map?.demo ?? false;
  /** A crawl this page follows, of any site. Only its own site's report shows its progress and errors. */
  const crawling = !!crawl?.progress;
  const crawlHere = crawl && crawl.site === site && !report.demo ? crawl : null;
  const loading = !!crawlHere?.progress;
  const progress = crawlHere?.progress ?? null;

  const [view, setView] = useState<"gallery" | "report">("gallery");
  const [tab, setTab] = useState<TabKey>("overview");
  const [mapView, setMapView] = useViewParam(MAP_VIEWS, "both");
  const [picked, setPicked] = useState<Picked | null>(null);
  // The last page picked by name. The map flies to it when the number changes.
  const [jump, setJump] = useState<{ url: string; n: number } | null>(null);
  const [analyzing, setAnalyzing] = useState<string | null>(null);
  const [scope, setScope] = useState<LinkScope>("content");
  const [pathOf, setPathOf] = useState<string | null>(null);
  const [seedUrl, setSeedUrl] = useState<string | null>(null);
  const [linkTarget, setLinkTarget] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [source, setSource] = useState<IlSource>("gsc");
  const narrow = useNarrow();

  /** A fresh report: nothing from the last one carries over. */
  const reset = () => {
    setPicked(null);
    setJump(null);
    setAnalyzing(null);
    setPathOf(null);
    setSeedUrl(null);
    setLinkTarget(null);
  };
  const openAutoLink = (url: string) => {
    setSeedUrl(url);
    setLinkTarget(null);
    setTab("ailinker");
  };
  /** A page's "link to it with AI" (the Orphans tab's button, the details panel's): AI Auto-Link's "Link to a page" mode, on that page. */
  const openLinkTo = (url: string) => {
    setSeedUrl(null);
    setLinkTarget(url);
    setTab("ailinker");
  };
  const openDemo = () => {
    showDemo();
    setSource("gsc");
    reset();
    setTab("overview");
    setView("report");
  };
  const openRun = (run: IlRun) => {
    setSource(run.source || "gsc");
    reset();
    void showRun(run.id, run.property);
  };
  const startRun = (prop: string, src: IlSource) => {
    setNewOpen(false);
    setSource(src);
    reset();
    setTab("overview");
    setView("report");
    void startCrawl(prop, src);
  };
  const refresh = () => {
    if (site && !crawling) void startCrawl(site, source);
  };
  const onRefresh = site && !report.demo ? refresh : undefined;
  /** Asks again for what couldn't be opened: the same crawl, or the same site's latest. */
  const retryOpen = () => {
    if (report.runId) void showRun(report.runId, site);
    else void showLatest(site);
  };

  // A link can open the report straight on one tab: ?tab=map&page=<url> lands on the Link Map with
  // that page selected, for the sidebar property (its latest crawl, or the demo when it has none).
  // ?run=<id> opens that saved crawl instead. Followed after the property list has loaded, so it never
  // opens the wrong property — and again whenever a new link arrives while the page is open (the
  // Brain, a second click), but not on re-renders of the same one, which would undo the user's
  // own clicks, nor for what this page itself put in the address.
  const params = useSearchParams();
  const linkedTab = params.get("tab");
  const linkedRun = params.get("run");
  const linkedPage = params.get("page") || null;
  const followedLink = useRef<string | null>(null);
  // Not for the demo, which isn't saved.
  const shownTab = view === "report" && !report.demo ? tab : null;
  const shownNow = useRef(shownTab);
  /** A link has been followed but its tab isn't on screen yet: the address is still right as it is. */
  const arriving = useRef(false);
  useEffect(() => {
    shownNow.current = shownTab;
  });
  useEffect(() => {
    if (propertiesLoading || !TABS.some((t) => t.key === linkedTab)) return;
    const key = addressKey(linkedTab, linkedRun, linkedPage);
    if (followedLink.current === key) return;
    followedLink.current = key;
    arriving.current = shownNow.current !== linkedTab;
    setTab(linkedTab as TabKey);
    setPicked(linkedPage ? { kind: "page", url: linkedPage } : null);
    setJump(null);
    setView("report");
    if (linkedRun) {
      // Its own site's name once it's loaded, never the sidebar's while it loads.
      void showRun(linkedRun, null).then((opened) => {
        if (!opened) return;
        void loadRuns().then((list) => {
          const same = list?.find((r) => r.id === linkedRun) ?? list?.find((r) => r.property === opened.property);
          if (same) setSource(same.source || "gsc");
        });
      });
    } else void showLatest(propertyUrl);
  }, [propertiesLoading, propertyUrl, linkedTab, linkedRun, linkedPage, showRun, showLatest, loadRuns]);
  // Then the address follows what's open. Not while a link is still waiting to be followed.
  const waiting = propertiesLoading && TABS.some((t) => t.key === linkedTab);
  useEffect(() => {
    if (waiting) return;
    if (arriving.current) {
      if (shownTab === linkedTab) arriving.current = false;
      return;
    }
    const run = shownTab ? report.addressRun : null;
    if (shownTab === linkedTab && run === linkedRun) return;
    followedLink.current = addressKey(shownTab, run, null);
    writeAddress({ tab: shownTab, run });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows what's open, not the address it writes
  }, [waiting, shownTab, report.addressRun]);

  const model = useMemo(() => (map ? buildLinkMapModel(map) : null), [map]);
  const wanted = picked?.kind === "page" ? picked.url : null;
  // A page named by a link from elsewhere (the Brain spells pages without "www.") still selects.
  const sel = useMemo(() => (model && wanted ? findPage(model, wanted) : null), [model, wanted]);
  const path = useMemo(() => (model && sel ? pathFromHome(model, sel, scope) : null), [model, sel, scope]);
  const pathAll = useMemo(() => (model && sel && scope === "content" ? pathFromHome(model, sel, "all") : path), [model, sel, scope, path]);
  const showPath = !!sel && pathOf === sel;
  // What's picked as this crawl knows it. After a new crawl, a suggestion or anchor may be gone.
  const shown = useMemo<Picked | null>(() => {
    if (!map || !picked) return null;
    if (picked.kind === "page") return sel ? { kind: "page", url: sel } : null;
    if (picked.kind === "tip") return map.suggestions.includes(picked.tip) ? picked : null;
    return map.edges.some((e) => e.placement === "content" && e.anchor === picked.text) ? picked : null;
  }, [map, picked, sel]);
  const { crawls, crawlsProblem, retryCrawls } = useCrawls(report.demo ? null : site, runs);

  /** Picks something by name. On the map, the view goes to it. */
  const pick = useCallback((next: Picked | null) => {
    setPicked(next);
    if (next?.kind === "page") setJump((j) => ({ url: next.url, n: (j?.n ?? 0) + 1 }));
  }, []);
  const pickPage = useCallback((url: string) => pick({ kind: "page", url }), [pick]);
  const selectOnMap = useCallback((url: string | null) => setPicked(url ? { kind: "page", url } : null), []);
  const goTo = (next: TabKey) => {
    // Pages opened by a button apply once: coming back to the tab later starts it as usual.
    if (next !== "ailinker") {
      setSeedUrl(null);
      setLinkTarget(null);
    }
    setTab(next);
  };

  const newAudit = newOpen && (
    <NewAuditDialog properties={properties} defaultProp={(view === "report" ? site : null) ?? propertyUrl} onClose={() => setNewOpen(false)} onRun={startRun} />
  );
  const newButton = (
    <button type="button" onClick={() => setNewOpen(true)} className="rn-btn rn-btn-pri">
      <Plus aria-hidden /> New audit
    </button>
  );

  if (view === "gallery")
    return (
      <>
        <Frame
          title="Internal Links"
          subtitle="Map the internal links between your pages, find orphans, and get contextual link opportunities — one report per property."
          actions={newButton}
          inspector={
            narrow ? null : (
              <div className="flex flex-col gap-1.5 px-4 py-3 text-xs">
                <span className="text-[11px] text-ink2">Nothing selected</span>
                <h2 className="text-[14px] font-semibold leading-5">Page details</h2>
                <p className="text-ink2">Open a report, then select a page on the map or in a list to see its links and suggestions.</p>
              </div>
            )
          }
          inspectorLabel="Page details"
        >
          {runsProblem && (
            <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-line2 bg-panel px-4 py-2 text-xs">
              <StatusMark tone="bad" className="font-medium">
                Not loaded
              </StatusMark>
              <span className="min-w-0 flex-1 text-ink2 [overflow-wrap:anywhere]">{runsProblem.text}</span>
              {runsProblem.again && (
                <button type="button" onClick={() => void loadRuns()} className="rn-btn rn-btn-sm">
                  Try again
                </button>
              )}
            </div>
          )}
          {runs === null ? (
            // Not loaded yet, or couldn't be: never "Audit your first property", which would ask for a crawl again.
            runsProblem ? (
              <div className="flex flex-wrap gap-2">
                {newButton}
                <button type="button" onClick={openDemo} className="rn-btn">
                  View demo
                </button>
              </div>
            ) : (
              <div role="status" aria-label="Loading your audits" className="h-[132px] animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />
            )
          ) : runs.length > 0 ? (
            <>
              <h2 className="text-xs font-semibold">Audited properties · {runs.length}</h2>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3">
                {runs.map((r) => (
                  <li key={r.id} className="flex">
                    <RunCard
                      r={r}
                      active={propertyUrl != null && host(r.property) === host(propertyUrl)}
                      busy={crawling}
                      onOpen={() => {
                        openRun(r);
                        setTab("overview");
                        setView("report");
                      }}
                      onRefresh={() => startRun(r.property, r.source || "gsc")}
                    />
                  </li>
                ))}
                <li className="flex">
                  <button
                    type="button"
                    onClick={() => setNewOpen(true)}
                    className="flex min-h-[132px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-line2 text-xs font-medium text-ink2 hover:bg-raise hover:text-ink focus-visible:outline-2 focus-visible:outline-acc"
                  >
                    <Plus aria-hidden className="size-4" /> New audit
                  </button>
                </li>
              </ul>
              <button type="button" onClick={openDemo} className="rn-btn rn-btn-quiet -ml-3 self-start">
                Or explore the demo report
              </button>
            </>
          ) : (
            <div className="flex flex-col items-center gap-3 rounded-lg border border-line bg-panel px-5 py-14 text-center text-xs">
              <Network aria-hidden className="size-5 text-ink2" />
              <h2 className="text-[14px] font-semibold leading-5">Audit your first property</h2>
              <p className="max-w-[56ch] text-ink2">
                {"Crawl a site's pages to map its internal links, surface orphan pages, and get contextual link opportunities with suggested anchors."}
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {newButton}
                <button type="button" onClick={openDemo} className="rn-btn">
                  View demo
                </button>
              </div>
            </div>
          )}
        </Frame>
        {newAudit}
      </>
    );

  const stats = map?.stats;
  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : null;
  // The demo is never named after a site, and a crawl opened by its id has no name until it loads.
  const title = isDemo ? "Demo report" : site ? host(site) : map ? host(map.property) : report.problem ? "Saved crawl" : "Opening the report…";
  const ran = isDemo || report.unsaved ? null : (crawls.find((r) => (report.runId ? r.id === report.runId : true))?.source ?? null);
  const shownProblem = report.problem ?? crawlHere?.problem ?? null;
  const file = map ? exportOf(tab, map) : null;

  const totals = stats && (
    <dl aria-label="Totals" className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-line bg-line text-xs min-[1240px]:grid-cols-6">
      <Total label="Indexed pages" value={stats.indexedPages} />
      <Total label="Internal links" value={stats.contextualLinks} title="In page text" />
      <Total label="Orphan pages" value={stats.orphans} bad={stats.orphans > 0} />
      <Total label="Avg inlinks" value={stats.avgInlinks} />
      <Total label="Opportunities" value={stats.opportunities} />
      <Total label="Weakly linked" value={stats.weakPages} />
    </dl>
  );

  // A small window shows the details only once something is picked: they'd take a third of it.
  const details = map && model && (!narrow || shown) && (
    <LinkDetails
      map={map}
      model={model}
      picked={shown}
      onPick={pick}
      onMap={tab === "map"}
      onShowMap={() => {
        goTo("map");
        if (sel) pickPage(sel);
      }}
      scope={scope}
      onShowAllLinks={() => {
        setScope("all");
        if (tab !== "map") goTo("map");
      }}
      path={path}
      pathAll={pathAll}
      showPath={showPath}
      onTogglePath={() => setPathOf(showPath ? null : sel)}
      analyzing={!!sel && analyzing === sel}
      onAnalyze={(on) => setAnalyzing(on ? sel : null)}
      property={isDemo ? null : site}
      onLinkWithAi={openLinkTo}
      onAutoLink={openAutoLink}
      runs={crawls}
      runId={report.runId}
      onOpenRun={openRun}
      runsProblem={crawlsProblem}
      onRetryRuns={retryCrawls}
      source={ran ? SOURCE_LABEL[ran] : null}
    />
  );

  return (
    <>
      <PageTools
        views={tab === "map" && map ? MAP_VIEW_TOOLS : undefined}
        view={mapView}
        onView={setMapView}
        onExport={
          file
            ? () => {
                const { headers, rows } = file.getData();
                downloadCsv(file.name, headers, rows);
              }
            : undefined
        }
        exportLabel={file?.label}
        ask={
          stats &&
          `About the internal links of ${isDemo ? "the demo site" : title}: ${plural(stats.contextualLinks, "link")} in page text, ${plural(stats.orphans, "orphan page")} and ${plural(stats.weakPages, "weakly linked page")}. Which fixes should I make first?`
        }
      />
      <Frame
        title="Internal Links"
        meta={!map ? undefined : isDemo ? "Demo report" : `Crawled ${shortDate(map.generatedAt)}`}
        inspector={details || null}
        inspectorLabel="Details"
        tabs={
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setView("gallery");
                    void loadRuns();
                  }}
                  title="Every property you have audited"
                  className="rn-btn bg-panel hover:bg-raise"
                >
                  <ArrowLeft aria-hidden /> Properties
                </button>
                <span className="flex min-w-0 items-center gap-1.5 text-[14px] font-semibold">
                  {!isDemo && site && <SiteIcon site={site} />}
                  <span className="truncate">{title}</span>
                </span>
                {ran && (
                  <span className="rn-tag">
                    {ran === "gsc" && <BrandIcon name="google" size={14} showTitle={false} />}
                    {SOURCE_LABEL[ran]}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={source}
                  onChange={(e) => setSource(e.target.value as IlSource)}
                  disabled={crawling || !onRefresh}
                  aria-label="Which pages to crawl on refresh"
                  title="Which pages to crawl on refresh"
                  className="rn-in w-auto! border-line2! bg-panel! focus:border-acc! disabled:opacity-50"
                >
                  <option value="gsc">Indexed (Search Console)</option>
                  <option value="kb">Knowledge Base</option>
                  <option value="sitemap">Sitemap</option>
                </select>
                <button
                  type="button"
                  onClick={refresh}
                  disabled={crawling || !onRefresh}
                  title={crawling && !loading ? `Wait for the crawl of ${host(crawl!.site)} to finish` : "Re-crawl this property and update every report + the map"}
                  className="rn-btn rn-btn-pri"
                >
                  <RefreshCw aria-hidden className={loading ? "animate-spin motion-reduce:animate-none" : ""} /> {loading ? "Crawling…" : "Refresh"}
                </button>
              </div>
            </div>
            <div className="-m-0.5 overflow-x-auto p-0.5">
              <Segmented
                label="Report sections"
                options={TABS.map((t) => {
                  const n = t.key === "orphans" ? stats?.orphans : t.key === "opportunities" ? stats?.opportunities : 0;
                  return { value: t.key, label: n ? `${t.label} ${n.toLocaleString()}` : t.label };
                })}
                value={tab}
                onChange={goTo}
                className="max-w-none! *:shrink-0"
              />
            </div>
          </div>
        }
      >
        {loading && (
          <div role="status" className="flex flex-col gap-2 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
            <div className="flex items-center justify-between gap-3">
              <span className="font-medium">{progress?.phase ?? "Working…"}</span>
              {pct != null && <span className="text-ink2">{pct}%</span>}
            </div>
            <div role="progressbar" aria-label="Crawl progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} className="h-1.5 overflow-hidden rounded-full bg-line">
              <div className="h-full rounded-full bg-acc transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${pct ?? 8}%` }} />
            </div>
          </div>
        )}

        {crawl?.progress && !crawlHere && (
          <p role="status" className="rounded-lg border border-line bg-panel px-4 py-2 text-xs text-ink2">
            Still crawling {host(crawl.site)}: {crawl.progress.phase}. Its report is under Properties once it&rsquo;s done.
          </p>
        )}

        {shownProblem && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-line2 bg-panel px-4 py-2 text-xs">
            <StatusMark tone="bad" className="font-medium">
              {report.problem ? "Not opened" : "Failed"}
            </StatusMark>
            <span className="min-w-0 flex-1 text-ink2 [overflow-wrap:anywhere]">{shownProblem.text}</span>
            {shownProblem.again && (
              <button type="button" onClick={report.problem ? retryOpen : refresh} disabled={!report.problem && crawling} className="rn-btn rn-btn-sm">
                Try again
              </button>
            )}
          </div>
        )}

        {report.unsaved && map && (
          <div role="status" className="flex flex-wrap items-center gap-2.5 rounded-lg border border-line2 bg-panel px-4 py-2 text-xs">
            <StatusMark tone={report.unsaved === "no" ? "bad" : "mid"} className="font-medium">
              {report.unsaved === "no" ? "Not saved" : "Maybe not saved"}
            </StatusMark>
            <span className="min-w-0 flex-[1_1_320px] text-ink2">
              {report.unsaved === "no"
                ? "This crawl couldn't be saved, so it's only on this screen: it isn't under Properties, and reloading the page won't show it. Refresh to crawl again."
                : "This crawl may not have been saved. If it wasn't, it isn't under Properties and reloading the page won't show it."}
            </span>
          </div>
        )}

        {map && isDemo && (
          <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-line2 bg-panel px-4 py-2 text-xs">
            <span className="rn-tag">Demo</span>
            {site && !report.demo ? (
              <span className="min-w-0 flex-[1_1_320px] text-ink2">
                {host(site)} hasn&rsquo;t been crawled yet, so this is the demo report with sample data, not {host(site)}&rsquo;s. Press{" "}
                <strong className="font-semibold text-ink">Refresh</strong> to crawl it.
              </span>
            ) : (
              <span className="min-w-0 flex-[1_1_320px] text-ink2">
                Sample data. Click <strong className="font-semibold text-ink">Properties → New audit</strong> to analyze your own site (sitemap, Knowledge Base, or Search Console).
              </span>
            )}
          </div>
        )}

        {!map || !model ? (
          shownProblem ? null : (
            <div role="status" aria-label="Loading the report" className="flex flex-col gap-3">
              <div className="h-9 animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />
              <div className="h-96 animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />
            </div>
          )
        ) : (
          <>
            {tab !== "map" && totals}
            {tab === "overview" && <OverviewTab map={map} picked={shown} onPick={pick} onGo={goTo} />}
            {tab === "map" && (
              <LinkMapView
                map={map}
                model={model}
                view={mapView}
                wanted={wanted}
                sel={sel}
                onSelect={selectOnMap}
                jump={jump}
                onFocus={pickPage}
                scope={scope}
                setScope={setScope}
                path={path}
                showPath={showPath}
                onRefresh={onRefresh}
                refreshing={loading}
                onOpenPages={() => goTo("pages")}
                top={totals}
              />
            )}
            {tab === "pages" && (
              <PagesTab
                map={map}
                picked={shown}
                onPick={pick}
                onAutoLink={openAutoLink}
                onAnalyze={(url) => {
                  pickPage(url);
                  setAnalyzing(url);
                }}
                onRefresh={onRefresh}
                refreshing={loading}
              />
            )}
            {tab === "orphans" && <OrphansTab map={map} picked={shown} onPick={pick} onRefresh={onRefresh} refreshing={loading} onAiLink={openLinkTo} />}
            {tab === "opportunities" && <OpportunitiesTab map={map} picked={shown} onPick={pick} />}
            {tab === "anchors" && <AnchorsTab map={map} picked={shown} onPick={pick} />}
            {tab === "ailinker" && (
              <AutoLinker
                property={isDemo ? null : site}
                demo={isDemo}
                orphans={map.pages.filter((p) => p.isOrphan).map((p) => ({ url: p.url, title: p.title }))}
                seedUrl={seedUrl}
                target={linkTarget}
                pages={map.pages.map((p) => ({ url: p.url, title: p.title }))}
                hints={map.suggestions.filter((s) => s.direction === "inlink")}
              />
            )}
          </>
        )}
      </Frame>
      {newAudit}
    </>
  );
}

function Total({ label, value, title, bad = false }: { label: string; value: number; title?: string; bad?: boolean }) {
  return (
    <div title={title} className="flex min-h-9 items-center justify-between gap-2 bg-panel px-3 py-1">
      <dt className="text-[11px] text-ink2">{bad ? <StatusMark tone="bad">{label}</StatusMark> : label}</dt>
      <dd className="text-[15px] font-semibold text-ink">{value.toLocaleString()}</dd>
    </div>
  );
}

function RunCard({ r, active, busy, onOpen, onRefresh }: { r: IlRun; active: boolean; busy: boolean; onOpen: () => void; onRefresh: () => void }) {
  const site = host(r.property);
  const figures: [label: string, value: number][] = [["pages", r.pages], ["orphans", r.orphans], ["opportunities", r.opportunities]];
  return (
    <section aria-label={site} className={`flex min-w-0 flex-1 flex-col rounded-lg border bg-panel text-xs ${active ? "border-acc" : "border-line"}`}>
      <div className="flex flex-1 flex-col gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <h3 className="flex min-w-0 items-center gap-1.5 text-[14px] font-semibold leading-5">
            <SiteIcon site={r.property} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{site}</span>
          </h3>
          <span className="rn-tag">
            {r.source === "gsc" && <BrandIcon name="google" size={14} showTitle={false} />}
            {SOURCE_LABEL[r.source] ?? r.source}
          </span>
        </div>
        <dl className="grid grid-cols-3 gap-2">
          {figures.map(([label, value]) => (
            <div key={label} className="flex flex-col-reverse">
              <dt className="truncate text-[11px] text-ink2">{label}</dt>
              <dd className="text-[20px] font-semibold leading-6">{value.toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line py-2 pl-4 pr-2">
        <span className="text-[11px] text-ink2" title={new Date(r.createdAt).toLocaleString()}>
          Audited {shortDate(r.createdAt)}
        </span>
        <span className="flex gap-1.5">
          <button type="button" onClick={onRefresh} disabled={busy} title={`Re-crawl ${site}`} className="rn-btn rn-btn-quiet rn-btn-sm">
            Refresh
          </button>
          <button type="button" onClick={onOpen} title={`Open the ${site} report`} className="rn-btn rn-btn-sm">
            Open
          </button>
        </span>
      </div>
    </section>
  );
}
