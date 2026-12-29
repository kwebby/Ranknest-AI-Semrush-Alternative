"use client";

import { useMemo } from "react";
import { Download, Maximize2 } from "lucide-react";
import { AllChip, ChipGroupLabel, ChipRow, FilterChip } from "@/components/graph/FilterChip";
import { GraphSearchBox, type SearchOption } from "@/components/graph/GraphSearchBox";
import { LINK_KIND_META, linkKindColor } from "@/components/internal-links/linkmap/palette";
import { Segmented, type SegmentedOption } from "@/components/v2/Segmented";
import {
  DEEP_CLICKS,
  DEPTH_BANDS,
  LINK_MAP_KINDS,
  inDepthBand,
  pathOf,
  type DepthBand,
  type LinkMapKind,
  type LinkMapModel,
  type LinkMapPage,
  type LinkScope,
} from "@/lib/internal-links/linkmap";

/**
 * The strip above the link map, laid out like the Brain's: search on the left, the map's own
 * controls on the right, and a row of kind chips under them.
 *
 * Everything here LIGHTS pages up rather than removing them (the rest of the site fades),
 * because a link map read without its context lies: an orphan drawn alone has nothing to be an
 * orphan of. Taking a kind off the map is the legend's eye, as on the Brain. The two exceptions
 * change what is drawn on purpose: which links (in-content only, or nav and footer too), and the
 * cap on a very large site.
 *
 * No re-crawl button here: the report's own Refresh sits right above the tabs.
 */

const SCOPES: SegmentedOption<LinkScope>[] = [
  { value: "content", label: "In-content", title: "Only links inside page text — the ones that count as votes" },
  { value: "all", label: "All links", title: "Also nav, header and footer links that sit on every page" },
];

const DEPTH_LABEL: Record<DepthBand, string> = {
  any: "Any depth",
  "1": "1 click from home",
  "2": "Up to 2 clicks",
  "3": "Up to 3 clicks",
  deep: `${DEEP_CLICKS}+ clicks (deep)`,
  unreachable: "Not reachable from home",
};

/** How many search matches the list shows; the map lights all of them. */
const SEARCH_LIST = 20;

