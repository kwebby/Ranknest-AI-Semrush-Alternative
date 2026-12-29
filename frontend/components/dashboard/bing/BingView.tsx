"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChartLine, Combine, RefreshCw, ScanSearch, Search, Sparkles } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { EmptyState } from "@/components/ui/EmptyState";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site } from "@/components/v2/SiteIcon";
import { timeAgo } from "@/lib/gsc/hooks";
import { downloadCsv } from "@/lib/export";
import type { AiKind, AiPerformance, BingMetricsResponse } from "@/lib/bing/types";
import type { SearchMetricsResponse } from "@/lib/search/types";
import { useNarrow } from "../useNarrow";
import { useViewParam } from "../useViewParam";
import { BingAi, removeAi, uploadAi, type AiUpload } from "./BingAi";
import { BingCrawl } from "./BingCrawl";
import { BingDetails } from "./BingDetails";
import { BingOverview, type Comparison } from "./BingOverview";
import { BingQueries } from "./BingQueries";
import { BingLoading, BingStatePanel } from "./BingStates";
import { postSubmit } from "./SubmitToBing";
import { Notes } from "./parts";
import { BING_LAYOUTS, citationsCsv, issuesCsv, queriesCsv, suggestUrls, type BingLayout, type BingPicked } from "./bing";
import { useBingRoute } from "./useBing";

/**
 * /dashboard/bing: Bing Webmaster Tools for the property picked in the sidebar (its Bing site is matched
 * by host). Four views on the floating toolbar: Overview, Queries & pages, Crawl & index and AI
 * Performance (Copilot citations, imported from Bing's CSV exports: there's no API for them). Bing's
 * numbers come from GET /api/bing/metrics, cached for a day; the comparisons with Google from GET
 * /api/search/metrics?engine=both. Nothing here asks Bing for more than the data layer already has.
 *
 * Every state is a page with words and steps, never a blank: not connected, no Bing site for this
 * property, the first fetch (about ten seconds), throttled, a bad key, failed with a retry.
 */

const VIEWS: PageView<BingLayout>[] = [
  { value: "overview", label: "Overview", icon: ChartLine },
  { value: "queries", label: "Queries", icon: Search, title: "Queries & pages" },
  { value: "crawl", label: "Crawl", icon: ScanSearch, title: "Crawl & index" },
  { value: "ai", label: "AI Performance", icon: Sparkles },
];

const NOTES_FOR: Record<BingLayout, readonly string[]> = {
  overview: ["stale", "weekly", "chat", "position_scale", "partial_window", "partial_site", "prefix_property", "failed_parts"],
  queries: ["stale", "weekly", "position_scale", "query_pages", "partial_site", "prefix_property"],
  crawl: ["stale", "failed_parts", "partial_site", "prefix_property"],
  ai: [],
};

/** How often to look again while Bing's pages for the top queries arrive in the background, and how many times. */
const PAGES_POLL_MS = 8000;
const PAGES_POLLS = 12;

const enc = encodeURIComponent;

