import type { IlBuiltMap, IlBuiltPage, IlEdgeSeed, IlLinkPosition } from "@/lib/internal-links/build";
import type { IlPlacement } from "@/lib/internal-links/types";

/**
 * The link map's model: what each page IS on the map (its kind), how many clicks it sits from the
 * homepage, which links get drawn, and which pages the toolbar's choices light up.
 *
 * Kept apart from the view so the rules are testable and shared: the Link Map tab and the per-page
 * mini-map both read them, so a page is an "orphan" or a "hub" in the same sense everywhere.
 *
 * Built once per map (O(pages + links)); everything a click or a keystroke needs afterwards is an
 * index lookup, which is what keeps a 5,000-page site responsive.
 *
 * Pure and dependency-free — safe on client and server.
 */

export type LinkMapKind = "home" | "hub" | "page" | "weak" | "orphan" | "redirect" | "broken" | "noindex";

/** Legend and chip order: the site's skeleton first, then what needs fixing. */
export const LINK_MAP_KINDS: readonly LinkMapKind[] = ["home", "hub", "page", "weak", "orphan", "redirect", "broken", "noindex"];

/** Authority (internal PageRank, 0–100) from which a page counts as a hub — the old map's line. */
export const HUB_AUTHORITY = 55;
/** Fewer in-content links than this is "weakly linked" — the same line as the report's stat. */
export const WEAK_INLINKS = 3;
/** Past this many pages the map draws the most authoritative ones and says how many it left out. */
export const NODE_CAP = 2000;
/** Links drawn at most; in-content links are kept first, nav/footer links fill what is left. */
export const LINK_CAP = 8000;
/**
 * The cap when nav and footer links are drawn too: higher, because sitewide links outnumber the
 * rest many times over, and at the in-content cap a large site would draw none of them at all.
 */
export const LINK_CAP_ALL = 12000;
/** Lit pages drawn past NODE_CAP at most (see DrawOptions.extra). */
export const EXTRA_CAP = 1000;

export type LinkScope = "content" | "all";
export type DepthBand = "any" | "1" | "2" | "3" | "deep" | "unreachable";
export const DEPTH_BANDS: readonly DepthBand[] = ["any", "1", "2", "3", "deep", "unreachable"];
/** A page this many clicks or more from the homepage is "deep". */
export const DEEP_CLICKS = 4;

export interface LinkMapPage {
  page: IlBuiltPage;
  kind: LinkMapKind;
  /** Clicks from the homepage over any link (nav included); null = no path from it. */
  depth: number | null;
}

export interface LinkMapModel {
  home: string | null;
  pages: Map<string, LinkMapPage>;
  /** Every url, most authoritative first: the order the cap keeps them in. */
  order: string[];
  inbound: Map<string, IlEdgeSeed[]>;
  outbound: Map<string, IlEdgeSeed[]>;
  counts: Map<LinkMapKind, number>;
  maxDepth: number;
  /** The crawl recorded where on the page each link sits (newer crawls only). */
  hasPositions: boolean;
  /**
   * The report's own counts (its stat cards): every orphan, and every indexed non-orphan page with
   * fewer than WEAK_INLINKS in-content links. A page has ONE kind on the map — its most urgent —
   * so the Orphan and Weakly linked chips can count fewer; the toolbar says where the rest went.
   */
  reportCounts: { orphan: number; weak: number };
}

export function isHomeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.pathname.replace(/\/$/, "") === "" && !u.search;
  } catch {
    return false;
  }
}

/** The homepage the depths count from: the root url, the most linked-to one if several spellings were crawled. */
export function findHome(pages: readonly Pick<IlBuiltPage, "url" | "inlinks">[]): string | null {
  let best: Pick<IlBuiltPage, "url" | "inlinks"> | null = null;
  for (const p of pages) if (isHomeUrl(p.url) && (!best || (p.inlinks ?? 0) > (best.inlinks ?? 0))) best = p;
  return best?.url ?? null;
}