export function LinkMapToolbar({
  model,
  query,
  setQuery,
  hits,
  onPick,
  scope,
  setScope,
  kinds,
  onToggleKind,
  onResetKinds,
  depth,
  setDepth,
  lit,
  onClear,
  onShowHidden,
  onFit,
  onPng,
}: {
  model: LinkMapModel;
  query: string;
  setQuery: (q: string) => void;
  /** Every search match, best first. */
  hits: readonly LinkMapPage[];
  onPick: (url: string) => void;
  scope: LinkScope;
  setScope: (s: LinkScope) => void;
  kinds: ReadonlySet<LinkMapKind>;
  onToggleKind: (k: LinkMapKind) => void;
  onResetKinds: () => void;
  depth: DepthBand;
  setDepth: (d: DepthBand) => void;
  /**
   * What the current choices light (null when nothing is chosen): on the map, in the whole crawl
   * (past the caps), behind kinds the legend hides, and the most the map draws.
   */
  lit: { shown: number; total: number; hidden: number; cap: number } | null;
  onClear: () => void;
  onShowHidden: () => void;
  /** Left out in the Clicks view, which has no map to fit or save. */
  onFit?: () => void;
  onPng?: () => void;
}) {
  const options = useMemo<SearchOption[]>(
    () =>
      hits.slice(0, SEARCH_LIST).map(({ page, kind, depth: d }) => {
        const path = pathOf(page.url);
        return {
          id: page.url,
          label: page.title || path,
          detail: `${LINK_KIND_META[kind].label} · ${path}${d != null ? ` · ${d === 0 ? "homepage" : `${d} click${d === 1 ? "" : "s"} deep`}` : ""}`,
          color: linkKindColor(kind),
        };
      }),
    [hits],
  );

  // Pages per depth band, so the menu says what each choice would light.
  const bandCounts = useMemo(() => {
    const out = new Map<DepthBand, number>();
    for (const band of DEPTH_BANDS) out.set(band, 0);
    for (const m of model.pages.values()) for (const band of DEPTH_BANDS) if (inDepthBand(m.depth, band)) out.set(band, out.get(band)! + 1);
    return out;
  }, [model]);

  const present = LINK_MAP_KINDS.filter((k) => (model.counts.get(k) ?? 0) > 0 || kinds.has(k));
  // The report's orphan count includes orphans that are also broken or redirecting; the map colours
  // those by the more urgent fix, so the chip says where the difference went.
  const orphansElsewhere = useMemo(() => {
    let n = 0;
    for (const m of model.pages.values()) if (m.page.isOrphan && m.kind !== "orphan") n++;
    return n;
  }, [model]);
  const hint = (k: LinkMapKind) =>
    k === "orphan" && orphansElsewhere
      ? `${LINK_KIND_META.orphan.hint}. ${orphansElsewhere} more ${orphansElsewhere === 1 ? "is" : "are"} broken or redirecting, and counted there.`
      : LINK_KIND_META[k].hint;
  // The totals above count every orphan and every weakly linked page; a dot here has one colour, its
  // most urgent fix, so these two chips can count fewer. Said in words, not left as a puzzle.
  const orphanGap = model.reportCounts.orphan - (model.counts.get("orphan") ?? 0);
  const weakGap = model.reportCounts.weak - (model.counts.get("weak") ?? 0);
  const gaps = [
    orphanGap > 0 ? `${orphanGap.toLocaleString()} orphan${orphanGap === 1 ? " shows" : "s show"} as Broken or Redirect` : "",
    weakGap > 0
      ? `${weakGap.toLocaleString()} weakly linked page${weakGap === 1 ? " shows" : "s show"} as Homepage, Hub, Broken or Redirect`
      : "",
  ].filter(Boolean);
  const chips = (problem: boolean) =>
    present
      .filter((k) => LINK_KIND_META[k].problem === problem)
      .map((k) => (
        <FilterChip
          key={k}
          label={LINK_KIND_META[k].label}
          title={hint(k)}
          color={linkKindColor(k)}
          count={model.counts.get(k) ?? 0}
          on={kinds.has(k)}
          onToggle={() => onToggleKind(k)}
        />
      ));

  return (
    <div className="relative z-30 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <GraphSearchBox
          query={query}
          setQuery={setQuery}
          options={options}
          onPick={onPick}
          placeholder="Find a page: a path, a URL or a title..."
          ariaLabel="Find a page on the map"
          emptyText="No page on this map matches that."
          footer={hits.length > SEARCH_LIST ? `${(hits.length - SEARCH_LIST).toLocaleString()} more matches are lit on the map.` : undefined}
          // A page's title can mention any website: no icon here may make the app contact one.
          untrusted
          className="flex-[1_1_200px]"
        />
        <Segmented label="Which links to draw" options={SCOPES} value={scope} onChange={setScope} />
        <select
          aria-label="Light up pages by click depth"
          value={depth}
          onChange={(e) => setDepth(e.target.value as DepthBand)}
          disabled={!model.home}
          title={model.home ? "Light up pages by how many clicks they are from the homepage" : "This crawl has no homepage, so click depth is unknown"}
          className="rn-in w-[150px]! border-line2! bg-panel! focus:border-acc!"
        >
          {DEPTH_BANDS.map((band) => (
            <option key={band} value={band}>
              {DEPTH_LABEL[band]}
              {band === "any" ? "" : ` · ${(bandCounts.get(band) ?? 0).toLocaleString()}`}
            </option>
          ))}
        </select>
        {onFit && (
          <button type="button" onClick={onFit} title="Fit the whole map in view" className="rn-btn bg-panel hover:bg-raise">
            <Maximize2 aria-hidden /> Fit
          </button>
        )}
        {onPng && (
          <button type="button" onClick={onPng} title="Download the map as it looks now, as a PNG" aria-label="Download PNG" className="rn-btn bg-panel hover:bg-raise">
            <Download aria-hidden /> PNG
          </button>
        )}
      </div>

      {present.length > 0 && (
        <div className="-mx-0.5 -my-0.5 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <ChipRow label="Light up pages by kind">
            <AllChip on={kinds.size === 0} onClick={onResetKinds} />
            <ChipGroupLabel>Site</ChipGroupLabel>
            {chips(false)}
            {present.some((k) => LINK_KIND_META[k].problem) && <ChipGroupLabel>To fix</ChipGroupLabel>}
            {chips(true)}
          </ChipRow>
          {lit != null && (
            <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-ink2" aria-live="polite">
              <span>
                {lit.total > lit.shown
                  ? `${lit.shown.toLocaleString()} of ${lit.total.toLocaleString()} pages lit (the map draws at most ${lit.cap.toLocaleString()})`
                  : `${lit.shown.toLocaleString()} page${lit.shown === 1 ? "" : "s"} lit`}
                {lit.hidden > 0 && ` · ${lit.hidden.toLocaleString()} hidden in the legend`}
              </span>
              {lit.hidden > 0 && (
                <button type="button" onClick={onShowHidden} className="rn-btn rn-btn-quiet h-[26px] px-2">
                  Show them
                </button>
              )}
              <button type="button" onClick={onClear} className="rn-btn rn-btn-quiet h-[26px] px-2">
                Clear
              </button>
            </div>
          )}
        </div>
      )}
      {gaps.length > 0 && (
        <p className="text-[11px] leading-4 text-ink2">
          Each page has one colour, its most urgent fix, so the chips can count fewer than the cards above: {gaps.join("; ")}.
        </p>
      )}
    </div>
  );
}
