"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Coins, Columns3, Globe, LoaderCircle, Table2, Trash2, TriangleAlert, Wallet } from "lucide-react";
import { Facts, InspectorHead, InspectorSection, useTopOnChange, useUrlChoice, useWide } from "@/components/reports/kit";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { useLocations } from "@/lib/hooks/useLocations";
import { labsRankedKeywordsCost, usd } from "@/lib/dataforseo/prices";
import { totalText, unitPrice } from "@/lib/geo/visibility/cost";
import type { RunEstimate } from "@/lib/geo/visibility/cost";
import {
  ANSWER_PLATFORMS,
  DEFAULT_PLATFORMS,
  PLATFORM_LABEL,
  PLATFORM_SHORT,
  QUEUED_PLATFORMS,
  SOURCE_LABEL,
  TOP_CHOICES,
  type KeywordFilter,
  type KeywordSource,
  type SkippedCheck,
  type VisPlatform,
  type VisQueue,
  type VisSet,
} from "@/lib/geo/visibility/types";
import { isNextBatch, type SetRow } from "./board";
import { KeywordBoard } from "./KeywordBoard";
import { KeywordSources } from "./KeywordSources";
import { KeywordTable, RemoveKeywords, checkedState } from "./KeywordTable";
import { SiteHead, TrackShell } from "./TrackShell";
import { Empty, Panel, PlatformName, btnGhost, btnPrimary, dayOf, fmt, linkCls, plural } from "./ui";
import { trackFetch, useTrack, type Track } from "./useTrack";

/**
 * Keywords: where the set comes from (Search Console for your own site — every query, free; Labs
 * Ranked Keywords for a competitor — paid, asked first; a pasted list; the questions the old
 * report found), the filters, and the run: the top N (100 by default) priced right next to all of
 * them, for the platforms and queue picked, before anything runs. The card the
 * user approves repeats the chosen option's exact count and total.
 *
 * Keywords already checked on every chosen platform are marked in the table and left out of both
 * options by default, so "Next 50" is the next 50 not checked yet; "Re-check
 * keywords already checked" puts them back.
 *
 * SPENDING: a run starts in one place, `start`, which only the price card's own button calls. The two
 * Check buttons (on the page and in the details panel) only open that card. Nothing that loads, shows
 * or picks anything may call it. __tests__/spend.test.ts checks this.
 */

const LAYOUTS = ["keywords", "board"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "keywords", label: "Keywords", icon: Table2 },
  { value: "board", label: "Board", icon: Columns3 },
];

interface EstimateResponse {
  set: VisSet;
  options: { top: Option; all: Option };
  chosen: Option;
  plan: { skipped: SkippedCheck[]; skippedByPlatform: Partial<Record<VisPlatform, number>>; unsupported: { platform: VisPlatform; language: string }[]; keywords: number };
  card: { title: string; lines: string[]; detail: string };
  balance: number | null;
  covers: { ok: boolean; short: number };
  facets: Facets;
  models?: Record<string, string>;
  progress?: Progress & { notFetched: number; recheck: boolean };
  /** Earlier checks are still being brought in: the price may still drop, so nothing can start yet. */
  catchingUp?: boolean;
}
interface Progress {
  checked: number;
  toGo: number;
  unanswered: number;
}
interface Option {
  mode: "top" | "all";
  label: string;
  keywords: number;
  estimate: RunEstimate;
  labsToFetch: number;
  needsCount?: boolean;
}

const LANG_NAMES: Record<string, string> = { latin: "Latin script (market language)", ja: "Japanese", ko: "Korean", zh: "Chinese", ru: "Cyrillic", ar: "Arabic", he: "Hebrew", el: "Greek", th: "Thai", hi: "Devanagari" };

