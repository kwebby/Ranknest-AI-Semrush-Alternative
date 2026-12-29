import type { AuditPage, LinkGraph } from "@/lib/audit/types";

/**
 * The arithmetic behind a report's maps: which section of the site each page is in, and how many
 * clicks it is from the homepage. Everything comes from the report itself.
 *
 * Pure: no React, no DOM, so it can be tested by itself.
 */

export interface PageSection {
  /** Unique in the list: "path:blog", "host:shop.example.com", "top" or "other". */
  key: string;
  label: string;
  pages: AuditPage[];
}

function parts(url: string): { host: string; folders: string[] } {
  try {
    const u = new URL(url);
    return { host: u.hostname.replace(/^www\./, ""), folders: u.pathname.split("/").filter(Boolean) };
  } catch {
    return { host: "", folders: url.split("/").filter(Boolean) };
  }
}

/** A page's address without its site: "/guides/boots", or "/" for the homepage. */
export const pathOf = (url: string): string => url.replace(/^https?:\/\/[^/]+/, "") || "/";

/**
 * A full web address, or null. A crawled address can be only a path ("/logo.svg", "logo.svg"): that's
 * worked out from `base`, the page it was found on. Without this, a link to it would open a page of this
 * app, and its icon would ask for a website called "logo.svg".
 */
export function webAddress(address: string, base?: string): string | null {
  try {
    const url = new URL(address.trim(), base);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** A page's address without what its report's site already says: its path, or its host as well on another host. */
export function shortAddress(address: string, site: string): string {
  const host = parts(address).host;
  return !host || host === site.replace(/^www\./, "") ? pathOf(address) : address.replace(/^https?:\/\/(www\.)?/, "");
}

/** "trail-running_shoes" as words: "Trail running shoes". */
export function words(slug: string): string {
  let text = slug;
  try {
    text = decodeURIComponent(slug);
  } catch {
    // Not valid percent-encoding: show it as it is.
  }
  text = text.replace(/\.\w{2,5}$/, "").replace(/[-_]+/g, " ").trim() || slug;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A page's short name, for a tile or a dot: the last part of its address, as words. */
export function pageName(url: string): string {
  const { folders } = parts(url);
  return folders.length ? words(folders[folders.length - 1]) : "Home";
}

/**
 * Pages by section, biggest first. A section is the first folder of the address when pages sit inside
 * it ("/blog" and "/blog/tents" are both in Blog). Everything else is "Top level". Pages on another
 * host, such as a subdomain, are grouped under that host. After `limit` sections, the smallest share
 * "Other sections".
 */
export function pageSections(pages: readonly AuditPage[], limit = 8): PageSection[] {
  const at = pages.map((page) => ({ page, ...parts(page.url) }));
  const hosts = new Map<string, number>();
  for (const p of at) hosts.set(p.host, (hosts.get(p.host) ?? 0) + 1);
  const main = [...hosts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  const folders = new Set(at.filter((p) => p.host === main && p.folders.length > 1).map((p) => p.folders[0]));

  const found = new Map<string, PageSection>();
  for (const { page, host, folders: path } of at) {
    const [key, label] =
      host !== main ? [`host:${host}`, host]
      : path.length && folders.has(path[0]) ? [`path:${path[0]}`, words(path[0])]
      : ["top", "Top level"];
    const section = found.get(key);
    if (section) section.pages.push(page);
    else found.set(key, { key, label, pages: [page] });
  }

  const sorted = [...found.values()].sort((a, b) => b.pages.length - a.pages.length);
  if (sorted.length <= limit) return sorted;
  const rest = sorted.slice(limit - 1);
  return [...sorted.slice(0, limit - 1), { key: "other", label: "Other sections", pages: rest.flatMap((s) => s.pages) }];
}

/** The crawl graph holds at most this many links (lib/audit/report buildLinkGraph). */
const MAX_LINKS = 1400;

export interface Band {
  key: string;
  label: string;
  /** Indexes into graph.nodes. */
  nodes: number[];
}

/**
 * The crawl graph's pages by how many clicks they are from the homepage, following the links the
 * crawl found. Pages no path leads to come last.
 *
 * A big site's graph leaves out some pages and links, so a path could be missing from it. Then (and
 * when the homepage wasn't crawled) this uses the crawl's own depth instead, and `byLinks` is false.
 * That depth counts from the crawl's starting pages, which include the sitemap's.
 */
export function clickBands(graph: LinkGraph, totalPages: number): { byLinks: boolean; bands: Band[] } {
  const { nodes, edges } = graph;
  const home = nodes.findIndex((n) => pathOf(n.id).replace(/[?#].*$/, "") === "/");
  const byLinks = home >= 0 && nodes.length >= totalPages && edges.length <= MAX_LINKS;

  let level = nodes.map((n) => n.depth);
  if (byLinks) {
    const out: number[][] = nodes.map(() => []);
    for (const e of edges) out[e.s]?.push(e.t);
    level = nodes.map(() => -1);
    level[home] = 0;
    for (let queue = [home]; queue.length; ) {
      const next: number[] = [];
      for (const from of queue) {
        for (const to of out[from]) {
          if (level[to] !== -1) continue;
          level[to] = level[from] + 1;
          next.push(to);
        }
      }
      queue = next;
    }
  }

  const bands = [...new Set(level)]
    .sort((a, b) => (a === -1 ? 1 : b === -1 ? -1 : a - b))
    .map((n) => ({
      key: String(n),
      label:
        n === -1 ? "No path"
        : !byLinks ? `Depth ${n}`
        : n === 0 ? "Homepage"
        : `${n} ${n === 1 ? "click" : "clicks"}`,
      nodes: nodes.map((_, i) => i).filter((i) => level[i] === n),
    }));
  return { byLinks, bands };
}

/**
 * Places each band's pages in rows, strongest first, under the band before it. A named page takes
 * `wide` cells, so its name has room beside its dot.
 */
export function layoutBands(
  bands: readonly Band[],
  score: (node: number) => number,
  named: ReadonlySet<number>,
  { perRow, cell, left, wide }: { perRow: number; cell: number; left: number; wide: number },
): { spots: Map<number, { x: number; y: number }>; tops: number[]; height: number } {
  const spots = new Map<number, { x: number; y: number }>();
  const tops: number[] = [];
  let top = 4;
  for (const band of bands) {
    tops.push(top);
    let col = 0;
    let row = 0;
    for (const node of [...band.nodes].sort((a, b) => score(b) - score(a))) {
      const cells = named.has(node) ? Math.min(wide, perRow) : 1;
      if (col + cells > perRow) {
        col = 0;
        row += 1;
      }
      spots.set(node, { x: left + col * cell + cell / 2, y: top + row * cell + cell / 2 });
      col += cells;
    }
    top += Math.max(36, (row + 1) * cell) + 12;
  }
  return { spots, tops, height: Math.max(0, top - 8) };
}
