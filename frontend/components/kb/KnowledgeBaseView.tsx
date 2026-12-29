"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  Clock,
  ExternalLink,
  LayoutDashboard,
  ListTree,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Table2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { RowActions, type RowActionItem } from "@/components/actions/RowActions";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { useProperty } from "@/components/providers/PropertyProvider";
import { NotUpdated } from "@/components/data/NotUpdated";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site, SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { askRoute, postJson, type Problem } from "@/lib/gsc/ask";
import { timeAgo } from "@/lib/gsc/hooks";
import { noteSiteError } from "@/lib/siteData";
import { KbMap, KbTable, KbTree, count } from "./KbViews";
import { sectionsOf } from "./sections";
import type { KbHit, KbJob, KbPage, KbPropertySummary, KbSummary, KbSyncOptions } from "./types";
import { useModal } from "./useModal";

/**
 * /kb — a gallery of per-property RAG indexes, and a detail screen to build,
 * inspect, test and clear one. The open one is in the address (?kb=), so the page's tab opens it
 * again. Only a connected property, or one that already has an index, can be opened that way.
 *
 * Building is a polled background job (POST /api/kb/sync returns a jobId that is
 * then polled every 1.5s) because crawling + embedding a whole site runs for
 * minutes. The poll interval is cleared on unmount and whenever a job settles.
 */

export type { KbHit, KbJob, KbPage, KbPropertySummary, KbSummary, KbSyncOptions } from "./types";

/** No embeddings key: said plainly, never blocking. */
const KEYWORD_ONLY = "Keyword search only — add an OpenAI or OpenRouter key for meaning-based search.";

const propLabel = (property: string): string =>
  property
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/**
 * Whether a knowledge-base URL is on the property's own site. Added sources can be anybody's
 * pages, and their words are marked third-party in notes (see components/actions/rowActions.ts).
 */
const onSite = (url: string, property: string): boolean => {
  const site = propLabel(property).split("/")[0].replace(/^www\./, "").toLowerCase();
  const host = hostOf(url).toLowerCase();
  return !!site && (host === site || host.endsWith(`.${site}`));
};

const compact = (n: number): string => (n > 9999 ? `${Math.round(n / 1000)}k` : n.toLocaleString());
/** "1 passage" / "3 passages". */
const passages = (n: number): string => `${n.toLocaleString()} ${n === 1 ? "passage" : "passages"}`;

const CARD = "rounded-lg border border-line bg-panel";
const NOTICE = "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/** Something that didn't work, in the page's notice style. */
function Failed({ word, problem, onRetry }: { word: string; problem: Problem | null; onRetry?: () => void }) {
  if (!problem) return null;
  return (
    <div role="alert" className={NOTICE}>
      <StatusMark tone="bad" className="font-medium">
        {word}
      </StatusMark>
      <span className="min-w-60 flex-1 text-ink2 [overflow-wrap:anywhere]">{problem.text}</span>
      {onRetry && problem.again && (
        <button type="button" onClick={onRetry} className="rn-btn rn-btn-sm">
          <RefreshCw aria-hidden /> Try again
        </button>
      )}
    </div>
  );
}

/** Opens a knowledge base, or goes back to all of them. Back in the browser works too. */
function showKb(property: string | null) {
  const url = new URL(window.location.href);
  url.search = "";
  if (property) url.searchParams.set("kb", property);
  window.history.pushState(null, "", url.pathname + url.search);
}