/** A page's loose spelling: no www, no trailing slash, any scheme — how the Brain keys pages. */
export const looseKey = (url: string): string => {
  try {
    const u = new URL(url);
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url;
  }
};

/**
 * The map's own url for an address that names one of its pages, or null. A link from elsewhere
 * (the Brain drops "www.", a pasted address may carry a trailing slash) need not spell it the same.
 */
export function findPage(model: Pick<LinkMapModel, "pages">, url: string | null | undefined): string | null {
  if (!url) return null;
  if (model.pages.has(url)) return url;
  const want = looseKey(url);
  for (const u of model.pages.keys()) if (looseKey(u) === want) return u;
  return null;
}

/** A recorded fetch status in words ("404 Not found"), or null when the crawl did not record one. */
export function statusText(status: number | undefined | null): string | null {
  if (status == null) return null;
  if (status === 0) return "Could not be fetched";
  const named: Record<number, string> = { 401: "Login required", 403: "Forbidden", 404: "Not found", 410: "Gone", 429: "Too many requests" };
  if (named[status]) return `${status} ${named[status]}`;
  if (status >= 500) return `${status} Server error`;
  if (status >= 400) return `${status} Client error`;
  if (status >= 300) return `${status} Redirect`;
  return `${status} OK`;
}

/** A broken page that is simply not there (404/410), rather than one that errored or refused the crawler. */
export const isMissing = (p: Pick<IlBuiltPage, "status">): boolean => p.status === 404 || p.status === 410;

/** True when the crawl could not fetch the page or got a 4xx/5xx back. */
export const isBroken = (p: Pick<IlBuiltPage, "status">): boolean => p.status != null && (p.status === 0 || p.status >= 400);

/**
 * One kind per page, the most urgent first: a broken page that nothing links to is broken before
 * it is an orphan, and the homepage is "home" before it is a hub.
 */
export function pageKind(p: IlBuiltPage, home: string | null): LinkMapKind {
  if (isBroken(p)) return "broken";
  if (p.redirectTo) return "redirect";
  if (p.isOrphan) return "orphan";
  if (!p.indexed) return "noindex";
  if (p.url === home) return "home";
  if (p.authority >= HUB_AUTHORITY) return "hub";
  if (p.inlinksContextual < WEAK_INLINKS) return "weak";
  return "page";
}

/** Breadth-first click depth from `home` over every link. Unreachable pages are absent. */
export function clickDepths(
  urls: readonly string[],
  edges: readonly Pick<IlEdgeSeed, "source" | "target">[],
  home: string | null,
): Map<string, number> {
  const depth = new Map<string, number>();
  if (!home || !urls.includes(home)) return depth;
  const next = new Map<string, string[]>();
  for (const e of edges) (next.get(e.source) ?? next.set(e.source, []).get(e.source)!).push(e.target);
  depth.set(home, 0);
  const queue = [home];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i];
    const d = depth.get(at)! + 1;
    for (const t of next.get(at) ?? []) {
      if (depth.has(t)) continue;
      depth.set(t, d);
      queue.push(t);
    }
  }
  return depth;
}

