"use client";

/**
 * Competitors on the map: every business seen in your grid scans (solid pins), and nearby businesses
 * in your category found with a paid search (hollow pins). Choose a pin for its card, anchored on the
 * map: how it ranks on the latest scan, its details, and what to do next. "Show their grid" morphs the
 * scan's pins to their ranks, ring by ring from the centre; "Compare with you" puts both grids side by
 * side; Follow is free; Profile details is a paid My Business Info. The table under the map lists them
 * all, best average total rank first, and follows the map (hover and choose).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Grid3x3, Map as MapIcon, MapPin, Radar, Search, Swords, Table2, X } from "lucide-react";
import { PageTools } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { BUSINESS_LISTINGS_PRICE } from "@/lib/dataforseo/prices";
import { metricsFor } from "@/lib/local/grid/metrics";
import type { LocalBusiness, LocalRun } from "@/lib/local/types";
import type { NeighboursData } from "@/lib/local/grid/types";
import { LocalMap, type MapApi } from "./map/LocalMap";
import { useReducedMotion } from "./map/motion";
import { SHORT, useMedia } from "./map/useMedia";
import type { View } from "./map/projection";
import { PlaceMarker, YouMarker } from "./map/pins";
import { GridLayer } from "./grid/GridLayer";
import { fmtPct, fmtRank, shortDate } from "./grid/GridMetrics";
import { useGridRun, useGridRunsData } from "./grid/useGrid";
import { RaceList, type RaceRow } from "./timeline/RaceList";
import { TimelineBar } from "./timeline/TimelineBar";
import { stepLabels, stepsOf } from "./timeline/timeline";
import { useTimeline } from "./timeline/useTimeline";
import { CompetitorCard } from "./competitors/CompetitorCard";
import { CompetitorTable } from "./competitors/CompetitorTable";
import { spreadPins } from "./competitors/spread";
import { competitorsOf, spanFor, useCompetitors, type Competitor } from "./competitors/useCompetitors";
import { LocalShell, LocalWaiting, businessHref } from "./LocalShell";
import { LocalTabs, useLocalView, type LocalTab } from "./LocalTabs";
import { Button, Card, CardHead, Empty, LINK, Notice, PriceCard, Spinner, usePaid, usd } from "./ui";
import { useBusiness } from "./useBusiness";

type Filter = "all" | "scan" | "nearby" | "watched";
type CmpView = "map" | "table" | "nearby";
const VIEW_KEYS: LocalTab<CmpView>[] = [
  { key: "map", label: "Map", icon: MapIcon },
  { key: "table", label: "Table", icon: Table2 },
  { key: "nearby", label: "Nearby", icon: Radar },
];

const CARD_W = 304;

/**
 * Where the card goes beside its pin: to the right when there's room, else the left, below the map's
 * own controls, never taller than the map (it scrolls inside). Docked to the right on narrow maps.
 */
function cardPlace(map: MapApi, x: number, y: number): { left: number; top: number; width: number; maxHeight: number } {
  const { width, height } = map.box;
  const top = Math.max(48, Math.min(y - 60, height - 8 - Math.min(440, height - 56)));
  if (width < 620) {
    const w = Math.min(CARD_W, width - 16);
    return { left: width - w - 8, top: 48, width: w, maxHeight: height - 78 };
  }
  const right = x + 22 + CARD_W <= width - 8;
  // The bottom 30 px stay clear for the map's attribution.
  return { left: right ? x + 22 : Math.max(8, x - 22 - CARD_W), top, width: CARD_W, maxHeight: height - top - 30 };
}

