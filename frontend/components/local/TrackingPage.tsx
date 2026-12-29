"use client";

/**
 * Tracking: every keyword the user has scanned or checked is tracked ("always add to tracking"). Its
 * ranks over time (top 3 share, average ranks, #1 points), "Update all" to scan every tracked keyword
 * again at its last settings as one paid order (one price card), or by itself on the user's schedule
 * under a monthly cap (./schedule/ScheduleSection, lib/local/schedule), and the
 * competitors seen in those scans (plus the followed ones) with their metrics and trend. Charts and
 * tables together.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, KeySquare, Minus, RefreshCw, Swords } from "lucide-react";
import { TrendSpark } from "@/components/charts/TrendSpark";
import { SortableTh, useTableSort } from "@/components/ui/SortableTh";
import { PageTools } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { ScanPoint, Tracking, TrackedKeyword, UpdatePlan } from "@/lib/local/grid/tracking";
import type { GridQueue, RankMetrics } from "@/lib/local/grid/types";
import type { LocalBusiness } from "@/lib/local/types";
import { fmtPct, fmtRank, shortDate } from "./grid/GridMetrics";
import { CrownIcon } from "./grid/rankScale";
import { RaceList, type RaceRow } from "./timeline/RaceList";
import { TimeLines, type TimeSeries } from "./timeline/TimeLines";
import { FillChart } from "./tracking/FillChart";
import { TimelineBar } from "./timeline/TimelineBar";
import { asOf, countWords, stepLabels, stepsOf, upTo } from "./timeline/timeline";
import { useTimeline } from "./timeline/useTimeline";
import { LocalShell, LocalWaiting, businessHref } from "./LocalShell";
import { LocalTabs, useLocalView, type LocalTab } from "./LocalTabs";
import { Busy, Button, Card, CardHead, Empty, LINK, Notice, PriceCard, Spinner, usePaid, usd } from "./ui";
import { ScheduleSection } from "./schedule/ScheduleSection";
import { useBusiness } from "./useBusiness";

const SPEEDS = [
  { value: "standard" as const, label: "Standard", title: "Queued: results within about 45 minutes, a third of the price" },
  { value: "live" as const, label: "Live", title: "Results in seconds" },
];

/** A change in words and an arrow, never colour alone. Lower ATRP is better; higher SoLV is. */
function Delta({ now, was, lowerBetter, pct }: { now: number | null | undefined; was: number | null | undefined; lowerBetter?: boolean; pct?: boolean }) {
  if (now === null || now === undefined || was === null || was === undefined) return <span className="text-ink3">—</span>;
  const diff = now - was;
  const size = pct ? Math.round(Math.abs(diff) * 100) : Math.round(Math.abs(diff) * 10) / 10;
  if (!size) {
    return (
      <span className="inline-flex items-center gap-1 text-ink2">
        <Minus className="size-3" aria-hidden /> Same
      </span>
    );
  }
  const better = lowerBetter ? diff < 0 : diff > 0;
  const Icon = diff < 0 ? ArrowDown : ArrowUp;
  return (
    <span className={`inline-flex items-center gap-1 tabular-nums ${better ? "text-ok" : "text-bad"}`}>
      <Icon className="size-3" aria-hidden />
      {pct ? `${size} pts` : size} {better ? "better" : "worse"}
    </span>
  );
}

function Crowns({ n }: { n: number | null | undefined }) {
  if (n === null || n === undefined) return <span className="text-ink3">—</span>;
  return (
    <span className="inline-flex items-center justify-end gap-1 tabular-nums" aria-label={`#1 at ${n} point${n === 1 ? "" : "s"}`}>
      {n > 0 && <CrownIcon />}
      {n}
    </span>
  );
}