export function buildLinkMapModel(map: Pick<IlBuiltMap, "pages" | "edges">): LinkMapModel {
  const home = findHome(map.pages);
  const urls = map.pages.map((p) => p.url);
  const depths = clickDepths(urls, map.edges, home);
  const pages = new Map<string, LinkMapPage>();
  const counts = new Map<LinkMapKind, number>();
  const reportCounts = { orphan: 0, weak: 0 };
  let maxDepth = 0;
  for (const p of map.pages) {
    if (pages.has(p.url)) continue;
    const kind = pageKind(p, home);
    const depth = depths.get(p.url) ?? null;
    if (depth != null && depth > maxDepth) maxDepth = depth;
    pages.set(p.url, { page: p, kind, depth });
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (p.indexed && p.isOrphan) reportCounts.orphan++;
    else if (p.indexed && p.inlinksContextual < WEAK_INLINKS) reportCounts.weak++;
  }
  const inbound = new Map<string, IlEdgeSeed[]>();
  const outbound = new Map<string, IlEdgeSeed[]>();
  let hasPositions = false;
  for (const e of map.edges) {
    if (!pages.has(e.source) || !pages.has(e.target)) continue;
    (inbound.get(e.target) ?? inbound.set(e.target, []).get(e.target)!).push(e);
    (outbound.get(e.source) ?? outbound.set(e.source, []).get(e.source)!).push(e);
    if (e.position) hasPositions = true;
  }
  const order = [...pages.values()]
    .sort((a, b) => b.page.authority - a.page.authority || (b.page.inlinks ?? 0) - (a.page.inlinks ?? 0) || a.page.url.localeCompare(b.page.url))
    .map((x) => x.page.url);
  // The homepage is the map's anchor: keep it in even when a site's PageRank says otherwise.
  if (home) {
    order.splice(order.indexOf(home), 1);
    order.unshift(home);
  }
  return { home, pages, order, inbound, outbound, counts, maxDepth, hasPositions, reportCounts };
}

/** The links a scope draws: in-content only, or every link. */
export const inScope = (e: Pick<IlEdgeSeed, "placement">, scope: LinkScope): boolean => scope === "all" || e.placement === "content";

export interface DrawnLink {
  source: string;
  target: string;
  /** "content" when any of the links between the pair is in-content. */
  placement: IlPlacement;
  /** How many distinct links (anchors) join the pair in this direction. */
  count: number;
}

export interface DrawnMap {
  urls: string[];
  links: DrawnLink[];
  /** Pages left out only by the cap (not hidden, just not drawn). */
  capped: number;
  /** Pages left out because their kind is switched off in the legend. */
  hiddenCount: number;
  /** Links left out by the link cap. */
  cappedLinks: number;
}

export interface DrawOptions {
  scope: LinkScope;
  hidden?: ReadonlySet<LinkMapKind>;
  nodeCap?: number;
  linkCap?: number;
  /** Drawn even past the cap (the selected page), unless its kind is hidden. Its links come first. */
  pin?: string | null;
  /**
   * Drawn even past the cap too (the path from the homepage, while it is shown on the map), and
   * the links between them kept ahead of the rest, so the path is drawn whole on any site.
   */
  pins?: readonly string[] | null;
  /**
   * Pages the toolbar lit (a kind, a depth), drawn even past the cap — up to EXTRA_CAP of them,
   * strongest first. Lighting orphans on a big site has to show its orphans, and they are exactly
   * the low-authority pages the cap leaves out.
   */
  extra?: ReadonlySet<string> | null;
}

/**
 * What goes on the canvas. Parallel links between the same two pages collapse into one line with
 * a count (the engine draws one line per pair anyway), and the caps keep the most authoritative
 * pages and the in-content links first, so a 5,000-page site draws what carries information.
 */
