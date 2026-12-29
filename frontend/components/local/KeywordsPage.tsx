"use client";

/**
 * Keyword gaps: the keywords the sites of this business's local competitors rank for on Google and its
 * own site doesn't, and the ones where it's past page 1, scored, with the local ones first. Plus the
 * keywords scanned on the map where others hold the top 3.
 *
 * The check is paid (DataForSEO Labs, price card first); everything after it is free and done on the page.
 *
 * A timeline steps through the finished checks (components/local/timeline): the chart's dots move from one
 * check to the next (a gap that closed fades out, a new one grows in), the totals count to that check's
 * with what changed since the one before, and the competitors race by how many keywords they beat you on.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileText, Globe, Lightbulb, Map as MapIcon, Plus, RefreshCw, SlidersHorizontal, Swords } from "lucide-react";
import { PageTools } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { downloadCsv } from "@/lib/export";
import type { CompetitorOption, MapPackGap } from "@/lib/local/gaps/known";
import { beaters, changeWords, gapChange, type GapSnapshot } from "@/lib/local/gaps/history";
import { FORMULA, GAP_MAX_COMPETITORS, opportunities, type GapRunData, type Opportunity } from "@/lib/local/gaps/types";
import type { GapSite } from "@/lib/local/kb";
import { hostOf } from "@/lib/local/place";
import type { LocalRun, LocalRunSummary } from "@/lib/local/types";
import { CompetitorPicker } from "./keywords/CompetitorPicker";
import { GapTable } from "./keywords/GapTable";
import { MapPackGaps } from "./keywords/MapPackGaps";
import { CHART_MAX, OpportunityChart } from "./keywords/OpportunityChart";
import { Tiles, type TileChange } from "./keywords/Tiles";
import { useCheck } from "./keywords/useCheck";
import { FollowButton } from "./ai/Results";
import { RaceList, type RaceRow } from "./timeline/RaceList";
import { TimelineBar } from "./timeline/TimelineBar";
import { stepLabels, stepsOf } from "./timeline/timeline";
import { useCountUp, useStepTween, useTimeline } from "./timeline/useTimeline";
import { LocalShell, LocalWaiting } from "./LocalShell";
import { Busy, Button, Card, CardHead, Empty, FOCUS, Notice, PriceCard, Spinner, timeAgo, usd, usePaid } from "./ui";
import { useBusiness } from "./useBusiness";
import { LocalTabs, useLocalView, type LocalTab } from "./LocalTabs";
import { PagesView } from "./keywords/PagesView";

interface GapReply {
  candidates: CompetitorOption[];
  mapPack: MapPackGap[];
  /** Every keyword scanned on the map (its latest scan), with the points where you're in the top 3. */
  scans: { keyword: string; at: string; points: number; top3?: number }[];
  runs: LocalRunSummary[];
  run: LocalRun<GapRunData> | null;
  location: string;
  /** The newest finished checks, oldest first: the timeline's steps. */
  checks: GapSnapshot[];
  /** The website's page about each keyword, from its Knowledge Base (lib/local/kb gapPages). */
  site?: GapSite | null;
}

type Kind = "all" | "missing" | "behind";

/** The page's sections. */
type View = "opportunities" | "mappack" | "competitors" | "pages";
const VIEWS: readonly LocalTab<View>[] = [
  { key: "opportunities", label: "Opportunities", icon: Lightbulb, title: "Totals, the opportunity map and every keyword gap" },
  { key: "mappack", label: "Map pack", icon: MapIcon, title: "Keywords scanned on the map where others hold the top 3" },
  { key: "competitors", label: "Competitors", icon: Swords, title: "Who beats you on most keywords, and who to compare with" },
  { key: "pages", label: "Your pages", icon: FileText, title: "Which gap keywords already have a page on your website" },
];

/** The race, drawn again only when its rows change (see `raceRows`). */
const StableRace = memo(RaceList);

