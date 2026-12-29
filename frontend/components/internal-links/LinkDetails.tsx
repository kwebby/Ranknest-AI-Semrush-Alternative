"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowRight, CornerUpRight, ExternalLink, LoaderCircle, Map as MapIcon, Route, ScanSearch, Sparkles, WandSparkles, X } from "lucide-react";
import { GraphFact } from "@/components/graph/GraphDrawer";
import { LinkGraph } from "@/components/internal-links/LinkGraph";
import { LINK_KIND_META, linkKindColor } from "@/components/internal-links/linkmap/palette";
import { RowActions } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { IlBuiltMap, IlBuiltPage, IlEdgeSeed, IlLinkPosition } from "@/lib/internal-links/build";
import { isBroken, isMissing, pageLinks, pathOf, statusText, type LinkMapKind, type LinkMapModel, type LinkScope } from "@/lib/internal-links/linkmap";
import type { IlSuggestion } from "@/lib/internal-links/types";
import { askRoute, postJson, type Problem } from "@/lib/gsc/ask";
import { noteSiteError } from "@/lib/siteData";
import {
  Between,
  Context,
  CopyButton,
  FOCUS,
  TEXT_BUTTON,
  anchorItem,
  host,
  instruction,
  isGeneric,
  opportunityItem,
  pageItem,
  plural,
  short,
  shortDate,
  statusWord,
  type IlRun,
  type Picked,
} from "./parts";

/**
 * The details panel beside every tab of the report. It shows what's picked:
 *
 *  - a page: where it sits (click depth, the path from the homepage), how it's linked (in and out,
 *    in-content and nav/footer, with the anchor words used), its suggested links, and what can be
 *    done about it. "Analyze" reads the page itself, for its keywords and a preview;
 *  - a suggested link, or an anchor text;
 *  - nothing: what the report is, its strongest pages, and the property's earlier crawls.
 *
 * Every page named in it is a button that picks that page (on the Link Map, the map flies to it),
 * so the user can walk the site link by link.
 */

/** Rows per list before "and N more": a hub has thousands of nav links in. */
const LIST_CAP = 40;
/** Suggested links listed before "and N more" (the Opportunities tab has them all). */
const SUGGESTION_CAP = 8;

const POSITION_LABEL: Record<IlLinkPosition, string> = {
  content: "In body text",
  header: "Header",
  nav: "Navigation",
  aside: "Sidebar",
  footer: "Footer",
};

/** What the page's kind means for this page, in a sentence. */
const KIND_SENTENCE: Record<LinkMapKind, string> = {
  home: "The homepage. Click depth counts from here.",
  hub: "A hub: it holds a lot of internal authority, so links from it carry weight.",
  page: "Linked from enough pages in their body text.",
  weak: "Weakly linked: fewer than 3 pages link to it in their body text.",
  orphan: "An orphan: Google has indexed it, but no page links to it in its body text.",
  redirect: "This address redirects, so links to it pass through a hop.",
  broken: "This page returned an error when it was crawled.",
  noindex: "Google has not indexed this page.",
};

/**
 * The kind's sentence for this page. A broken page says what it actually answered — a 404 is gone,
 * a 403 or 429 may only be refusing crawlers, a 5xx may be a passing fault — and an orphan or weak
 * page with nofollow links in says those do not count, so the sentence and the numbers agree.
 */
function kindSentence(kind: LinkMapKind, p: IlBuiltPage, nofollowIn: number): string {
  let out = KIND_SENTENCE[kind];
  if (kind === "broken") {
    const st = statusText(p.status);
    out = isMissing(p)
      ? `Broken: it answered ${st} when it was crawled.`
      : p.status === 0
        ? "The crawler could not fetch it at all, so it is shown as broken."
        : p.status === 401 || p.status === 403 || p.status === 429
          ? `It answered ${st} when it was crawled. The server may only be refusing the crawler: check it in a browser.`
          : `It answered ${st} when it was crawled. It may be a passing fault: check it again.`;
  }
  if ((kind === "orphan" || kind === "weak") && nofollowIn > 0)
    out += ` ${nofollowIn.toLocaleString()} link${nofollowIn === 1 ? "" : "s"} in body text ${nofollowIn === 1 ? "points" : "point"} here marked nofollow, which ${nofollowIn === 1 ? "does" : "do"} not count.`;
  return out;
}