function useTracking(businessId: string) {
  const [tracking, setTracking] = useState<Tracking | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const res = await fetch(`/api/local/tracking?business=${encodeURIComponent(businessId)}`, { cache: "no-store" });
      const json = (await res.json()) as Tracking & { error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setTracking({ keywords: json.keywords ?? [], competitors: json.competitors ?? [] });
      setProblem(null);
    } catch (err) {
      setProblem((err as Error).message);
    }
  }, [businessId]);
  useEffect(() => {
    void reload();
  }, [reload]);
  // While a scan runs, its keyword's row fills in when it ends.
  const running = tracking?.keywords.some((k) => k.running) ?? false;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void reload(), 4000);
    return () => clearInterval(t);
  }, [running, reload]);
  return { tracking, problem, reload };
}

/** A keyword as of the timeline's step: its scan then, the one at the step before, and its history up to then. */
type KwRow = { k: TrackedKeyword; now: ScanPoint | null; was: ScanPoint | null; history: number[] };

function KeywordTable({ business, rows, scrollClass }: { business: LocalBusiness; rows: KwRow[]; scrollClass: string }) {
  const columns = useMemo(
    () => ({
      keyword: (r: KwRow) => r.k.keyword,
      solv: { value: (r: KwRow) => r.now?.m.solv ?? -1, first: "desc" as const },
      arp: (r: KwRow) => r.now?.m.arp ?? 99,
      atrp: (r: KwRow) => r.now?.m.atrp ?? 99,
      top1: { value: (r: KwRow) => r.now?.m.top1 ?? -1, first: "desc" as const },
      at: { value: (r: KwRow) => (r.now ? Date.parse(r.now.at) : 0), first: "desc" as const },
    }),
    [],
  );
  const sort = useTableSort(rows, columns);
  return (
    <div className={`${scrollClass} overflow-auto [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-[1] [&_thead_th]:bg-panel`}>
      <table className="rn-tbl w-full">
        <caption className="sr-only">Tracked keywords, with your scan of each as of the moment shown</caption>
        <thead>
          <tr>
            <SortableTh sort={sort} col="keyword">Keyword</SortableTh>
            <SortableTh sort={sort} col="solv" align="right" title="Share of points where you're in the top 3">SoLV</SortableTh>
            <th scope="col" className="text-right">Since the step before</th>
            <SortableTh sort={sort} col="arp" align="right" title="Average rank where you're found">ARP</SortableTh>
            <SortableTh sort={sort} col="atrp" align="right" title="Average over every point, not found counted as 21">ATRP</SortableTh>
            <SortableTh sort={sort} col="top1" align="right" title="Points where you're #1">#1 points</SortableTh>
            <th scope="col">Top 3 share so far</th>
            <th scope="col">Grid</th>
            <SortableTh sort={sort} col="at">Checked</SortableTh>
          </tr>
        </thead>
        <tbody>
          {sort.rows.map(({ k, now, was, history }) => (
            <tr key={k.keyword}>
              <td className="max-w-[240px]">
                <Link href={businessHref(business.id, "grid", { keyword: k.keyword })} className={`${LINK} truncate`}>
                  {k.keyword}
                </Link>
                {!k.tracked && <span className="rn-tag ml-1.5">Not tracked</span>}
              </td>
              <td className="text-right font-medium tabular-nums">{now ? fmtPct(now.m.solv) : "—"}</td>
              <td className="text-right">
                <Delta now={now?.m.solv} was={was?.m.solv} pct />
              </td>
              <td className="text-right tabular-nums">{now ? fmtRank(now.m.arp) : "—"}</td>
              <td className="text-right tabular-nums">{now ? fmtRank(now.m.atrp) : "—"}</td>
              <td className="text-right">
                <Crowns n={now?.m.top1} />
              </td>
              <td className="w-[120px]">
                <TrendSpark points={history} label={`Top 3 share of “${k.keyword}” over ${history.length} scans`} className="h-6 w-28" newBadge={!!now} tone={was && now && (now.m.solv ?? 0) >= (was.m.solv ?? 0) ? "up" : was ? "down" : "neutral"} />
              </td>
              <td className="whitespace-nowrap text-ink2 tabular-nums">{now ? `${now.size} × ${now.size}, ${now.radiusKm} km` : "—"}</td>
              <td className="whitespace-nowrap">
                {k.running && !now ? <StatusMark tone="mid">Scanning</StatusMark> : now ? <span className="text-ink2">{shortDate(now.at)}</span> : <StatusMark tone="off">Not scanned yet</StatusMark>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type CompRow = { key: string; name: string; domain: string | null; followed: boolean; you: boolean; now: RankMetrics | null; was: RankMetrics | null; history: number[] };

function CompetitorTable({ rows, scrollClass }: { rows: CompRow[]; scrollClass: string }) {
  const columns = useMemo(
    () => ({
      name: (r: CompRow) => r.name,
      solv: { value: (r: CompRow) => r.now?.solv ?? -1, first: "desc" as const },
      arp: (r: CompRow) => r.now?.arp ?? 99,
      atrp: (r: CompRow) => r.now?.atrp ?? 99,
      top1: { value: (r: CompRow) => r.now?.top1 ?? -1, first: "desc" as const },
    }),
    [],
  );
  const sort = useTableSort(rows, columns);
  return (
    <div className={`${scrollClass} overflow-auto [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-[1] [&_thead_th]:bg-panel`}>
      <table className="rn-tbl w-full">
        <caption className="sr-only">You and your competitors on this keyword, as of the moment shown</caption>
        <thead>
          <tr>
            <SortableTh sort={sort} col="name">Business</SortableTh>
            <SortableTh sort={sort} col="solv" align="right">SoLV</SortableTh>
            <th scope="col" className="text-right">Change</th>
            <SortableTh sort={sort} col="arp" align="right">ARP</SortableTh>
            <SortableTh sort={sort} col="atrp" align="right">ATRP</SortableTh>
            <th scope="col" className="text-right">Change</th>
            <SortableTh sort={sort} col="top1" align="right">#1 points</SortableTh>
            <th scope="col">Top 3 share so far</th>
          </tr>
        </thead>
        <tbody>
          {sort.rows.map((r) => (
            <tr key={r.key} className={r.you ? "bg-tint" : ""}>
              <td className="max-w-[280px]">
                <span className="flex min-w-0 items-center gap-1.5">
                  {r.domain ? <SiteIcon site={r.domain} untrusted size={14} /> : <span className="inline-block size-3.5 shrink-0" aria-hidden />}
                  <span className={`truncate ${r.you ? "font-semibold" : ""}`}>{r.name}</span>
                  {r.you && <span className="rn-tag shrink-0">You</span>}
                  {r.followed && <span className="rn-tag shrink-0">Following</span>}
                </span>
              </td>
              <td className="text-right font-medium tabular-nums">{r.now ? fmtPct(r.now.solv) : "—"}</td>
              <td className="text-right">
                <Delta now={r.now?.solv} was={r.was?.solv} pct />
              </td>
              <td className="text-right tabular-nums">{r.now ? fmtRank(r.now.arp) : "—"}</td>
              <td className="text-right tabular-nums">{r.now ? fmtRank(r.now.atrp) : "—"}</td>
              <td className="text-right">
                <Delta now={r.now?.atrp} was={r.was?.atrp} lowerBetter />
              </td>
              <td className="text-right">
                <Crowns n={r.now?.top1} />
              </td>
              <td className="w-[120px]">
                <TrendSpark points={r.history} label={`${r.name}: top 3 share over ${r.history.length} scans`} className="h-6 w-28" newBadge={!!r.now} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * What "Update all" would scan at a speed, as the server works it out (asking sends nothing and costs
 * nothing). Read when the Update tab opens, the speed changes or an update starts.
 */
function usePlan(businessId: string, queue: GridQueue, on: boolean, version: number) {
  const [plan, setPlan] = useState<UpdatePlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/local/tracking", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ business: businessId, queue }) });
        const json = (await res.json()) as { plan?: UpdatePlan; message?: string; error?: string };
        if (!live) return;
        if (!res.ok || !json.plan) {
          setPlan(null);
          setProblem(String(json.message ?? json.error ?? `HTTP ${res.status}`));
        } else {
          setPlan(json.plan);
          setProblem(null);
        }
      } catch (err) {
        if (live) setProblem((err as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [businessId, queue, on, version]);
  return { plan, problem };
}

type TrackView = "keywords" | "competitors" | "update";
const VIEW_KEYS: LocalTab<TrackView>[] = [
  { key: "keywords", label: "Keywords", icon: KeySquare },
  { key: "competitors", label: "Competitors", icon: Swords },
  { key: "update", label: "Update", icon: RefreshCw },
];

/** Newest first lists → the one as of a moment, and the values up to it (oldest first). */
const atOf = <T extends { at: string }>(list: readonly T[], when: string | null): T | null => (when ? asOf(list, when) : (list[0] ?? null));
const soFar = <T extends { at: string; m: RankMetrics }>(list: readonly T[], when: string | null): number[] => (when ? upTo(list, when) : list).map((x) => (x.m.solv ?? 0) * 100).reverse();

function TrackingView({ business, reloadBusiness }: { business: LocalBusiness; reloadBusiness: () => void }) {
  const { tracking, problem, reload } = useTracking(business.id);
  const [view, setView] = useLocalView(VIEW_KEYS, "keywords");
  const [queue, setQueue] = useState<GridQueue>("standard");
  const [result, setResult] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const planned = usePlan(business.id, queue, view === "update", version);
  const paid = usePaid((reply) => {
    const started = (reply.started as { keyword: string }[] | undefined) ?? [];
    const skipped = (reply.skipped as { keyword: string; why: string }[] | undefined) ?? [];
    setResult(
      `Started ${started.length} scan${started.length === 1 ? "" : "s"}${started.length ? ` (${started.map((x) => `“${x.keyword}”`).join(", ")})` : ""}.` +
        (skipped.length ? ` Not started: ${skipped.map((x) => `“${x.keyword}”, ${x.why}`).join("; ")}.` : ""),
    );
    void reload();
    reloadBusiness();
    setVersion((v) => v + 1);
  });

  // One timeline over every scan of every keyword ("Update all" scanning four at once is one step).
  const steps = useMemo(() => stepsOf((tracking?.keywords ?? []).flatMap((k) => k.scans.map((sc) => ({ at: sc.at, keyword: k.keyword })))), [tracking]);
  const tl = useTimeline(steps.length);
  const at = steps[tl.index]?.at ?? null;
  const before = tl.index > 0 ? steps[tl.index - 1].at : null;
  const labels = stepLabels(steps);
  const details = steps.map((st) => `${countWords(st.items.map(() => "scan"), { scan: ["scan", "scans"] })}: ${[...new Set(st.items.map((i) => `“${i.keyword}”`))].join(", ")}`);
  const domain: [string, string] | null = steps.length ? [steps[0].at, steps[steps.length - 1].at] : null;

  const kwRows: KwRow[] = (tracking?.keywords ?? []).map((k) => ({ k, now: atOf(k.scans, at), was: before ? asOf(k.scans, before) : null, history: soFar(k.scans, at) }));
  const scanned = (tracking?.keywords ?? []).filter((k) => k.scans.length);
  const [kw, setKw] = useState<string | null>(null);
  const chosen = scanned.find((k) => k.keyword === kw) ?? scanned[0] ?? null;

  const compRows: CompRow[] = useMemo(() => {
    if (!tracking || !chosen) return [];
    const you: CompRow = { key: "you", name: business.name, domain: business.domain, followed: false, you: true, now: atOf(chosen.scans, at)?.m ?? null, was: before ? (asOf(chosen.scans, before)?.m ?? null) : null, history: soFar(chosen.scans, at) };
    const others = tracking.competitors
      .map((c) => {
        const hist = c.byKeyword[chosen.keyword] ?? [];
        return { key: c.cid, name: c.place?.name ?? "Unknown place", domain: c.place?.domain ?? null, followed: c.followed, you: false, now: atOf(hist, at)?.m ?? null, was: before ? (asOf(hist, before)?.m ?? null) : null, history: soFar(hist, at) };
      })
      .filter((r) => r.followed || (r.now && r.now.found > 0))
      .sort((a, b) => (a.now?.atrp ?? 99) - (b.now?.atrp ?? 99));
    return [you, ...others];
  }, [tracking, chosen, at, before, business.name, business.domain]);

  // The race: top 3 share as of the step, best first; you always in it.
  const race = [...compRows].filter((r) => r.now).sort((a, b) => (b.now!.solv ?? 0) - (a.now!.solv ?? 0) || (a.now!.atrp ?? 99) - (b.now!.atrp ?? 99));
  const raceTop = race.slice(0, 8);
  if (!raceTop.some((r) => r.you)) {
    const me = race.find((r) => r.you);
    if (me) raceTop.push(me);
  }
  const raceRows: RaceRow[] = raceTop.map((r) => ({
    key: r.key,
    you: r.you,
    value: r.now!.solv ?? 0,
    name: (
      <span className="flex min-w-0 items-center gap-1.5 text-xs">
        <span className={`truncate ${r.you ? "font-semibold" : ""}`}>{r.you ? `You · ${r.name}` : r.name}</span>
        {r.followed && <span className="rn-tag shrink-0">Following</span>}
      </span>
    ),
    valueText: `${fmtPct(r.now!.solv)} · ATRP ${fmtRank(r.now!.atrp)}${r.now!.top1 ? ` · #1 at ${r.now!.top1}` : ""}`,
  }));
  const raceRanks = raceTop.map((r) => race.indexOf(r) + 1);
  // Beside the keyword table: as many rows as the table has (4 to 10), with shorter values.
  const leadCount = Math.min(raceRows.length, Math.max(4, Math.min(10, kwRows.length)));
  const leadPick = raceTop.slice(0, leadCount);
  const meAt = raceTop.findIndex((r) => r.you);
  if (meAt >= leadCount && leadPick.length) leadPick[leadPick.length - 1] = raceTop[meAt];
  const leadRows: RaceRow[] = leadPick.map((r) => ({ ...raceRows[raceTop.indexOf(r)], valueText: `${fmtPct(r.now!.solv)}${r.now!.top1 ? ` · #1 at ${r.now!.top1}` : ""}` }));
  const leadRanks = leadPick.map((r) => race.indexOf(r) + 1);

  const cmpSeries: TimeSeries[] = chosen
    ? [
        { key: "you", label: `You · ${business.name}`, points: chosen.scans.map((sc) => ({ at: sc.at, value: sc.m.solv === null ? null : sc.m.solv * 100 })) },
        ...(tracking?.competitors ?? [])
          .map((c) => ({ c, hist: c.byKeyword[chosen.keyword] ?? [] }))
          .filter(({ hist }) => hist.length)
          .sort((a, b) => (b.hist[0].m.solv ?? 0) - (a.hist[0].m.solv ?? 0))
          .slice(0, 4)
          .map(({ c, hist }) => ({ key: c.cid, label: c.place?.name ?? "Unknown place", points: hist.map((h) => ({ at: h.at, value: h.m.solv === null ? null : h.m.solv * 100 })) })),
      ]
    : [];
  const kwSeries: TimeSeries[] = scanned.slice(0, 5).map((k) => ({ key: k.keyword, label: k.keyword, points: k.scans.map((sc) => ({ at: sc.at, value: sc.m.solv === null ? null : sc.m.solv * 100, note: sc.m.top1 ? `#1 at ${sc.m.top1} points` : undefined })) }));
  const n = business.keywords.length;

  const askUpdate = () => {
    setView("update");
    void paid.ask("/api/local/tracking", { business: business.id, queue });
  };
  const others = compRows.length - 1;
  const tabs: LocalTab<TrackView>[] = [
    { key: "keywords", label: "Keywords", icon: KeySquare, count: tracking ? tracking.keywords.length : null, title: "Your ranks on every tracked keyword over time" },
    { key: "competitors", label: "Competitors", icon: Swords, count: chosen && others > 0 ? others : null, title: "Who leads on a keyword over time" },
    { key: "update", label: "Update", icon: RefreshCw, title: "Scan every tracked keyword again, as one order" },
  ];
  const timeline =
    steps.length > 0 && view !== "update" ? (
      <TimelineBar tl={tl} labels={labels} details={details} label="Your ranks over time" compact />
    ) : null;
  const keywordSelect = chosen ? (
    <select className="rn-in h-7 w-auto max-w-[220px] py-0 text-xs font-normal" value={chosen.keyword} onChange={(e) => setKw(e.target.value)} aria-label="Keyword">
      {scanned.map((k) => (
        <option key={k.keyword} value={k.keyword}>{k.keyword}</option>
      ))}
    </select>
  ) : null;

  return (
    <LocalShell
      business={business}
      title="Rank tracking"
      subtitle="Every keyword you scan or check is tracked. Your ranks over time, and your competitors'. Play goes through them scan by scan."
      actions={
        view === "update" ? undefined : (
        <Button onClick={askUpdate} disabled={!n || paid.busy !== null || !!paid.quote} title="Scan every tracked keyword again at its last settings; the price shows first">
          {paid.busy === "quote" ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" aria-hidden />} Update all
        </Button>
        )
      }
      tabs={<LocalTabs tabs={tabs} value={view} onChange={setView} label="Rank tracking sections" aside={timeline} />}
    >
      <PageTools ask={() => `How can “${business.name}” show up higher on Google Maps${chosen ? ` for “${chosen.keyword}”` : ""}?`} />
      {problem && <Notice tone="bad">{`Couldn't load tracking: ${problem}`}</Notice>}

      {view === "update" ? (
        // "Update all" now, and beside it (below, in a narrow window) the schedule that runs it by itself.
        <div className="flex shrink-0 flex-wrap items-start gap-3">
        <Card as="section" padded={false} aria-labelledby="trk-up-head" className="flex min-w-0 flex-[3_1_520px] flex-col">
          <CardHead id="trk-up-head" title={`Update all · ${n} tracked keyword${n === 1 ? "" : "s"}`}>
            <span className="text-[11px] text-ink2">Each one scanned again at its last grid and radius, as one order. To run it by itself, set up the schedule.</span>
          </CardHead>
          {planned.plan ? (
            <div className="max-h-[calc(var(--page-h)-330px)] overflow-auto [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-[1] [&_thead_th]:bg-panel">
              <table className="rn-tbl w-full">
                <caption className="sr-only">What Update all would scan, and the price of each</caption>
                <thead>
                  <tr>
                    <th scope="col">Keyword</th>
                    <th scope="col">Grid</th>
                    <th scope="col" className="text-right">Searches</th>
                    <th scope="col">Last scan</th>
                    <th scope="col" className="text-right">Price</th>
                  </tr>
                </thead>
                <tbody>
                  {planned.plan.items.map((i) => {
                    const last = tracking?.keywords.find((k) => k.keyword.toLowerCase() === i.keyword.toLowerCase())?.scans[0] ?? null;
                    return (
                      <tr key={i.keyword}>
                        <td className="max-w-[280px] truncate">{i.keyword}</td>
                        <td className="whitespace-nowrap tabular-nums">
                          {i.size} × {i.size} · {i.radiusKm} km · {i.shape === "circle" ? "Circle" : "Square"}
                        </td>
                        <td className="text-right tabular-nums">{i.points}</td>
                        <td className="whitespace-nowrap text-ink2">{last ? `${shortDate(last.at)} · top 3 share ${fmtPct(last.m.solv)}` : "Not scanned yet"}</td>
                        <td className="text-right tabular-nums">{usd(i.price)}</td>
                      </tr>
                    );
                  })}
                  {planned.plan.skipped.map((x) => (
                    <tr key={`skip:${x.keyword}`} className="text-ink2">
                      <td className="max-w-[280px] truncate">{x.keyword}</td>
                      <td colSpan={3}>
                        <StatusMark tone="mid">Left out</StatusMark> {x.why}
                      </td>
                      <td className="text-right tabular-nums">—</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : planned.problem ? (
            <p className="px-3 py-2.5 text-xs text-ink2">{planned.problem}</p>
          ) : (
            <Busy>Working out what would be scanned…</Busy>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line px-3 py-2.5 text-xs">
            <Segmented label="Speed" size="sm" options={SPEEDS} value={queue} onChange={setQueue} />
            <span className="text-ink2">{queue === "live" ? "Results in seconds." : "Results within about 45 minutes, a third of the Live price."}</span>
            <span className="ml-auto flex items-center gap-2">
              {planned.plan && (
                <span className="tabular-nums text-ink2">
                  {planned.plan.items.reduce((t, i) => t + i.points, 0)} searches, about <b className="font-semibold text-ink">{usd(planned.plan.total)}</b>
                </span>
              )}
              <Button variant="primary" onClick={() => void paid.ask("/api/local/tracking", { business: business.id, queue })} disabled={!n || paid.busy !== null || !!paid.quote}>
                {paid.busy === "quote" ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" aria-hidden />} Update all
              </Button>
            </span>
          </div>
          {(paid.quote || paid.problem) && (
            <div className="border-t border-line px-3 py-2.5">
              <PriceCard paid={paid} what="Update all" />
            </div>
          )}
          {result && (
            <p role="status" className="border-t border-line px-3 py-2 text-xs text-ink2">
              {result}
            </p>
          )}
        </Card>
        <ScheduleSection
          business={business}
          className="min-w-0 flex-[2_1_380px]"
          onRan={() => {
            void reload();
            setVersion((v) => v + 1);
          }}
        />
        </div>
      ) : !tracking ? (
        <Busy>Loading…</Busy>
      ) : !tracking.keywords.length ? (
        <Empty title="Nothing tracked yet" action={<Link href={businessHref(business.id, "grid")} className="rn-btn rn-btn-pri">Scan a keyword</Link>}>
          Every keyword you scan on the map grid, or check from a spot, is tracked here from then on.
        </Empty>
      ) : (
        // Space plays and pauses, the arrows step, anywhere in here (the tab bar's timeline too).
        <div onKeyDown={tl.onKeyDown} className="contents">
          {result && (
            <p role="status" className="shrink-0 rounded-lg border border-line bg-panel px-3 py-2 text-xs text-ink2">
              {result}
            </p>
          )}
          {view === "keywords" && (
            // One screen: the chart takes whatever height the table and "Who leads" leave.
            <div className="flex min-h-[calc(var(--page-h)-170px)] shrink-0 flex-col gap-3 max-[1060px]:min-h-[calc(var(--page-h)-206px)]">
              <Card as="section" padded={false} aria-labelledby="trk-kw-head" className="flex flex-1 flex-col">
                <CardHead id="trk-kw-head" title={`Your top 3 share${at ? `, as of ${labels[tl.index]}` : ""}`}>
                  <span className="text-[11px] text-ink2">Each dot is a scan; the line marks the moment shown.{scanned.length > 5 ? " The five most recently scanned keywords." : ""}</span>
                </CardHead>
                <FillChart min={170} className="px-3 py-2.5">
                  {(h) => <TimeLines series={kwSeries} max={100} format={(v) => `${Math.round(v)}%`} label="Your top 3 share over time, per keyword" cursor={at} domain={domain} height={h} empty="Two scans or more draw a line here." />}
                </FillChart>
              </Card>
              <div className="flex shrink-0 flex-wrap items-stretch gap-3">
                <Card as="section" padded={false} aria-labelledby="trk-kwt-head" className="flex min-w-0 flex-[3_1_560px] flex-col">
                  <CardHead id="trk-kwt-head" title={`Tracked keywords (${kwRows.length})`}>
                    <span className="text-[11px] text-ink2">As of the moment shown. Choose one to see its grid.</span>
                  </CardHead>
                  <KeywordTable business={business} rows={kwRows} scrollClass="max-h-[max(180px,calc(var(--page-h)-470px))]" />
                </Card>
                {chosen && (
                  <Card as="section" padded={false} aria-labelledby="trk-lead-head" className="flex min-w-0 flex-[1_1_320px] flex-col">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-2 text-xs">
                      <h2 id="trk-lead-head" className="flex flex-wrap items-center gap-1.5 font-semibold text-ink">
                        Who leads now on {keywordSelect}
                      </h2>
                    </div>
                    <div className="flex-1 px-3 py-2">
                      {leadRows.length ? <RaceList rows={leadRows} ranks={leadRanks} label={`Who leads on “${chosen.keyword}”, by top 3 share`} reduced={tl.reduced} compact /> : <p className="text-xs text-ink2">No scan of “{chosen.keyword}” yet at this moment.</p>}
                    </div>
                    <p className="border-t border-line px-3 py-1.5 text-[11px] text-ink2">
                      By top 3 share.{" "}
                      <button type="button" className={LINK} onClick={() => setView("competitors")}>
                        {others > 0 ? `All ${others} competitors on “${chosen.keyword}”` : `Competitors on “${chosen.keyword}”`}
                      </button>
                    </p>
                  </Card>
                )}
              </div>
            </div>
          )}

          {view === "competitors" &&
            (chosen ? (
              <>
                <div className="grid shrink-0 grid-cols-[repeat(auto-fit,minmax(min(420px,100%),1fr))] items-stretch gap-3">
                  <Card as="section" padded={false} aria-labelledby="trk-race-head" className="flex flex-col">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-2 text-xs">
                      <h2 id="trk-race-head" className="flex flex-wrap items-center gap-1.5 font-semibold text-ink">
                        Who leads on {keywordSelect}
                      </h2>
                      <span className="ml-auto text-[11px] text-ink2">By top 3 share, as of the moment shown</span>
                    </div>
                    <div className="px-3 py-2.5">
                      {raceRows.length ? <RaceList rows={raceRows} ranks={raceRanks} label={`Who leads on “${chosen.keyword}”, by top 3 share`} reduced={tl.reduced} compact /> : <p className="text-xs text-ink2">No scan of “{chosen.keyword}” yet at this moment.</p>}
                    </div>
                  </Card>
                  <Card as="section" padded={false} aria-labelledby="trk-cmpchart-head" className="flex flex-col">
                    <CardHead id="trk-cmpchart-head" title={`Top 3 share over time on “${chosen.keyword}”`}>
                      <span className="text-[11px] text-ink2">You and the four leading now</span>
                    </CardHead>
                    <FillChart min={170} className="px-3 py-2.5">
                      {(h) => <TimeLines series={cmpSeries} max={100} format={(v) => `${Math.round(v)}%`} label={`Top 3 share over time on “${chosen.keyword}”, you and the four leading competitors`} cursor={at} domain={domain} height={h} empty="Two scans or more draw a line here." />}
                    </FillChart>
                  </Card>
                </div>
                <Card as="section" padded={false} aria-labelledby="trk-cmp-head" className="flex shrink-0 flex-col">
                  <CardHead id="trk-cmp-head" title={`You and ${others} competitor${others === 1 ? "" : "s"} on “${chosen.keyword}”`}>
                    <span className="text-[11px] text-ink2">Seen in your scans, plus the ones you follow</span>
                  </CardHead>
                  <CompetitorTable rows={compRows} scrollClass="max-h-[max(200px,calc(var(--page-h)-530px))]" />
                </Card>
              </>
            ) : (
              <Empty title="No scans yet" icon={Swords}>Scan a keyword on the map grid; who leads on it shows here.</Empty>
            ))}
        </div>
      )}
    </LocalShell>
  );
}

export function TrackingPage({ id }: { id: string }) {
  const { business, loading, reload } = useBusiness(id);
  if (!business) return <LocalWaiting id={id} loading={loading} />;
  return <TrackingView business={business} reloadBusiness={() => void reload()} />;
}