export function drawLinkMap(model: LinkMapModel, opts: DrawOptions): DrawnMap {
  const hidden = opts.hidden ?? new Set<LinkMapKind>();
  const nodeCap = Math.max(1, opts.nodeCap ?? NODE_CAP);
  const linkCap = Math.max(0, opts.linkCap ?? (opts.scope === "all" ? LINK_CAP_ALL : LINK_CAP));
  const visible: string[] = [];
  let hiddenCount = 0;
  for (const url of model.order) {
    if (hidden.has(model.pages.get(url)!.kind)) hiddenCount++;
    else visible.push(url);
  }
  const urls = visible.slice(0, nodeCap);
  const drawn = new Set(urls);
  if (opts.extra?.size && visible.length > nodeCap) {
    let left = EXTRA_CAP;
    for (let i = nodeCap; i < visible.length && left > 0; i++) {
      if (!opts.extra.has(visible[i])) continue;
      urls.push(visible[i]);
      drawn.add(visible[i]);
      left--;
    }
  }
  const drawable = (u: string | null | undefined): u is string => !!u && model.pages.has(u) && !hidden.has(model.pages.get(u)!.kind);
  const pin = drawable(opts.pin) ? opts.pin : null;
  const pinned = new Set<string>();
  for (const u of [pin, ...(opts.pins ?? [])]) {
    if (!drawable(u)) continue;
    pinned.add(u);
    if (!drawn.has(u)) {
      urls.push(u);
      drawn.add(u);
    }
  }

  const pairs = new Map<string, DrawnLink>();
  for (const url of urls) {
    for (const e of model.outbound.get(url) ?? []) {
      if (!drawn.has(e.target) || e.target === e.source || !inScope(e, opts.scope)) continue;
      const key = `${e.source}\n${e.target}`;
      const cur = pairs.get(key);
      if (cur) {
        cur.count++;
        if (e.placement === "content") cur.placement = "content";
      } else pairs.set(key, { source: e.source, target: e.target, placement: e.placement, count: 1 });
    }
  }
  const all = [...pairs.values()];
  // The pinned page's own links first (it was picked to be looked at, and a weak page's links
  // are the first the cap would drop) and the links between pinned pages (a path's hops), then
  // in-content links (what the map is about), then nav/footer — each in the pages' own order.
  const own = (l: DrawnLink) => (!!pin && (l.source === pin || l.target === pin)) || (pinned.has(l.source) && pinned.has(l.target));
  const first = all.filter(own);
  const content = all.filter((l) => !own(l) && l.placement === "content");
  const sitewide = all.filter((l) => !own(l) && l.placement !== "content");
  const links = [...first, ...content, ...sitewide].slice(0, linkCap);
  return { urls, links, capped: visible.length - urls.length, hiddenCount, cappedLinks: all.length - links.length };
}

/**
 * A size per page, normalised like the Brain's: against the MEDIAN, not the max, so one giant hub
 * cannot shrink every other page to a dot. Typical pages sit at 1, the most linked-to near 4.
 */
export function sizeScale(values: readonly number[]): (v: number) => number {
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  const spread = max > median && median > 0 ? Math.log(max / median) : 0;
  return (v: number) => {
    const w = Math.max(0, v);
    if (max <= 0) return 1;
    if (median <= 0) return 0.6 + 3.4 * (w / max);
    if (w <= median) return 0.6 + 0.4 * (w / median);
    return spread > 0 ? 1 + 3 * (Math.log(w / median) / spread) : 1;
  };
}

/** The inbound links a scope counts for a page (what its size says). */
export const inlinksIn = (p: IlBuiltPage, scope: LinkScope): number => (scope === "all" ? (p.inlinks ?? p.inlinksContextual) : p.inlinksContextual);

/** A page's path for labels ("/blog/post"); the bare host for the homepage. */
export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    const p = u.pathname.replace(/\/$/, "");
    return (p || (isHomeUrl(url) ? u.host.replace(/^www\./, "") : "/")) + u.search;
  } catch {
    return url;
  }
}

export const inDepthBand = (depth: number | null, band: DepthBand): boolean => {
  switch (band) {
    case "any":
      return true;
    case "unreachable":
      return depth == null;
    case "deep":
      return depth != null && depth >= DEEP_CLICKS;
    default:
      return depth != null && depth <= Number(band);
  }
};

/** A path for comparing: lower case, no trailing slash ("/" stays "/"). */
const loosePath = (path: string): string => path.toLowerCase().replace(/\/+$/, "") || "/";

/** The query as an address, when it is written as one ("https://…", "www.…", "site.com/…"). */
function queryUrl(raw: string): URL | null {
  const t = raw.trim();
  if (!/^(https?:\/\/|www\.)/i.test(t) && !/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|\?|#|$)/i.test(t)) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    u.hash = "";
    return u;
  } catch {
    return null;
  }
}