/** The business has no website on Google: the check compares websites, so ask for it (free). */
function WebsiteCard({ onSave }: { onSave: (domain: string) => Promise<boolean> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<string | null>(null);
  return (
    <Card as="section" padded={false} aria-labelledby="site-head">
      <CardHead id="site-head" title="Your website" />
      <form
        className="flex flex-wrap items-start gap-2 p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const d = hostOf(text.trim());
          if (!d || !d.includes(".")) return setBad("Type the website's address, like yourbusiness.com.");
          setBad(null);
          setBusy(true);
          await onSave(d);
          setBusy(false);
        }}
      >
        <p className="w-full leading-[18px] text-ink2">Google Maps doesn&apos;t list a website for this business. Keyword gaps compare websites, so add yours.</p>
        <label className="rn-label min-w-[240px] flex-1">
          <span>Website</span>
          <input className="rn-in" value={text} onChange={(e) => setText(e.target.value)} placeholder="Your website's address" maxLength={200} aria-invalid={!!bad} />
          {bad && <span className="text-bad">{bad}</span>}
        </label>
        <Button type="submit" variant="primary" className="mt-[18px]" disabled={busy || !text.trim()}>
          {busy ? <Spinner className="size-3.5" /> : <Globe className="size-3.5" aria-hidden />} Save
        </Button>
      </form>
    </Card>
  );
}