export function BingView() {
  const { selected, loading: propertiesLoading } = useProperty();
  const [layout, setLayout] = useViewParam(BING_LAYOUTS, "overview");
  const narrow = useNarrow();
  const [picked, setPicked] = useState<BingPicked | null>(null);
  const [aiHeld, setAiHeld] = useState<{ site: string; value: AiPerformance | null } | null>(null);
  const siteUrl = selected?.siteUrl ?? null;
  const host = selected?.displayName ?? siteUrl ?? "this property";

  const bing = useBingRoute<BingMetricsResponse>((s) => `/api/bing/metrics?property=${enc(s)}`, "We couldn't load Bing's numbers for this property. Try Refresh.");
  const data = bing.data;
  // Google's side, once Bing's is here; asked again whenever Bing's snapshot changes.
  const version = data ? `${data.rev}.${data.generatedAt}.${data.queryPages}` : null;
  const both = useBingRoute<SearchMetricsResponse>(
    version ? (s) => `/api/search/metrics?${new URLSearchParams({ property: s, engine: "both", v: version })}` : null,
    "Google's numbers couldn't be loaded to compare.",
  );
  // AI Performance works without a Bing key: it's the user's own imports.
  const aiRoute = useBingRoute<{ aiPerformance: AiPerformance | null }>(layout === "ai" ? (s) => `/api/bing/ai-performance?property=${enc(s)}` : null, "The imported AI Performance data couldn't be read.");

  // Another property's query, page or day means nothing here.
  useEffect(() => {
    void Promise.resolve().then(() => setPicked(null));
  }, [siteUrl]);

  // Pages for the top 25 queries arrive in the background the first time: look again until they're in.
  const reload = useRef(bing.reload);
  reload.current = bing.reload;
  const pagesLoading = data?.queryPages === "loading";
  useEffect(() => {
    if (!pagesLoading) return;
    let n = 0;
    const id = setInterval(() => {
      n += 1;
      if (n > PAGES_POLLS) clearInterval(id);
      else reload.current();
    }, PAGES_POLL_MS);
    return () => clearInterval(id);
  }, [pagesLoading]);

  const comparison: Comparison = useMemo(
    () => ({
      both: both.data,
      loading: !!version && both.loading,
      missing: both.problem
        ? both.problem.code === "not_connected"
          ? "Connect Google Search Console to compare Bing with Google."
          : both.problem.code === "no_permission"
            ? "Your Google account can't read this property in Search Console, so there's nothing to compare."
            : both.problem.text
        : both.state
          ? both.state.message
          : both.data && !both.data.parts.google
            ? "Google's numbers aren't available."
            : null,
    }),
    [both.data, both.loading, both.problem, both.state, version],
  );
  const suggestions = useMemo(() => (data ? suggestUrls(both.data, data) : []), [both.data, data]);

  // What an import or a removal just answered wins; then the AI route's answer, then the metrics'.
  const ai: AiPerformance | null = aiHeld && aiHeld.site === siteUrl ? aiHeld.value : (aiRoute.data?.aiPerformance ?? data?.aiPerformance ?? null);
  const onUpload = useCallback(
    async (files: File[], range: { from: string; to: string } | null): Promise<AiUpload> => {
      if (!siteUrl) return { ok: false, message: "Pick a property in the sidebar first.", files: [] };
      const out = await uploadAi(siteUrl, files, range);
      if (out.ok) setAiHeld({ site: siteUrl, value: out.aiPerformance });
      return out;
    },
    [siteUrl],
  );
  const onRemove = useCallback(
    async (kind: AiKind) => {
      if (!siteUrl) return { ok: false, message: "Pick a property in the sidebar first." };
      const out = await removeAi(siteUrl, kind);
      if (out.ok) setAiHeld({ site: siteUrl, value: out.aiPerformance });
      return out;
    },
    [siteUrl],
  );
  const send = useCallback((urls: string[]) => postSubmit(siteUrl ?? "", urls), [siteUrl]);

  // The details panel opens for what's picked: the tables and charts beside each other need the width.
  const withDetails = layout === "overview" || layout === "queries";
  const shown: BingPicked | null = !data || !withDetails ? null : picked;

  const name = (host ?? "site").replace(/[^\w.-]+/g, "-");
  const exportCsv = () => {
    if (layout === "ai") {
      if (!ai) return;
      if (ai.queries) {
        const c = citationsCsv(ai);
        downloadCsv(`${name}-bing-grounding-queries`, c.headers, c.rows);
      } else if (ai.pages) {
        downloadCsv(`${name}-bing-cited-pages`, ["Page", "Citations"], ai.pages.rows.map((r) => [r.page, r.citations]));
      }
      return;
    }
    if (!data) return;
    const c = layout === "crawl" ? issuesCsv(data) : queriesCsv(data, both.data);
    downloadCsv(`${name}-bing-${layout === "crawl" ? "crawl-issues" : "top-queries"}`, c.headers, c.rows);
  };
  const canExport = layout === "ai" ? !!(ai?.queries || ai?.pages) : !!data;
  const exportLabel = layout === "ai" ? (ai?.queries ? "Export grounding queries as CSV" : "Export cited pages as CSV") : layout === "crawl" ? "Export crawl issues as CSV" : "Export queries as CSV";
  const ask =
    layout === "crawl"
      ? `Which of my pages on ${host} may be unindexed, and which crawl problems should I fix first?`
      : layout === "ai"
        ? `Which of ${host}'s pages do AI assistants like Copilot cite, and what should I write next?`
        : `How is ${host} doing on Bing compared with Google, and what should I work on first?`;

  const notes = data ? data.notes.filter((n) => NOTES_FOR[layout].includes(n.id)) : [];

  const subtitle = (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <span>Bing Webmaster Tools for</span>
      {data ? (
        <Site site={data.bingSite} className="font-semibold text-ink">
          {data.bingSite.replace(/^https?:\/\//, "").replace(/\/$/, "")}
        </Site>
      ) : selected ? (
        <Site site={selected.siteUrl} className="font-semibold text-ink">
          {host}
        </Site>
      ) : (
        <b className="font-semibold text-ink">your property</b>
      )}
      {data && (
        <span>
          · {data.window.label.replace(/^Bing: /, "")} · synced {timeAgo(data.generatedAt)}
        </span>
      )}
    </span>
  );

  let body: ReactNode;
  if (!selected && !propertiesLoading) {
    body = <EmptyState />;
  } else if (layout === "ai") {
    body = <BingAi ai={ai} loading={aiRoute.loading && !data} problem={aiRoute.problem?.text ?? null} onUpload={onUpload} onRemove={onRemove} />;
  } else if (bing.state && !data) {
    body = (
      <BingStatePanel
        state={bing.state.state}
        host={host}
        reason={bing.state.match?.reason ?? null}
        message={bing.state.message}
        sites={bing.state.sites}
        onRetry={bing.state.state === "failed" ? bing.retry : bing.refresh}
        busy={bing.refreshing}
      />
    );
  } else if (bing.problem && !data) {
    body = <EmptyState title="Couldn't load Bing's numbers" message={bing.problem.text} />;
  } else if (!data) {
    body = <BingLoading />;
  } else {
    body = (
      <div aria-busy={bing.refreshing || undefined} className={`flex flex-col gap-3 ${bing.refreshing ? "opacity-70 transition-opacity motion-reduce:transition-none" : ""}`}>
        {(bing.state || bing.problem) && (
          <BingStatePanel inline state={bing.state?.state ?? "failed"} host={host} message={bing.state?.message ?? bing.problem?.text} onRetry={bing.refresh} busy={bing.refreshing} />
        )}
        {layout === "queries" ? (
          <BingQueries bing={data} comparison={comparison} picked={shown} onPick={setPicked} />
        ) : layout === "crawl" ? (
          <BingCrawl bing={data} suggestions={suggestions} send={send} onSent={() => bing.reload()} />
        ) : (
          <BingOverview bing={data} comparison={comparison} picked={shown} onPick={setPicked} />
        )}
        <Notes notes={notes} />
      </div>
    );
  }

  return (
    <>
      <PageTools views={VIEWS} view={layout} onView={setLayout} onExport={canExport ? exportCsv : undefined} exportLabel={exportLabel} ask={ask} />
      <Frame
        title="Bing performance"
        subtitle={subtitle}
        actions={
          <>
            <Link href="/dashboard/performance?engine=both" className="rn-btn" title="Google and Bing added together on Performance">
              <Combine aria-hidden /> Google + Bing
            </Link>
            <button type="button" onClick={bing.refresh} disabled={bing.refreshing || !selected || (!data && !bing.state && !bing.problem)} className="rn-btn rn-btn-pri">
              <RefreshCw className={bing.refreshing ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden /> Refresh
            </button>
          </>
        }
        inspector={shown && data ? <BingDetails picked={shown} bing={data} both={both.data} onClose={() => setPicked(null)} /> : null}
        inspectorLabel="Details"
      >
        {body}
      </Frame>
    </>
  );
}