/**
 * Every page whose path, title or url contains the query, best first: the page a pasted address
 * names, then an exact path, then paths and titles that start with it, then anywhere in them; ties
 * go to the more authoritative page.
 *
 * A pasted address is read as one when it is on this site: "https://", "www.", a #fragment, a
 * trailing slash and tracking parameters never stop it matching (findPage's loose key), and its
 * path then stands in for it in the looser tiers ("https://site/blog/" lights the blog as "/blog"
 * does; the bare homepage address names the homepage alone). Text that only looks like an address
 * ("llms.txt") is searched as text.
 */
export function searchPages(model: LinkMapModel, query: string): LinkMapPage[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const asUrl = queryUrl(query);
  const hosts = new Set<string>();
  if (asUrl) for (const u of model.pages.keys()) hosts.add(looseKey(u).split("/")[0].split("?")[0]);
  const onSite = !!asUrl && hosts.has(asUrl.hostname.toLowerCase().replace(/^www\./, ""));
  const keys: string[] = [];
  let qPath: string | null = null;
  if (asUrl && onSite) {
    keys.push(looseKey(asUrl.toString()));
    if (asUrl.search) {
      const bare = new URL(asUrl.toString());
      bare.search = "";
      keys.push(looseKey(bare.toString()));
    }
    qPath = loosePath(asUrl.pathname);
  } else if (q.startsWith("/")) qPath = loosePath(q.split(/[?#]/)[0]);
  // What the looser tiers look for: the address's path, or the text itself. The homepage's address
  // has no path to look for, so it matches only itself.
  const needle = onSite ? (qPath === "/" ? null : qPath) : q;
  const scored: { m: LinkMapPage; s: number }[] = [];
  for (const m of model.pages.values()) {
    const path = pathOf(m.page.url).toLowerCase();
    const title = (m.page.title || "").toLowerCase();
    const url = m.page.url.toLowerCase();
    let s = -2;
    if (keys.length && keys.includes(looseKey(m.page.url))) s = -1;
    else if (path === q || path === `/${q}` || (qPath != null && qPath !== "/" && loosePath(path) === qPath)) s = 0;
    else if (needle != null) {
      if (path.startsWith(needle) || path.startsWith(`/${needle}`)) s = 1;
      else if (!onSite && title.startsWith(q)) s = 2;
      else if (path.includes(needle)) s = 3;
      else if (!onSite && title.includes(q)) s = 4;
      else if (!onSite && url.includes(q)) s = 5;
    }
    if (s > -2) scored.push({ m, s });
  }
  return scored.sort((a, b) => a.s - b.s || b.m.page.authority - a.m.page.authority || a.m.page.url.localeCompare(b.m.page.url)).map((x) => x.m);
}

export interface SpotlightInput {
  /** Kinds picked in the toolbar; empty = every kind. */
  kinds: ReadonlySet<LinkMapKind>;
  depth: DepthBand;
  /** Search matches; null = no search. */
  matches: ReadonlySet<string> | null;
}

/**
 * Which drawn pages the toolbar lights up (everything else fades): pages that pass every active
 * choice. null when nothing is chosen, so the map is drawn plainly.
 */
export function spotlight(model: LinkMapModel, urls: readonly string[], s: SpotlightInput): Set<string> | null {
  if (!s.kinds.size && s.depth === "any" && !s.matches) return null;
  const out = new Set<string>();
  for (const url of urls) {
    const m = model.pages.get(url);
    if (!m) continue;
    if (s.kinds.size && !s.kinds.has(m.kind)) continue;
    if (!inDepthBand(m.depth, s.depth)) continue;
    if (s.matches && !s.matches.has(url)) continue;
    out.add(url);
  }
  return out;
}

export interface LitSummary {
  /** Lit on the map. */
  shown: number;
  /** Lit in the whole crawl, kinds the legend hides left out. */
  total: number;
  /** Matching pages of a kind the legend hides. */
  hidden: number;
  /** The most pages the map draws while these choices stand. */
  cap: number;
}

/**
 * The line under the chips: how many pages the choices lit on the map, and — when that is not all
 * of them — how many they match in the crawl and why the rest are not drawn (the caps; the legend).
 * `lit` is spotlight() over the drawn pages; `pulledIn` is whether the lit pages join the drawing
 * past NODE_CAP (a chip or the depth menu do; search does not).
 */
export function litSummary(
  model: LinkMapModel,
  lit: ReadonlySet<string> | null,
  input: SpotlightInput,
  hidden: ReadonlySet<LinkMapKind>,
  pulledIn: boolean,
): LitSummary | null {
  if (!lit) return null;
  let total = 0;
  let hiddenMatches = 0;
  for (const u of spotlight(model, model.order, input) ?? []) {
    if (hidden.has(model.pages.get(u)!.kind)) hiddenMatches++;
    else total++;
  }
  const cap = model.pages.size > NODE_CAP ? NODE_CAP + (pulledIn ? EXTRA_CAP : 0) : total;
  return { shown: lit.size, total, hidden: hiddenMatches, cap };
}

/** The shortest click path from the homepage to `url` over the links of `scope`, or null. */
export function pathFromHome(model: LinkMapModel, url: string, scope: LinkScope): string[] | null {
  const home = model.home;
  if (!home || !model.pages.has(url)) return null;
  if (url === home) return [home];
  const parent = new Map<string, string>([[home, home]]);
  const queue = [home];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i];
    for (const e of model.outbound.get(at) ?? []) {
      if (!inScope(e, scope) || parent.has(e.target)) continue;
      parent.set(e.target, at);
      if (e.target === url) {
        const path = [url];
        for (let p = at; p !== home; p = parent.get(p)!) path.push(p);
        path.push(home);
        return path.reverse();
      }
      queue.push(e.target);
    }
  }
  return null;
}

export interface PageLinks {
  /** Followed links in other pages' body text: the ones "Links in" counts. */
  inContent: IlEdgeSeed[];
  /** Body-text links marked rel="nofollow": listed, never counted as links in. */
  inNofollow: IlEdgeSeed[];
  inSitewide: IlEdgeSeed[];
  outContent: IlEdgeSeed[];
  outSitewide: IlEdgeSeed[];
  /** Anchor texts other pages use to link here, most used first. */
  anchors: { text: string; count: number }[];
  /** Where on their pages the links to this one sit; null when the crawl did not record it. */
  positions: { position: IlLinkPosition; count: number }[] | null;
}

const POSITION_ORDER: readonly IlLinkPosition[] = ["content", "header", "nav", "aside", "footer"];

/** The selected page's links, split the way the panel shows them; the stronger linking page first. */
export function pageLinks(model: LinkMapModel, url: string): PageLinks {
  const authority = (u: string) => model.pages.get(u)?.page.authority ?? 0;
  const inbound = [...(model.inbound.get(url) ?? [])].sort((a, b) => authority(b.source) - authority(a.source));
  const outbound = [...(model.outbound.get(url) ?? [])].sort((a, b) => authority(b.target) - authority(a.target));
  const anchors = new Map<string, number>();
  for (const e of inbound) {
    const text = (e.anchor || "").trim() || "(no anchor)";
    anchors.set(text, (anchors.get(text) ?? 0) + 1);
  }
  let positions: PageLinks["positions"] = null;
  if (model.hasPositions) {
    const byPos = new Map<IlLinkPosition, number>();
    for (const e of inbound) if (e.position) byPos.set(e.position, (byPos.get(e.position) ?? 0) + 1);
    positions = POSITION_ORDER.filter((p) => byPos.has(p)).map((position) => ({ position, count: byPos.get(position)! }));
  }
  return {
    inContent: inbound.filter((e) => e.placement === "content" && !e.nofollow),
    inNofollow: inbound.filter((e) => e.placement === "content" && e.nofollow),
    inSitewide: inbound.filter((e) => e.placement !== "content"),
    outContent: outbound.filter((e) => e.placement === "content"),
    outSitewide: outbound.filter((e) => e.placement !== "content"),
    anchors: [...anchors.entries()].map(([text, count]) => ({ text, count })).sort((a, b) => b.count - a.count || a.text.localeCompare(b.text)),
    positions,
  };
}