/** The Map pack tab: totals, the keywords where others hold the top 3, and your top-3 share on every keyword scanned. */
function MapPackView({ reply, businessId, watched, onFollow }: { reply: GapReply; businessId: string; watched: string[]; onFollow: (cid: string) => void }) {
  const scans = reply.scans.filter((s) => typeof s.top3 === "number" && s.points > 0);
  const share = (s: { top3?: number; points: number }) => (s.top3 ?? 0) / s.points;
  const avg = scans.length ? scans.reduce((t, s) => t + share(s), 0) / scans.length : null;
  const holders = new Map<string, { name: string; n: number }>();
  for (const g of reply.mapPack) for (const h of g.holders) holders.set(h.cid, { name: h.name, n: (holders.get(h.cid)?.n ?? 0) + 1 });
  const most = [...holders.values()].sort((a, b) => b.n - a.n)[0];
  const gapSet = new Set(reply.mapPack.map((g) => g.keyword.toLowerCase()));
  return (
    <>
      <div className="shrink-0">
        <Tiles
          label="On the map"
          items={[
            { label: "Keywords scanned", value: reply.scans.length, note: "their latest scans" },
            { label: reply.mapPack.length === 1 ? "Map-pack gap" : "Map-pack gaps", value: reply.mapPack.length, note: "others hold the top 3 at most points" },
            { label: "Your top-3 share", value: avg === null ? "—" : `${Math.round(avg * 100)}%`, note: "average over the keywords scanned" },
            { label: "Holds it most", value: <span className="text-[15px]">{most?.name ?? "—"}</span>, note: most ? `in ${most.n} of your map-pack gaps` : "No map-pack gap" },
          ]}
        />
      </div>
      <div className="grid min-h-0 grid-cols-1 items-stretch gap-3 min-[1201px]:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <MapPackGaps gaps={reply.mapPack} scans={reply.scans} businessId={businessId} watched={watched} onFollow={onFollow} />
        <Card as="section" padded={false} aria-labelledby="share-head" className="flex flex-col">
          <CardHead id="share-head" title="Your top-3 share, each keyword scanned" />
          {scans.length ? (
            <ol className="flex flex-col gap-2.5 p-4" aria-label="Your top-3 share by keyword">
              {[...scans].sort((a, b) => share(a) - share(b)).map((s) => {
                const pct = Math.round(share(s) * 100);
                return (
                  <li key={s.keyword} className="flex flex-col gap-1">
                    <span className="flex min-w-0 items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate">{s.keyword}</span>
                        {gapSet.has(s.keyword.toLowerCase()) && <span className="rn-tag shrink-0">Map-pack gap</span>}
                      </span>
                      <StatusMark tone={pct >= 50 ? "ok" : pct >= 25 ? "mid" : "bad"}>{pct}% of {s.points} points</StatusMark>
                    </span>
                    <span aria-hidden className="block h-1.5 w-full overflow-hidden rounded-sm bg-raise">
                      <span className="block h-full rounded-sm" style={{ width: `${Math.max(2, pct)}%`, background: "var(--s1)" }} />
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="px-4 py-3 text-ink2">No map scan yet. Scan a keyword on the map to see where you hold the top 3.</p>
          )}
        </Card>
      </div>
    </>
  );
}

export function KeywordsPage({ id }: { id: string }) {
  const { business, loading, problem: bizProblem, save } = useBusiness(id);
  const check = useCheck<GapReply>(`/api/local/gaps?business=${encodeURIComponent(id)}`);
  const reply = check.reply;
  const run = reply?.run ?? null;
  const runData = run?.data && Array.isArray(run.data.competitors) ? run.data : null;

  // The timeline: one step per finished check. A check still running is shown as it comes in, at the end.
  const snaps = useMemo(() => reply?.checks ?? [], [reply?.checks]);
  const steps = useMemo(() => stepsOf(snaps.map((snap) => ({ at: snap.at, snap })), { gapMs: 0 }), [snaps]);
  const tl = useTimeline(steps.length);
  const snapAt = (i: number | null): GapSnapshot | null => (i === null || i < 0 ? null : (steps[i]?.items.at(-1)?.snap ?? null));
  const live = run?.status === "running" ? runData : null;
  const shown = live ? null : snapAt(tl.index);
  const data = live ?? shown?.data ?? runData;
  /** The check before the one shown ("since …"), and the one the chart is moving from. */
  const before = live ? snapAt(steps.length - 1) : snapAt(tl.index - 1);
  const from = live ? null : snapAt(tl.previous);
  /** What the header's competitors and Check again use: the newest check. */
  const latest = live ?? snaps.at(-1)?.data ?? runData;
  const labels = useMemo(() => stepLabels(steps), [steps]);

  const [typed, setTyped] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [localOnly, setLocalOnly] = useState(true);
  const [kind, setKind] = useState<Kind>("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [following, setFollowing] = useState<string | null>(null);
  const [leftOut, setLeftOut] = useState(0);

  // With no check yet, the page opens on choosing competitors.
  const [view, setView] = useLocalView(VIEWS, latest || !reply ? "opportunities" : "competitors");
  const paid = usePaid((r) => {
    const runId = typeof r.runId === "string" ? r.runId : null;
    setView("opportunities");
    if (runId && runId !== run?.id) check.show(runId);
    else void check.reload();
  });

  const options = useMemo<CompetitorOption[]>(() => {
    const list = [...(reply?.candidates ?? [])];
    const extra = [...typed, ...(latest?.competitors.map((c) => c.domain) ?? [])];
    for (const d of extra) if (!list.some((o) => o.domain === d)) list.push({ domain: d, name: latest?.competitors.find((c) => c.domain === d)?.name ?? null, cid: null, from: "typed", top3: null, atrp: null, keywords: [] });
    return list;
  }, [reply?.candidates, typed, latest]);

  // First choice: what the newest check compared, else the three best on the map.
  useEffect(() => {
    if (chosen !== null || !reply) return;
    setChosen(latest ? latest.competitors.map((c) => c.domain).slice(0, GAP_MAX_COMPETITORS) : reply.candidates.slice(0, 3).map((c) => c.domain));
  }, [reply, latest, chosen]);

  const mapGaps = useMemo(() => reply?.mapPack.map((g) => g.keyword) ?? [], [reply?.mapPack]);
  const result = useMemo(() => (data && business ? opportunities(data, business, { localOnly, mapGaps }) : null), [data, business, localOnly, mapGaps]);
  // Every step's rows go through the same filters, so what's compared is like with like.
  const filtered = useCallback(
    (d: GapRunData | null | undefined, all?: Opportunity[]): Opportunity[] => {
      if (!d || !business) return [];
      const q = query.trim().toLowerCase();
      return (all ?? opportunities(d, business, { localOnly, mapGaps }).rows).filter((r) => (kind === "all" || r.kind === kind) && (!q || r.keyword.toLowerCase().includes(q)));
    },
    [business, localOnly, mapGaps, kind, query],
  );
  const rows = useMemo<Opportunity[]>(() => filtered(data, result?.rows), [filtered, data, result]);
  const beforeRows = useMemo(() => (before ? filtered(before.data) : null), [filtered, before]);
  const fromRows = useMemo(() => (from ? filtered(from.data) : null), [filtered, from]);
  const tween = useStepTween(live ? "live" : tl.index, tl.reduced);
  // The race's rows are made once per step (not on every frame of a tween): the list animates from where
  // each row was drawn, so it must render only when its rows change.
  const followRef = useRef<(cid: string) => void>(() => undefined);
  const watched = business?.watched;
  const raceRows = useMemo<RaceRow[]>(() => {
    if (!data) return [];
    const list = beaters(data, rows);
    const top = Math.max(1, ...list.map((b) => b.beats));
    return list.map((b) => ({
      key: b.domain,
      name: (
        <span className="flex min-w-0 items-center gap-1.5">
          <SiteIcon site={b.domain} size={14} untrusted />
          <span className="truncate">{b.name ?? b.domain}</span>
        </span>
      ),
      value: b.beats / top,
      valueText: `${b.beats.toLocaleString("en-US")} keyword${b.beats === 1 ? "" : "s"}`,
      aside: b.cid ? <FollowButton name={b.name ?? b.domain} on={!!watched?.includes(b.cid)} onClick={() => followRef.current(b.cid!)} /> : undefined,
    }));
  }, [data, rows, watched]);
  const shownCount = useCountUp(rows.length, tl.reduced);
  const shownSearches = useCountUp(rows.reduce((s, r) => s + r.volume, 0), tl.reduced);

  if (!business) return <LocalWaiting id={id} loading={loading} />;

  const picks = chosen ?? [];
  const ask = (domains: string[]) => void paid.ask("/api/local/gaps", { business: business.id, competitors: domains });
  // Tracked keywords are the business's keywords: the map grid offers them and Tracking follows them. Free.
  const track = async (keywords: string[], busy: string) => {
    const have = new Set(business.keywords.map((k) => k.toLowerCase()));
    const fresh = [...new Set(keywords.map((k) => k.toLowerCase().trim()).filter((k) => k && !have.has(k)))];
    const room = Math.max(0, 50 - business.keywords.length);
    if (!fresh.length || !room) return;
    setFollowing(busy);
    await save({ keywords: [...business.keywords, ...fresh.slice(0, room)] });
    setFollowing(null);
    setLeftOut(fresh.length > room ? fresh.length - room : 0);
  };
  const follow = (cid: string) => {
    const on = business.watched.includes(cid);
    void save({ watched: on ? business.watched.filter((c) => c !== cid) : [...business.watched, cid].slice(0, 50) });
  };
  const trackedSet = new Set(business.keywords.map((k) => k.toLowerCase()));
  const untracked = rows.filter((r) => !trackedSet.has(r.keyword.toLowerCase()));
  const exportCsv = () => {
    if (!data) return;
    downloadCsv(
      `keyword-gaps-${business.name.replace(/[^\p{L}\p{N}]+/gu, "-").toLowerCase()}`,
      ["Keyword", "Searches a month", "Difficulty", "Intent", ...data.competitors.map((c) => c.domain), "You", "Score", "Local"],
      rows.map((r) => [r.keyword, r.volume, r.kd ?? "", r.intent, ...data.competitors.map((c) => (typeof r.positions[c.domain] === "number" ? r.positions[c.domain]! : "")), r.you ?? "", r.score, r.local ?? ""]),
    );
  };

  const running = run?.status === "running";
  const partsBack = data ? [...Object.values(data.parts), data.own].filter((p) => p && p.status !== "running").length : 0;
  const partsAll = data ? data.competitors.length + 1 : 0;
  const searches = rows.reduce((s, r) => s + r.volume, 0);
  const comparedOk = data ? data.competitors.filter((c) => data.parts[c.domain]?.status === "done").length : 0;
  // What changed since the check before the one shown.
  const sinceLabel = before ? (labels[steps.findIndex((st) => st.items.at(-1)?.snap.id === before.id)] ?? "") : "";
  const moved = beforeRows ? gapChange(beforeRows, rows) : null;
  const delta = (now: number, was: number, lowerIsBetter: boolean): TileChange | null =>
    now === was ? null : { dir: now > was ? "up" : "down", text: `${Math.abs(now - was).toLocaleString("en-US")} ${now > was ? "more" : "fewer"}`, good: lowerIsBetter ? now < was : now > was };
  const shownAt = live ? run : shown ? { createdAt: shown.at, cost: shown.cost } : run;
  followRef.current = follow;
  const raceCard = raceRows.length > 0 && <StableRace label="Competitors by keywords they beat you on" reduced={tl.reduced} rows={raceRows} />;
  // What the chart shows, in the filters' own words.
  const what = kind === "missing" ? "keyword" + (rows.length === 1 ? "" : "s") + " they rank for and you don't" : kind === "behind" ? "keyword" + (rows.length === 1 ? "" : "s") + " where you're past page 1" : "keyword gap" + (rows.length === 1 ? "" : "s");
  const caption = `${rows.length.toLocaleString("en-US")} ${what}${localOnly ? " that look local" : ""}${query.trim() ? ` matching “${query.trim()}”` : ""}${rows.length > CHART_MAX ? `: the ${CHART_MAX} best by score` : ""}.`;

  const pagesCount = reply?.site?.kb ? rows.filter((r) => !(reply.site!.matches[r.keyword.toLowerCase().normalize("NFKC").replace(/\s+/g, " ").trim()]?.url)).length : null;
  const tabs = VIEWS.map((t) =>
    t.key === "opportunities" ? { ...t, count: data ? rows.length : null }
    : t.key === "mappack" ? { ...t, count: reply ? reply.mapPack.length : null }
    : t.key === "competitors" ? { ...t, count: latest ? latest.competitors.length : null }
    : { ...t, count: pagesCount, title: pagesCount === null ? t.title : `${pagesCount} gap keyword${pagesCount === 1 ? "" : "s"} shown with no page yet` },
  );
  // The timeline sits at the end of the tab bar, on the tabs that move with it.
  const timeline =
    (view === "opportunities" || view === "competitors") && reply && !live ? (
      steps.length > 1 ? (
        <TimelineBar
          className="w-[min(560px,100%)]"
          tl={tl}
          labels={labels}
          details={steps.map((st) => {
            const n = st.items.at(-1)!.snap.data.competitors.length;
            return `${n} competitor${n === 1 ? "" : "s"}`;
          })}
          label="Keyword gaps over time"
        />
      ) : latest ? (
        <span className="text-[11px] text-ink2">One check so far: Check again later and Play shows what changed.</span>
      ) : null
    ) : null;
  const picker = reply && (
    <CompetitorPicker
      businessId={business.id}
      options={options}
      chosen={picks}
      onChosen={setChosen}
      onTyped={(d) => {
        setTyped((t) => (t.includes(d) ? t : [...t, d]));
        setChosen((c) => ((c ?? []).includes(d) || (c ?? []).length >= GAP_MAX_COMPETITORS ? c : [...(c ?? []), d]));
      }}
      location={reply.location}
      scans={reply.scans.length}
      paid={paid}
      onAsk={() => ask(picks)}
      disabled={!business.domain || running}
    />
  );

  return (
    <>
      <PageTools onExport={data && rows.length ? exportCsv : undefined} exportLabel="Export CSV" ask={`Which of the searches on this page should “${business.name}” go after first, and what page should it make for each?`} />
      <LocalShell
        business={business}
        title="Keyword gaps"
        subtitle="Keywords your local competitors' websites rank for on Google and yours doesn't, and where you're past page 1."
        flush
        tabs={<LocalTabs tabs={tabs} value={view} onChange={setView} label="Keyword gap sections" aside={timeline} />}
        actions={
          reply && latest ? (
            <>
              <span className="flex min-w-0 items-center gap-1.5" aria-label="Compared with">
                <span className="text-[11px] text-ink2">vs</span>
                {latest.competitors.map((c) => (
                  <span key={c.domain} title={`${c.name ?? c.domain} (${c.domain})`} className="inline-flex min-w-0 max-w-[160px] items-center gap-1 rounded-md border border-line2 bg-raise px-1.5 py-0.5 text-[11px]">
                    <SiteIcon site={c.domain} size={14} untrusted />
                    <span className="truncate max-[1300px]:sr-only">{c.name ?? c.domain}</span>
                  </span>
                ))}
              </span>
              <Button size="sm" onClick={() => setView("competitors")} title="Choose other competitors">
                <SlidersHorizontal className="size-3.5" aria-hidden /> <span className="max-[1200px]:sr-only">Change</span>
              </Button>
              <Button size="sm" variant="primary" disabled={running || paid.busy !== null || !business.domain} onClick={() => ask(latest.competitors.map((c) => c.domain))}>
                {paid.busy === "quote" ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" aria-hidden />} Check again
              </Button>
            </>
          ) : undefined
        }
      >
        {/* The tab fills the window; when the window is short, it scrolls instead. */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-(--tools-room)">
          {bizProblem && <Notice tone="bad">{bizProblem}</Notice>}
          {check.problem && <Notice tone="bad">{check.problem}</Notice>}
          {!business.domain && <WebsiteCard onSave={(domain) => save({ domain, url: `https://${domain}/` })} />}
          {view !== "competitors" && (paid.quote || paid.problem) && <PriceCard paid={paid} what="Find gaps" />}
          {running && (
            <p role="status" className="flex shrink-0 items-center gap-2 rounded-lg border border-line2 bg-raise px-3 py-2 text-xs text-ink">
              <Spinner className="size-4" />
              Checking: {partsBack} of {partsAll} lists back. This takes a few seconds; you can leave this page.
            </p>
          )}
          {run && run.status !== "running" && run.note && <Notice tone={run.status === "done" ? undefined : "bad"}>{run.note}</Notice>}

          {!reply ? (
            <Busy>Loading…</Busy>
          ) : view === "opportunities" ? (
            !data || !result ? (
              <Empty
                title="No check yet"
                action={
                  <Button variant="primary" onClick={() => setView("competitors")}>
                    <Swords className="size-3.5" aria-hidden /> Choose competitors
                  </Button>
                }
              >
                A check asks DataForSEO Labs, per competitor, for the keywords its site ranks for and yours doesn&apos;t, and for the keywords where yours ranks 11th to 100th. You see the price first.
              </Empty>
            ) : (
              <>
                <div className="shrink-0">
                  <Tiles
                    label={live ? "This check so far" : `The check of ${labels[tl.index] ?? ""}`}
                    items={[
                      {
                        // The same rows as the chart and table below, so the totals and the filters agree.
                        label: kind !== "all" || query.trim() ? "Keyword gaps shown" : localOnly ? "Local keyword gaps" : "Keyword gaps",
                        value: Math.round(shownCount ?? rows.length).toLocaleString("en-US"),
                        change: beforeRows ? delta(rows.length, beforeRows.length, true) : null,
                        note: (moved && changeWords(moved, sinceLabel)) ?? `${result.all.toLocaleString("en-US")} found, ${result.local.toLocaleString("en-US")} look local`,
                      },
                      {
                        label: "Searches a month",
                        value: Math.round(shownSearches ?? searches).toLocaleString("en-US"),
                        change: beforeRows ? delta(searches, beforeRows.reduce((t, r) => t + r.volume, 0), true) : null,
                        note: beforeRows ? `in the gaps shown, against ${sinceLabel}` : "in the keywords shown",
                      },
                      {
                        label: "Competitors compared",
                        value: `${comparedOk} of ${data.competitors.length}`,
                        note: `${data.competitors.length - comparedOk ? "Some lists didn't come back" : `in ${data.locationName}`}${shownAt ? ` · ${running && live ? "started" : "checked"} ${timeAgo(shownAt.createdAt)}, ${shownAt.cost == null ? "cost not known yet" : `cost ${usd(shownAt.cost)}`}` : ""}`,
                      },
                      { label: reply.mapPack.length === 1 ? "Map-pack gap" : "Map-pack gaps", value: reply.mapPack.length, note: reply.scans.length ? `of ${reply.scans.length} keywords scanned` : "No map scan yet" },
                    ]}
                  />
                </div>
                <section aria-labelledby="opp-head" onKeyDown={tl.onKeyDown} className="flex min-h-[460px] min-w-0 flex-1 flex-col rounded-lg border border-line bg-panel text-xs text-ink">
                  <CardHead id="opp-head" title="Opportunities">
                    <div className="flex flex-wrap items-center gap-2">
                      <Segmented
                        label="Which keywords"
                        size="sm"
                        options={[
                          { value: "local", label: `Local (${result.local.toLocaleString("en-US")})`, title: "Keywords that name the town, say near me, or use your category or a service you follow" },
                          { value: "all", label: `Everything (${result.all.toLocaleString("en-US")})` },
                        ]}
                        value={localOnly ? "local" : "all"}
                        onChange={(v) => setLocalOnly(v === "local")}
                      />
                      <Segmented
                        label="Kind of gap"
                        size="sm"
                        options={[
                          { value: "all", label: "All" },
                          { value: "missing", label: "They rank, you don't" },
                          { value: "behind", label: "You're past page 1" },
                        ]}
                        value={kind}
                        onChange={(v) => setKind(v as Kind)}
                      />
                      <input className="rn-in min-h-7 w-44 py-[5px]" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter keywords" aria-label="Filter keywords" />
                      <Button
                        size="sm"
                        disabled={!untracked.length || following !== null || business.keywords.length >= 50}
                        onClick={() => void track(untracked.map((r) => r.keyword), "*")}
                        title={`${untracked.length ? `${untracked.length} of ${rows.length} shown aren't tracked yet. ` : "Every keyword shown is tracked. "}Adds them to this business's keywords (free): the map grid and Tracking use them.`}
                      >
                        {following === "*" ? <Spinner className="size-3.5" /> : <Plus className="size-3.5" aria-hidden />} Track all shown ({untracked.length.toLocaleString("en-US")})
                      </Button>
                      {leftOut > 0 && <span className="text-[11px] text-ink2">{leftOut} left out: a business tracks at most 50 keywords</span>}
                      {/* How the score works: a small panel that opens on click, so it takes no room until asked. */}
                      <details className="relative">
                        <summary className={`cursor-pointer list-none rounded-sm text-[11px] font-medium text-acc-ink hover:underline [&::-webkit-details-marker]:hidden ${FOCUS}`}>How the score works</summary>
                        <div className="rn-pop absolute right-0 z-20 mt-1.5 w-[min(380px,80vw)] p-3 text-[11px] leading-4 text-ink2">
                          <p className="font-medium text-ink">{FORMULA.short}</p>
                          <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4">
                            {FORMULA.parts.map((p) => (
                              <li key={p}>{p}</li>
                            ))}
                          </ul>
                        </div>
                      </details>
                    </div>
                  </CardHead>
                  {rows.length || fromRows?.length ? (
                    <>
                      <div className="shrink-0 border-b border-line px-4 py-2">
                        <OpportunityChart rows={rows} selected={selected} onSelect={setSelected} caption={caption} from={fromRows} t={tween} />
                      </div>
                      {/* The table scrolls in its own box, its header staying in view. */}
                      <div className="min-h-[220px] flex-1 overflow-auto">
                        <GapTable
                          rows={rows}
                          data={data}
                          businessId={business.id}
                          tracked={business.keywords}
                          onTrack={(k) => void track([k], k)}
                          busyKeyword={following}
                          watched={business.watched}
                          onFollow={follow}
                          selected={selected}
                          onSelect={setSelected}
                        />
                      </div>
                    </>
                  ) : (
                    <div className="p-4">
                      <Empty title={running ? "Waiting for the lists" : result.all ? "Nothing matches" : "No gaps found"}>
                        {running
                          ? "Gaps show here as each competitor's list comes back."
                          : result.all
                            ? localOnly && !query && kind === "all"
                              ? `None of the ${result.all.toLocaleString("en-US")} gaps looks local. Show everything to see them.`
                              : "Try another filter."
                            : "These competitors' sites rank for nothing yours doesn't, as far as DataForSEO Labs knows. Try other competitors."}
                      </Empty>
                    </div>
                  )}
                </section>
              </>
            )
          ) : view === "mappack" ? (
            <MapPackView reply={reply} businessId={business.id} watched={business.watched} onFollow={follow} />
          ) : view === "competitors" ? (
            <div className="grid min-h-0 grid-cols-1 items-stretch gap-3 min-[1201px]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]" onKeyDown={tl.onKeyDown}>
              <Card as="section" padded={false} aria-labelledby="race-head" className="flex flex-col">
                <CardHead id="race-head" title="Who beats you on most keywords">
                  <span className="text-[11px] text-ink2">{data ? `In the check of ${live ? "now" : (labels[tl.index] ?? "")}, the gaps shown` : ""}</span>
                </CardHead>
                <div className="p-4">{raceCard || <p className="text-ink2">{data ? "No compared competitor beats you on the keywords shown." : "Run a check to see who beats you."}</p>}</div>
                {data && rows.length > 0 && (
                  <div className="min-h-0 flex-1 overflow-auto border-t border-line">
                    <table className="rn-tbl">
                      <thead>
                        <tr>
                          <th scope="col">Where each one beats you</th>
                          <th scope="col" className="text-right">Keywords</th>
                          <th scope="col" className="text-right">Searches a month</th>
                          <th scope="col">Its best gap</th>
                        </tr>
                      </thead>
                      <tbody>
                        {beaters(data, rows).map((b) => {
                          const theirs = rows.filter((r) => typeof r.positions[b.domain] === "number" && (r.you === null || (r.positions[b.domain] as number) < r.you));
                          const best = theirs[0];
                          return (
                            <tr key={b.domain}>
                              <td>
                                <span className="flex min-w-0 items-center gap-1.5">
                                  <SiteIcon site={b.domain} size={14} untrusted />
                                  <span className="truncate">{b.name ?? b.domain}</span>
                                </span>
                              </td>
                              <td className="text-right tabular-nums">{b.beats.toLocaleString("en-US")}</td>
                              <td className="text-right tabular-nums">{theirs.reduce((t, r) => t + r.volume, 0).toLocaleString("en-US")}</td>
                              <td className="max-w-[180px] truncate" title={best ? `${best.keyword}: #${best.positions[b.domain]}` : undefined}>
                                {best ? (
                                  <>
                                    {best.keyword} <span className="text-ink2 tabular-nums">#{best.positions[b.domain]}</span>
                                  </>
                                ) : (
                                  <span className="text-ink3">—</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
              {picker}
            </div>
          ) : (
            <PagesView rows={rows} site={reply.site} businessId={business.id} tracked={business.keywords} onTrack={(k) => void track([k], k)} busyKeyword={following} />
          )}
        </div>
      </LocalShell>
    </>
  );
}