/** Click depth as the fact says it: "Unknown" when the crawl has no homepage to count from. */
const depthText = (d: number | null, hasHome: boolean): string =>
  !hasHome ? "Unknown" : d == null ? "Not reachable" : d === 0 ? "Homepage" : `${d} click${d === 1 ? "" : "s"}`;

/* ------------------------------------------------------- parts --- */

function Sec({ title, count, extra, children }: { title?: string; count?: number; extra?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-line px-4 py-3 not-first:border-t">
      {title && (
        <div className="flex min-h-5 flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">
            {title}
            {count != null && <span className="ml-1.5 font-normal text-ink2">{count.toLocaleString()}</span>}
          </h3>
          {extra}
        </div>
      )}
      {children}
    </section>
  );
}

/** What the panel shows, at its top, with its actions and a way to clear it. */
function Head({ kind, title, item, onClose, children }: { kind: ReactNode; title: ReactNode; item: () => RowActionItem; onClose: () => void; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 py-2 pl-4 pr-2">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-[11px] text-ink2">{kind}</span>
        <span className="flex shrink-0 items-center gap-0.5">
          <RowActions alwaysVisible item={item} />
          <button type="button" onClick={onClose} aria-label="Close details" title="Close details" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <X aria-hidden />
          </button>
        </span>
      </div>
      <h2 className="pr-2 text-[14px] font-semibold leading-5 [overflow-wrap:anywhere]">{title}</h2>
      {children}
    </div>
  );
}

/** One linked page: its kind's mark, its path, and the words of the link. */
function LinkList({
  edges,
  end,
  model,
  onPage,
  empty,
}: {
  edges: readonly IlEdgeSeed[];
  /** Which end of each link to list. */
  end: "source" | "target";
  model: LinkMapModel;
  onPage: (url: string) => void;
  empty?: string;
}) {
  if (!edges.length) return empty ? <p className="text-ink2">{empty}</p> : null;
  return (
    <ul>
      {edges.slice(0, LIST_CAP).map((e, i) => {
        const url = e[end];
        const m = model.pages.get(url);
        return (
          <li key={`${url}-${e.anchor}-${i}`}>
            <button type="button" onClick={() => onPage(url)} title={url} className="rn-pop-item -mx-2 w-[calc(100%+16px)]! px-2! py-1!">
              <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: m ? linkKindColor(m.kind) : "var(--ink3)" }} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{pathOf(url)}</span>
                <span className="block truncate text-[11px] text-ink2">
                  “{e.anchor}”{e.nofollow ? " · nofollow" : ""}
                </span>
              </span>
            </button>
          </li>
        );
      })}
      {edges.length > LIST_CAP && <li className="py-1 text-[11px] text-ink2">and {(edges.length - LIST_CAP).toLocaleString()} more</li>}
    </ul>
  );
}

