"use client";

/**
 * Map grid: how the business ranks on Google Maps for one keyword from points all around it, drawn on
 * our own street map. Pick a keyword (`?keyword=` preselects it and starts nothing), the grid and its
 * radius, Standard or Live, see the price, run. While it runs a radar sweeps and pins lock in as their
 * results arrive; a finished scan drops in ring by ring. Choose a pin for its top 20; hover a business
 * to see its rank on every pin; compare with an earlier scan of the same grid. The points table sits
 * under the map.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Crosshair, Flame, Grid3x3, History, Map as MapIcon, MapPin, Radar, Sparkles, Table2, X } from "lucide-react";
import { PageTools } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { StatusMark } from "@/components/v2/StatusMark";
import { GOOGLE_MAPS_PRICE } from "@/lib/dataforseo/prices";
import { downloadCsv } from "@/lib/export";
import { gridPoints, pointName } from "@/lib/local/grid/geometry";
import { metricsFor, rankAt, sameGrid } from "@/lib/local/grid/metrics";
import { GRID_RADII_KM, GRID_SIZES, type GridQueue, type GridShape } from "@/lib/local/grid/types";
import type { LocalBusiness } from "@/lib/local/types";
import { LocalMap } from "./map/LocalMap";
import { useReducedMotion } from "./map/motion";
import { NARROW, useMedia } from "./map/useMedia";
import { LocalTabs, useLocalView, type LocalTab } from "./LocalTabs";
import { PickMarker, SpotMarker, YouMarker } from "./map/pins";
import { GridLayer } from "./grid/GridLayer";
import { RankLegend } from "./grid/rankScale";
import { GridMetrics, shortDate } from "./grid/GridMetrics";
import { PointInspector, ScanPanel } from "./grid/Inspector";
import { PointPickerFill } from "./grid/PointPicker";
import { PointsTable, pointRows } from "./grid/PointsTable";
import { ScanTable, comparableWith } from "./grid/ScanHistory";
import { TimeLines, type TimeSeries } from "./timeline/TimeLines";
import { TimelineBar } from "./timeline/TimelineBar";
import { FillChart } from "./tracking/FillChart";
import { stepLabels, stepsOf } from "./timeline/timeline";
import { useStepTween, useTimeline } from "./timeline/useTimeline";
import { useGridRun, useGridRuns, useGridRunsData, useSpots } from "./grid/useGrid";
import { KeywordRows, SpotPanel, keywordsAt, spotWords } from "./grid/SpotPanel";
import { LocalShell, LocalWaiting, businessHref } from "./LocalShell";
import { Button, Card, CardHead, Empty, InspectorSection, LINK, Notice, PriceCard, Spinner, usePaid, usd } from "./ui";
import { useBusiness } from "./useBusiness";

const SPEEDS = [
  { value: "standard" as const, label: "Standard", title: "Queued at DataForSEO: results within about 45 minutes, a third of the price" },
  { value: "live" as const, label: "Live", title: "Results in seconds, about three times the price" },
];
const SHAPES = [
  { value: "square" as const, label: "Square" },
  { value: "circle" as const, label: "Circle" },
];

function Toggle({ on, onChange, icon: Icon, children, title }: { on: boolean; onChange: (on: boolean) => void; icon: typeof Flame; children: string; title: string }) {
  return (
    <button type="button" className="rn-chip h-7 bg-panel" aria-pressed={on} onClick={() => onChange(!on)} title={title}>
      <Icon className="size-3.5" aria-hidden /> <span className="@max-[760px]:sr-only">{children}</span>
    </button>
  );
}

function Legend({ heat = false, column = false }: { heat?: boolean; column?: boolean }) {
  return (
    <div className={`flex text-[11px] text-ink2 ${column ? "flex-col items-start gap-1" : "flex-wrap items-center gap-x-3 gap-y-1"}`}>
      <RankLegend column={column} />
      <span className="inline-flex items-center gap-1.5">
        <svg width={14} height={14} aria-hidden>
          <circle cx={7} cy={7} r={5.5} fill="none" stroke="var(--acc)" strokeWidth={2} />
        </svg>
        Your business
      </span>
      {heat && (
        <span className="inline-flex items-center gap-1.5">
          <svg width={40} height={10} aria-hidden>
            {[1, 2, 3, 4].map((h, i) => (
              <rect key={h} x={i * 10} y={0} width={10} height={10} fill={`var(--h${h})`} />
            ))}
          </svg>
          Heat: darker is a better rank
        </span>
      )}
    </div>
  );
}

type GridView = "map" | "points" | "here" | "scans";
/** The tabs' keys and icons, for the address; labels and counts are filled in per render. */
const VIEW_KEYS: LocalTab<GridView>[] = [
  { key: "map", label: "Map", icon: MapIcon },
  { key: "points", label: "Points", icon: Table2 },
  { key: "here", label: "Every keyword here", icon: MapPin },
  { key: "scans", label: "Scans", icon: History },
];

