"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { ForceGraph } from "@/components/graph/ForceGraph";
import { GraphLegend, LEGEND_CLOSED, LEGEND_INSET } from "@/components/graph/GraphLegend";
import type { ForceGraphHandle, GraphLink, GraphNode } from "@/components/graph/types";
import { ClickMap } from "@/components/internal-links/linkmap/ClickMap";
import { LinkMapToolbar } from "@/components/internal-links/linkmap/LinkMapToolbar";
import { MapTable } from "@/components/internal-links/linkmap/MapTable";
import { LINK_KIND_META, LINK_KIND_RING, LINK_LABELS, LINK_MAP_COLORS, LINK_MAP_LABELS, linkKindColor } from "@/components/internal-links/linkmap/palette";
import { SiteText } from "@/components/v2/SiteIcon";
import type { IlBuiltMap } from "@/lib/internal-links/build";
import {
  LINK_MAP_KINDS,
  NODE_CAP,
  drawLinkMap,
  inlinksIn,
  isMissing,
  litSummary,
  statusText,
  pathOf,
  searchPages,
  sizeScale,
  spotlight,
  type DepthBand,
  type LinkMapKind,
  type LinkMapModel,
  type LinkMapPage,
  type LinkScope,
} from "@/lib/internal-links/linkmap";

/**
 * The Link Map tab of /seo/internal-links — the site's pages and the links between them, drawn
 * the way the Brain draws the user's work: the same live engine and controls, look, legend,
 * search and chip row, with link-audit content in them. The selected page's details are in the
 * report's own panel (LinkDetails).
 *
 * Decisions worth knowing before changing this file:
 *
 *   - The table of the same pages is always on the page, under the map. The views only change what's
 *     above it: the map at half height, the map filling the window, or pages by clicks from home
 *     (ClickMap). The map stays mounted behind the Clicks view, so it keeps its layout; hidden, it
 *     stops moving.
 *   - The model (kinds, depths, indexes) is built once per crawl in lib/internal-links/linkmap;
 *     nothing on the canvas is recomputed on a click or a keystroke except the highlight set, so
 *     the engine only re-lays-out when what is DRAWN changes (which links, hidden kinds).
 *   - The toolbar lights pages up; the legend's eye takes a kind off the map (see the toolbar).
 *   - Lines run from the linking page to the page it links to; nav/footer links are drawn muted
 *     and weak, or a sitewide menu pulls the whole site into one hairball.
 *   - Plain scrolling scrolls the report (this map sits under the report's stats); pinch or
 *     ⌘/Ctrl+scroll zooms, and the engine says so when a plain scroll passes through.
 *   - A very large site draws its NODE_CAP most authoritative pages; a page picked from search
 *     or the details panel, and the pages a chip or the depth menu lights, are pulled in past the cap.
 */

const HIDDEN_KEY = "ranknest.linkmap.hiddenKinds";

const readHidden = (): ReadonlySet<LinkMapKind> => {
  try {
    const raw = JSON.parse(window.localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((k): k is LinkMapKind => (LINK_MAP_KINDS as readonly string[]).includes(k)) : []);
  } catch {
    return new Set();
  }
};

const writeHidden = (kinds: ReadonlySet<LinkMapKind>) => {
  try {
    window.localStorage.setItem(HIDDEN_KEY, JSON.stringify([...kinds]));
  } catch {
    /* storage can be unavailable; hiding still works for this visit */
  }
};

const truncate = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** Depth as the hover card says it; "unknown" when the crawl has no homepage. */
const depthPhrase = (model: LinkMapModel, d: number | null): string =>
  !model.home ? "click depth unknown (no homepage in this crawl)" : d == null ? "not reachable from home" : d === 0 ? "the homepage" : `${d} click${d === 1 ? "" : "s"} deep`;

/** What the hover card calls a page: its kind, and for a broken one the status it answered. */
const kindPhrase = ({ page, kind }: LinkMapPage): string =>
  kind === "broken"
    ? `${isMissing(page) ? "Broken" : "Error"} · ${statusText(page.status) ?? "not fetched"}`
    : kind === "redirect" && page.redirectTo
      ? `Redirect · to ${pathOf(page.redirectTo)}`
      : LINK_KIND_META[kind].label;