/** A labelled group inside "Linked from" / "Links to": in-content first, nav/footer after. */
function LinkGroup({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  return (
    <div>
      <p className="mb-0.5 flex justify-between text-[11px] text-ink2">
        <span>{label}</span>
        <span>{count.toLocaleString()}</span>
      </p>
      {children}
    </div>
  );
}

/** A suggested link in a list: the page at its other end, the words to link, and the match. */
function Tip({ tip, other, context, onPage }: { tip: IlSuggestion; other: string; context: boolean; onPage: (url: string) => void }) {
  return (
    <li>
      <button type="button" onClick={() => onPage(other)} title={other} className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-md bg-sunk px-2.5 py-2 text-left hover:bg-raise ${FOCUS}`}>
        <span className="font-medium [overflow-wrap:anywhere]">{pathOf(other)}</span>
        <span className="text-[11px] text-ink2 [overflow-wrap:anywhere]">
          Anchor: “{tip.anchor}”, {Math.round(tip.score * 100)}%
        </span>
        {context && tip.context && (
          <span className="text-[11px] leading-4 text-ink2 [overflow-wrap:anywhere]">
            <Context text={tip.context} anchor={tip.anchor} />
          </span>
        )}
      </button>
    </li>
  );
}

/* ------------------------------------------------------- the panel --- */

export interface LinkDetailsProps {
  map: IlBuiltMap;
  model: LinkMapModel;
  picked: Picked | null;
  onPick: (picked: Picked | null) => void;
  /** Whether the Link Map is the tab on screen: its path switch only works there. */
  onMap: boolean;
  onShowMap: () => void;
  scope: LinkScope;
  onShowAllLinks: () => void;
  /** The picked page's shortest click path over the drawn links, and over any link. null when there's none. */
  path: string[] | null;
  pathAll: string[] | null;
  showPath: boolean;
  onTogglePath: () => void;
  analyzing: boolean;
  onAnalyze: (on: boolean) => void;
  /** The property whose Knowledge Base "Analyze" reads. */
  property: string | null;
  onLinkWithAi: (url: string) => void;
  onAutoLink: (url: string) => void;
  /** The property's crawls, newest first, and the one on screen. */
  runs: readonly IlRun[];
  runId: string | null;
  onOpenRun: (run: IlRun) => void;
  /** Why the property's crawls couldn't be loaded. An empty list alone would look like there are none. */
  runsProblem?: Problem | null;
  onRetryRuns?: () => void;
  /** Where the pages of the crawl on screen came from, when that's known. */
  source: string | null;
}

export function LinkDetails(props: LinkDetailsProps) {
  const { map, model, picked, onPick } = props;
  const close = () => onPick(null);
  if (picked?.kind === "page") {
    const m = model.pages.get(picked.url);
    // Keyed by page, so one page's analysis never shows under another.
    if (m) return <PageDetails key={picked.url} {...props} url={picked.url} />;
  }
  if (picked?.kind === "tip") {
    const { tip } = picked;
    return (
      <div className="text-xs text-ink">
        <Head kind="Suggested link" title={<Between tip={tip} />} item={() => opportunityItem(tip)} onClose={close} />
        <Sec>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5">
            <PageFact label="Add link on" url={tip.sourceUrl} onPage={(url) => onPick({ kind: "page", url })} />
            <PageFact label="Link to" url={tip.targetUrl} onPage={(url) => onPick({ kind: "page", url })} />
            <GraphFact label="Anchor" value={tip.anchor} title={tip.anchor} />
            <GraphFact label="Match" value={`${Math.round(tip.score * 100)}%`} />
          </dl>
        </Sec>
        {tip.context && (
          <Sec title="Where it fits">
            <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">
              <Context text={tip.context} anchor={tip.anchor} />
            </p>
          </Sec>
        )}
        <Sec>
          <CopyButton text={instruction(tip)} label="Copy instruction" className="rn-btn w-full" />
        </Sec>
      </div>
    );
  }
  if (picked?.kind === "anchor") return <AnchorDetails map={map} anchor={picked.text} onClose={close} onPage={(url) => onPick({ kind: "page", url })} />;
  return <ReportDetails {...props} />;
}

function PageFact({ label, url, onPage }: { label: string; url: string; onPage: (url: string) => void }) {
  return (
    <GraphFact
      label={label}
      title={url}
      value={
        <button type="button" onClick={() => onPage(url)} className={`max-w-full truncate ${TEXT_BUTTON}`}>
          {short(url)}
        </button>
      }
    />
  );
}

function AnchorDetails({ map, anchor, onClose, onPage }: { map: IlBuiltMap; anchor: string; onClose: () => void; onPage: (url: string) => void }) {
  const links = useMemo(() => map.edges.filter((e) => e.placement === "content" && e.anchor === anchor), [map.edges, anchor]);
  const generic = isGeneric(anchor);
  return (
    <div className="text-xs text-ink">
      <Head kind="Anchor text" title={`“${anchor}”`} item={() => anchorItem({ anchor, count: links.length, generic })} onClose={onClose} />
      <Sec>
        {generic && <p className="text-ink2">Generic text. It doesn&rsquo;t say what the page is about.</p>}
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5">
          <GraphFact label="In-content links" value={links.length.toLocaleString()} />
          <GraphFact label="Generic" value={generic ? "Yes" : "No"} />
        </dl>
      </Sec>
      <Sec title="Links with this text" count={links.length}>
        <ul className="flex flex-col gap-1">
          {links.slice(0, LIST_CAP).map((e, i) => (
            <li key={i} className="flex min-w-0 items-center gap-1.5">
              <button type="button" onClick={() => onPage(e.source)} title={e.source} className={`min-w-0 max-w-[45%] truncate ${TEXT_BUTTON}`}>
                {short(e.source)}
              </button>
              <ArrowRight aria-label="to" className="size-3 shrink-0 text-ink3" />
              <button type="button" onClick={() => onPage(e.target)} title={e.target} className={`min-w-0 max-w-[45%] truncate ${TEXT_BUTTON}`}>
                {short(e.target)}
              </button>
            </li>
          ))}
          {links.length > LIST_CAP && <li className="text-[11px] text-ink2">and {(links.length - LIST_CAP).toLocaleString()} more</li>}
        </ul>
      </Sec>
    </div>
  );
}

function ReportDetails({ map, model, onPick, runs, runId, onOpenRun, runsProblem, onRetryRuns, source }: LinkDetailsProps) {
  const strongest = model.order.slice(0, 8).map((url) => model.pages.get(url)!);
  return (
    <div className="text-xs text-ink">
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <span className="text-[11px] text-ink2">{map.demo ? "Demo report" : "Report"}</span>
        <h2 className="flex items-center gap-1.5 text-[14px] font-semibold leading-5">
          {/* The demo's site is made up, so it has no icon to look for. */}
          {!map.demo && <SiteIcon site={map.property} />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{host(map.property)}</span>
        </h2>
        <p className="text-ink2">Select a page on the map or in a list to see its links and suggestions.</p>
      </div>
      <Sec>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5">
          {source && <GraphFact label="Source" value={source} />}
          <GraphFact label="Crawled" value={shortDate(map.generatedAt) || "—"} title={new Date(map.generatedAt).toLocaleString()} />
          <GraphFact label="Pages" value={map.pages.length.toLocaleString()} />
          <GraphFact label="Links" value={map.stats.totalLinks?.toLocaleString() ?? map.edges.length.toLocaleString()} title="Nav and footer links included" />
        </dl>
      </Sec>
      {strongest.length > 0 && (
        <Sec title="Strongest pages" extra={<span className="text-[11px] text-ink2">Authority</span>}>
          <ol>
            {strongest.map(({ page, kind }) => (
              <li key={page.url}>
                <button type="button" onClick={() => onPick({ kind: "page", url: page.url })} title={`${page.url} (${LINK_KIND_META[kind].label})`} className="rn-pop-item -mx-2 min-h-7! w-[calc(100%+16px)]! px-2! py-1!">
                  <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: linkKindColor(kind) }} />
                  <span className="min-w-0 flex-1 truncate">{kind === "home" ? "Homepage" : pathOf(page.url)}</span>
                  <span className="text-ink2">{page.authority}</span>
                </button>
              </li>
            ))}
          </ol>
        </Sec>
      )}
      {runsProblem && (
        <Sec title="Crawls">
          <p role="alert" className="text-ink2">
            {runsProblem.text}
          </p>
          {runsProblem.again && onRetryRuns && (
            <button type="button" onClick={onRetryRuns} className="rn-btn rn-btn-sm self-start">
              Try again
            </button>
          )}
        </Sec>
      )}
      {!runsProblem && runs.length > 1 && (
        <Sec title="Crawls" count={runs.length}>
          <ol>
            {runs.map((run, i) => {
              const on = runId ? run.id === runId : i === 0;
              return (
                <li key={run.id}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => onOpenRun(run)}
                    title={new Date(run.createdAt).toLocaleString()}
                    className={`rn-pop-item -mx-2 w-[calc(100%+16px)]! px-2! py-1! ${on ? "bg-tint!" : ""}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{shortDate(run.createdAt)}</span>
                      <span className="block text-[11px] text-ink2">
                        {plural(run.orphans, "orphan")}, {plural(run.opportunities, "opportunity", "opportunities")}
                      </span>
                    </span>
                    {i === 0 && <span className="rn-tag">Latest</span>}
                  </button>
                </li>
              );
            })}
          </ol>
        </Sec>
      )}
    </div>
  );
}