export function KnowledgeBaseView() {
  const { properties, selected, loading: propertiesLoading } = useProperty();
  const wanted = useSearchParams().get("kb");
  const [bases, setBases] = useState<KbPropertySummary[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [configured, setConfigured] = useState(true);
  const [semantic, setSemantic] = useState(true);
  /** What "New knowledge base" says when it can't open one. */
  const [hint, setHint] = useState(false);

  const nameFor = useCallback(
    (property: string) => properties.find((p) => p.siteUrl === property)?.displayName ?? propLabel(property),
    [properties],
  );

  const load = useCallback(async () => {
    const { data, problem: failed } = await askRoute<{ properties: KbPropertySummary[]; configured: boolean; semantic?: boolean }>(
      "/api/kb/properties",
      "Your knowledge bases couldn't be loaded. Nothing was changed.",
      { valid: (json) => Array.isArray(json.properties) },
    );
    setProblem(failed ?? null);
    if (!data) return;
    setBases(data.properties);
    setConfigured(data.configured);
    setSemantic(data.semantic ?? true);
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  const known = !!wanted && (properties.some((p) => p.siteUrl === wanted) || !!bases?.some((b) => b.property === wanted));
  if (wanted && known)
    return (
      <KnowledgeBaseDetail
        key={wanted}
        property={wanted}
        name={nameFor(wanted)}
        onBack={() => {
          showKb(null);
          void load();
        }}
      />
    );
  // An address can name any site. Wait for both lists before deciding it isn't one of the user's.
  const waiting = (bases === null && !problem) || (!!wanted && propertiesLoading);

  const create = () => {
    if (selected && !bases?.some((b) => b.property === selected.siteUrl)) showKb(selected.siteUrl);
    else setHint(true);
  };

  return (
    <>
      <PageTools ask="What does my Knowledge Base cover, and what's missing from it?" />
      <Frame
        title="Knowledge Base"
        subtitle="A per-site RAG index your AI chat and tools ground answers on. Build one per property."
        actions={
          <button type="button" onClick={create} disabled={waiting || propertiesLoading || !bases} className="rn-btn rn-btn-pri">
            <Plus aria-hidden /> New knowledge base
          </button>
        }
      >
        {hint && (
          <div role="status" className={`${NOTICE} !py-1.5 !pr-1.5`}>
            <p className="min-w-60 flex-1">
              {selected ? (
                <>
                  <SiteIcon site={selected.siteUrl} size={14} className="mr-1" />
                  {`${nameFor(selected.siteUrl)} already has a knowledge base. To build one for another property, choose it in the property picker at the top of the sidebar.`}
                </>
              ) : (
                <>
                  No properties connected. Connect one under{" "}
                  <Link href="/properties" className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
                    Properties
                  </Link>
                  .
                </>
              )}
            </p>
            <button type="button" onClick={() => setHint(false)} aria-label="Close this message" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
              <X aria-hidden />
            </button>
          </div>
        )}

        {!configured && (
          <p className={NOTICE}>
            <StatusMark tone="bad">No database</StatusMark>
            <span className="text-ink2">
              Needs Postgres. Run <code className="rounded-[4px] bg-line px-1.5 py-0.5 font-mono text-[11px] text-ink">npm run db:setup</code>.
            </span>
          </p>
        )}
        {configured && !semantic && <KeywordOnlyNote />}
        {bases ? <NotUpdated problem={problem} onRetry={() => void load()} /> : <Failed word="Not loaded" problem={problem} onRetry={() => void load()} />}

        {waiting ? (
          <Loading />
        ) : !bases ? null : bases.length === 0 ? (
          <div className={`${CARD} flex flex-col items-center gap-2.5 px-5 py-14 text-center text-xs text-ink2`}>
            <BookOpen aria-hidden className="size-7 text-ink3" />
            <p className="max-w-[52ch]">
              No knowledge bases yet. Click <b className="font-semibold text-ink">New knowledge base</b>
              {" to crawl this property's pages into a searchable RAG index."}
            </p>
          </div>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(270px,100%),1fr))] gap-3">
            {bases.map((b) => (
              <li key={b.property}>
                <button
                  type="button"
                  onClick={() => showKb(b.property)}
                  className={`flex w-full cursor-pointer flex-col gap-3 rounded-lg border border-line bg-panel p-4 text-left text-xs hover:border-ink3 ${FOCUS}`}
                >
                  <span className="flex w-full items-center justify-between gap-2">
                    <Site site={propLabel(b.property)} size={18} className="text-[13px] leading-5 font-semibold text-ink">
                      {nameFor(b.property)}
                    </Site>
                    <ChevronRight aria-hidden className="size-3.5 shrink-0 text-ink2" />
                  </span>
                  <span className="grid w-full grid-cols-3 gap-2">
                    {(
                      [
                        [b.pages.toLocaleString(), "pages"],
                        [b.chunks.toLocaleString(), "chunks"],
                        [compact(b.tokens), "tokens"],
                      ] as const
                    ).map(([value, label]) => (
                      <span key={label}>
                        <span className="block text-[20px] leading-[26px] font-semibold text-ink tabular-nums">{value}</span>
                        <span className="block text-[11px] text-ink2">{label}</span>
                      </span>
                    ))}
                  </span>
                  <span className="flex w-full items-center gap-1.5 border-t border-line pt-2.5 text-[11px] text-ink2">
                    <Clock aria-hidden className="size-3" /> synced {b.lastSync ? timeAgo(b.lastSync) : "never"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Frame>
    </>
  );
}

function Loading() {
  return (
    <p role="status" className="flex items-center justify-center gap-2 py-12 text-xs text-ink2">
      <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> Loading…
    </p>
  );
}

const NO_PAGES: KbPage[] = [];

const PAGE_SORT: SortColumns<KbPage> = {
  page: (p) => p.title || hostOf(p.url),
  chunks: (p) => p.chunkCount,
  words: (p) => p.wordCount,
  fetched: (p) => p.fetchedAt || null,
};

/** The info line for a knowledge base without an embeddings key: it works, by keywords alone. */
function KeywordOnlyNote({ unembedded = 0 }: { unembedded?: number }) {
  return (
    <p className={NOTICE}>
      <StatusMark tone="off">Keyword search</StatusMark>
      <span className="min-w-60 flex-1 text-ink2">
        {KEYWORD_ONLY}
        {unembedded > 0 && ` ${passages(unembedded)} ${unembedded === 1 ? "is" : "are"} indexed for keyword search.`}
      </span>
      <Link href="/settings/keys" prefetch={false} className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
        Add a key
      </Link>
    </p>
  );
}

const KB_VIEWS = ["pages", "map", "tree"] as const;
type KbView = (typeof KB_VIEWS)[number];
const KB_VIEW_TOOLS: PageView<KbView>[] = [
  { value: "pages", label: "Pages", icon: Table2 },
  { value: "map", label: "Map", icon: LayoutDashboard },
  { value: "tree", label: "Tree", icon: ListTree },
];

function KnowledgeBaseDetail({ property, name, onBack }: { property: string; name: string; onBack: () => void }) {
  const [summary, setSummary] = useState<KbSummary | null>(null);
  const [pages, setPages] = useState<KbPage[] | null>(null);
  const [job, setJob] = useState<KbJob | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<KbHit[] | null>(null);
  /** The question the current hits answer — the box may have been edited since. */
  const [searched, setSearched] = useState("");
  const [searching, setSearching] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  /** A sync waiting for the user's yes: it spends the embeddings key. */
  const [ask, setAsk] = useState<KbSyncOptions | null>(null);
  /** "keyword": the last search matched by words alone (no embeddings key), so there is no % to show. */
  const [searchMode, setSearchMode] = useState<"hybrid" | "keyword">("hybrid");
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const [view, setView] = useViewParam(KB_VIEWS, "pages");
  const narrow = useNarrow();
  /** The name of the section being looked at. */
  const [zoom, setZoom] = useState<string | null>(null);
  /** What the details panel shows: a page, or one of the search's passages. */
  const [picked, setPicked] = useState<{ page: string } | { hit: number } | null>(null);
  /** Clear is waiting for the user's yes, or running. */
  const [clearing, setClearing] = useState<"ask" | "busy" | null>(null);
  /** Why the index, or part of it, couldn't be loaded. */
  const [loadProblem, setLoadProblem] = useState<Problem | null>(null);
  /** Why a sync, a clear or a search didn't happen. A refused one never looks like it's running, done or empty. */
  const [failed, setFailed] = useState<{ word: string; problem: Problem; retry?: () => void } | null>(null);
  const [searchProblem, setSearchProblem] = useState<Problem | null>(null);
  /** A sync is being asked for: it isn't running until it has an id. */
  const [starting, setStarting] = useState(false);
  const alive = useRef(true);

  const all = pages ?? NO_PAGES;
  const sections = useMemo(() => sectionsOf(all, property), [all, property]);
  const section = sections.find((x) => x.name === zoom) ?? null;
  const pageSort = useTableSort(section?.pages ?? all, PAGE_SORT);

  const load = useCallback(async () => {
    const [s, p] = await Promise.all([
      askRoute<KbSummary>(`/api/kb?property=${encodeURIComponent(property)}`, "This knowledge base couldn't be loaded. Nothing was changed.", {
        valid: (json) => typeof json.pages === "number",
      }),
      askRoute<{ pages: KbPage[] }>(`/api/kb/pages?property=${encodeURIComponent(property)}`, "Its pages couldn't be loaded. Nothing was changed.", {
        valid: (json) => Array.isArray(json.pages),
      }),
    ]);
    // What did load is shown, and what didn't keeps its last answer.
    if (s.data) setSummary(s.data);
    if (p.data) setPages(p.data.pages);
    noteSiteError(s.problem?.code, property);
    setLoadProblem(s.problem ?? p.problem ?? null);
  }, [property]);

  useEffect(() => {
    alive.current = true;
    queueMicrotask(() => void load());
    return () => {
      alive.current = false;
      if (poll.current) clearInterval(poll.current);
    };
  }, [load]);

  const running = job?.status === "running";

  const startSync = async (opts: KbSyncOptions = {}) => {
    if (running || starting) return;
    setFailed(null);
    setStarting(true);
    const { data, problem } = await askRoute<{ jobId: string }>("/api/kb/sync", "That sync didn't start. Try again.", {
      ...postJson({ property, ...opts }),
      valid: (json) => typeof json.jobId === "string" && !!json.jobId,
    });
    if (!alive.current) return;
    setStarting(false);
    if (problem) {
      noteSiteError(problem.code, property);
      // Try again goes through requestSync, so a sync that spends the embeddings key asks again.
      setFailed({ word: "Not started", problem, retry: () => requestSync(opts) });
      return;
    }
    const { jobId } = data;
    const begun: KbJob = { id: jobId, status: "running", phase: "Starting", done: 0, total: 0, property, startedAt: Date.now() };
    setJob(begun);
    if (poll.current) clearInterval(poll.current);
    const stop = (end: KbJob) => {
      clearInterval(timer);
      setJob(end);
      void load();
    };
    let missed = 0;
    const timer = setInterval(async () => {
      const next = await askRoute<KbJob>(`/api/kb/sync?jobId=${encodeURIComponent(jobId)}`, "", {
        valid: (json) => json.status === "running" || json.status === "done" || json.status === "error",
      });
      // Another sync has started, or this page has gone.
      if (!alive.current || poll.current !== timer) return;
      if (next.data) {
        missed = 0;
        if (next.data.status === "running") setJob(next.data);
        else stop(next.data);
      } else if (next.problem.code === "not_found") {
        stop({ ...begun, status: "error", phase: "Stopped", error: "The app no longer has this sync. It may have restarted before it finished. Start it again." });
      } else if (++missed === 4) {
        stop({ ...begun, status: "error", phase: "Can't tell", error: "The app stopped answering, so this page can't tell whether the sync finished." });
      }
    }, 1500);
    poll.current = timer;
  };

  /** With an embeddings key a sync spends it: ask first. Without one it spends nothing (keyword search only). */
  const requestSync = (opts: KbSyncOptions = {}) => {
    if (running || starting) return;
    if (summary?.semantic) setAsk(opts);
    else void startSync(opts);
  };

  const clearAll = async () => {
    if (running) return;
    setClearing("busy");
    setFailed(null);
    const { problem } = await askRoute(`/api/kb?property=${encodeURIComponent(property)}`, "The knowledge base wasn't cleared. Try again.", { method: "DELETE" });
    if (!alive.current) return;
    setClearing(null);
    if (problem) {
      noteSiteError(problem.code, property);
      // Clear asks first every time, so trying again starts with that.
      setFailed({ word: "Not cleared", problem, retry: () => setClearing("ask") });
      return;
    }
    setHits(null);
    setPicked(null);
    setZoom(null);
    void load();
  };

  const runSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setSearchProblem(null);
    const { data, problem } = await askRoute<{ hits: KbHit[]; mode?: "hybrid" | "keyword" }>("/api/kb/search", "The search didn't work, so this doesn't mean there are no matches. Try again.", {
      ...postJson({ property, query: q }),
      valid: (json) => Array.isArray(json.hits),
    });
    if (!alive.current) return;
    setSearching(false);
    if (problem) {
      // No list at all: an empty one, or the last search's, would look like this one's answer.
      noteSiteError(problem.code, property);
      setSearchProblem(problem);
      setHits(null);
      setPicked(null);
      return;
    }
    setHits(data.hits);
    setSearchMode(data.mode ?? "hybrid");
    setSearched(q);
    setPicked(data.hits.length ? { hit: 0 } : null);
  };

  const isEmpty = summary && summary.pages === 0;

  const matchOf = (h: KbHit): string => (searchMode === "keyword" || !h.similarity ? "keyword match" : `${(h.similarity * 100).toFixed(0)}%`);
  const hitItem = (h: KbHit): RowActionItem => ({
    source: "Knowledge base",
    title: h.headingPath || hostOf(h.url),
    fields: [
      ["Search", searched],
      ["Match", matchOf(h)],
    ],
    text: h.content,
    url: h.url,
    thirdParty: !onSite(h.url, property),
  });
  const pageItem = (p: KbPage): RowActionItem => ({
    source: "Knowledge base",
    title: p.title || hostOf(p.url),
    fields: [
      ["Chunks", p.chunkCount],
      ["Words", p.wordCount.toLocaleString()],
      ["Fetched", p.fetchedAt ? new Date(p.fetchedAt).toLocaleDateString() : null],
    ],
    url: p.url,
    thirdParty: !onSite(p.url, property),
  });

  const hit = picked && "hit" in picked ? (hits?.[picked.hit] ?? null) : null;
  // Beside the page there's always something to show; below it, only once it's picked.
  const page = hit
    ? null
    : ((picked && "page" in picked ? all.find((p) => p.url === picked.page) : undefined) ?? (narrow ? null : (pageSort.rows[0] ?? null)));
  const views = {
    sections,
    zoom: section,
    onZoom: setZoom,
    on: hit?.url ?? page?.url ?? null,
    onPick: (p: KbPage) => setPicked({ page: p.url }),
    hitsOn: (url: string) => hits?.filter((h) => h.url === url).length ?? 0,
  };
  const stats: [string, string][] = [
    ["Pages", summary ? summary.pages.toLocaleString() : "—"],
    ["Chunks", summary ? summary.chunks.toLocaleString() : "—"],
    ["Tokens", summary ? compact(summary.tokens) : "—"],
    ["Last sync", summary ? (summary.lastSync ? timeAgo(summary.lastSync) : "never") : "—"],
  ];
  const locked = running || starting || !(summary?.configured ?? true);

  return (
    <>
      <PageTools
        views={all.length ? KB_VIEW_TOOLS : undefined}
        view={view}
        onView={setView}
        ask={`What does the Knowledge Base for ${name} cover, and what's missing from it?`}
      />
      <Frame
        flush
        title={
          <Site site={propLabel(property)} size={18}>
            {name}
          </Site>
        }
        subtitle={
          <button type="button" onClick={onBack} className={`flex cursor-pointer items-center gap-1 rounded-sm hover:text-ink ${FOCUS}`}>
            <ArrowLeft aria-hidden className="size-3.5" /> All knowledge bases
          </button>
        }
        // What Search Console calls it, when that says more than its name does.
        meta={propLabel(property) === name ? undefined : propLabel(property)}
        actions={
          <>
            {summary && !isEmpty && (
              <button type="button" aria-haspopup="dialog" onClick={() => setClearing("ask")} disabled={running} className="rn-btn text-danger">
                <Trash2 aria-hidden /> Clear
              </button>
            )}
            <button type="button" aria-haspopup="dialog" onClick={() => setSourcesOpen(true)} disabled={locked} className="rn-btn">
              <Plus aria-hidden /> Add sources
            </button>
            <button type="button" onClick={() => requestSync({ force: false })} disabled={locked} aria-busy={running || starting || undefined} className="rn-btn rn-btn-pri">
              {running || starting ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <RefreshCw aria-hidden />}
              {running ? "Indexing…" : starting ? "Starting…" : isEmpty ? "Build knowledge base" : "Refresh"}
            </button>
          </>
        }
        inspector={
          hit ? (
            <HitDetails hit={hit} match={matchOf(hit)} searched={searched} item={() => hitItem(hit)} onClose={narrow ? () => setPicked(null) : undefined} />
          ) : page ? (
            <PageDetails page={page} thirdParty={!onSite(page.url, property)} item={() => pageItem(page)} onClose={narrow ? () => setPicked(null) : undefined} />
          ) : null
        }
        inspectorLabel={hit ? "Selected passage" : "Selected page"}
      >
        {/* The list fills the window. In a small one it keeps a usable height, and this area scrolls. */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-(--tools-room) [&>*]:shrink-0">
          {summary?.configured === false && (
            <p className={NOTICE}>
              <StatusMark tone="bad">No database</StatusMark>
              <span className="text-ink2">
                Needs Postgres. Run <code className="rounded-[4px] bg-line px-1.5 py-0.5 font-mono text-[11px] text-ink">npm run db:setup</code>.
              </span>
            </p>
          )}
          {summary?.semantic === false && <KeywordOnlyNote unembedded={summary.unembedded} />}
          {summary?.semantic && (summary.unembedded ?? 0) > 0 && (
            <p className={NOTICE}>
              <StatusMark tone="mid">Waiting</StatusMark>
              <span className="min-w-60 flex-1 text-ink2">
                {/* Indexed with no key, or by the scheduled refresh, which never spends the key (/api/cron). */}
                {passages(summary.unembedded ?? 0)} {summary.unembedded === 1 ? "waits" : "wait"} for meaning-based search and{" "}
                {summary.unembedded === 1 ? "is" : "are"} found by keywords until then. {isEmpty ? "Build" : "Refresh"} adds it (it asks first: it
                uses your {summary.embeddingsVia ?? "embeddings"} key).
              </span>
            </p>
          )}

          <dl className="grid grid-cols-4 gap-px overflow-hidden rounded-lg border border-line bg-line text-xs">
            {stats.map(([label, value]) => (
              <div key={label} className="bg-panel px-3.5 py-2">
                <dt className="text-[11px] text-ink2">{label}</dt>
                <dd className="truncate text-[16px] leading-[22px] font-semibold text-ink tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>

          {summary && pages ? <NotUpdated problem={loadProblem} onRetry={() => void load()} /> : <Failed word="Not loaded" problem={loadProblem} onRetry={() => void load()} />}
          <Failed word={failed?.word ?? ""} problem={failed?.problem ?? null} onRetry={failed?.retry} />
          {job && <JobStatus job={job} />}

          <section aria-label="Test retrieval" className={`${CARD} text-xs`}>
            <div className="flex items-end gap-2 px-4 pt-2.5 pb-3">
              <label className="rn-label min-w-0 flex-1">
                Test retrieval
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void runSearch()}
                  placeholder="Ask something this site's pages would answer…"
                  className="rn-in"
                />
              </label>
              <button type="button" onClick={() => void runSearch()} disabled={searching || !query.trim()} aria-busy={searching || undefined} className="rn-btn">
                {searching ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Search aria-hidden />} Search
              </button>
            </div>
            {searchProblem && (
              <div className="px-4 pb-3">
                <Failed word="Not searched" problem={searchProblem} onRetry={() => void runSearch()} />
              </div>
            )}
            {hits &&
              (hits.length === 0 ? (
                <p role="status" className="border-t border-line px-4 py-5 text-center text-ink2">
                  No matches. Build the knowledge base first, or try different wording.
                </p>
              ) : (
                <ul aria-label="Passages found" className="max-h-[230px] overflow-y-auto border-t border-line">
                  {hits.map((h, i) => {
                    const on = !!hit && hit === h;
                    return (
                      <li key={i} className={`group flex flex-col gap-0.5 border-t border-line px-4 pt-1.5 pb-2.5 first:border-t-0 ${on ? "bg-tint" : ""}`}>
                        <div className="flex items-center gap-2">
                          <a
                            href={h.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={h.url}
                            className={`flex shrink-0 items-center gap-1.5 rounded-sm font-medium text-ink hover:text-acc-ink ${FOCUS}`}
                          >
                            <SiteIcon site={h.url} size={14} />
                            {hostOf(h.url)} <ExternalLink aria-hidden className="size-3" />
                          </a>
                          <button
                            type="button"
                            aria-pressed={on}
                            onClick={() => setPicked({ hit: i })}
                            className={`min-w-0 flex-1 cursor-pointer truncate rounded-sm py-1 text-left text-ink2 hover:text-acc-ink ${FOCUS}`}
                          >
                            {h.headingPath || "Passage"}
                          </button>
                          <span className="rn-tag shrink-0 tabular-nums">{matchOf(h)}</span>
                          <RowActions className="-mr-1.5 shrink-0" item={() => hitItem(h)} />
                        </div>
                        {/* Any website can be a source, so its words never make the app contact another one. */}
                        <p className="line-clamp-2 leading-[18px] text-ink2">
                          <SiteText untrusted>{h.content}</SiteText>
                        </p>
                      </li>
                    );
                  })}
                </ul>
              ))}
          </section>

          {/* The other views go above the table, which stays: picking a page or section in one picks it in both. */}
          {all.length > 0 && view !== "pages" && (
            <section aria-label={view === "map" ? "What it knows" : "Site tree"} className={`${CARD} flex h-[340px] flex-col overflow-hidden text-xs`}>
              {view === "map" ? <KbMap {...views} /> : <KbTree {...views} site={propLabel(property)} />}
            </section>
          )}

          <section aria-label="Indexed pages" className={`${CARD} flex min-h-[260px] !shrink grow basis-0 flex-col overflow-hidden text-xs`}>
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-line py-1.5 pr-2 pl-4">
              <h2 className="font-semibold text-ink">
                Indexed pages
                {pages && (
                  <span className="pl-2 font-normal text-ink2">
                    {(section ? section.pages : all).length.toLocaleString()} URL{(section ? section.pages : all).length === 1 ? "" : "s"}
                    {pageSort.key ? "" : " · newest first"}
                  </span>
                )}
              </h2>
              {sections.length > 1 && (
                <label className="flex items-center gap-2 text-[11px] text-ink2">
                  Section
                  <select value={section?.name ?? ""} onChange={(e) => setZoom(e.target.value || null)} className="rn-in !min-h-7 w-52 !py-1">
                    <option value="">All sections ({all.length.toLocaleString()})</option>
                    {sections.map((x) => (
                      <option key={x.name} value={x.name}>
                        {x.name} ({x.pages.length.toLocaleString()})
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {pages === null && loadProblem ? (
              <p className="px-4 py-12 text-center text-ink2">{"This knowledge base's pages couldn't be loaded."}</p>
            ) : pages === null ? (
              <Loading />
            ) : pages.length === 0 ? (
              <p className="px-4 py-12 text-center text-ink2">
                No pages indexed yet — click <b className="font-semibold text-ink">{isEmpty ? "Build knowledge base" : "Refresh"}</b>.
              </p>
            ) : (
              <KbTable sort={pageSort} on={views.on} onPick={views.onPick} hitsOn={views.hitsOn} item={pageItem} />
            )}
          </section>
        </div>
      </Frame>

      {sourcesOpen && (
        <AddSourcesModal
          onClose={() => setSourcesOpen(false)}
          onBuild={(opts) => {
            setSourcesOpen(false);
            requestSync(opts);
          }}
        />
      )}

      {ask && (
        <ConfirmDialog
          title={`${ask.force ? "Re-index" : isEmpty ? "Build" : "Refresh"} the knowledge base of ${name}?`}
          tone="primary"
          confirmLabel={isEmpty ? "Build" : "Refresh"}
          detail={
            <>
              Uses your {summary?.embeddingsVia ?? "embeddings"} key for embeddings (meaning-based search): each new or changed page is embedded
              {(summary?.unembedded ?? 0) > 0 ? `, plus the ${passages(summary?.unembedded ?? 0)} indexed for keyword search only` : ""}.
              Unchanged pages are skipped.
            </>
          }
          onConfirm={() => {
            const opts = ask;
            setAsk(null);
            void startSync(opts);
          }}
          onCancel={() => setAsk(null)}
        />
      )}

      {clearing && (
        <ConfirmDialog
          title={`Delete the entire knowledge base for ${name}?`}
          detail={`This removes all ${count(summary?.pages ?? 0, "indexed page")} and ${count(summary?.chunks ?? 0, "chunk")}, including pages from sources you added. AI chat and tools can't use them any more. The pages on your website aren't touched. This can't be undone, but you can build it again.`}
          busy={clearing === "busy"}
          onConfirm={() => void clearAll()}
          onCancel={() => setClearing(null)}
        />
      )}
    </>
  );
}

function JobStatus({ job }: { job: KbJob }) {
  const running = job.status === "running";
  const pct = Math.min(100, Math.round((job.done / Math.max(1, job.total)) * 100));
  return (
    <section role="status" aria-label="Sync" className={`${CARD} px-4 py-2.5 text-xs`}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {running ? (
          <span className="flex items-center gap-1.5 font-semibold text-ink">
            <LoaderCircle aria-hidden className="size-3.5 animate-spin text-acc-ink motion-reduce:animate-none" /> {job.phase}
          </span>
        ) : (
          <StatusMark tone={job.status === "error" ? "bad" : "ok"} className="font-semibold text-ink">
            {job.phase}
          </StatusMark>
        )}
        {job.total > 0 && (
          <span className="text-ink2 tabular-nums">
            {job.done} / {job.total}
          </span>
        )}
        {job.status === "done" && job.result && (
          <span className="text-ink2">
            +{job.result.added} new · {job.result.updated} updated · {job.result.skipped} unchanged · {job.result.removed} removed ·{" "}
            {job.result.chunks} chunks
            {job.result.search === "keyword" ? " · keyword search only" : job.result.embedded ? ` · ${job.result.embedded} given meaning-based search` : ""}
          </span>
        )}
        {job.error && <span className="text-danger">{job.error}</span>}
      </div>
      {running && job.total > 0 && (
        <div role="progressbar" aria-label={job.phase} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="mt-2 h-1.5 overflow-hidden rounded-sm bg-line">
          <div className="h-full rounded-r-sm bg-acc transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
        </div>
      )}
      {job.status === "done" && job.result?.embedError && (
        <p className="mt-1.5">
          <StatusMark tone="mid" wrap>
            Your embeddings key was refused, so {job.result.keywordOnly ? `${passages(job.result.keywordOnly)} ${job.result.keywordOnly === 1 ? "was" : "were"}` : "passages were"} indexed for keyword search
            only. Check the key in Settings, then Refresh.
          </StatusMark>
        </p>
      )}
    </section>
  );
}

/** One part of the details panel. */
function Part({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-b border-line px-4 pt-3 pb-4 last:border-b-0">
      {title && <h2 className="font-semibold text-ink">{title}</h2>}
      {children}
    </section>
  );
}

function PanelHead({ kind, title, onClose }: { kind: string; title: string; onClose?: () => void }) {
  return (
    <Part>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] text-ink2">{kind}</p>
          <p className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">{title}</p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close this panel" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2">
            <X aria-hidden />
          </button>
        )}
      </div>
    </Part>
  );
}

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="flex flex-col gap-2">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
          <dt className="shrink-0 text-ink2">{label}</dt>
          <dd className="min-w-0 text-right text-ink tabular-nums [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function OpenAndAct({ url, item }: { url: string; item: () => RowActionItem }) {
  return (
    <Part title="Actions">
      <a href={url} target="_blank" rel="noopener noreferrer" className="rn-btn w-full">
        <ExternalLink aria-hidden /> Open the page
      </a>
      <RowActions key={url} item={item} size="md" alwaysVisible className="self-center" />
    </Part>
  );
}

const Address = ({ url }: { url: string }) => (
  <p className="flex items-start gap-1.5 text-ink2">
    <SiteIcon site={url} size={14} className="mt-px" />
    <span className="min-w-0 [overflow-wrap:anywhere]">{url}</span>
  </p>
);

function PageDetails({ page, thirdParty, item, onClose }: { page: KbPage; thirdParty: boolean; item: () => RowActionItem; onClose?: () => void }) {
  return (
    <div className="text-xs">
      <PanelHead kind="Page" title={page.title || hostOf(page.url)} onClose={onClose} />
      <Part title="Details">
        <Address url={page.url} />
        <Facts
          rows={[
            ["Chunks", page.chunkCount.toLocaleString()],
            ["Words", page.wordCount.toLocaleString()],
            ["Tokens", page.tokenCount.toLocaleString()],
            ["Fetched", page.fetchedAt ? timeAgo(page.fetchedAt) : "—"],
          ]}
        />
        {thirdParty && <p className="text-[11px] leading-4 text-ink2">This page is on another site. It was added as a source.</p>}
      </Part>
      <OpenAndAct url={page.url} item={item} />
    </div>
  );
}

function HitDetails({ hit, match, searched, item, onClose }: { hit: KbHit; match: string; searched: string; item: () => RowActionItem; onClose?: () => void }) {
  return (
    <div className="text-xs">
      <PanelHead kind="Passage" title={hit.headingPath || hostOf(hit.url)} onClose={onClose} />
      <Part title="Details">
        <Address url={hit.url} />
        <Facts
          rows={[
            ["Search", searched],
            ["Match", match],
          ]}
        />
      </Part>
      <Part title="Text">
        <p className="leading-[18px] whitespace-pre-line text-ink2 [overflow-wrap:anywhere]">
          <SiteText untrusted>{hit.content}</SiteText>
        </p>
      </Part>
      <OpenAndAct url={hit.url} item={item} />
    </div>
  );
}

/** Deliberately greedy — pasted lists arrive comma/space/newline separated and often wrapped in brackets. */
const URL_RE = /https?:\/\/[^\s,"'<>\]）)]+/g;

const extractUrls = (text: string): string[] =>
  Array.from(
    new Set(
      (text.match(URL_RE) ?? [])
        .map((u) => u.replace(/[.,;]+$/, "").trim())
        .filter(Boolean),
    ),
  );

function AddSourcesModal({ onClose, onBuild }: { onClose: () => void; onBuild: (opts: KbSyncOptions) => void }) {
  const [manual, setManual] = useState("");
  const [sitemapText, setSitemapText] = useState("");
  const [maxPages, setMaxPages] = useState("");
  const [sourcesOnly, setSourcesOnly] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const importFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    let found = 0;
    let text = manual;
    for (const file of Array.from(files)) {
      const urls = extractUrls(await file.text().catch(() => ""));
      found += urls.length;
      const have = new Set(extractUrls(text));
      const fresh = urls.filter((u) => !have.has(u));
      text = (text.trim() ? text.trim() + "\n" : "") + fresh.join("\n");
    }
    setManual(text);
    setNote(found ? `Imported ${found} URL${found === 1 ? "" : "s"} from file` : "No URLs found in file");
    if (fileRef.current) fileRef.current.value = "";
  };

  const urls = extractUrls(manual);
  const sitemaps = extractUrls(sitemapText);
  const max = maxPages.trim() ? Math.max(1, parseInt(maxPages, 10) || 0) : undefined;
  const canBuild = urls.length > 0 || sitemaps.length > 0 || !sourcesOnly;

  // The app asks each site for its icon, so wait until the addresses are whole: a second without typing.
  const [settled, setSettled] = useState<string[]>([]);
  useEffect(() => {
    const t = setTimeout(() => setSettled(extractUrls(`${manual}\n${sitemapText}`)), 1000);
    return () => clearTimeout(t);
  }, [manual, sitemapText]);

  const box = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLTextAreaElement>(null);
  useModal(box, { onClose, first });

  const counted = (n: number) => (n > 0 ? <span className="text-acc-ink tabular-nums">{`${n} URL${n === 1 ? "" : "s"}`}</span> : null);

  return (
    <div className="rn-scrim z-[60] flex items-center justify-center p-4" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="kb-add-title" tabIndex={-1} className="rn-dialog flex max-h-full w-full max-w-[600px] flex-col overflow-hidden focus:outline-none">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line py-2 pr-2 pl-5">
          <h2 id="kb-add-title" className="text-[13px] font-semibold text-ink">
            Add sources
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon">
            <X aria-hidden />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-xs">
          <div className="flex flex-col gap-2">
            <label className="rn-label">
              <span className="flex justify-between gap-2">
                Manual URLs {counted(urls.length)}
              </span>
              <textarea
                ref={first}
                value={manual}
                onChange={(e) => setManual(e.target.value)}
                rows={5}
                spellCheck={false}
                placeholder={"https://example.com/page-1\nhttps://example.com/page-2\n…one per line (commas / spaces also work)"}
                className="rn-in resize-y font-mono"
              />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => fileRef.current?.click()} className="rn-btn rn-btn-sm">
                <Upload aria-hidden /> Import CSV / TXT
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.txt,text/csv,text/plain"
                multiple
                tabIndex={-1}
                aria-label="Import CSV / TXT"
                className="hidden"
                onChange={(e) => void importFiles(e.target.files)}
              />
              <span role="status" className="text-ink2">
                {note}
              </span>
            </div>
          </div>

          <label className="rn-label">
            <span className="flex justify-between gap-2">
              Sitemap URLs {counted(sitemaps.length)}
            </span>
            <textarea
              value={sitemapText}
              onChange={(e) => setSitemapText(e.target.value)}
              rows={2}
              spellCheck={false}
              placeholder={"https://example.com/sitemap.xml\n…sitemap indexes are followed automatically"}
              className="rn-in resize-y font-mono"
            />
          </label>

          {settled.length > 0 && (
            <ul aria-label="URLs found" className="flex flex-wrap items-center gap-1.5">
              {settled.slice(0, 8).map((u) => (
                <li key={u} className="rn-tag max-w-full">
                  <Site site={u} size={14} />
                </li>
              ))}
              {settled.length > 8 && <li className="text-ink2">and {settled.length - 8} more</li>}
            </ul>
          )}

          <label className="flex items-center gap-2 text-ink2">
            Max pages
            <input type="number" min={1} value={maxPages} onChange={(e) => setMaxPages(e.target.value)} placeholder="500" className="rn-in !w-24" />
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-md bg-raise p-3">
            <input type="checkbox" checked={sourcesOnly} onChange={(e) => setSourcesOnly(e.target.checked)} className={`mt-px size-3.5 shrink-0 accent-acc ${FOCUS}`} />
            <span>
              <span className="block font-medium text-ink">Batch mode — only crawl the sources above</span>
              <span className="mt-0.5 block text-ink2">
                {sourcesOnly
                  ? "Skips auto-discovery (sitemap + GSC). Additive — your existing pages are kept, nothing is pruned."
                  : "Runs full auto-discovery and adds these as extra sources. Pages no longer found will be removed."}
              </span>
            </span>
          </label>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-5 py-3">
          <button type="button" onClick={onClose} className="rn-btn">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onBuild({ extraUrls: urls, sitemaps, sourcesOnly, max, force: false })}
            disabled={!canBuild}
            className="rn-btn rn-btn-pri"
          >
            <RefreshCw aria-hidden /> Build from sources
          </button>
        </div>
      </div>
    </div>
  );
}