/**
 * The map as a PNG with its key: the frame as drawn, then a band under it naming each colour (and
 * ring), which links are drawn, and the site — a picture of a map without them is a puzzle.
 */
async function pngWithLegend(
  frame: string,
  cssWidth: number,
  items: { label: string; color: string; count: number; ring?: "solid" | "dashed" | "dotted" }[],
  caption: string,
): Promise<string> {
  // A canvas can't read theme tokens, so each one is looked up.
  const css = getComputedStyle(document.documentElement);
  const token = (color: string) => {
    const name = /^var\((--[\w-]+)\)$/.exec(color)?.[1];
    return (name && css.getPropertyValue(name).trim()) || color;
  };
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = reject;
    i.src = frame;
  });
  const s = cssWidth > 0 ? img.width / cssWidth : 1;
  const font = `${12 * s}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
  const pad = 14 * s;
  const rowH = 22 * s;
  const probe = document.createElement("canvas").getContext("2d");
  if (!probe) return frame;
  probe.font = font;
  // Lay the items out in rows that fit the width, the caption on a row of its own.
  const rows: { x: number; item: (typeof items)[number] }[][] = [[]];
  let x = pad;
  for (const item of items) {
    const w = 16 * s + probe.measureText(`${item.label} ${item.count.toLocaleString()}`).width + 18 * s;
    if (x + w > img.width - pad && rows[rows.length - 1].length) {
      rows.push([]);
      x = pad;
    }
    rows[rows.length - 1].push({ x, item });
    x += w;
  }
  const band = pad * 2 + rowH * (rows.length + 1);
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height + band;
  const ctx = canvas.getContext("2d");
  if (!ctx) return frame;
  ctx.fillStyle = token("var(--panel)");
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  ctx.fillStyle = token("var(--line)");
  ctx.fillRect(0, img.height, canvas.width, Math.max(1, s));
  ctx.font = font;
  ctx.textBaseline = "middle";
  const ink = token("var(--ink)");
  rows.forEach((row, r) => {
    const y = img.height + pad + rowH * r + rowH / 2;
    for (const { x: rx, item } of row) {
      ctx.beginPath();
      ctx.arc(rx + 5 * s, y, 5 * s, 0, Math.PI * 2);
      ctx.fillStyle = token(item.color);
      ctx.fill();
      if (item.ring) {
        ctx.setLineDash(item.ring === "dashed" ? [3 * s, 2 * s] : item.ring === "dotted" ? [1 * s, 2 * s] : []);
        ctx.lineWidth = 1.5 * s;
        ctx.strokeStyle = token(item.color);
        ctx.beginPath();
        ctx.arc(rx + 5 * s, y, 8 * s, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.fillStyle = ink;
      ctx.fillText(`${item.label} ${item.count.toLocaleString()}`, rx + 16 * s, y);
    }
  });
  ctx.fillStyle = ink;
  ctx.fillText(caption, pad, img.height + pad + rowH * rows.length + rowH / 2);
  return canvas.toDataURL("image/png");
}

/** A line floating over the map: nothing matches, a page that isn't here, a crawl in progress. */
function MapNotice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="pointer-events-auto flex max-w-[460px] flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line2 bg-panel py-1 pl-3 pr-1 text-xs">
      {children}
    </div>
  );
}

export type MapView = "both" | "map" | "clicks";

export function LinkMapView({
  map,
  model,
  view,
  wanted,
  sel,
  onSelect,
  jump,
  onFocus,
  scope,
  setScope: changeScope,
  path,
  showPath,
  onRefresh,
  refreshing = false,
  onOpenPages,
  top: totals,
}: {
  map: IlBuiltMap;
  model: LinkMapModel;
  view: MapView;
  /** The page asked for, as it was asked for: a link from elsewhere can name one this crawl doesn't have. */
  wanted: string | null;
  /** The selected page, as this crawl spells it. */
  sel: string | null;
  /** A click on the map: select this page, or nothing. The view doesn't move. */
  onSelect: (url: string | null) => void;
  /** The last page picked by name, in the details panel, say. The map flies to it when `n` changes. */
  jump: { url: string; n: number } | null;
  /** Picks a page by name. */
  onFocus: (url: string) => void;
  scope: LinkScope;
  setScope: (scope: LinkScope) => void;
  /** The selected page's shortest click path from the homepage, over the drawn links. */
  path: string[] | null;
  showPath: boolean;
  onRefresh?: () => void;
  refreshing?: boolean;
  onOpenPages: () => void;
  /** Shown above the map (the report's totals). */
  top: ReactNode;
}) {
  const handle = useRef<ForceGraphHandle>(null);
  const [hidden, setHidden] = useState<ReadonlySet<LinkMapKind>>(() => new Set());
  const [kinds, setKinds] = useState<ReadonlySet<LinkMapKind>>(() => new Set());
  const [depth, setDepth] = useState<DepthBand>("any");
  const [query, setQuery] = useState("");
  const refit = useRef(false);
  const pendingFocus = useRef<string | null>(null);

  useEffect(() => setHidden(readHidden()), []);
  // Nothing lit or searched in one crawl carries over to another.
  useEffect(() => {
    setKinds(new Set());
    setDepth("any");
    setQuery("");
  }, [model]);

  const toggleHidden = useCallback((kind: LinkMapKind) => {
    setHidden((cur) => {
      const next = new Set(cur);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      writeHidden(next);
      return next;
    });
    refit.current = true;
  }, []);
  const showAllKinds = useCallback(() => {
    setHidden((cur) => {
      if (!cur.size) return cur;
      writeHidden(new Set());
      return new Set();
    });
    refit.current = true;
  }, []);
  // Other links make another layout. Frame it once it has spread, wherever the change was made.
  const drawnScope = useRef(scope);
  if (drawnScope.current !== scope) {
    drawnScope.current = scope;
    refit.current = true;
  }

  // Pages lit by a chip or the depth menu: on a site past the cap, they join the drawing. Search
  // does not pull pages in (it would re-lay the map on every keystroke); picking a match pins it.
  const extra = useMemo(
    () => (model.pages.size > NODE_CAP && (kinds.size || depth !== "any") ? spotlight(model, model.order, { kinds, depth, matches: null }) : null),
    [model, kinds, depth],
  );
  const base = useMemo(() => drawLinkMap(model, { scope, hidden, extra }), [model, scope, hidden, extra]);
  const baseSet = useMemo(() => new Set(base.urls), [base]);
  // The selected page is pinned only when a cap cut it or its links, so selecting a page on a map
  // drawn whole never changes the arrays the engine lays out; past the link cap it is pinned so
  // its own lines are drawn (a weak page's are the first the cap drops). A path shown on the map
  // is pinned the same way, every step of it, or it would be drawn in pieces on a big site.
  const shownPath = showPath && path && path.length > 1 ? path : null;
  const capCut = base.cappedLinks > 0;
  const pin = sel && (!baseSet.has(sel) || capCut) ? sel : null;
  const pins = shownPath && (capCut || shownPath.some((u) => !baseSet.has(u))) ? shownPath : null;
  const drawn = useMemo(
    () => (pin || pins ? drawLinkMap(model, { scope, hidden, extra, pin, pins }) : base),
    [model, scope, hidden, extra, pin, pins, base],
  );
  const drawnSet = useMemo(() => (pin || pins ? new Set(drawn.urls) : baseSet), [pin, pins, drawn, baseSet]);

  const gNodes = useMemo<GraphNode[]>(() => {
    const size = sizeScale(drawn.urls.map((u) => inlinksIn(model.pages.get(u)!.page, scope)));
    return drawn.urls.map((url) => {
      const m = model.pages.get(url)!;
      const { page, kind, depth: d } = m;
      const inl = inlinksIn(page, scope);
      const ring = LINK_KIND_RING[kind];
      return {
        id: url,
        label: truncate(pathOf(url), 48),
        group: kind,
        // The homepage is the map's anchor: never a dot, even with few in-content links.
        size: kind === "home" ? Math.max(1.6, size(inl)) : size(inl),
        ...(ring ? { ring: linkKindColor(kind), ringStyle: ring } : {}),
        subtitle: `${kindPhrase(m)} · ${inl.toLocaleString()} link${inl === 1 ? "" : "s"} in · ${page.outlinks.toLocaleString()} out${d === 0 ? "" : ` · ${depthPhrase(model, d)}`}`,
      };
    });
  }, [drawn, model, scope]);

  const gLinks = useMemo<GraphLink[]>(
    () =>
      drawn.links.map((l) => {
        const sitewide = l.placement !== "content";
        return {
          source: l.source,
          target: l.target,
          kind: l.placement,
          muted: sitewide,
          directed: true,
          weight: sitewide ? 0.35 : Math.min(1.2, 0.5 + 0.25 * l.count),
        };
      }),
    [drawn],
  );

  // A filter change re-lays the map; frame the new set once it has spread (as the Brain does).
  useEffect(() => {
    if (!refit.current) return;
    refit.current = false;
    handle.current?.fitWhenSettled();
  }, [gNodes, gLinks]);

  const hits = useMemo(() => searchPages(model, query), [model, query]);
  const matches = useMemo(() => (query.trim() ? new Set(hits.map((h) => h.page.url)) : null), [hits, query]);

  const lit = useMemo(() => spotlight(model, drawn.urls, { kinds, depth, matches }), [model, drawn, kinds, depth, matches]);
  // What the same choices match off the map: past the caps (the line says so), or behind a kind
  // the legend hides (the line offers to show them).
  const litTotals = useMemo(() => litSummary(model, lit, { kinds, depth, matches }, hidden, !!extra), [lit, model, kinds, depth, matches, hidden, extra]);
  const highlight = useMemo<ReadonlySet<string> | null>(
    () => (shownPath ? new Set(shownPath.filter((u) => drawnSet.has(u))) : lit),
    [shownPath, drawnSet, lit],
  );

  // A page picked by name: show its kind if the legend hides it, then fly to it. One pulled into the
  // drawing for it only has a position after the engine has seen it. On arrival with a page already
  // picked (another tab, a link), wait until the layout has spread: an earlier jump frames a
  // half-grown one.
  const arrived = useRef(false);
  const jumpTo = jump?.url ?? null;
  const jumps = jump?.n ?? 0;
  const pending = useRef<string | null>(null);
  useEffect(() => {
    pending.current = jumpTo;
    const m = jumpTo ? model.pages.get(jumpTo) : undefined;
    if (m && hidden.has(m.kind)) showAllKinds();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only for a new jump: hiding a kind later must stay possible
  }, [jumpTo, jumps]);
  useEffect(() => {
    const first = !arrived.current;
    arrived.current = true;
    // Arriving with a selection that nobody picked by name in this visit (a link's page).
    if (first && !pending.current) pending.current = sel;
    const id = pending.current;
    if (!id || !drawnSet.has(id)) return;
    const t = setTimeout(
      () => {
        pending.current = null;
        handle.current?.focusNode(id, 1.6);
      },
      first ? 1200 : 120,
    );
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sel` only matters on arrival
  }, [drawnSet, jumps]);

  const clearLit = useCallback(() => {
    setKinds(new Set());
    setDepth("any");
    setQuery("");
  }, []);
  // Lighting a kind or a depth asks "where are they?": pull back to the whole site, or the lit
  // pages may all be off-screen behind a camera still zoomed on the last selection. Past the cap
  // the lit pages join the drawing, so frame them once they have positions.
  const big = model.pages.size > NODE_CAP;
  const frameLit = useCallback(() => {
    if (big) refit.current = true;
    else handle.current?.zoomToFit(600);
  }, [big]);
  const toggleKind = useCallback(
    (k: LinkMapKind) => {
      setKinds((cur) => {
        const next = new Set(cur);
        if (next.has(k)) next.delete(k);
        else next.add(k);
        return next;
      });
      frameLit();
    },
    [frameLit],
  );
  const pickDepth = useCallback(
    (d: DepthBand) => {
      setDepth(d);
      if (d !== "any") frameLit();
    },
    [frameLit],
  );

  const legendItems = useMemo(
    () =>
      LINK_MAP_KINDS.filter((k) => (model.counts.get(k) ?? 0) > 0).map((k) => ({
        key: k,
        label: LINK_KIND_META[k].label,
        color: linkKindColor(k),
        count: model.counts.get(k) ?? 0,
        ring: LINK_KIND_RING[k],
        hint: LINK_KIND_META[k].hint,
      })),
    [model],
  );

  const downloadPng = useCallback(async () => {
    const frame = handle.current?.toPNG();
    if (!frame) return;
    const canvas = document.getElementById("il-link-graph");
    const site = (() => {
      try {
        return new URL(model.home ?? model.order[0] ?? "").host.replace(/^www\./, "");
      } catch {
        return "";
      }
    })();
    const caption = [
      site,
      scope === "content" ? "In-content links" : "All links, nav and footer included",
      `${drawn.urls.length.toLocaleString()} of ${model.pages.size.toLocaleString()} pages drawn`,
      "Bigger dots have more links in",
    ]
      .filter(Boolean)
      .join(" · ");
    let data = frame;
    try {
      data = await pngWithLegend(frame, canvas?.clientWidth ?? 0, legendItems, caption);
    } catch {
      /* the frame alone is still worth having */
    }
    const a = document.createElement("a");
    a.href = data;
    a.download = "internal-link-map.png";
    a.click();
  }, [model, scope, drawn, legendItems]);

  const total = model.pages.size;
  const empty = total === 0;
  const allHidden = !empty && drawn.urls.length === 0;
  const nothingLit = !!highlight && highlight.size === 0 && !allHidden;
  // A link (the Brain, a pasted address) named a page this crawl does not have.
  const missing = wanted && !sel ? wanted : null;
  const onClicks = view === "clicks";
  // The animation bar's height: notes float above it.
  const [bar, setBar] = useState(0);
  const aboveBar = bar ? bar + 20 : 10;
  const [legendOpen, setLegendOpen] = useState(false);
  const insets = useMemo(() => ({ left: legendOpen ? LEGEND_INSET : 0, top: LEGEND_CLOSED }), [legendOpen]);

  return (
    <>
      <div className={`flex flex-col gap-3 ${view === "both" ? "" : "min-h-full"}`}>
        {totals}
        <LinkMapToolbar
          model={model}
          query={query}
          setQuery={setQuery}
          hits={hits}
          onPick={onFocus}
          scope={scope}
          setScope={changeScope}
          kinds={kinds}
          onToggleKind={toggleKind}
          onResetKinds={() => setKinds(new Set())}
          depth={depth}
          setDepth={pickDepth}
          lit={litTotals}
          onClear={clearLit}
          onShowHidden={showAllKinds}
          onFit={onClicks ? undefined : () => handle.current?.zoomToFit(600)}
          onPng={onClicks ? undefined : () => void downloadPng()}
        />

        <section
          aria-label={`Link map, ${drawn.urls.length.toLocaleString()} pages and ${drawn.links.length.toLocaleString()} links`}
          className={`relative overflow-hidden rounded-lg border border-line bg-bg ${
            view === "both" ? "h-[max(300px,calc(var(--page-h)*0.46))] shrink-0" : "min-h-[320px] flex-1"
          }`}
        >
          <div className={onClicks ? "hidden" : "absolute inset-0"}>
            <ForceGraph
              ref={handle}
              nodes={gNodes}
              links={gLinks}
              colors={LINK_MAP_COLORS}
              groupLabels={LINK_MAP_LABELS}
              selectedId={sel}
              onSelect={onSelect}
              highlight={highlight}
              height="100%"
              live
              pulses
              sensors
              cloud
              hoverNeighbors
              noNeighborsText="No links drawn"
              linkLabels={LINK_LABELS}
              labels="auto"
              arrows
              scrollZoom="modifier"
              controls="on"
              motionKey="ranknest.linkmap.motion"
              insets={insets}
              onBar={setBar}
              label="Link map. The table below has the same pages"
              canvasId="il-link-graph"
            />

            {!empty && (
              <GraphLegend
                items={legendItems}
                hidden={hidden}
                hiddenCount={drawn.hiddenCount}
                onToggle={(key) => toggleHidden(key as LinkMapKind)}
                onShowAll={showAllKinds}
                storageKey="ranknest.linkmap.legend"
                maxHeight={`calc(100% - ${aboveBar + 10}px)`}
                onOpen={setLegendOpen}
                footnote="Bigger dots have more links in. Lines run from the linking page to the page it links to. Rings mark an orphan (solid), a broken page (dashed) and a redirect (dotted)."
              />
            )}

            {(drawn.capped > 0 || drawn.cappedLinks > 0) && (
              <p
                role="note"
                className="pointer-events-none absolute right-2.5 z-[5] max-w-[calc(100%-20px)] rounded-md bg-panel px-2 py-[3px] text-[11px] leading-4 text-ink2"
                style={{ bottom: aboveBar }}
              >
                {drawn.capped > 0 &&
                  `Showing ${drawn.urls.length.toLocaleString()} of ${(total - drawn.hiddenCount).toLocaleString()} pages, the strongest first; search finds the rest. `}
                {drawn.cappedLinks > 0 &&
                  `Drawing ${drawn.links.length.toLocaleString()} of ${(drawn.links.length + drawn.cappedLinks).toLocaleString()} links, in-content first.`}
              </p>
            )}
          </div>

          {onClicks && !empty && !allHidden && (
            <ClickMap
              model={model}
              scope={scope}
              hidden={hidden}
              selected={sel}
              path={shownPath}
              lit={lit}
              suggestions={map.suggestions}
              onSelect={onFocus}
            />
          )}

          {empty && (
            <div className="absolute inset-0 z-[15] flex items-center justify-center overflow-y-auto p-4">
              <div className="m-auto flex w-full max-w-[400px] flex-col items-center gap-3 rounded-lg border border-line2 bg-panel px-5 py-6 text-center text-xs text-ink2">
                <h2 className="text-[14px] font-semibold leading-5 text-ink">No pages to map</h2>
                <p>This crawl found no pages. Re-crawl the site, or start a new audit from another source.</p>
                {onRefresh && (
                  <button type="button" onClick={onRefresh} disabled={refreshing} className="rn-btn rn-btn-pri">
                    <RefreshCw aria-hidden className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} /> Re-crawl
                  </button>
                )}
              </div>
            </div>
          )}

          {allHidden && (
            <div className="pointer-events-none absolute inset-0 z-[15] flex items-center justify-center p-4">
              <div className="pointer-events-auto flex flex-col items-center gap-3 rounded-lg border border-line2 bg-panel px-8 py-5 text-xs text-ink2">
                <p>Everything is hidden.</p>
                <button type="button" onClick={showAllKinds} className="rn-btn rn-btn-pri">
                  Show all
                </button>
              </div>
            </div>
          )}

          <div
            className="pointer-events-none absolute right-2.5 z-[12] flex flex-col items-center gap-1.5"
            style={{ left: onClicks ? 10 : 10 + insets.left, top: onClicks ? 40 : 58 }}
          >
            {nothingLit && (
              <MapNotice>
                <span>{litTotals?.hidden ? "The pages that match are hidden in the legend." : "No page on the map matches."}</span>
                <span className="flex">
                  {litTotals?.hidden ? (
                    <button type="button" onClick={showAllKinds} className="rn-btn rn-btn-quiet rn-btn-sm">
                      Show them
                    </button>
                  ) : null}
                  <button type="button" onClick={clearLit} className="rn-btn rn-btn-quiet rn-btn-sm">
                    Clear
                  </button>
                </span>
              </MapNotice>
            )}

            {missing && (
              <MapNotice>
                <span className="min-w-0 flex-[1_1_240px] [overflow-wrap:anywhere]">
                  {/* A link can name any address, so its icon may not make the app contact it. */}
                  This crawl has no page at <b className="font-semibold"><SiteText untrusted>{missing}</SiteText></b>. The page may be newer than the crawl, or outside the
                  pages it read.
                </span>
                <button type="button" onClick={() => onSelect(null)} className="rn-btn rn-btn-quiet rn-btn-sm">
                  Dismiss
                </button>
              </MapNotice>
            )}

            {refreshing && !empty && (
              <MapNotice>
                <LoaderCircle aria-hidden className="size-3.5 animate-spin text-ink2 motion-reduce:animate-none" />
                <span className="py-1 pr-2">Re-crawling. The map updates when it finishes.</span>
              </MapNotice>
            )}
          </div>
        </section>
      </div>

      {!empty && (
        <MapTable
          model={model}
          urls={drawn.urls}
          lit={highlight}
          scope={scope}
          suggestions={map.suggestions}
          selected={sel}
          onPick={onFocus}
          onOpenPages={onOpenPages}
        />
      )}
    </>
  );
}