export function KeywordsPage() {
  const track = useTrack();
  const router = useRouter();
  const params = useSearchParams();
  const { data } = track;
  const set = data?.set ?? null;
  const { countries, languages } = useLocations();
  const [layout, setLayout] = useUrlChoice("view", LAYOUTS, "keywords");
  useTopOnChange(layout);
  const wide = useWide();

  const [platforms, setPlatforms] = useState<VisPlatform[]>([...DEFAULT_PLATFORMS]);
  const [queue, setQueue] = useState<VisQueue>("standard");
  const [mode, setMode] = useState<"top" | "all">("top");
  const [top, setTop] = useState(100);
  const [kind, setKind] = useState<"all" | "changed">(params.get("kind") === "changed" ? "changed" : "all");
  // Off by default: the run draws the next keywords not checked yet ("Re-check everything" turns it on).
  const [recheck, setRecheck] = useState(params.get("recheck") === "1");
  const [filter, setFilter] = useState<KeywordFilter>({});
  const [location, setLocation] = useState("United States");
  const [language, setLanguage] = useState("en");
  const seeded = useRef(false);

  // Re-checks reuse the set's N, filters, queue and market — but Top stays preselected,
  // and Claude / Perplexity (priced per answer) are never switched on by an earlier run.
  useEffect(() => {
    if (seeded.current || !set) return;
    seeded.current = true;
    setMode("top");
    setTop(set.selection.top || 100);
    setFilter(set.filter ?? {});
    const last = data?.latest;
    if (last) {
      const queued = last.platforms.filter((p) => (QUEUED_PLATFORMS as readonly string[]).includes(p));
      setPlatforms(queued.length ? queued : [...DEFAULT_PLATFORMS]);
      setQueue(last.queue);
      setLocation(last.locationName || "United States");
      setLanguage(last.languageCode || "en");
    }
  }, [set, data?.latest]);

  const [est, setEst] = useState<EstimateResponse | null>(null);
  const [estError, setEstError] = useState<string | null>(null);
  const [estimating, setEstimating] = useState(false);
  const estSeq = useRef(0);
  const body = useMemo(
    () => ({ property: track.property || undefined, target: track.target || undefined, platforms, queue, filter, selection: { mode, top }, kind, recheck, locationName: location, languageCode: language }),
    [track.property, track.target, platforms, queue, filter, mode, top, kind, recheck, location, language],
  );
  const [setVersion, setSetVersion] = useState(0);
  // Both totals follow every change of platforms, queue, count or filters (debounced, free).
  useEffect(() => {
    if (!set?.id && !data?.target) return;
    const id = ++estSeq.current;
    setEstimating(true);
    const timer = setTimeout(async () => {
      try {
        const json = await trackFetch<EstimateResponse & { empty?: boolean }>("/api/geo/ai-visibility/track/estimate", { method: "POST", body: JSON.stringify(body) });
        if (id === estSeq.current) {
          // Nothing saved for this target yet: no price until it has keywords (or a Labs count).
          setEst(json.empty ? null : json);
          setEstError(null);
        }
      } catch (err) {
        if (id === estSeq.current) setEstError((err as Error).message);
      } finally {
        if (id === estSeq.current) setEstimating(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [body, set?.id, data?.target, setVersion]);
  // While earlier checks come in (first read after an update), price again every few seconds.
  useEffect(() => {
    if (!est?.catchingUp) return;
    const timer = setTimeout(() => setSetVersion((v) => v + 1), 2500);
    return () => clearTimeout(timer);
  }, [est]);

  const refreshSet = useCallback(async () => {
    await track.reload();
    setSetVersion((v) => v + 1);
  }, [track]);

  const [confirmRun, setConfirmRun] = useState(false);
  const [starting, setStarting] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const start = async () => {
    if (!est) return;
    setStarting(true);
    setRunError(null);
    try {
      await trackFetch("/api/geo/ai-visibility/track/runs", { method: "POST", body: JSON.stringify({ ...body, approvedTotal: est.chosen.estimate.total }) });
      setConfirmRun(false);
      await track.reload();
      // The new run fills in the whole-set report (a picked older run would hide it).
      router.push(track.href("/geo/ai-visibility", { run: "" }));
    } catch (err) {
      const e = err as Error & { code?: string };
      setRunError(e.code === "run_active" ? "These keywords already have a run going or paused — follow it on the Overview (Stop or Continue it there)." : e.message);
      setSetVersion((v) => v + 1);
    } finally {
      setStarting(false);
    }
  };
  // Arrow keys move between the two options (a radio group's own keyboard behaviour).
  const onRadioKey = (e: React.KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const next = mode === "top" ? "all" : "top";
    if (next === "all" && est?.options.all.needsCount) return;
    setMode(next);
    const el = (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-mode="${next}"]`);
    el?.focus();
  };

  const [picked, setPicked] = useState<SetRow | null>(null);
  const [removing, setRemoving] = useState<SetRow | null>(null);
  const about = `${track.property} ${track.target}`;
  useEffect(() => {
    setPicked(null);
    setRemoving(null);
  }, [about]);

  const toggle = (p: VisPlatform) => setPlatforms((prev) => (prev.includes(p) ? (prev.length > 1 ? prev.filter((x) => x !== p) : prev) : [...prev, p]));
  const chosen = est?.chosen;
  const noKeywords = !!est && est.chosen.keywords === 0;
  const short = !!est && !est.covers.ok;
  // The next-batch mode: keywords checked on every chosen platform are left out (not for the impressions re-check).
  const nextBatch = isNextBatch({ recheck, kind });
  const progress = est?.progress;
  const allDone = nextBatch && noKeywords && !!progress && progress.checked > 0;

  // Both Check buttons: the same rules, and both only open the price card.
  const checkButton = (className: string) => (
    <button type="button" className={`${btnPrimary} ${className}`} disabled={!est || estimating || noKeywords || short || !data?.dfs || !!chosen?.needsCount || !!est?.catchingUp} onClick={() => setConfirmRun(true)}>
      <Coins aria-hidden />
      <span className="min-w-0">
        {chosen && !estimating
          ? `Check ${plural(chosen.keywords, "keyword")} · ${plural(chosen.estimate.checks, "check")} · ${chosen.estimate.estimated ? `up to ${usd(chosen.estimate.total)}` : usd(chosen.estimate.total)}`
          : "Check keywords"}
      </span>
    </button>
  );
  const balance = est?.balance != null ? `DataForSEO balance ${usd(est.balance)}` : data?.dfs ? "Balance unavailable" : "Add DataForSEO credentials in Settings → API Keys";
  const problems = (
    <>
      {est?.catchingUp && (
        <span className="inline-flex items-center gap-1.5 text-xs text-ink" role="status">
          <LoaderCircle aria-hidden className="size-3.5 shrink-0 motion-safe:animate-spin" /> Bringing your earlier checks in… The price is final once they are in.
        </span>
      )}
      {short && <span className="text-xs font-medium text-danger">The balance is {usd(est.covers.short)} short of this run. Top up DataForSEO, or check fewer keywords or platforms.</span>}
      {noKeywords && !allDone && <span className="text-xs text-ink2">No keyword matches these filters.</span>}
      {allDone && (
        <span className="text-xs text-ink">
          Every keyword matching these filters is already checked on these platforms.{" "}
          <button type="button" className={`cursor-pointer ${linkCls}`} onClick={() => setRecheck(true)}>
            Re-check them
          </button>
        </span>
      )}
    </>
  );
  const progressLine = progress && (
    <span className="text-xs text-ink2" role="status">
      <b className="text-ink tabular-nums">{fmt(progress.checked)}</b> checked · <b className="text-ink tabular-nums">{fmt(progress.toGo + progress.notFetched)}</b> to go on {platforms.map((p) => PLATFORM_SHORT[p]).join(", ")}
    </span>
  );
  const howMany = (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs font-semibold text-ink">{nextBatch ? "Next" : "Top"}</span>
      {TOP_CHOICES.map((n) => (
        <button key={n} type="button" onClick={() => setTop(n)} aria-pressed={top === n} className="rn-chip">
          {n}
        </button>
      ))}
      <input
        aria-label="How many top keywords"
        type="number"
        min={1}
        max={60000}
        value={top}
        onChange={(e) => setTop(Math.max(1, Math.min(60000, Number(e.target.value) || 1)))}
        className="rn-in w-24"
      />
      <span className="text-[11px] text-ink2">
        {nextBatch ? "not checked yet, " : ""}by {data?.own ? "Search Console impressions" : "search volume"}
      </span>
    </div>
  );
  const recheckBox = (
    <label className={`flex items-center gap-2 text-xs text-ink ${kind === "changed" ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
      <input type="checkbox" className="size-3.5 accent-acc" checked={recheck || kind === "changed"} disabled={kind === "changed"} onChange={(e) => setRecheck(e.target.checked)} />
      Re-check keywords already checked
      {kind === "changed" && <span className="text-[11px] text-ink2">(on for “impressions changed”)</span>}
    </label>
  );

  const ready = !!data?.target;
  return (
    <>
      {ready && (
        <PageTools
          views={VIEWS}
          view={layout}
          onView={setLayout}
          ask={`Which of ${data.target}'s keywords should I check on AI platforms next, and why?`}
        />
      )}
      <TrackShell
        track={track}
        inspector={
          !wide && !picked ? null : !ready ? (
            <SiteHead track={track} />
          ) : (
            <>
              {picked && <KeywordDetails track={track} keyword={picked} platforms={platforms} onRemove={() => setRemoving(picked)} onClose={() => setPicked(null)} />}
              {wide && (
                <>
                  {!picked && <SiteHead track={track} />}
                  <InspectorSection title="This batch">
                    <p className="text-[20px] leading-[26px] font-semibold tabular-nums">{!chosen || estimating || chosen.needsCount ? (estimating ? "Pricing…" : "—") : totalText(chosen.estimate)}</p>
                    {chosen && !estimating && !chosen.needsCount && (
                      <p className="text-ink2">
                        {plural(chosen.keywords, "keyword")} · {plural(chosen.estimate.checks, "check")} · {plural(platforms.length, "platform")} · {queue === "priority" ? "Priority" : "Standard"}
                      </p>
                    )}
                    {checkButton("h-auto! min-h-8 w-full py-1.5 whitespace-normal!")}
                    {problems}
                    <p className="text-[11px] leading-4 text-ink2">It asks before it spends anything. {balance}.</p>
                  </InspectorSection>
                  <InspectorSection title="What is skipped">
                    <p className="leading-[18px] text-ink2">
                      A keyword already checked on some platforms is only sent to the others. A failed check isn&apos;t counted as checked, so the next batch sends it again. A check in a language the platform doesn&apos;t answer in is skipped and not charged.
                    </p>
                  </InspectorSection>
                </>
              )}
            </>
          )
        }
        inspectorLabel="This batch, and the selected keyword"
      >
        {!ready ? (
          track.loading ? (
            <p className="flex items-center justify-center gap-2 py-16 text-xs text-ink2" role="status">
              <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" /> Loading…
            </p>
          ) : track.error && !data ? (
            <Empty icon={<Globe />} title="AI Visibility could not load">
              {track.error}
            </Empty>
          ) : (
            <Empty icon={<Globe />} title="Pick a property">
              Pick a property at the top of the sidebar, or open a competitor with “+ Competitor”.
            </Empty>
          )
        ) : (
          <>
            {layout === "board" ? (
              <section aria-label="The next batch" className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  {howMany}
                  {recheckBox}
                  <span className="ml-auto">{progressLine}</span>
                </div>
                {mode === "all" && (
                  <p className="text-xs text-ink2">
                    The batch is all of them.{" "}
                    <button type="button" className={`cursor-pointer ${linkCls}`} onClick={() => setMode("top")}>
                      Use the number above
                    </button>
                  </p>
                )}
                {estError && (
                  <p className="text-xs text-danger" role="alert">
                    {estError}
                  </p>
                )}
                <KeywordBoard
                  track={track}
                  filter={filter}
                  platforms={platforms}
                  language={language}
                  choice={{ mode, top, recheck, kind }}
                  version={setVersion}
                  batch={{
                    keywords: chosen ? chosen.keywords : null,
                    fromLabs: chosen?.labsToFetch ?? 0,
                    progress: progress ?? null,
                    skipped: est?.plan.skipped ?? [],
                  }}
                  pricing={estimating}
                  picked={picked?.key ?? null}
                  onPick={setPicked}
                />
                {!wide && (
                  <div className="flex flex-wrap items-center gap-3">
                    {checkButton("")}
                    <span className="text-xs text-ink2">{balance}</span>
                    {problems}
                  </div>
                )}
              </section>
            ) : (
              <>
                <KeywordSources track={track} set={set} location={location} language={language} onChanged={refreshSet} />

                <Panel title="Check on AI platforms" action={progressLine}>
                  <div className="flex flex-col gap-2.5 px-4 py-3">
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Platforms">
                      {[...QUEUED_PLATFORMS, ...ANSWER_PLATFORMS].map((p) => {
                        // The model the server will ask (its price range) once a price came back; the cheapest family before.
                        const { price, low, estimate } = unitPrice(p, queue, est?.models?.[p]);
                        return (
                          <button key={p} type="button" aria-pressed={platforms.includes(p)} onClick={() => toggle(p)} className="rn-chip">
                            <PlatformName platform={p} />
                            <span className="text-[11px] text-ink2 tabular-nums">{estimate ? `${usd(low)}–${usd(price)} per answer (estimate)` : usd(price)}</span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-[11px] leading-4 text-ink2">
                      Claude and Perplexity are optional and off by default: each answer is billed at the model&apos;s own price, which DataForSEO does not list, so they are priced as a range for the cheapest web-searching model (Claude Haiku, Perplexity Sonar). A run pauses before it could cost more than 1.25 × what you approve.
                    </p>
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <Segmented
                          label="Queue"
                          options={[
                            { value: "standard", label: "Standard" },
                            { value: "priority", label: "Priority" },
                          ]}
                          value={queue}
                          onChange={setQueue}
                        />
                        <span className="text-[11px] text-ink2">{queue === "standard" ? "Cheapest · each check within 45 minutes" : "2× the price · each check within 5 minutes"}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-ink2">Country</span>
                        <SearchableSelect value={location} onChange={setLocation} options={countries.length ? countries.map((c) => ({ value: c.name, label: c.name })) : [{ value: "United States", label: "United States" }]} placeholder="Country" widthClass="w-40" />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-ink2">Language</span>
                        <SearchableSelect value={language} onChange={setLanguage} options={languages.length ? languages.map((l) => ({ value: l.code, label: l.name })) : [{ value: "en", label: "English" }]} placeholder="Language" widthClass="w-32" />
                      </div>
                    </div>
                  </div>

                  <FilterBar filter={filter} setFilter={setFilter} facets={est?.facets ?? null} own={data.own} kind={kind} setKind={setKind} />

                  <div className="flex flex-col gap-2.5 border-t border-line px-4 py-3">
                    {recheckBox}
                    {howMany}
                    <div className="grid grid-cols-2 gap-2.5" role="radiogroup" aria-label="Which keywords to check" onKeyDown={onRadioKey} aria-busy={estimating}>
                      {(["top", "all"] as const).map((m) => {
                        // While a new price is being worked out, the card says so: a new label next to an old
                        // total read as a wrong price on large sets.
                        const o = estimating ? undefined : est?.options[m];
                        const on = mode === m;
                        const needsCount = !!est?.options[m]?.needsCount;
                        return (
                          <button
                            key={m}
                            type="button"
                            role="radio"
                            data-mode={m}
                            aria-checked={on}
                            tabIndex={on ? 0 : -1}
                            disabled={needsCount}
                            onClick={() => setMode(m)}
                            className={`flex cursor-pointer flex-col gap-0.5 rounded-lg border px-3.5 py-2.5 text-left text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc disabled:cursor-not-allowed disabled:opacity-60 ${on ? "border-acc bg-tint ring-1 ring-acc" : "border-line2 enabled:hover:bg-raise"}`}
                          >
                            <span className="font-medium text-ink">
                              {o ? o.label : m === "top" ? (nextBatch ? `Next ${plural(top, "unchecked keyword")}` : `Top ${plural(top, "keyword")}`) : nextBatch ? "All unchecked keywords" : "All keywords"}
                            </span>
                            <span className="min-h-[26px] text-[20px] leading-[26px] font-semibold text-ink tabular-nums">
                              {needsCount ? (
                                <span className="text-xs font-medium text-ink2">Count their keywords first to price this</span>
                              ) : o ? (
                                totalText(o.estimate)
                              ) : estimating ? (
                                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink2">
                                  <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Pricing…
                                </span>
                              ) : (
                                "—"
                              )}
                            </span>
                            <span className="text-[11px] leading-4 text-ink2">
                              {o && !needsCount ? `${plural(o.estimate.checks, "check")} · ${plural(platforms.length, "platform")} · ${queue === "priority" ? "Priority" : "Standard"}` : ""}
                              {o?.labsToFetch && !needsCount ? ` · includes ${plural(o.labsToFetch, "keyword")} from Labs (${usd(labsRankedKeywordsCost(o.labsToFetch))})` : ""}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {!est && !estimating && !estError && (
                      <p className="text-xs text-ink2">{data.own ? "Load or paste keywords above to see the price." : "Count their keywords (or paste some) above to see the price."}</p>
                    )}

                    {estError && (
                      <p className="text-xs text-danger" role="alert">
                        {estError}
                      </p>
                    )}
                    {est && est.plan.unsupported.length > 0 && (
                      <p className="flex items-start gap-2 rounded-lg border border-line2 bg-raise px-3 py-2 text-xs text-ink">
                        <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0 text-mid" />
                        {est.plan.unsupported.map((u) => `${PLATFORM_LABEL[u.platform]} does not answer in “${u.language}”`).join("; ")} — those checks are skipped and not charged.
                      </p>
                    )}
                    {est && est.plan.skipped.length > 0 && <SkippedList skipped={est.plan.skipped} />}

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      {checkButton("")}
                      <span className="inline-flex items-center gap-1.5 text-xs text-ink2">
                        <Wallet aria-hidden className="size-3.5" />
                        {data.dfs ? (
                          balance
                        ) : (
                          <Link href="/settings/keys" className={linkCls}>
                            {balance}
                          </Link>
                        )}
                      </span>
                      {problems}
                    </div>
                  </div>
                </Panel>
              </>
            )}

            <KeywordTable track={track} filter={filter} platforms={platforms} language={language} version={setVersion} picked={picked?.key ?? null} onPick={setPicked} onChanged={refreshSet} />
          </>
        )}
      </TrackShell>

      {confirmRun && est && (
        <ConfirmDialog
          title={est.card.title}
          detail={<span className="block text-left whitespace-pre-line">{est.card.detail}</span>}
          confirmLabel={`Run · ${est.chosen.estimate.estimated ? `up to ${usd(est.chosen.estimate.total)}` : usd(est.chosen.estimate.total)}`}
          tone="primary"
          busy={starting}
          onConfirm={() => void start()}
          onCancel={() => setConfirmRun(false)}
        >
          {runError && (
            <p className="text-xs text-danger" role="alert">
              {runError}
            </p>
          )}
        </ConfirmDialog>
      )}
      {removing && (
        <RemoveKeywords
          track={track}
          keys={[removing.key]}
          onCancel={() => setRemoving(null)}
          onRemoved={async () => {
            setRemoving(null);
            setPicked(null);
            await refreshSet();
          }}
        />
      )}
    </>
  );
}

interface Facets {
  total: number;
  branded: number;
  langs: { lang: string; count: number }[];
  sources: Partial<Record<KeywordSource, number>>;
  changed: number;
}

function FilterBar({ filter, setFilter, facets, own, kind, setKind }: { filter: KeywordFilter; setFilter: (f: KeywordFilter) => void; facets: Facets | null; own: boolean; kind: "all" | "changed"; setKind: (k: "all" | "changed") => void }) {
  return (
    <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4 py-2.5 text-xs">
      <label className="flex items-center gap-2 text-ink2">
        Branded {facets ? `(${fmt(facets.branded)})` : ""}
        <select value={filter.branded ?? "all"} onChange={(e) => setFilter({ ...filter, branded: e.target.value === "all" ? undefined : (e.target.value as "exclude" | "only") })} className="rn-in w-40">
          <option value="all">Include branded</option>
          <option value="exclude">Leave branded out</option>
          <option value="only">Only branded</option>
        </select>
      </label>
      {own && (
        <label className="flex items-center gap-2 text-ink2">
          Min impressions
          <input type="number" min={0} value={filter.minImpressions ?? 0} onChange={(e) => setFilter({ ...filter, minImpressions: Number(e.target.value) || undefined })} className="rn-in w-24" />
        </label>
      )}
      {facets && facets.langs.length > 1 && (
        <div role="group" aria-label="Language" className="flex flex-wrap gap-1.5">
          {facets.langs.map((l) => {
            const on = !filter.langs?.length || filter.langs.includes(l.lang);
            return (
              <button
                key={l.lang}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  const all = facets.langs.map((x) => x.lang);
                  const current = filter.langs?.length ? filter.langs : all;
                  const next = current.includes(l.lang) ? current.filter((x) => x !== l.lang) : [...current, l.lang];
                  setFilter({ ...filter, langs: next.length === all.length ? undefined : next });
                }}
                className="rn-chip"
              >
                {LANG_NAMES[l.lang] ?? l.lang} · {fmt(l.count)}
              </button>
            );
          })}
        </div>
      )}
      {facets && Object.keys(facets.sources).length > 1 && (
        <div role="group" aria-label="Source" className="flex flex-wrap gap-1.5">
          {(Object.keys(facets.sources) as KeywordSource[]).map((s) => {
            const on = !filter.sources?.length || filter.sources.includes(s);
            return (
              <button key={s} type="button" aria-pressed={on} onClick={() => setFilter({ ...filter, sources: on && filter.sources?.length === 1 ? undefined : [s] })} className="rn-chip">
                {SOURCE_LABEL[s]} · {fmt(facets.sources[s] ?? 0)}
              </button>
            );
          })}
        </div>
      )}
      {own && (
        <label className="flex cursor-pointer items-center gap-2 text-ink">
          <input type="checkbox" className="size-3.5 accent-acc" checked={kind === "changed"} onChange={(e) => setKind(e.target.checked ? "changed" : "all")} />
          Only keywords whose impressions changed since they were last checked{facets ? ` (${fmt(facets.changed)})` : ""}
        </label>
      )}
    </div>
  );
}

function SkippedList({ skipped }: { skipped: SkippedCheck[] }) {
  return (
    <details className="rounded-lg border border-line px-3 py-2 text-xs">
      <summary className="cursor-pointer rounded-sm font-medium text-ink2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
        {fmt(skipped.length)} check{skipped.length === 1 ? "" : "s"} skipped: a language the platform does not answer in (not charged)
      </summary>
      <ul tabIndex={0} aria-label="Skipped checks" className="mt-2 flex max-h-48 flex-col gap-0.5 overflow-auto focus-visible:outline-2 focus-visible:outline-acc">
        {skipped.slice(0, 200).map((s) => (
          <li key={`${s.platform}:${s.key}`}>
            <span className="font-medium text-ink">{s.keyword}</span> — {s.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The selected keyword: what it's been checked on, and its numbers. */
function KeywordDetails({ track, keyword: k, platforms, onRemove, onClose }: { track: Track; keyword: SetRow; platforms: VisPlatform[]; onRemove: () => void; onClose: () => void }) {
  const state = checkedState(k);
  const listed = [...QUEUED_PLATFORMS, ...ANSWER_PLATFORMS].filter((p) => platforms.includes(p) || k.checkedOn?.[p]);
  const facts: [string, ReactNode][] = [
    ["Impressions", fmt(k.impressions)],
    ["Clicks", fmt(k.clicks)],
    ["Position", k.position != null ? k.position.toFixed(1) : k.rank != null ? `#${k.rank}` : "—"],
    ["Volume", fmt(k.volume)],
    ["Source", k.sources.map((s) => SOURCE_LABEL[s]).join(", ")],
  ];
  return (
    <>
      <InspectorHead kind="Keyword" onClose={onClose}>
        <SiteText untrusted>{k.keyword}</SiteText>
      </InspectorHead>
      <InspectorSection title="Checked on">
        <StatusMark tone={state.tone}>{state.word}</StatusMark>
        <ul className="flex flex-col gap-1.5">
          {listed.map((p) => (
            <li key={p} className="flex items-center justify-between gap-2">
              <PlatformName platform={p} />
              <StatusMark tone={k.checkedOn?.[p] ? "ok" : "off"}>{k.checkedOn?.[p] ? dayOf(k.checkedOn[p]) : "Not yet"}</StatusMark>
            </li>
          ))}
        </ul>
      </InspectorSection>
      <InspectorSection title="Keyword">
        <Facts rows={facts} />
        {k.checkedAt && (
          <Link href={track.href("/geo/ai-visibility/results", { search: k.keyword })} className={`${btnGhost} w-full`}>
            Open in Results
          </Link>
        )}
        <button type="button" onClick={onRemove} className={`${btnGhost} w-full`}>
          <Trash2 aria-hidden /> Remove from the set
        </button>
      </InspectorSection>
    </>
  );
}