/** What the analyze route's own errors mean here. A refused site and no answer keep their own words. */
const ANALYSIS_TEXT: Record<string, string> = {
  fetch_failed: "Couldn't reach the page to extract keywords.",
  bad_url: "This page's address can't be analyzed.",
};

interface PageAnalysis {
  title?: string;
  keywords?: string[];
  sample?: string;
  wordCount?: number;
}

function PageDetails({
  map,
  model,
  url,
  onPick,
  onMap,
  onShowMap,
  scope,
  onShowAllLinks,
  path,
  pathAll,
  showPath,
  onTogglePath,
  analyzing,
  onAnalyze,
  property,
  onLinkWithAi,
  onAutoLink,
}: LinkDetailsProps & { url: string }) {
  const { page: p, kind, depth } = model.pages.get(url)!;
  const meta = LINK_KIND_META[kind];
  const onPage = (next: string) => onPick({ kind: "page", url: next });

  const links = useMemo(() => pageLinks(model, url), [model, url]);
  const tips = useMemo(() => [...map.suggestions].filter((s) => s.targetUrl === url).sort((a, b) => b.score - a.score), [map.suggestions, url]);
  const outs = useMemo(() => [...map.suggestions].filter((s) => s.sourceUrl === url).sort((a, b) => b.score - a.score), [map.suggestions, url]);
  const inContent = useMemo(() => map.edges.filter((e) => e.placement === "content"), [map.edges]);

  const [analysis, setAnalysis] = useState<PageAnalysis | null>(null);
  /** Why it couldn't be analyzed: a page that can't be fetched, a refused site, or no answer. Never all "couldn't reach". */
  const [analysisProblem, setAnalysisProblem] = useState<Problem | null>(null);
  useEffect(() => {
    if (!analyzing) return;
    let alive = true;
    void askRoute<PageAnalysis>("/api/internal-links/analyze", "Couldn't analyze this page. Try again.", postJson({ property, url })).then(({ data, problem }) => {
      if (!alive) return;
      noteSiteError(problem?.code, property);
      setAnalysisProblem(problem ? { ...problem, text: ANALYSIS_TEXT[problem.code ?? ""] ?? problem.text } : null);
      setAnalysis(data ?? {});
    });
    return () => {
      alive = false;
    };
  }, [analyzing, property, url]);

  const fetched = isBroken(p) ? (statusText(p.status) ?? "Could not be fetched") : p.redirectTo ? "Redirects" : (statusText(p.status) ?? "Not recorded");
  // Click depth counts any link; the path shown follows the drawn links. Said when they differ.
  const viaBody = scope === "content";
  const bodyLonger = viaBody && !!path && !!pathAll && path.length > pathAll.length;
  const onlyViaNav = viaBody && !path && !!pathAll;

  const item = (): RowActionItem =>
    analyzing && analysis
      ? pageItem(p, tips.length, [
          ["Words", analysis.wordCount ?? p.words],
          ["Page keywords", analysis.keywords?.join(", ")],
          ...tips.slice(0, 6).map((s) => ["Link here from", `${short(s.sourceUrl)} (“${s.anchor}”)`] as const),
          ...outs.slice(0, 6).map((s) => ["Link out to", `${short(s.targetUrl)} (“${s.anchor}”)`] as const),
        ])
      : pageItem(p, tips.length);

  return (
    <div className="text-xs text-ink">
      <Head kind={<StatusMark tone={meta.tone}>{meta.label}</StatusMark>} title={p.title || pathOf(p.url)} item={item} onClose={() => onPick(null)}>
        <a
          href={p.url}
          target="_blank"
          rel="noopener noreferrer"
          className={`flex items-start gap-1.5 pr-2 font-mono text-[11px] leading-4 text-ink2 hover:text-ink hover:underline ${FOCUS}`}
        >
          {/* A sitemap or the Knowledge Base chose this address, and it can be on another site. */}
          {!map.demo && <SiteIcon site={p.url} size={14} untrusted className="mt-px" />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{p.url}</span>
          <ExternalLink aria-hidden className="mt-0.5 size-3 shrink-0" />
        </a>
      </Head>

      <Sec>
        <p className="text-ink2">
          {kindSentence(kind, p, links.inNofollow.length)}
          {/* The report counts it among its orphans; the map colours it by the more urgent fix. */}
          {p.isOrphan && kind !== "orphan" && " It is also an orphan: no page links to it in its body text."}
        </p>
        {p.redirectTo && (
          <p className="flex items-start gap-1.5 text-[11px] text-ink2">
            <CornerUpRight aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 break-all">Redirects to {p.redirectTo}</span>
          </p>
        )}
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5">
          <GraphFact
            label="Links in"
            value={p.inlinksContextual.toLocaleString()}
            title={`${p.inlinksContextual} in-content link(s) point here; ${(p.inlinks ?? 0).toLocaleString()} counting nav and footer links`}
          />
          <GraphFact label="Links out" value={p.outlinks.toLocaleString()} />
          <GraphFact
            label="Click depth"
            value={depthText(depth, !!model.home)}
            title={model.home ? "Clicks from the homepage over any link, nav and footer included" : "This crawl has no homepage to count from"}
          />
          <GraphFact label="Authority" value={`${p.authority} / 100`} title="Internal PageRank, relative to the strongest page" />
          <GraphFact
            label={
              <span className="inline-flex items-center gap-1">
                <BrandIcon name="google" size={14} showTitle={false} /> Google
              </span>
            }
            value={p.indexed ? "Indexed" : "Not indexed"}
            title={p.coverageState}
          />
          <GraphFact label="Status" value={statusWord(p)} />
          <GraphFact label="Fetch" value={fetched} title={p.status != null ? `HTTP status ${p.status} when it was crawled` : "This crawl did not record a status"} />
          <GraphFact label="Suggested links" value={tips.length.toLocaleString()} />
        </dl>
      </Sec>

      {!onMap && (
        <Sec
          title="Link map"
          extra={
            <button type="button" onClick={onShowMap} className="rn-btn rn-btn-quiet h-[26px] px-2">
              <MapIcon aria-hidden /> Show on the map
            </button>
          }
        >
          <div className="h-[190px] overflow-hidden rounded-md border border-line bg-bg">
            <LinkGraph pages={map.pages} edges={inContent} selected={url} onSelect={(next) => next && onPage(next)} focusUrl={url} compact />
          </div>
        </Sec>
      )}

      <Sec>
        {kind === "orphan" && (
          <button type="button" onClick={() => onLinkWithAi(p.url)} className="rn-btn rn-btn-pri w-full">
            <WandSparkles aria-hidden /> Link to this page with AI
          </button>
        )}
        <button type="button" onClick={() => onAutoLink(p.url)} title="Fetch this page into AI Auto-Link" className="rn-btn w-full">
          <Sparkles aria-hidden /> Open in AI Auto-Link
        </button>
        <button type="button" aria-expanded={analyzing} onClick={() => onAnalyze(!analyzing)} className="rn-btn w-full">
          <ScanSearch aria-hidden /> {analyzing ? "Close analysis" : "Analyze"}
        </button>
        <div className="flex gap-2">
          <a href={p.url} target="_blank" rel="noopener noreferrer" className="rn-btn flex-1 px-2">
            <ExternalLink aria-hidden /> Open page
          </a>
          <CopyButton text={p.url} label="Copy URL" className="rn-btn flex-1 px-2" />
        </div>
      </Sec>

      {analyzing && (
        <Sec title="Page keywords">
          {!analysis ? (
            <p role="status" className="flex items-center gap-1.5 text-ink2">
              <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> Analyzing page content…
            </p>
          ) : (
            <>
              {analysisProblem ? (
                <p role="alert" className="text-ink2">
                  {analysisProblem.text}
                </p>
              ) : analysis.keywords?.length ? (
                <ul className="flex flex-wrap gap-1.5">
                  {analysis.keywords.map((k, i) => (
                    <li key={i} className="rn-tag max-w-full">
                      <span className="truncate">{k}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-ink2">No clear keywords on this page.</p>
              )}
              <dl>
                <GraphFact label="Words" value={(analysis.wordCount ?? p.words ?? 0).toLocaleString()} />
              </dl>
              {analysis.sample && (
                <>
                  <h3 className="font-semibold">Content preview</h3>
                  <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">{analysis.sample}…</p>
                </>
              )}
            </>
          )}
        </Sec>
      )}

      {tips.length > 0 && (
        <Sec title="Suggested links in" count={tips.length}>
          <ul className="flex flex-col gap-1.5">
            {tips.slice(0, SUGGESTION_CAP).map((s, i) => (
              <Tip key={i} tip={s} other={s.sourceUrl} context={analyzing} onPage={onPage} />
            ))}
          </ul>
          {tips.length > SUGGESTION_CAP && (
            <p className="text-[11px] text-ink2">and {(tips.length - SUGGESTION_CAP).toLocaleString()} more on the Opportunities tab</p>
          )}
        </Sec>
      )}

      {analyzing && outs.length > 0 && (
        <Sec title="This page could link to" count={outs.length}>
          <ul className="flex flex-col gap-1.5">
            {outs.slice(0, SUGGESTION_CAP).map((s, i) => (
              <Tip key={i} tip={s} other={s.targetUrl} context onPage={onPage} />
            ))}
          </ul>
          {outs.length > SUGGESTION_CAP && (
            <p className="text-[11px] text-ink2">and {(outs.length - SUGGESTION_CAP).toLocaleString()} more on the Opportunities tab</p>
          )}
        </Sec>
      )}

      <Sec
        title="Path from the homepage"
        extra={
          onMap &&
          path &&
          path.length > 1 && (
            <button type="button" onClick={onTogglePath} aria-pressed={showPath} className="rn-chip h-[26px] px-2">
              <Route aria-hidden /> {showPath ? "Shown on map" : "Show on map"}
            </button>
          )
        }
      >
        {model.home && path && path.length > 1 && (
          <p className="text-[11px] text-ink2">{viaBody ? "Over body links, as the map draws them now." : "Over any link, nav and footer included."}</p>
        )}
        {!model.home ? (
          <p className="text-ink2">This crawl has no homepage, so there is no path to show.</p>
        ) : path && path.length === 1 ? (
          <p className="text-ink2">This is the homepage.</p>
        ) : path ? (
          <ol className="flex flex-wrap items-center gap-1">
            {path.map((step, i) => (
              <li key={step} className="flex min-w-0 max-w-full items-center gap-1">
                {i > 0 && <ArrowRight className="size-3 shrink-0 text-ink3" aria-hidden />}
                {step === url ? (
                  <span className="min-w-0 truncate rounded bg-raise px-1.5 py-0.5 font-medium" aria-current="page">
                    {pathOf(step)}
                  </span>
                ) : (
                  <button type="button" onClick={() => onPage(step)} title={step} className={`min-w-0 truncate ${TEXT_BUTTON}`}>
                    {pathOf(step)}
                  </button>
                )}
              </li>
            ))}
          </ol>
        ) : onlyViaNav ? (
          <p className="text-ink2">
            Only reachable through nav or footer links, in {plural(pathAll!.length - 1, "click")}.{" "}
            <button type="button" onClick={onShowAllLinks} className={TEXT_BUTTON}>
              Draw all links
            </button>
          </p>
        ) : (
          <p className="text-ink2">No chain of links from the homepage reaches this page.</p>
        )}
        {bodyLonger && (
          <p className="text-[11px] leading-4 text-ink2">
            Over body links it takes {path!.length - 1} clicks; over any link, nav and footer included, {pathAll!.length - 1} — the click depth
            above.{" "}
            <button type="button" onClick={onShowAllLinks} className={TEXT_BUTTON}>
              Draw all links
            </button>
          </p>
        )}
      </Sec>

      {links.anchors.length > 0 && (
        <Sec title="Anchor text used to link here" count={links.anchors.length}>
          <ul className="flex flex-wrap gap-1.5">
            {links.anchors.slice(0, 16).map((a) => (
              <li key={a.text} className="rn-tag max-w-full" title={a.text}>
                <span className="truncate">{a.text}</span>
                {a.count > 1 && <span className="text-ink3">×{a.count}</span>}
              </li>
            ))}
            {links.anchors.length > 16 && <li className="text-[11px] text-ink2">and {links.anchors.length - 16} more</li>}
          </ul>
        </Sec>
      )}

      <Sec title="Where links to it sit">
        <ul className="flex flex-col gap-1.5">
          {(links.positions ?? [
            ...(links.inContent.length ? [{ position: "content" as const, count: links.inContent.length }] : []),
            ...(links.inSitewide.length ? [{ position: "nav" as const, count: links.inSitewide.length }] : []),
          ]).map(({ position, count }) => {
            const total = links.inContent.length + links.inSitewide.length || 1;
            const label = links.positions ? POSITION_LABEL[position] : position === "content" ? "In body text" : "Nav & footer";
            return (
              <li key={position} className="grid grid-cols-[84px_minmax(0,1fr)_auto] items-center gap-2">
                <span className="text-ink2">{label}</span>
                <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-raise">
                  <span className="block h-full rounded-full bg-s1" style={{ width: `${Math.max(4, Math.min(100, (count / total) * 100))}%` }} />
                </span>
                <span className="min-w-7 text-right">{count.toLocaleString()}</span>
              </li>
            );
          })}
          {!links.inContent.length && !links.inSitewide.length && <li className="text-ink2">No page links here.</li>}
        </ul>
      </Sec>

      <Sec title="Linked from" count={links.inContent.length + links.inNofollow.length + links.inSitewide.length}>
        <LinkGroup label="In body text" count={links.inContent.length}>
          <LinkList
            edges={links.inContent}
            end="source"
            model={model}
            onPage={onPage}
            empty={links.inNofollow.length ? "No followed link to it in body text." : "No page links here in its body text."}
          />
        </LinkGroup>
        {links.inNofollow.length > 0 && (
          <LinkGroup label="Nofollow, not counted" count={links.inNofollow.length}>
            <LinkList edges={links.inNofollow} end="source" model={model} onPage={onPage} />
          </LinkGroup>
        )}
        {links.inSitewide.length > 0 && (
          <LinkGroup label="Nav & footer" count={links.inSitewide.length}>
            <LinkList edges={links.inSitewide} end="source" model={model} onPage={onPage} />
          </LinkGroup>
        )}
      </Sec>

      <Sec title="Links to" count={links.outContent.length + links.outSitewide.length}>
        <LinkGroup label="In body text" count={links.outContent.length}>
          <LinkList edges={links.outContent} end="target" model={model} onPage={onPage} empty="It links to no other page in its body text." />
        </LinkGroup>
        {links.outSitewide.length > 0 && (
          <LinkGroup label="Nav & footer" count={links.outSitewide.length}>
            <LinkList edges={links.outSitewide} end="target" model={model} onPage={onPage} />
          </LinkGroup>
        )}
      </Sec>
    </div>
  );
}