function FocusLine({ map, from, to, km, reduced }: { map: MapApi; from: [number, number]; to: [number, number]; km: number | null; reduced: boolean }) {
  const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const mid: [number, number] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  void map;
  return (
    <g aria-hidden pointerEvents="none">
      <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="var(--acc)" strokeWidth={2} strokeDasharray="6 5" strokeLinecap="round">
        {!reduced && <animate attributeName="stroke-dashoffset" from={String(len)} to="0" dur="0.6s" fill="freeze" />}
      </line>
      {km !== null && len > 70 && (
        <text x={mid[0]} y={mid[1] - 6} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--ink)" stroke="var(--sunk)" strokeWidth={3} paintOrder="stroke" className="tabular-nums">
          {km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`}
        </text>
      )}
    </g>
  );
}

function NearbySearch({ business, onFound }: { business: LocalBusiness; onFound: (run: LocalRun<NeighboursData>) => void }) {
  const [category, setCategory] = useState(business.category ?? "");
  const [radius, setRadius] = useState(5);
  const [limit, setLimit] = useState(50);
  const paid = usePaid((reply) => {
    if (reply.run) onFound(reply.run as LocalRun<NeighboursData>);
  });
  const categories = [...new Set([business.category, ...business.categories].filter((c): c is string => !!c))];
  return (
    <div className="flex flex-col gap-2">
      <form
        className="flex flex-wrap items-end gap-x-3 gap-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void paid.ask("/api/local/neighbours", { business: business.id, category, radiusKm: radius, limit });
        }}
      >
        <label className="rn-label min-w-[160px] flex-[1_1_180px]">
          <span>Category</span>
          <select className="rn-in" value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="rn-label w-[110px]">
          <span>Within</span>
          <select className="rn-in" value={radius} onChange={(e) => setRadius(Number(e.target.value))}>
            {[1, 2, 5, 10, 20].map((km) => (
              <option key={km} value={km}>{km} km</option>
            ))}
          </select>
        </label>
        <label className="rn-label w-[120px]">
          <span>At most</span>
          <select className="rn-in" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
            {[25, 50, 100].map((n) => (
              <option key={n} value={n}>{n} places</option>
            ))}
          </select>
        </label>
        <span className="text-[11px] text-ink2 tabular-nums">At most {usd(BUSINESS_LISTINGS_PRICE.perTask + limit * BUSINESS_LISTINGS_PRICE.perItem)}</span>
        <Button type="submit" variant="primary" disabled={!category || paid.busy !== null || !!paid.quote}>
          {paid.busy === "quote" ? <Spinner className="size-3.5" /> : <Search className="size-3.5" aria-hidden />} Find
        </Button>
      </form>
      <PriceCard paid={paid} what="Find them">
        <p className="text-ink2">Businesses listed as “{category}” within {radius} km of you, most reviewed first. They show as hollow pins.</p>
      </PriceCard>
    </div>
  );
}

function SideBySide({ business, c, data, view, onView, span, onClose }: { business: LocalBusiness; c: Competitor; data: NonNullable<ReturnType<typeof useGridRun>["run"]>; view: View | null; onView: (v: View | null) => void; span: number; onClose: () => void }) {
  const center = { lat: business.lat!, lng: business.lng! };
  const mine = metricsFor(data.data.points, business.cid);
  const theirs = metricsFor(data.data.points, c.place.cid);
  let beat = 0;
  for (const p of data.data.points) {
    if (!p.cids) continue;
    const a = p.cids.indexOf(business.cid), b = p.cids.indexOf(c.place.cid);
    if (b >= 0 && b < 20 && (a < 0 || a >= 20 || b < a)) beat++;
  }
  const side = (who: "you" | "them") => {
    const cid = who === "you" ? business.cid : c.place.cid;
    const m = who === "you" ? mine : theirs;
    return (
      <section aria-label={who === "you" ? "Your grid" : `${c.place.name}'s grid`} className="flex min-w-0 flex-1 flex-col border-line first:border-r max-[760px]:first:border-r-0 max-[760px]:first:border-b">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
          <h3 className="truncate text-xs font-semibold">{who === "you" ? `You · ${business.name}` : c.place.name}</h3>
          <span className="text-[11px] text-ink2 tabular-nums">
            SoLV {fmtPct(m.solv)} · ARP {fmtRank(m.arp)} · ATRP {fmtRank(m.atrp)}
          </span>
        </div>
        <LocalMap label={who === "you" ? "Your grid" : `${c.place.name}'s grid`} center={center} spanKm={span} view={view} onView={onView} className="h-[clamp(260px,calc(var(--page-h)-330px),560px)]">
          {(map) => (
            <>
              <GridLayer map={map} data={data.data} subject={cid} subjectName={who === "you" ? undefined : c.place.name} dropKey={`${data.id}:${who}`} interactive={false} />
              {who === "them" && c.place.lat !== null && c.place.lng !== null && (() => {
                const [x, y] = map.at(c.place.lat!, c.place.lng!);
                return <PlaceMarker x={x} y={y} name={c.place.name} label={c.place.name} kind={c.scanned ? "scan" : "nearby"} selected onSelect={() => undefined} reduced={map.reduced} />;
              })()}
            </>
          )}
        </LocalMap>
      </section>
    );
  };
  return (
    <Card as="section" padded={false} aria-labelledby="cmp-head" className="flex flex-col overflow-hidden">
      <CardHead id="cmp-head" title={`You and ${c.place.name} on “${data.data.keyword}”, ${shortDate(data.createdAt)}`}>
        <span className="flex items-center gap-3">
          <span className="text-[11px] text-ink2 tabular-nums">They beat you at {beat} of {data.data.points.filter((p) => p.cids).length} points. The two maps move together.</span>
          <Button size="sm" onClick={onClose}>
            <X aria-hidden /> Close
          </Button>
        </span>
      </CardHead>
      <div className="flex min-w-0 max-[760px]:flex-col">
        {side("you")}
        {side("them")}
      </div>
    </Card>
  );
}

function Competitors({ business, save }: { business: LocalBusiness; save: (patch: { watched: string[] }) => Promise<boolean> }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const reduced = useReducedMotion();
  const short = useMedia(SHORT);
  const [view, setView] = useLocalView(VIEW_KEYS, "map");
  const { scans, history, places, neighbours, setNeighbours, checked, setChecked, problem } = useCompetitors(business);
  const [keyword, setKeywordState] = useState<string | null>(params.get("keyword"));
  const latestScan = scans?.find((s) => s.keyword === keyword) ?? scans?.[0] ?? null;
  // The chosen keyword's scans as a timeline (the shared one every Local page plays): the pins, the
  // table and the race show each competitor as of the step.
  const keywordScans = useMemo(() => (latestScan ? (history[latestScan.keyword] ?? [latestScan]) : []), [history, latestScan]);
  const steps = useMemo(() => stepsOf(keywordScans.map((sc) => ({ at: sc.at, id: sc.runId })), { gapMs: 0 }), [keywordScans]);
  const tl = useTimeline(steps.length);
  const stepRunId = steps[tl.index]?.items[0]?.id ?? null;
  const scan = keywordScans.find((sc) => sc.runId === stepRunId) ?? latestScan;
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelectedState] = useState<string | null>(params.get("place"));
  const [hovered, setHovered] = useState<string | null>(null);
  const [gridOn, setGridOn] = useState(false);
  const [gridSubject, setGridSubject] = useState<string | null>(null);
  const [comparing, setComparing] = useState<string | null>(null);
  const [cmpView, setCmpView] = useState<View | null>(null);
  const [following, setFollowing] = useState<"saving" | null>(null);
  /** Fit shows every pin, not only the nearest 90%. */
  const [fitAll, setFitAll] = useState(false);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);

  const replaceQuery = useCallback(
    (key: string, value: string | null) => {
      const q = new URLSearchParams(window.location.search);
      if (value) q.set(key, value);
      else q.delete(key);
      const s = q.toString();
      router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
    },
    [router, pathname],
  );
  const setKeyword = (k: string) => {
    setKeywordState(k);
    tl.setIndex(Number.MAX_SAFE_INTEGER);
    setGridSubject(null);
    setComparing(null);
    replaceQuery("keyword", k);
  };
  const setSelected = (cid: string | null) => {
    setSelectedState(cid);
    if (!cid) setGridSubject(null);
    replaceQuery("place", cid);
  };

  const list = useMemo(() => competitorsOf(business, scan, places, neighbours?.data ?? null), [business, scan, places, neighbours]);
  const counts = { all: list.length, scan: list.filter((c) => c.scanned).length, nearby: list.filter((c) => c.nearby).length, watched: list.filter((c) => c.watched).length };
  const visible = list.filter((c) => filter === "all" || (filter === "scan" ? c.scanned : filter === "nearby" ? c.nearby : c.watched));
  const chosen = list.find((c) => c.place.cid === selected) ?? null;
  const youStat = scan?.stats.find((s) => s.cid === business.cid) ?? null;
  const youRow: Competitor = { place: business, scanned: true, nearby: false, watched: false, km: 0, stat: youStat };

  const wantGrid = !!scan && (gridOn || !!gridSubject || !!comparing);
  const { run: polledGrid } = useGridRun(wantGrid ? scan!.runId : null);
  // Every step's grid loaded ahead while the grid shows, so Play morphs the pins without waiting.
  const stepGrids = useGridRunsData(wantGrid ? keywordScans.map((sc) => sc.runId) : []);
  const gridRun = (scan && stepGrids[scan.runId]) || polledGrid;
  const span = spanFor(list, business.lat !== null && business.lng !== null ? { lat: business.lat, lng: business.lng } : null, scan?.radiusKm ?? null);

  useEffect(() => {
    if (selected && scans && !list.some((c) => c.place.cid === selected)) setSelectedState(null);
  }, [selected, scans, list]);

  const follow = async (c: Competitor) => {
    setFollowing("saving");
    setSaveProblem(null);
    const next = c.watched ? business.watched.filter((w) => w !== c.place.cid) : [...business.watched, c.place.cid];
    const ok = await save({ watched: next });
    if (!ok) setSaveProblem("Couldn't save who you follow. Try again.");
    setFollowing(null);
  };

  if (business.lat === null || business.lng === null) {
    return (
      <LocalShell business={business} title="Competitors">
        <Empty title="No location">Google gave this business no location, so its competitors can&apos;t be placed on a map.</Empty>
      </LocalShell>
    );
  }
  const center = { lat: business.lat, lng: business.lng };
  /** Where each visible pin is drawn at this zoom: overlapping ones spread around their spot. */
  // Fit to the pins themselves: you and the nearest 90%, so one far outlier doesn't zoom everything
  // out. The rest stay on the map, reachable by panning, and the corner says how many.
  const located = visible.filter((c) => c.place.lat !== null && c.place.lng !== null && c.km !== null).sort((a, b) => a.km! - b.km!);
  const keep = fitAll ? located.length : Math.max(Math.min(located.length, 3), Math.ceil(located.length * 0.9));
  const farther = located.length - keep;
  const fitTo = [center, ...located.slice(0, keep).map((c) => ({ lat: c.place.lat!, lng: c.place.lng! }))];
  const pinsOn = (map: MapApi) => {
    const items = visible.flatMap((c) => (c.place.lat === null || c.place.lng === null ? [] : [{ key: c.place.cid, c, ...(([x, y]) => ({ x, y }))(map.at(c.place.lat, c.place.lng)) }]));
    const [yx, yy] = map.at(center.lat, center.lng);
    const spread = spreadPins(items, 20, { x: yx, y: yy - 12 });
    return items.map((it) => ({ ...it, at: spread.get(it.key) ?? { x: it.x, y: it.y, moved: false } }));
  };
  // On a short window the map is too short for the card (and the price card it may open): it goes
  // under the map instead, in the page, where everything in it can be scrolled to.
  const cardBelow = short;
  const cardOf = (c: Competitor, docked: boolean) => (
    <CompetitorCard
      business={business}
      c={c}
      docked={docked}
      keyword={scan?.keyword ?? null}
      hasScan={!!scan}
      showingGrid={gridSubject === c.place.cid}
      onShowGrid={() => setGridSubject((g) => (g === c.place.cid ? null : c.place.cid))}
      onCompare={() => {
        setCmpView(null);
        setComparing(c.place.cid);
      }}
      onFollow={() => void follow(c)}
      following={following}
      checkedAt={checked[c.place.cid] ?? null}
      onBought={(cid, when) => setChecked((was) => ({ ...was, [cid]: when }))}
      onClose={() => setSelected(null)}
    />
  );
  const comparingC = comparing ? (list.find((c) => c.place.cid === comparing) ?? null) : null;
  const top = list.find((c) => c.stat);
  // The race: top 3 share as of the step, best first; you always in it.
  const racers = [youRow, ...list.filter((c) => c.stat && c.stat.found > 0)].filter((c) => c.stat).sort((a, b) => (b.stat!.solv ?? 0) - (a.stat!.solv ?? 0) || (a.stat!.atrp ?? 99) - (b.stat!.atrp ?? 99));
  // Beside the map there's room for a dozen.
  const raceTop = racers.slice(0, 12);
  if (youRow.stat && !raceTop.includes(youRow)) raceTop.push(youRow);
  const raceRanks = raceTop.map((c) => racers.indexOf(c) + 1);
  const raceRows: RaceRow[] = raceTop.map((c) => {
    const me = c === youRow;
    return {
      key: me ? "you" : c.place.cid,
      you: me,
      value: c.stat!.solv ?? 0,
      name: <span className={`truncate text-xs ${me ? "font-semibold" : ""}`}>{me ? `You · ${business.name}` : c.place.name}</span>,
      valueText: `${fmtPct(c.stat!.solv)} · ATRP ${fmtRank(c.stat!.atrp)}${c.stat!.top1 ? ` · #1 at ${c.stat!.top1}` : ""}`,
    };
  });

  const tabs: LocalTab<CmpView>[] = [
    { key: "map", label: "Map", icon: MapIcon, title: "Where they are, and who leads" },
    { key: "table", label: "Table", icon: Table2, count: list.length ? visible.length : null, title: "Every competitor as a row" },
    { key: "nearby", label: "Nearby", icon: Radar, count: neighbours ? counts.nearby : null, title: "Businesses in your category near you (a paid search)" },
  ];
  const timeline =
    steps.length > 0 && scan ? (
      <div className="w-[min(560px,100%)]">
        <TimelineBar tl={tl} labels={stepLabels(steps)} details={keywordScans.slice().reverse().map((sc) => `${sc.size} × ${sc.size}, ${sc.radiusKm} km`)} label={`Competitors on “${scan.keyword}” over time`} />
      </div>
    ) : null;
  // Which scan the ranks come from, and which competitors show: the same on the map and in the table.
  const scanChoice = scan ? (
    <>
      {scan.runId === latestScan?.runId ? "Ranks from the latest" : "Ranks from the"}
      {scans && scans.length > 1 ? (
        <select className="rn-in h-7 w-auto max-w-[200px] py-0 text-xs font-normal" value={scan.keyword} onChange={(e) => setKeyword(e.target.value)} aria-label="Keyword">
          {scans.map((sc) => (
            <option key={sc.keyword} value={sc.keyword}>{sc.keyword}</option>
          ))}
        </select>
      ) : (
        <span>“{scan.keyword}”</span>
      )}
      <span className="font-normal text-ink2">scan, {shortDate(scan.at)}</span>
    </>
  ) : (
    "Nearby businesses"
  );
  const filterChoice = (
    <Segmented
      label="Which competitors"
      size="sm"
      options={[
        { value: "all", label: `All ${counts.all}` },
        { value: "scan", label: `In scans ${counts.scan}`, disabled: !counts.scan },
        { value: "nearby", label: `Nearby ${counts.nearby}`, disabled: !counts.nearby },
        { value: "watched", label: `Following ${counts.watched}`, disabled: !counts.watched },
      ]}
      value={filter}
      onChange={setFilter}
    />
  );
  const pickRow = (cid: string) => {
    setComparing(null);
    setSelected(cid === selected ? null : cid);
  };
  // On the Table and Nearby tabs the chosen competitor's card is the side panel; its map actions go to the Map tab.
  const sideCard =
    view !== "map" && chosen ? (
      <CompetitorCard
        business={business}
        c={chosen}
        docked
        keyword={scan?.keyword ?? null}
        hasScan={!!scan}
        showingGrid={gridSubject === chosen.place.cid}
        onShowGrid={() => {
          setGridSubject(chosen.place.cid);
          setView("map");
        }}
        onCompare={() => {
          setCmpView(null);
          setComparing(chosen.place.cid);
          setView("map");
        }}
        onFollow={() => void follow(chosen)}
        following={following}
        checkedAt={checked[chosen.place.cid] ?? null}
        onBought={(cid, when) => setChecked((was) => ({ ...was, [cid]: when }))}
        onClose={() => setSelected(null)}
      />
    ) : null;
  const nearbyList = list.filter((c) => c.nearby);
  const mapH = "h-[clamp(260px,calc(var(--page-h)-240px),680px)] max-[1060px]:h-[clamp(240px,calc(var(--page-h)-276px),680px)]";

  return (
    <LocalShell
      business={business}
      title="Competitors"
      subtitle="Who you compete with on Google Maps, where they are, and how they rank around you. Play steps through this keyword's scans."
      actions={
        view === "nearby" ? undefined : (
          <Button onClick={() => setView("nearby")}>
            <MapPin className="size-3.5" aria-hidden /> Find nearby businesses
          </Button>
        )
      }
      tabs={<LocalTabs tabs={tabs} value={view} onChange={setView} label="Competitors sections" aside={view === "nearby" ? null : timeline} />}
      inspector={sideCard}
      inspectorLabel="Competitor"
    >
      {/* Names and keywords stay in quotes: they're data, and must never choose what AI chat does. */}
      <PageTools ask={() => (top ? `How can “${business.name}” catch up with “${top.place.name}” on Google Maps${scan ? ` for “${scan.keyword}”` : ""}?` : `How can “${business.name}” beat nearby businesses on Google Maps?`)} />
      {problem && <Notice tone="bad">{`Couldn't load the competitors: ${problem}`}</Notice>}
      {saveProblem && <Notice tone="bad">{saveProblem}</Notice>}

      {view === "nearby" ? (
        <>
          <Card as="section" padded={false} aria-labelledby="cmp-near-head" className="shrink-0">
            <CardHead id="cmp-near-head" title="Find nearby businesses">
              <span className="text-[11px] text-ink2">In your category, most reviewed first. The price shows before anything is bought.</span>
            </CardHead>
            <div className="px-3 py-2.5">
              <NearbySearch
                business={business}
                onFound={(run) => {
                  setNeighbours(run);
                  setFilter("all");
                }}
              />
            </div>
          </Card>
          {neighbours ? (
            <Card as="section" padded={false} aria-labelledby="cmp-found-head" className="flex shrink-0 flex-col">
              <CardHead id="cmp-found-head" title={`Found nearby (${nearbyList.length})`}>
                <span className="text-[11px] text-ink2">
                  {shortDate(neighbours.finishedAt ?? neighbours.createdAt)}: “{neighbours.data.category}” within {neighbours.data.radiusKm} km
                  {neighbours.data.total !== null ? `, ${neighbours.data.total.toLocaleString("en-US")} listed in all` : ""}. Hollow pins on the map.
                </span>
              </CardHead>
              <CompetitorTable list={nearbyList} you={null} selected={selected} hovered={hovered} onSelect={pickRow} onHover={setHovered} scrollClass="max-h-[max(200px,calc(var(--page-h)-330px))]" />
            </Card>
          ) : (
            <Empty title="No nearby search yet" icon={Radar}>
              Find the businesses listed in your category around you. They show here and as hollow pins on the map, with how they rank in your scans.
            </Empty>
          )}
        </>
      ) : scans && !list.length ? (
        <Empty
          title="No competitors yet"
          icon={Swords}
          action={
            <span className="flex flex-wrap justify-center gap-2">
              <Link href={businessHref(business.id, "grid")} className="rn-btn rn-btn-pri">
                <Grid3x3 className="size-3.5" aria-hidden /> Scan on the map grid
              </Link>
              <Button onClick={() => setView("nearby")}>
                <MapPin className="size-3.5" aria-hidden /> Find nearby businesses
              </Button>
            </span>
          }
        >
          Every business that shows up in your map grid scans appears here, with how it ranks around you. You can also find nearby businesses in your category (paid, the price shows first).
        </Empty>
      ) : view === "table" ? (
        <Card as="section" padded={false} aria-labelledby="cmp-table-head" className="flex shrink-0 flex-col">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2 text-xs">
            <h2 id="cmp-table-head" className="flex min-w-0 flex-wrap items-center gap-1.5 font-semibold text-ink">
              {scanChoice}
            </h2>
            <span className="text-[11px] text-ink2 max-[1280px]:hidden">{scan ? "Best average total rank first. Choose a row for its card." : "Scan a keyword on the map grid to rank them."}</span>
            <span className="ml-auto">{filterChoice}</span>
          </div>
          <CompetitorTable list={visible} you={scan ? youRow : null} selected={selected} hovered={hovered} onSelect={pickRow} onHover={setHovered} scrollClass={sideCard ? "max-h-[calc(var(--page-h)-255px)]" : "max-h-[calc(var(--page-h)-215px)]"} />
        </Card>
      ) : comparingC && gridRun ? (
        <SideBySide business={business} c={comparingC} data={gridRun} view={cmpView} onView={setCmpView} span={(scan?.radiusKm ?? Math.max(span.x, span.y)) * 1.12} onClose={() => setComparing(null)} />
      ) : (
        <div onKeyDown={tl.onKeyDown} className="contents">
        <Card as="section" padded={false} aria-labelledby="cmp-map-head" className="flex shrink-0 flex-col overflow-hidden">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2 text-xs">
            <h2 id="cmp-map-head" className="flex min-w-0 flex-wrap items-center gap-1.5 font-semibold text-ink">
              {scanChoice}
            </h2>
            <span className="ml-auto">{filterChoice}</span>
          </div>
          {!scans ? (
            <p role="status" className="flex items-center gap-2 px-4 py-6 text-xs text-ink2">
              <Spinner className="size-4" /> Loading…
            </p>
          ) : (
            <div className="flex min-w-0 max-[640px]:flex-col">
            <LocalMap
              label="Competitors around your business"
              center={center}
              spanKm={span}
              fitKey={`${scan?.keyword ?? "none"}:${filter}:${fitAll}:${located.length}`}
              className={`${mapH} min-w-0 flex-1`}
              onBackground={() => setSelected(null)}
              fitTo={fitTo}
              corner={
                <>
                  {scan && (
                    <button type="button" className="rn-chip h-7 bg-panel" aria-pressed={gridOn || !!gridSubject} onClick={() => (gridSubject ? setGridSubject(null) : setGridOn((o) => !o))} title="Show the latest scan's grid under the pins">
                      <Grid3x3 className="size-3.5" aria-hidden /> {gridSubject ? `${list.find((c) => c.place.cid === gridSubject)?.place.name ?? "Their"} grid` : "Your grid"}
                    </button>
                  )}
                  {(farther > 0 || fitAll) && located.length > 3 && (
                    <button type="button" className="rn-chip h-7 bg-panel" onClick={() => setFitAll((a) => !a)} title={fitAll ? "Fit the map to the nearest 90% again" : "Fit the map to every business, the farthest too"}>
                      {fitAll ? "Show the nearest" : `${farther} more farther away · Show all`}
                    </button>
                  )}
                </>
              }
              overlay={(map) => {
                if (cardBelow || !chosen || chosen.place.lat === null || chosen.place.lng === null) return null;
                const pin = pinsOn(map).find((p) => p.key === chosen.place.cid);
                const [x, y] = pin ? [pin.at.x, pin.at.y] : map.at(chosen.place.lat, chosen.place.lng);
                const at = cardPlace(map, x, y);
                return (
                  <div data-map-card className="pointer-events-auto absolute flex flex-col" style={{ left: at.left, top: at.top, width: at.width, maxHeight: at.maxHeight }}>
                    {cardOf(chosen, false)}
                  </div>
                );
              }}
            >
              {(map) => {
                const [yx, yy] = map.at(center.lat, center.lng);
                const pins = pinsOn(map);
                return (
                  <>
                    {gridRun && (gridOn || gridSubject) && (
                      <GridLayer
                        map={map}
                        data={gridRun.data}
                        subject={gridSubject ?? business.cid}
                        subjectName={gridSubject ? list.find((c) => c.place.cid === gridSubject)?.place.name : undefined}
                        dropKey={`grid:${gridRun.data.keyword}:${gridRun.data.size}:${gridRun.data.radiusKm}`}
                        stagger={80}
                        halos={!!gridSubject}
                        interactive={false}
                      />
                    )}
                    {chosen && chosen.place.lat !== null && chosen.place.lng !== null && (
                      <FocusLine key={chosen.place.cid} map={map} from={[yx, yy - 21]} to={map.at(chosen.place.lat, chosen.place.lng)} km={chosen.km} reduced={map.reduced} />
                    )}
                    {pins.map(({ c, x, y, at }) =>
                      at.moved ? (
                        // A spread pin keeps a thin line to its true place.
                        <g key={`at-${c.place.cid}`} aria-hidden pointerEvents="none">
                          <line x1={x} y1={y} x2={at.x} y2={at.y} stroke="var(--ink3)" strokeWidth={1} opacity={0.7} />
                          <circle cx={x} cy={y} r={2} fill="var(--ink3)" />
                        </g>
                      ) : null,
                    )}
                    {pins.map(({ c, at }, i) => {
                      const words = c.stat ? `ATRP ${fmtRank(c.stat.atrp)}, top 3 share ${fmtPct(c.stat.solv)}` : c.scanned ? "not in the top 20 on this scan" : "found nearby, not in your scans";
                      return (
                        <PlaceMarker
                          key={c.place.cid}
                          x={at.x}
                          y={at.y}
                          name={c.place.name}
                          label={`${c.place.name}${c.km !== null ? `, ${c.km.toFixed(1)} km away` : ""}: ${words}${c.watched ? ", following" : ""}`}
                          kind={c.scanned ? "scan" : "nearby"}
                          watched={c.watched}
                          selected={selected === c.place.cid}
                          hovered={hovered === c.place.cid}
                          dimmed={!!selected && selected !== c.place.cid}
                          onSelect={() => setSelected(selected === c.place.cid ? null : c.place.cid)}
                          onHover={(on) => setHovered(on ? c.place.cid : null)}
                          dropDelay={Math.min(600, i * 14)}
                          reduced={map.reduced}
                        />
                      );
                    })}
                    <YouMarker x={yx} y={yy} name={business.name} onSelect={() => setSelected(null)} />
                    {/* The name of the pin under the pointer or the focus, above every pin. */}
                    {pins
                      .filter((p) => p.key === hovered || (p.key === selected && !hovered))
                      .map(({ c, at }) => {
                        const left = at.x > map.box.width - 200;
                        return (
                          <text
                            key={`name-${c.place.cid}`}
                            aria-hidden
                            pointerEvents="none"
                            x={at.x + (left ? -15 : 15)}
                            y={at.y}
                            dy="0.35em"
                            textAnchor={left ? "end" : "start"}
                            fontSize={12}
                            fontWeight={600}
                            fill="var(--ink)"
                            stroke="var(--panel)"
                            strokeWidth={4}
                            paintOrder="stroke"
                          >
                            {c.place.name.length > 40 ? `${c.place.name.slice(0, 39)}…` : c.place.name}
                          </text>
                        );
                      })}
                  </>
                );
              }}
            </LocalMap>
            {scan && raceRows.length > 0 && (
              // Who leads, beside the map: it plays with the timeline in the tab bar.
              <section aria-labelledby="cmp-race-head" className={`${mapH} flex w-[340px] shrink-0 flex-col overflow-y-auto border-l max-[1060px]:w-[280px] border-line max-[640px]:h-auto max-[640px]:w-auto max-[640px]:border-t max-[640px]:border-l-0`}>
                <h3 id="cmp-race-head" className="px-3 pt-2.5 text-xs font-semibold text-ink">
                  Who leads, {stepLabels(steps)[tl.index] ?? shortDate(scan.at)}
                </h3>
                <p className="px-3 pb-2 text-[11px] text-ink2">By top 3 share on “{scan.keyword}”. Play to watch it change scan by scan.</p>
                <div className="px-3 pb-3">
                  <RaceList rows={raceRows} ranks={raceRanks} label={`Who leads on “${scan.keyword}”, by top 3 share`} reduced={tl.reduced} />
                </div>
              </section>
            )}
            </div>
          )}
          {cardBelow && chosen && <div className="border-t border-line">{cardOf(chosen, true)}</div>}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-3 py-1.5 text-[11px] text-ink2" aria-label="What the pins mean">
            <span className="inline-flex items-center gap-1.5">
              <svg width={14} height={14} aria-hidden><circle cx={7} cy={7} r={6} fill="var(--ink2)" /></svg> Seen in your scans
            </span>
            <span className="inline-flex items-center gap-1.5">
              <svg width={14} height={14} aria-hidden><circle cx={7} cy={7} r={5.5} fill="var(--panel)" stroke="var(--ink2)" strokeWidth={1.5} /></svg> Found nearby only
            </span>
            <span className="inline-flex items-center gap-1.5">
              <svg width={16} height={16} aria-hidden><circle cx={8} cy={8} r={7} fill="none" stroke="var(--s2)" strokeWidth={1.5} /><circle cx={8} cy={8} r={4} fill="var(--ink2)" /></svg> Following
            </span>
            {gridSubject && <span>Grid: their rank at each point; rings mark their top 3.</span>}
            {!scan && (
              <span>
                <Link href={businessHref(business.id, "grid")} className={LINK}>Scan on the map grid</Link> to see how they rank around you.
              </span>
            )}
            <span className="ml-auto">{reduced ? "" : "Choose a pin for its card."}</span>
          </div>
        </Card>
        </div>
      )}
    </LocalShell>
  );
}

export function CompetitorsPage({ id }: { id: string }) {
  const { business, loading, save } = useBusiness(id);
  if (!business) return <LocalWaiting id={id} loading={loading} />;
  return <Competitors business={business} save={(patch) => save(patch)} />;
}
