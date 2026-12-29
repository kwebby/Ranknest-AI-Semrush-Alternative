import type { IlEdge, IlMap, IlPage, IlStats, IlSuggestion } from "@/lib/internal-links/types";

/**
 * Turns a raw crawl (pages + edges) into the finished IlMap: link counts,
 * internal PageRank, orphan flags and the summary stats every tab reads.
 *
 * Shared by the crawl job
 * route and by the client-side demo dataset, so it must stay dependency-free.
 *
 * Self-links and edges pointing outside the crawled set are dropped up front —
 * otherwise PageRank leaks weight into pages that were never analysed.
 */

/**
 * What the crawl saw when it fetched a page. Optional: maps saved before the crawl recorded it
 * have neither field, and the link map then simply has no broken/redirect pages to show.
 */
export interface IlFetchState {
  /** Final HTTP status after redirects; 0 = the page could not be fetched at all. */
  status?: number;
  /** Where the page redirected to (normalised), when that is not the page itself. */
  redirectTo?: string;
}

/** A crawled page before the graph maths runs; the derived fields are added by buildIlMap. */
export type IlPageSeed = Omit<IlPage, "inlinksContextual" | "outlinks" | "authority" | "isOrphan"> &
  IlFetchState & {
    /** Search Console's own wording, e.g. "Crawled - currently not indexed". */
    coverageState?: string;
  };

/** The landmark an <a> sat in on its page; "content" = none of the others. */
export type IlLinkPosition = "header" | "nav" | "content" | "footer" | "aside";

/**
 * rel="nofollow" links still count as outlinks but never as contextual inlinks. `position` is
 * where the link sat in the page's markup (absent on maps saved before the crawl recorded it); it
 * is shown, never counted — `placement` stays the sitewide-or-not call the counts rest on.
 */
export type IlEdgeSeed = IlEdge & { nofollow?: boolean; position?: IlLinkPosition };

export interface IlBuiltPage extends IlPage, IlFetchState {
  /** Every inbound link, nav/footer included (inlinksContextual excludes those). */
  inlinks: number;
  coverageState?: string;
}

export interface IlBuiltStats extends IlStats {
  /** Contextual + boilerplate. */
  totalLinks: number;
}

export interface IlBuiltMap extends Omit<IlMap, "pages" | "edges" | "stats"> {
  pages: IlBuiltPage[];
  edges: IlEdgeSeed[];
  stats: IlBuiltStats;
  /** Shown above the report — used by the demo dataset to explain itself. */
  note?: string;
}

export interface IlBuildInput {
  property: string;
  demo?: boolean;
  pages: IlPageSeed[];
  edges: IlEdgeSeed[];
  suggestions?: IlSuggestion[];
  note?: string;
  /** Pinned timestamp — the demo map uses it so its output never changes. */
  now?: string;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Homepages are never orphans, even with zero inbound in-content links. */
function isRoot(url: string): boolean {
  try {
    return new URL(url).pathname.replace(/\/$/, "") === "";
  } catch {
    return false;
  }
}

/** Classic PageRank over the internal link graph; dangling weight is redistributed evenly. */
function pageRank(nodes: string[], edges: IlEdgeSeed[], damping = 0.85, iterations = 40): Map<string, number> {
  const index = new Map(nodes.map((u, i) => [u, i]));
  const n = nodes.length;
  if (!n) return new Map();

  const incoming: number[][] = nodes.map(() => []);
  const outDegree: number[] = Array(n).fill(0);
  for (const e of edges) {
    const s = index.get(e.source);
    const t = index.get(e.target);
    if (s != null && t != null) {
      incoming[t].push(s);
      outDegree[s]++;
    }
  }

  let rank: number[] = Array(n).fill(1 / n);
  for (let it = 0; it < iterations; it++) {
    let dangling = 0;
    for (let i = 0; i < n; i++) if (outDegree[i] === 0) dangling += rank[i];
    const next: number[] = Array(n).fill((1 - damping) / n + (damping * dangling) / n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (const src of incoming[i]) sum += rank[src] / outDegree[src];
      next[i] += damping * sum;
    }
    rank = next;
  }

  const out = new Map<string, number>();
  nodes.forEach((u, i) => out.set(u, rank[i]));
  return out;
}

export function buildIlMap(input: IlBuildInput): IlBuiltMap {
  const { property, demo, pages, edges } = input;
  const known = new Set(pages.map((p) => p.url));
  const links = edges.filter((e) => e.source !== e.target && known.has(e.source) && known.has(e.target));

  const inlinks = new Map<string, number>();
  const contextual = new Map<string, number>();
  const outlinks = new Map<string, number>();
  for (const e of links) {
    outlinks.set(e.source, (outlinks.get(e.source) ?? 0) + 1);
    inlinks.set(e.target, (inlinks.get(e.target) ?? 0) + 1);
    if (e.placement === "content" && !e.nofollow) contextual.set(e.target, (contextual.get(e.target) ?? 0) + 1);
  }

  const rank = pageRank(
    pages.map((p) => p.url),
    links,
  );
  const max = Math.max(1e-9, ...pages.map((p) => rank.get(p.url) ?? 0));

  const built: IlBuiltPage[] = pages.map((p) => {
    const ctx = contextual.get(p.url) ?? 0;
    return {
      ...p,
      inlinks: inlinks.get(p.url) ?? 0,
      inlinksContextual: ctx,
      outlinks: outlinks.get(p.url) ?? 0,
      isOrphan: p.indexed && ctx === 0 && !isRoot(p.url),
      authority: Math.round(((rank.get(p.url) ?? 0) / max) * 100),
    };
  });

  const suggestions = (input.suggestions ?? []).filter((s) => known.has(s.targetUrl) && known.has(s.sourceUrl));
  const indexed = built.filter((p) => p.indexed);

  const stats: IlBuiltStats = {
    pages: built.length,
    indexedPages: indexed.length,
    totalLinks: links.length,
    contextualLinks: links.filter((e) => e.placement === "content").length,
    orphans: indexed.filter((p) => p.isOrphan).length,
    avgInlinks: indexed.length ? round1(indexed.reduce((a, p) => a + p.inlinksContextual, 0) / indexed.length) : 0,
    opportunities: suggestions.length,
    weakPages: indexed.filter((p) => !p.isOrphan && p.inlinksContextual < 3).length,
  };

  return {
    property,
    demo,
    generatedAt: input.now ?? new Date().toISOString(),
    pages: built,
    edges: links,
    suggestions,
    stats,
    note: input.note,
  };
}