function Grid({ business, reload }: { business: LocalBusiness; reload: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const reduced = useReducedMotion();
  const narrow = useMedia(NARROW);
  const [view, setView] = useLocalView(VIEW_KEYS, "map");
  const { runs: allRuns, problem: listProblem, reload: reloadRuns } = useGridRuns(business.id);
  const runs = useMemo(() => allRuns ?? [], [allRuns]);

  const asked = params.get("keyword")?.trim() || null;
  const keywords = useMemo(() => {
    const list = [...business.keywords];
    for (const r of runs) if (!list.includes(r.label)) list.push(r.label);
    if (asked && !list.includes(asked)) list.unshift(asked);
    return list;
  }, [business.keywords, runs, asked]);
  const [keyword, setKeywordState] = useState<string>(() => asked ?? "");
  const shownKeyword = keyword || runs[0]?.label || keywords[0] || "";
  const setKeyword = (k: string) => {
    setKeywordState(k);
    // Another keyword opens on its latest scan.
    tl.setIndex(Number.MAX_SAFE_INTEGER);
    setPointKey(null);
    setSubject(null);
    const q = new URLSearchParams(params.toString());
    q.set("keyword", k);
    router.replace(`${pathname}?${q.toString()}`, { scroll: false });
  };

  const scans = useMemo(() => runs.filter((r) => r.label === shownKeyword), [runs, shownKeyword]);
  // The keyword's scans as a timeline (the shared one every Local page plays): oldest first, one step each,
  // failed ones left out, the latest 12.
  const steps = useMemo(() => stepsOf(scans.filter((r) => r.status !== "failed").slice(0, 12).map((r) => ({ at: r.createdAt, id: r.id })), { gapMs: 0 }), [scans]);
  const tl = useTimeline(steps.length);
  const stepId = (i: number | null) => (i === null || !steps[i] ? null : steps[i].items[steps[i].items.length - 1].id);
  const shownId = stepId(tl.index) ?? scans[0]?.id ?? null;
  const onEnd = useCallback(() => {
    void reloadRuns();
    reload();
  }, [reloadRuns, reload]);
  const { run: polled, loading } = useGridRun(shownId, onEnd);
  // Every step's scan, loaded ahead, so Play never waits on one.
  const history = useGridRunsData(steps.flatMap((st) => st.items.map((i) => i.id)).filter((id) => scans.find((r) => r.id === id)?.status !== "running"));
  const run = (shownId && history[shownId]) || polled;

  // Setup: starts from the keyword's last scan, so a new scan compares with it.
  const last = run?.data ?? null;
  const [size, setSize] = useState<number | null>(null);
  const [radius, setRadius] = useState<number | null>(null);
  const [shape, setShape] = useState<GridShape | null>(null);
  const [queue, setQueue] = useState<GridQueue>("standard");
  /** Once a keyword has a scan, its setup is one line until the user asks to change it. */
  const [editing, setEditing] = useState(false);
  const pick = { size: size ?? last?.size ?? 7, radiusKm: radius ?? last?.radiusKm ?? 3, shape: shape ?? last?.shape ?? "square" };

  const paid = usePaid((reply) => {
    const started = reply.run as { id?: string } | undefined;
    if (started?.id) {
      setEditing(false);
      // The new scan is the newest step: show it.
      tl.setIndex(Number.MAX_SAFE_INTEGER);
      setPointKey(null);
      setSubject(null);
    }
    void reloadRuns();
  });

  // What the pins show.
  const [subject, setSubject] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [pointKey, setPointKey] = useState<string | null>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [spotlight, setSpotlight] = useState(false);
  const [heat, setHeat] = useState(false);

  // Check a spot: a click on the map picks a place; a spot check's results show in the side panel.
  const [spotMode, setSpotMode] = useState(false);
  const [spotAt, setSpotAt] = useState<{ lat: number; lng: number } | null>(null);
  const [spotId, setSpotId] = useState<string | null>(null);
  const [spotQueue, setSpotQueue] = useState<GridQueue>("standard");
  const { spots, reloadSpots } = useSpots(business.id);
  const { run: spotRun } = useGridRun(spotId, () => void reloadSpots());


  const you = { cid: business.cid, name: business.name };
  // Every keyword's latest finished scan, for "every keyword at this point".
  const latestIds = useMemo(() => {
    const ids: Record<string, string> = {};
    for (const r of runs) if (r.status === "done" && !ids[r.label]) ids[r.label] = r.id;
    return ids;
  }, [runs]);
  const latestData = useGridRunsData(Object.values(latestIds));
  const data = run?.data ?? null;
  const showingCid = preview ?? subject ?? business.cid;
  const showingName = showingCid === business.cid ? "You" : (data?.places[showingCid]?.name ?? "This business");
  const running = run?.status === "running";
  const options = run ? comparableWith(run, scans, history) : [];
  // Moving along the timeline: pins morph from the scan shown before when it's the same grid (with ghost
  // rings where a rank moved a lot); another grid drops in fresh. Reduced motion: it jumps.
  const before = stepId(tl.previous);
  const fromRun = before && before !== shownId ? history[before] : undefined;
  const from = fromRun && run && sameGrid(fromRun.data, run.data) ? fromRun : null;
  const tween = useStepTween(shownId, tl.reduced);
  const against = from ?? options[0] ?? null;
  // A hovered row that goes away (the panel closed, another scan) never says it was left.
  useEffect(() => setPreview(null), [pointKey, shownId]);

  const previewing = !!paid.quote || !data;
  const previewData = useMemo(() => {
    if (business.lat === null || business.lng === null) return null;
    const center = { lat: business.lat, lng: business.lng };
    return { center, size: pick.size, radiusKm: pick.radiusKm, shape: pick.shape, points: gridPoints(center, pick.size, pick.radiusKm, pick.shape).map((p) => ({ ...p, tag: null, taskId: null, status: "pending" as const, cids: null, cost: 0, note: null, postedAt: null })) };
  }, [business.lat, business.lng, pick.size, pick.radiusKm, pick.shape]);

  const mapRadius = previewing ? pick.radiusKm : (data?.radiusKm ?? pick.radiusKm);

  const metrics = data ? metricsFor(data.points, showingCid) : null;
  // Not while it runs: part of a scan against a whole one would read as a change.
  const was = data && against && !running ? metricsFor(against.data.points, showingCid) : null;
  const rows = useMemo(() => (data ? pointRows(data, showingCid, against?.data ?? null, business.cid) : []), [data, showingCid, against, business.cid]);
  const point = data && pointKey ? (data.points.find((p) => p.key === pointKey) ?? null) : null;
  const back = data ? data.points.filter((p) => p.cids || p.status === "failed" || p.status === "unconfirmed" || p.status === "skipped").length : 0;

  const exportCsv = () => {
    if (!data) return;
    downloadCsv(
      `map-grid-${data.keyword.replace(/[^\w]+/g, "-")}-${(run?.createdAt ?? "").slice(0, 10)}`,
      ["Point", "Latitude", "Longitude", `${showingName === "You" ? business.name : showingName} rank`, "Distance km", "Direction", "#1 there"],
      rows.map((r) => {
        const p = data.points.find((x) => x.key === r.key)!;
        return [r.name, p.lat, p.lng, r.rank === undefined ? "no result" : r.rank === null ? "20+" : r.rank, r.km.toFixed(2), r.dir || "centre", r.leader];
      }),
    );
  };

  if (business.lat === null || business.lng === null) {
    return (
      <LocalShell business={business} title="Map grid">
        <Empty title="No location">Google gave this business no location, so it can&apos;t be scanned.</Empty>
      </LocalShell>
    );
  }
  const center = { lat: business.lat, lng: business.lng };

  /** Keeps a business's grid on the map; the business itself means "you" again. */
  const show = (cid: string) => {
    setSubject(cid === business.cid || cid === subject ? null : cid);
    setPreview(null);
  };

  const scanPanel = run && data ? <ScanPanel run={run} you={you} subject={subject ?? business.cid} onPreview={setPreview} onShow={show} /> : null;
  // In a narrow window the side panel goes under the page and squeezes the map, so it's kept for a
  // chosen point; the scan's details sit under the map instead.
  const latestScans = Object.fromEntries(Object.entries(latestIds).map(([k, id]) => [k, latestData[id]]));
  /** Show another keyword's grid, keeping the same point chosen when its grid has one there. */
  const pickKeyword = (k: string, at?: { lat: number; lng: number }) => {
    setKeyword(k);
    const same = at ? latestScans[k]?.data.points.find((q) => Math.abs(q.lat - at.lat) < 1e-5 && Math.abs(q.lng - at.lng) < 1e-5) : undefined;
    if (same) setPointKey(same.key);
  };
  // The "Every keyword here" tab shows the chosen point, or the centre (your business) until one is chosen.
  const centrePoint = data?.points.length
    ? data.points.reduce((a, b) => (Math.hypot(b.lat - data.center.lat, b.lng - data.center.lng) < Math.hypot(a.lat - data.center.lat, a.lng - data.center.lng) ? b : a))
    : null;
  const herePoint = point ?? centrePoint;
  const hereRows = herePoint ? keywordsAt(herePoint, keywords, latestScans, spots, business.cid) : [];
  const pointPanel =
    data && point ? (
      <PointInspector
        data={data}
        point={point}
        you={you}
        subject={subject ?? business.cid}
        onPreview={setPreview}
        onShow={show}
        onClose={() => setPointKey(null)}
        extra={
          view === "here" ? undefined : (
          <InspectorSection title="Every keyword here">
            <KeywordRows rows={hereRows} current={shownKeyword} onPick={(k) => pickKeyword(k, point)} label="Your position here for each keyword" />
            <p className="text-[11px] text-ink2">From each keyword&apos;s latest scan with a point here, or a spot check here, whichever is newer.</p>
          </InspectorSection>
          )
        }
      />
    ) : null;
  const spotPanel =
    spotAt || (spotId && spotRun) ? (
      <SpotPanel
        business={business}
        pick={spotAt}
        run={spotAt ? null : spotRun}
        queue={spotQueue}
        onQueue={setSpotQueue}
        onStarted={(id) => {
          setSpotAt(null);
          setSpotId(id);
          void reloadSpots();
          reload();
        }}
        onClose={() => {
          setSpotAt(null);
          setSpotId(null);
        }}
        onPickKeyword={(k) => pickKeyword(k)}
        current={shownKeyword}
      />
    ) : null;
  // Narrow: the Frame would put its panel under the page and squeeze the map, so both panels go
  // under the map card instead.
  // Wide: a chosen point or spot opens the side panel; the scan's details and who wins sit beside the map.
  // Narrow: the Frame would put the panel under the page, so the point or spot shows beside the map instead.
  const inspector = narrow ? null : (pointPanel ?? spotPanel);
  const besideMap = narrow ? (pointPanel ?? spotPanel ?? scanPanel) : scanPanel;

  const n = pick.size * pick.size;
  const runningHere = running || scans.some((r) => r.status === "running");
  const scanBlocked = runningHere ? `A scan of “${shownKeyword}” is running. Wait for it to finish before scanning it again.` : undefined;
  const collapsed = scans.length > 0 && !editing;
  const askPrice = () => void paid.ask("/api/local/grid", { business: business.id, keyword: shownKeyword, size: pick.size, radiusKm: pick.radiusKm, shape: pick.shape, queue });
  // The map is about square (a grid is square), as tall as the page allows, with the tiles and the
  // panel beside it rather than empty margins round the pins.
  // With the side panel open (or a narrow window) the timeline takes its own row under the tabs.
  const mapH =
    inspector || narrow
      ? "h-[clamp(240px,calc(var(--page-h)-266px),640px)]"
      : "h-[clamp(260px,calc(var(--page-h)-230px),640px)]";
  const keywordSelect = (compact: boolean) =>
    keywords.length ? (
      <select className={`rn-in ${compact ? "h-7 w-auto max-w-[240px] py-0 text-xs" : ""}`} value={shownKeyword} onChange={(e) => setKeyword(e.target.value)} aria-label="Keyword">
        {keywords.map((k) => (
          <option key={k} value={k}>
            {k}
            {!business.keywords.includes(k) ? " (not followed)" : ""}
          </option>
        ))}
      </select>
    ) : (
      <span className="flex h-8 items-center text-ink2">
        <Link href={businessHref(business.id)} className={LINK}>Add keywords on the overview</Link>
      </span>
    );
  const scanButton = (size: "sm" | "md") => (
    <Button type={size === "md" ? "submit" : "button"} size={size} variant="primary" onClick={size === "sm" ? askPrice : undefined} disabled={!shownKeyword || paid.busy !== null || !!paid.quote || runningHere} title={scanBlocked}>
      {paid.busy === "quote" ? <Spinner className="size-3.5" /> : <Radar className="size-3.5" aria-hidden />} Scan
    </Button>
  );

  const tabs: LocalTab<GridView>[] = [
    { key: "map", label: "Map", icon: MapIcon, title: "The grid on the map, its scores and who wins" },
    { key: "points", label: "Points", icon: Table2, count: data && !previewing ? data.points.length : null, title: "Every point of the scan as a row" },
    { key: "here", label: "Every keyword here", icon: MapPin, title: "Each tracked keyword's position at a point, and spot checks" },
    { key: "scans", label: "Scans", icon: History, count: scans.length || null, title: "Every scan of this keyword" },
  ];
  const timeline =
    steps.length > 0 && !previewing ? (
      <div className="w-[min(560px,100%)]">
        <TimelineBar
          tl={tl}
          labels={stepLabels(steps)}
          details={steps.map((st) => {
            const r = scans.find((x) => x.id === st.items[st.items.length - 1].id);
            const sum = (r?.summary ?? {}) as Record<string, unknown>;
            return `${sum.size ?? "?"} × ${sum.size ?? "?"}, ${sum.radiusKm ?? "?"} km${r?.status === "running" ? ", running" : ""}`;
          })}
          label={`Scans of “${shownKeyword}” over time`}
        />
      </div>
    ) : null;
  const doneScans = scans.slice(0, 12).filter((r) => r.status === "done");
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const scanSeries: TimeSeries[] = [
    { key: "solv", label: "Top 3 share", points: doneScans.map((r) => ({ at: r.createdAt, value: num(r.summary?.solv) === null ? null : num(r.summary?.solv)! * 100 })) },
    {
      key: "found",
      label: "Found in the top 20",
      points: doneScans.map((r) => {
        const found = num(r.summary?.found), pts = num(r.summary?.points);
        return { at: r.createdAt, value: found === null || !pts ? null : (found / pts) * 100 };
      }),
    },
  ];
  const scanDomain: [string, string] | null = doneScans.length ? [doneScans[doneScans.length - 1].createdAt, doneScans[0].createdAt] : null;
  const gridFit = (previewing ? previewData?.points : data?.points) ?? null;

  return (
    <LocalShell
      business={business}
      title="Map grid"
      subtitle="Where you rank on Google Maps from points all around your business. Play steps through this keyword's scans."
      tabs={<LocalTabs tabs={tabs} value={view} onChange={setView} label="Map grid sections" aside={timeline} />}
      inspector={inspector}
      inspectorLabel={point ? "Point details" : "Spot check"}
    >
      <PageTools onExport={data ? exportCsv : undefined} exportLabel="Export points (CSV)" ask={() => `How can “${business.name}” show up higher on Google Maps for “${shownKeyword}”?`} />
      {listProblem && <Notice tone="bad">{`Couldn't load the scans: ${listProblem}`}</Notice>}

      {/* Space plays and pauses the scans, the arrows step, anywhere on the page (the map keeps its own keys). */}
      <div onKeyDown={tl.onKeyDown} className="contents">
        {view === "map" && (
          <>
            <Card as="section" padded={false} aria-labelledby="grid-map-head" className="@container flex shrink-0 flex-col overflow-hidden">
              <h2 id="grid-map-head" className="sr-only">
                {data && !previewing ? `Map grid for “${data.keyword}”, ${shortDate(run?.createdAt)}, ${data.size} by ${data.size}, ${data.radiusKm} km` : `Where the ${n} searches will be made`}
              </h2>
              {collapsed ? (
                // One line: what the next scan would be, the map's switches, Change and Scan.
                <div className="flex flex-wrap items-center gap-x-2 gap-y-2 px-3 py-2 text-xs">
                  {keywordSelect(true)}
                  <span className="text-ink2 tabular-nums">
                    · {pick.size} × {pick.size} · {pick.radiusKm} km
                    <span className="@max-[1000px]:hidden">
                      {" "}· {pick.shape === "circle" ? "Circle" : "Square"} · {queue === "live" ? "Live" : "Standard"}
                    </span>
                  </span>
                  {data && !previewing && (
                    <span className="flex flex-wrap items-center gap-1.5">
                      <Toggle
                        on={spotMode}
                        onChange={(on) => {
                          setSpotMode(on);
                          if (!on) setSpotAt(null);
                        }}
                        icon={Crosshair}
                        title="Click anywhere on the map (or a point) to check every tracked keyword from there"
                      >
                        Check a spot
                      </Toggle>
                      <Toggle on={spotlight} onChange={setSpotlight} icon={Sparkles} title="Dim every point outside the top 3">Top 3</Toggle>
                      <Toggle on={heat} onChange={setHeat} icon={Flame} title="Colour the area around each point by how well it ranks">Heat</Toggle>
                    </span>
                  )}
                  <span className="ml-auto flex items-center gap-2">
                    <span className="text-[11px] text-ink2 tabular-nums @max-[1100px]:hidden">about {usd(n * GOOGLE_MAPS_PRICE[queue])}</span>
                    <Button size="sm" onClick={() => setEditing(true)} disabled={!!paid.quote}>
                      Change
                    </Button>
                    {scanButton("sm")}
                  </span>
                </div>
              ) : (
                <form
                  className="flex flex-wrap items-end gap-x-3 gap-y-2 px-3 py-2.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    askPrice();
                  }}
                >
                  <label className="rn-label min-w-[180px] flex-[2_1_200px]">
                    <span>Keyword</span>
                    {keywordSelect(false)}
                  </label>
                  <label className="rn-label w-[104px]">
                    <span>Grid</span>
                    <select className="rn-in" value={pick.size} onChange={(e) => setSize(Number(e.target.value))}>
                      {GRID_SIZES.map((v) => (
                        <option key={v} value={v}>{v} × {v}</option>
                      ))}
                    </select>
                  </label>
                  <label className="rn-label w-[104px]">
                    <span>Radius</span>
                    <select className="rn-in" value={pick.radiusKm} onChange={(e) => setRadius(Number(e.target.value))}>
                      {[...new Set([...GRID_RADII_KM, pick.radiusKm])].sort((a, b) => a - b).map((km) => (
                        <option key={km} value={km}>{km} km</option>
                      ))}
                    </select>
                  </label>
                  <div className="rn-label">
                    <span>Shape</span>
                    <Segmented label="Shape" options={SHAPES} value={pick.shape} onChange={(v) => setShape(v)} />
                  </div>
                  <div className="rn-label">
                    <span>Speed</span>
                    <Segmented label="Speed" options={SPEEDS} value={queue} onChange={setQueue} />
                  </div>
                  <div className="ml-auto flex items-center gap-2">
                    <span className="text-[11px] text-ink2 tabular-nums">
                      {n} searches, about {usd(n * GOOGLE_MAPS_PRICE[queue])}
                    </span>
                    {scans.length > 0 && (
                      <Button onClick={() => setEditing(false)} disabled={!!paid.quote}>
                        Done
                      </Button>
                    )}
                    {scanButton("md")}
                  </div>
                </form>
              )}
              {(paid.quote || paid.problem) && (
                <div className="border-t border-line px-3 py-2.5">
                  <PriceCard paid={paid} what="Scan">
                    <p className="text-ink2">
                      “{shownKeyword}” from {n} points, {pick.shape === "circle" ? "in rings" : "in a square"} {pick.radiusKm} km around you, as a phone sees Google Maps. The map shows where each search will be made.
                    </p>
                  </PriceCard>
                </div>
              )}
              {run && running && (
                <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line bg-raise px-3 py-1.5 text-xs">
                  <StatusMark tone="mid">Scanning</StatusMark>
                  <span className="tabular-nums">
                    {back} of {run.data.points.length} points back
                  </span>
                  <span aria-hidden className="block h-1.5 w-32 overflow-hidden rounded-full bg-line">
                    <span className="block h-full rounded-full bg-acc transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(back / Math.max(1, run.data.points.length)) * 100}%` }} />
                  </span>
                  <span className="text-ink2">{run.data.queue === "standard" ? "Standard searches come back within about 45 minutes; you can leave this page." : "Live searches take a few seconds each."}</span>
                </p>
              )}
              {run && !running && run.note && (
                <p className="flex items-start gap-2 border-t border-line px-3 py-1.5 text-xs" role={run.status === "done" ? "status" : "alert"}>
                  <StatusMark tone={run.status === "done" ? "mid" : "bad"}>{run.status === "done" ? "Note" : "Problem"}</StatusMark>
                  <span className="min-w-0 text-ink2 [overflow-wrap:anywhere]">{run.note}</span>
                </p>
              )}

              <div className="flex min-w-0 border-t border-line max-[640px]:flex-col">
                <LocalMap
                  label={data && !previewing ? `Map grid for “${data.keyword}”, ${data.size} by ${data.size}` : "Where the searches will be made"}
                  center={center}
                  spanKm={mapRadius * 1.12}
                  fitTo={gridFit}
                  fitKey={`${previewing ? "preview" : shownId}:${mapRadius}`}
                  rings={previewing ? [pick.radiusKm] : []}
                  className={`${mapH} aspect-square max-w-[calc(100%-360px)] shrink-0 max-[640px]:max-w-full`}
                  crosshair={spotMode}
                  onBackground={(at) => {
                    setPointKey(null);
                    if (spotMode) {
                      setSpotAt(at);
                      setSpotId(null);
                    }
                  }}
                  corner={
                    data && !previewing && (showingCid !== business.cid || subject) ? (
                      <span className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line2 bg-panel pr-0.5 pl-2 text-xs" aria-live="polite">
                        <span className="max-w-[200px] truncate">
                          Showing <b className="font-semibold">{showingCid === business.cid ? "your" : `${showingName}'s`}</b> ranks
                        </span>
                        {subject && (
                          <button type="button" className="rn-btn rn-btn-quiet rn-btn-sm h-6 px-1.5" onClick={() => setSubject(null)}>
                            <X className="size-3" aria-hidden /> Back to you
                          </button>
                        )}
                      </span>
                    ) : undefined
                  }
                >
                  {(map) => (
                    <>
                      {/* Spot checks under the pins: a grid pin at the same place keeps its number; the flag shows beside it. */}
                      {!previewing &&
                        spots.slice(0, 10).map((sp) => {
                          const [x, y] = map.at(sp.data.center.lat, sp.data.center.lng);
                          const sum = sp.data.points.filter((q) => rankAt(q, business.cid) === 1).length;
                          return (
                            <SpotMarker
                              key={sp.id}
                              x={x}
                              y={y}
                              selected={spotId === sp.id && !spotAt}
                              label={`Spot check, ${shortDate(sp.createdAt)}, ${spotWords(business, sp.data.center)}: #1 for ${sum} of ${sp.data.points.length} keywords`}
                              onSelect={() => {
                                setSpotAt(null);
                                setPointKey(null);
                                setSpotId((was) => (was === sp.id ? null : sp.id));
                              }}
                            />
                          );
                        })}
                      {previewing && previewData ? (
                        <GridLayer map={map} data={previewData} subject={business.cid} dropKey="preview" preview />
                      ) : data ? (
                        <GridLayer
                          map={map}
                          data={data}
                          subject={showingCid}
                          subjectName={showingCid === business.cid ? undefined : showingName}
                          running={running}
                          dropKey={from ? `grid:${data.size}:${data.radiusKm}:${data.shape}` : run!.id}
                          stagger={preview ? 18 : 70}
                          selectedKey={pointKey}
                          hoverKey={hoverKey}
                          onSelect={(k) => {
                            const p = data.points.find((q) => q.key === k);
                            if (spotMode && p) {
                              setSpotAt({ lat: p.lat, lng: p.lng });
                              setSpotId(null);
                              setPointKey(null);
                            } else setPointKey((was) => (was === k ? null : k));
                          }}
                          onHover={setHoverKey}
                          spotlight={spotlight}
                          heat={heat}
                          compare={from ? { from: from.data, t: tween } : null}
                        />
                      ) : null}
                      {(previewing || !data) && (() => {
                        const [x, y] = map.at(center.lat, center.lng);
                        return <YouMarker x={x} y={y} name={business.name} />;
                      })()}
                      {spotAt && (() => {
                        const [x, y] = map.at(spotAt.lat, spotAt.lng);
                        return <PickMarker x={x} y={y} />;
                      })()}
                    </>
                  )}
                </LocalMap>
                {metrics && data && !previewing && (
                  // The scores, then what the colours mean, in one strip beside the map.
                  <div className={`${mapH} flex w-[156px] shrink-0 flex-col overflow-y-auto border-l border-line max-[640px]:h-auto max-[640px]:w-auto max-[640px]:border-t max-[640px]:border-l-0`}>
                    <GridMetrics
                      column
                      className="shrink-0 overflow-visible border-b border-line"
                      m={metrics}
                      was={was}
                      since={against ? shortDate(against.createdAt) : undefined}
                      who={showingCid === business.cid ? undefined : showingName}
                      reduced={reduced}
                    />
                    <div className="mt-auto flex flex-col gap-2 px-3 py-2">
                      <Legend column heat={heat} />
                      {from && <p className="text-[11px] leading-4 text-ink2">Dashed rings: moved 5 or more places since the {shortDate(from.createdAt)} scan.</p>}
                    </div>
                  </div>
                )}
                {besideMap && !previewing ? (
                  <div className={`${mapH} min-w-0 flex-1 overflow-y-auto border-l border-line max-[640px]:h-auto max-[640px]:border-t max-[640px]:border-l-0`}>{besideMap}</div>
                ) : (
                  <div className="hidden min-w-0 flex-1 flex-col justify-center gap-2 border-l border-line px-4 text-xs text-ink2 min-[641px]:flex">
                    {loading && !data ? (
                      <p role="status" className="flex items-center gap-2">
                        <Spinner className="size-4" /> Loading the scan…
                      </p>
                    ) : (
                      <>
                        <Grid3x3 className="size-4" aria-hidden />
                        <p className="font-semibold text-ink">{shownKeyword ? `${n} searches around you` : "No keywords yet"}</p>
                        <p>
                          {shownKeyword
                            ? "The dots show where each search will be made. Pick the grid and radius above, then Scan: the price shows before anything is bought."
                            : "Add the keywords customers type into Google Maps on the overview, then scan them here."}
                        </p>
                      </>
                    )}
                  </div>
                )}
              </div>
            </Card>
          </>
        )}

        {view === "points" &&
          (data && !previewing ? (
            <Card as="section" padded={false} aria-labelledby="grid-points-head" className="flex min-h-0 shrink-0 flex-col">
              <CardHead id="grid-points-head" title={`Points · “${data.keyword}”, ${shortDate(run?.createdAt)}`}>
                <span className="text-[11px] text-ink2">{pointKey && point ? `${pointName(point, data.shape)} chosen` : "Choose a point for its top 20"}</span>
              </CardHead>
              <PointsTable
                rows={rows}
                who={showingCid === business.cid ? "You" : showingName}
                compared={against && sameGrid(against.data, data) ? shortDate(against.createdAt) : null}
                selectedKey={pointKey}
                hoverKey={hoverKey}
                onSelect={(k) => setPointKey((was) => (was === k ? null : k))}
                onHover={setHoverKey}
                scrollClass="max-h-[calc(var(--page-h)-225px)]"
              />
            </Card>
          ) : (
            <Empty title="No scan yet" icon={Table2}>Scan this keyword on the Map tab; every point shows here as a row.</Empty>
          ))}

        {view === "here" && (
          // One screen: the point picker grows to the height left; the two lists scroll in their cards.
          <div className="@container shrink-0">
          <div className={`grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 @max-[820px]:grid-cols-1 ${inspector || narrow ? "@min-[821px]:h-[max(460px,calc(var(--page-h)-206px))]" : "@min-[821px]:h-[max(460px,calc(var(--page-h)-170px))]"}`}>
            <Card as="section" padded={false} aria-labelledby="pick-head" className="flex min-h-0 flex-col">
              <CardHead id="pick-head" title="Choose a point">
                {herePoint && data && <span className="text-[11px] text-ink2">{point ? pointName(herePoint, data.shape) : "The centre"} · {spotWords(business, herePoint)}</span>}
              </CardHead>
              {data && herePoint && !previewing ? (
                <PointPickerFill
                  data={data}
                  cid={showingCid}
                  who={showingCid === business.cid ? undefined : showingName}
                  selectedKey={herePoint.key}
                  onSelect={(k) => setPointKey(k)}
                />
              ) : (
                <p className="px-3 py-2.5 text-xs text-ink2">Scan this keyword on the Map tab, then choose a point to see every tracked keyword&apos;s position there.</p>
              )}
            </Card>
            <Card as="section" padded={false} aria-labelledby="here-head" className="flex min-h-0 flex-col">
              <CardHead id="here-head" title={herePoint && data ? `Every keyword at ${point ? pointName(herePoint, data.shape) : "the centre"}` : "Every keyword at a point"} />
              <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2.5 text-xs">
                {herePoint ? (
                  <>
                    <KeywordRows rows={hereRows} current={shownKeyword} onPick={(k) => pickKeyword(k, herePoint)} label="Your position here for each keyword" />
                    <p className="text-[11px] text-ink2">Each keyword&apos;s rank comes from its latest scan with a point here, or a spot check here, whichever is newer. Choose a keyword to show its grid.</p>
                  </>
                ) : (
                  <p className="text-ink2">No point to show yet.</p>
                )}
              </div>
            </Card>
            <Card as="section" padded={false} aria-labelledby="spots-head" className="flex min-h-0 flex-col">
              <CardHead id="spots-head" title={`Spot checks (${spots.length})`}>
                <span className="text-[11px] text-ink2">“Check a spot” on the Map tab adds one</span>
              </CardHead>
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-2.5 text-xs @max-[820px]:max-h-[420px]">
                {spots.length ? (
                  spots.slice(0, 10).map((sp) => (
                    <section key={sp.id} aria-label={`Spot check of ${shortDate(sp.createdAt)}`} className="flex flex-col gap-1">
                      <h3 className="flex flex-wrap items-center gap-x-2 font-semibold text-ink">
                        {shortDate(sp.createdAt)} · {spotWords(business, sp.data.center)}
                        <button
                          type="button"
                          className={`${LINK} text-[11px] font-normal`}
                          onClick={() => {
                            setSpotAt(null);
                            setPointKey(null);
                            setSpotId(sp.id);
                            setView("map");
                          }}
                        >
                          Show on the map
                        </button>
                      </h3>
                      <KeywordRows
                        rows={sp.data.points.map((q) => ({ keyword: q.keyword ?? "", rank: rankAt(q, business.cid), leader: q.cids?.[0] ? (sp.data.places[q.cids[0]]?.name ?? null) : null, source: null }))}
                        current={shownKeyword}
                        onPick={(k) => pickKeyword(k)}
                        label={`Keywords checked from this spot on ${shortDate(sp.createdAt)}`}
                      />
                    </section>
                  ))
                ) : (
                  <p className="text-ink2">No spot checks yet.</p>
                )}
              </div>
            </Card>
          </div>
          </div>
        )}

        {view === "scans" &&
          (scans.length > 0 ? (
            // One screen: the scores over time take the height the table leaves.
            <div className={`flex shrink-0 flex-col gap-3 ${inspector || narrow ? "min-h-[calc(var(--page-h)-206px)]" : "min-h-[calc(var(--page-h)-170px)]"}`}>
            <Card as="section" padded={false} aria-labelledby="grid-trend-head" className="flex flex-1 flex-col">
              <CardHead id="grid-trend-head" title={`Your scores on “${shownKeyword}” over time`}>
                <span className="text-[11px] text-ink2">Each dot is a scan; the line marks the one shown on the map.</span>
              </CardHead>
              <FillChart min={170} className="px-3 py-2.5">
                {(h) => (
                  <TimeLines
                    series={scanSeries}
                    max={100}
                    format={(v) => `${Math.round(v)}%`}
                    label={`Your top 3 share and where you're in the top 20, over the scans of “${shownKeyword}”`}
                    cursor={run?.createdAt ?? null}
                    domain={scanDomain}
                    height={h}
                    empty="Two scans or more draw a line here."
                  />
                )}
              </FillChart>
            </Card>
            <Card as="section" padded={false} aria-labelledby="grid-history-head" className="flex min-h-0 shrink-0 flex-col">
              <CardHead id="grid-history-head" title={`Scans of “${shownKeyword}” (${scans.length})`}>
                <span className="text-[11px] text-ink2">The small maps show your rank at each point. Play steps through them on the Map tab.</span>
              </CardHead>
              <ScanTable
                runs={scans.slice(0, 12)}
                data={history}
                selectedId={shownId}
                cid={business.cid}
                scrollClass="max-h-[max(220px,calc(var(--page-h)-470px))]"
                onSelect={(id) => {
                  const i = steps.findIndex((st) => st.items.some((x) => x.id === id));
                  if (i >= 0) tl.setIndex(i);
                  setPointKey(null);
                  setView("map");
                }}
              />
            </Card>
            </div>
          ) : (
            <Empty title="No scans yet" icon={History}>Scan this keyword on the Map tab; each scan shows here.</Empty>
          ))}
      </div>
    </LocalShell>
  );
}

export function GridPage({ id }: { id: string }) {
  const { business, loading, reload } = useBusiness(id);
  if (!business) return <LocalWaiting id={id} loading={loading} />;
  return <Grid business={business} reload={() => void reload()} />;
}
