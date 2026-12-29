"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlignLeft, BookOpen, ChartNoAxesColumn, CircleStop, ExternalLink, FileSearch, ListPlus, LoaderCircle, PenLine, RefreshCw, Scale, Sparkles, Split } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Empty, Panel, PlatformIcon, PlatformName, btnGhost, btnPrimary, fmt, linkCls, pathOf, pickCls, rowOn } from "@/components/aivis/track/ui";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { Facts, InspectorHead, InspectorSection, useTopOnChange, useWide } from "@/components/reports/kit";
import { SiteInput } from "@/components/settings/primitives";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { SortableTh, useTableSort } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { COVERED, OURS_FROM_LABEL, PARTLY, fixPrompt, type Comparison, type CompareFix, type ComparePlan, type CompareReport } from "@/lib/geo/grounding/compare";
import type { HeldReport, ReportPart } from "@/lib/geo/fanout/report";
import type { CompareJobView, ReportAsk } from "@/lib/geo/grounding/analysis";
import { buildComparePrompt } from "@/lib/llm-prompt/grounding";
import { PLATFORM_LABEL } from "@/lib/geo/visibility/types";
import { hrefOf } from "@/lib/geo/grounding/url";
import { FanoutPage } from "../FanoutPage";
import { keywordHref } from "../KeywordBox";
import { notDone } from "../lookups";
import { RunningElsewhere } from "../PaidLookups";
import { Loading, Problem, SearchText, fanoutFetch, noteCls } from "../ui";
import { useVisit } from "../useVisit";
import { DepthBars, DepthSheets } from "./CompareViews";
import { depthsOf, numberPages, pageLabel, type ComparedPage } from "./depth";
import { DiscardReport, KeptReport, exportedReport, missingOf, partsText } from "./KeptReports";
import { buyReport, clearReportError, useReport, useWriting, withReport, type ReportOrder } from "./reports";
import { GroundingNav, groundingFetch, openInChat, shortDate } from "./ui";

/**
 * Grounding → Compare with the cited pages: pick a keyword, read every page an
 * AI cited for it next to yours — free, through the crawl4ai sidecar — and compare what each gives
 * without AI (words, headings, how soon the keyword is answered, lists and tables, FAQ and schema,
 * dates, author, which of the AI's searches it answers, its best passage). Then, asked first, one
 * call to the user's AI model writes the report: why they are cited, what yours lacks, ranked
 * fixes (each with Write → AI chat), and what not to copy. The last reading per keyword reopens.
 *
 * SPENDING: `writeReport` is the only thing here that spends, and only its question's own button calls
 * it. `startReading` is free, and only its own button calls it. Opening a keyword, from this page's tab
 * or from a link, only reads what's saved. "Write" hands a fix to AI chat, so only its button may.
 *
 * Everything about one keyword of one property is in `useVisit`, so it's cleared as soon as either
 * changes, and a reply to an old request can't show, or be paid for, under the new one. A report being
 * written is kept outside the page (./reports), so coming back to it can't buy a second. One that was
 * paid for and couldn't be saved is kept by the server, and shows here for every keyword until it's
 * saved or discarded, which are both free (./KeptReports).
 *
 * Passages come from other websites and the report from an AI that read them: both are text only.
 */

const API = "/api/geo/query-fan-out/grounding/compare";

interface KeywordOpt {
  keyword: string;
  impressions: number | null;
  compared: boolean;
}

interface PlanResponse {
  property: string | null;
  target: string;
  plan: ComparePlan;
  last: Comparison | null;
  sidecar: boolean;
  ask: ReportAsk;
  /** What `last`'s report is missing, and the size of asking for only that. */
  finish?: { missing: ReportPart[]; tokens: number } | null;
  /** The price card's token: with it, the server can tell whether this report has been written since. */
  card?: string;
}

/** An open price question, with everything it shows. Nothing else is ever sent. */
interface Ask extends ReportOrder {
  plan: boolean;
  missing: readonly ReportPart[];
}

/** Paid reports of one property that aren't saved. */
interface Kept {
  reports: readonly HeldReport[];
  /** They couldn't be checked for. Never shown as "none". */
  unchecked: boolean;
  /** Which check is the newest. */
  check: number;
  changing: { id: string; what: "save" | "discard" } | null;
  error: { id: string; message: string } | null;
  discarding: string | null;
}
const NONE_KEPT: Kept = { reports: [], unchecked: false, check: 0, changing: null, error: null, discarding: null };

const LAYOUTS = ["comparison", "depth"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "comparison", label: "Comparison", icon: AlignLeft },
  { value: "depth", label: "Answer depth", icon: ChartNoAxesColumn },
];

/** Everything on the page that's about one keyword of one property. */
interface Held {
  data: PlanResponse | null;
  loading: boolean;
  /** Which load of the plan is the newest. */
  load: number;
  error: string | null;
  chosen: ReadonlySet<string>;
  ours: string;
  job: CompareJobView | null;
  /** The saved comparison, as it was read. `withReport` adds a report written since. */
  read: Comparison | null;
  /** The report's price question, while it's open. */
  asking: Ask | null;
  notice: string | null;
  /** The address of the page that's selected. */
  pickedUrl: string | null;
}
const START: Held = { data: null, loading: false, load: 0, error: null, chosen: new Set(), ours: "", job: null, read: null, asking: null, notice: null, pickedUrl: null };

/** An address that's complete enough to show its site's icon. */
const isAddress = (s: string) => /^https?:\/\/[^\s/.]+(\.[^\s/.]+)+(\/|$)/i.test(s.trim());

export function ComparePage() {
  const router = useRouter();
  const params = useSearchParams();
  const { selected: prop, loading: propertyLoading } = useProperty();
  const property = prop?.siteUrl ?? "";
  const [layout, setLayout] = useViewParam(LAYOUTS, "comparison");
  const wide = useWide();
  const qs = useMemo(() => (property ? `property=${encodeURIComponent(property)}` : ""), [property]);
  // The address says which keyword this is, so a link to another one can't leave the old one on the page.
  // A keyword picked here counts at once, until the address has caught up.
  const inAddress = (params.get("keyword") ?? "").trim();
  const [wanted, setWanted] = useState<{ keyword: string; over: string } | null>(null);
  const keyword = wanted && wanted.over === inAddress ? wanted.keyword : inAddress;
  useEffect(() => setWanted(null), [inAddress]);
  const [typed, setTyped] = useState(keyword);
  useEffect(() => setTyped(keyword), [keyword]);
  const { state, update, isCurrent } = useVisit(JSON.stringify([property, keyword]), START);
  const { state: kept, update: updateKept } = useVisit(property, NONE_KEPT);
  const isWriting = useWriting(property);
  const { data, loading, error, chosen, ours, job, asking, notice, pickedUrl } = state;
  const report = useReport(property, state.read?.id ?? null);
  const comparison = withReport(state.read, report);
  const [offered, setOffered] = useState<{ property: string; keywords: KeywordOpt[] } | null>(null);
  const keywords = offered?.property === property ? offered.keywords : null;
  const loads = useRef(0);
  const checks = useRef(0);
  // The visit that's saving or discarding something, known before the page draws again: a double click sends one request.
  const settling = useRef<typeof updateKept | null>(null);
  /** The last question that was answered yes. Each one's yes works once, whenever it's pressed. */
  const answered = useRef<Ask | null>(null);
  const listId = useId();

  /** Paid reports that aren't saved. Free, and it only reads. */
  const loadKept = useCallback(async () => {
    const check = (checks.current += 1);
    updateKept({ check });
    try {
      const j = await groundingFetch<{ kept: HeldReport[] }>(`${API}?${qs}&held=1`);
      updateKept((now) => (now.check !== check ? {} : { reports: j.kept, unchecked: false }));
    } catch {
      updateKept((now) => (now.check !== check ? {} : { unchecked: true }));
    }
  }, [updateKept, qs]);
  useEffect(() => {
    if (!propertyLoading && property) void loadKept();
  }, [propertyLoading, property, loadKept]);

  // The keywords to pick from.
  useEffect(() => {
    if (propertyLoading || !property) return;
    let live = true;
    groundingFetch<{ keywords: KeywordOpt[] }>(`${API}?${qs}`)
      .then((j) => live && setOffered({ property, keywords: j.keywords }))
      .catch(() => live && setOffered({ property, keywords: [] }));
    return () => {
      live = false;
    };
  }, [qs, property, propertyLoading]);

  const loadPlan = useCallback(async (keepChoices = false) => {
    const load = (loads.current += 1);
    update({ loading: true, error: null, load });
    try {
      const j = await groundingFetch<PlanResponse>(`${API}?${qs}&keyword=${encodeURIComponent(keyword)}`);
      // Only the newest one counts: an older reply can come back after it.
      update((now) => (now.load !== load ? {} : { loading: false, data: j, read: j.last, ...(keepChoices ? {} : { chosen: new Set(j.plan.cited.map((c) => c.url)), ours: j.plan.ours?.url ?? "" }) }));
    } catch (err) {
      update((now) => (now.load !== load ? {} : { loading: false, error: (err as Error).message }));
    }
  }, [update, qs, keyword]);

  useEffect(() => {
    if (propertyLoading || !property || !keyword) return;
    void loadPlan();
  }, [keyword, property, propertyLoading, loadPlan]);

  /** What a reading says about itself, unless it's no longer the one on the page. */
  const heard = useCallback((next: CompareJobView) => update((now) => (now.job?.id === next.id && now.job.status === "reading" ? { job: next } : {})), [update]);

  // A reading in progress: ask how far it is until it ends.
  const reading = job?.status === "reading";
  useEffect(() => {
    if (!reading || !job) return;
    let live = true;
    const timer = setInterval(() => {
      groundingFetch<{ job: CompareJobView }>(`${API}?${qs}&job=${encodeURIComponent(job.id)}`)
        .then((j) => live && heard(j.job))
        .catch((err) => live && update({ job: null, error: (err as Error).message }));
    }, 1200);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [reading, job, qs, update, heard]);

  // It's done, however the page heard: show what it saved (free). It can be Stop that says so, when
  // there was nothing left to stop.
  const finished = job?.status === "done" ? job.id : null;
  useEffect(() => {
    if (finished) void loadPlan();
  }, [finished, loadPlan]);

  // The Answer depth view needs a comparison. While pages are being read, its progress shows instead.
  const shown: Layout = comparison && keyword && !reading ? layout : "comparison";
  useTopOnChange(shown);
  const pages = useMemo(() => numberPages(comparison?.pages ?? []), [comparison]);

  const pick = (kw: string) => {
    const k = kw.replace(/\s+/g, " ").trim();
    if (!k) return;
    setWanted({ keyword: k, over: inAddress });
    setTyped(k);
    update({ pickedUrl: null });
    router.replace(`?keyword=${encodeURIComponent(k)}`, { scroll: false });
  };

  const startReading = async () => {
    update({ error: null });
    if (comparison) clearReportError(property, comparison.id);
    try {
      const j = await groundingFetch<{ job: CompareJobView }>(`${API}?${qs}`, { method: "POST", body: JSON.stringify({ action: "read", keyword, urls: [...chosen], ours }) });
      update({ job: j.job });
    } catch (err) {
      update({ error: (err as Error).message });
    }
  };

  const stopReading = async () => {
    if (!job) return;
    try {
      const j = await groundingFetch<{ job: CompareJobView }>(`${API}?${qs}`, { method: "POST", body: JSON.stringify({ action: "cancel", job: job.id }) });
      heard(j.job);
    } catch {
      update((now) => (now.job?.id === job.id ? { job: null } : {}));
    }
  };

  const writeReport = async () => {
    // Only what the question was about: a reading that finishes meanwhile brings a new comparison.
    if (!comparison || !asking || answered.current === asking || asking.id !== comparison.id || !isCurrent()) return;
    answered.current = asking;
    const { property: site, id, finish, tokens, model, card } = asking;
    await buyReport({ property: site, id, finish, tokens, model, card });
    update((now) => (now.asking?.id === id ? { asking: null } : {}));
    // Whatever happened: what's kept, and any new price. A new price needs a new yes.
    void loadKept();
    if (isCurrent()) void loadPlan(true);
  };

  /** Saves or discards a kept report. Free. If it fails, the report stays as it was. */
  const settle = async (id: string, what: "save" | "discard") => {
    if (settling.current === updateKept) return;
    settling.current = updateKept;
    updateKept({ changing: { id, what }, error: null, discarding: null });
    try {
      const j = await fanoutFetch<{ kept: HeldReport[] }>(`${API}?${qs}`, { method: "POST", body: JSON.stringify({ action: what, work: id, ...(what === "discard" ? { confirmed: true } : {}) }) });
      updateKept({ reports: j.kept, unchecked: false, changing: null });
      if (what === "save" && isCurrent() && keyword) void loadPlan(true);
    } catch (err) {
      updateKept({ changing: null, error: { id, message: notDone(err, what) } });
      void loadKept();
    } finally {
      if (settling.current === updateKept) settling.current = null;
    }
  };

  if (!propertyLoading && !property) {
    return (
      <FanoutPage ownNotice>
        <div>
          <GroundingNav />
        </div>
        <Empty icon={<Scale />} title="Pick a property first">
          Choose your site with the property picker at the top: the comparison reads the pages AI cited instead of yours.
        </Empty>
      </FanoutPage>
    );
  }

  const plan = data?.plan;
  const cited = plan?.cited ?? [];
  const ourPage = comparison?.pages.find((p) => p.ours) ?? null;
  const ready = !!comparison && !!keyword;
  // What's missing can be asked for only when its price is about this very report.
  const finish = data?.finish && comparison?.report && data.last?.id === comparison.id && data.last.report?.createdAt === comparison.report.createdAt ? data.finish : null;
  const askFor = (id: string, rest: boolean) => {
    if (!data || (rest && !finish)) return;
    update({ asking: { property, id, finish: rest, tokens: rest ? finish!.tokens : data.ask.tokens, model: data.ask.label, plan: data.ask.plan, missing: rest ? finish!.missing : [], card: data.card } });
  };
  const keptShown = kept.reports.filter((r) => !(r.state === "running" && isWriting(r.comparisonId)));
  const discarding = keptShown.find((r) => r.id === kept.discarding && r.state !== "running");
  const site = prop?.displayName || property;
  const picked = ready ? (pages.find((p) => p.url === pickedUrl) ?? (wide ? pages[0] : undefined)) : undefined;

  return (
    <>
      {ready && (
        <PageTools
          views={reading ? undefined : VIEWS}
          view={shown}
          onView={setLayout}
          ask={`Why does AI cite other pages instead of ${data?.target || "mine"} for “${comparison.keyword}”, and what should I add to my page?`}
        />
      )}
      <FanoutPage
        ownNotice
        meta={ready ? `Read ${shortDate(comparison.createdAt)}. Reading pages is free.` : "Reading pages is free"}
        inspectorLabel="Selected page"
        inspector={picked && comparison ? <PageDetails page={picked} keyword={comparison.keyword} onClose={wide ? undefined : () => update({ pickedUrl: null })} /> : null}
      >
        <div>
          <GroundingNav />
        </div>

        {shown === "comparison" && (
          <section aria-label="Keyword to compare" className="rounded-lg border border-line bg-panel px-4 pt-2.5 pb-3 text-xs">
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                pick(typed);
              }}
            >
              <label className="rn-label min-w-[min(100%,18rem)] flex-1 gap-1!">
                Keyword
                <input value={typed} onChange={(e) => setTyped(e.target.value)} list={listId} placeholder={keywords?.length ? "Type to find a keyword with AI answers" : "A keyword AI has answered"} className="rn-in" />
              </label>
              <datalist id={listId}>
                {(keywords ?? []).slice(0, 3000).map((k) => (
                  <option key={k.keyword} value={k.keyword}>
                    {k.compared ? "compared before" : k.impressions != null ? `${fmt(k.impressions)} impressions` : ""}
                  </option>
                ))}
              </datalist>
              <button type="submit" disabled={!typed.trim()} className={ready || cited.length ? btnGhost : btnPrimary}>
                <Scale aria-hidden /> Compare
              </button>
            </form>
            {keywords && !keywords.length && (
              <p className="mt-2 text-ink2">
                No keyword has an AI answer yet.{" "}
                <Link href="/geo/ai-visibility/keywords" className={linkCls}>
                  Run AI Visibility
                </Link>{" "}
                first: the pages it cites are what this compares with yours.
              </p>
            )}
          </section>
        )}

        {kept.unchecked && <Problem onRetry={() => void loadKept()}>{"RanknestAI couldn't check whether any paid reports are waiting to be saved. If there are, they're still kept."}</Problem>}
        {keptShown.map((r) =>
          r.state === "running" ? (
            <RunningElsewhere key={r.id} onCheck={() => void Promise.all([loadKept(), keyword ? loadPlan(true) : null])}>
              The AI report for “<SearchText>{r.keyword}</SearchText>”
            </RunningElsewhere>
          ) : (
            <KeptReport
              key={r.id}
              report={r}
              site={site}
              busy={kept.changing?.id === r.id ? kept.changing.what : null}
              error={kept.error?.id === r.id ? kept.error.message : null}
              onSave={() => void settle(r.id, "save")}
              onDiscard={() => updateKept({ discarding: r.id })}
            />
          ),
        )}
        {kept.error && !keptShown.some((r) => r.id === kept.error!.id) && <Problem>{kept.error.message}</Problem>}

        {error && <Problem>{error}</Problem>}

        {!keyword && (
          <Empty icon={<Scale />} title="Pick a keyword to compare">
            {"The pages AI cited for it are read next to yours — free — and compared: how long, how soon they answer, lists and tables, FAQ and schema, freshness, and which of the AI's searches each one answers. Then, if you want, your AI model writes the report: why they are cited and what to add to yours."}
          </Empty>
        )}

        {keyword && loading && !data && <Loading>Finding the pages AI cited…</Loading>}

        {keyword && data && plan && cited.length === 0 && (
          <Empty icon={<FileSearch />} title={`No AI answer cited a page for “${plan.keyword}” yet`}>
            <p>Check it on an AI platform first: the pages its answer cites are what this reads next to yours.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Link href="/geo/ai-visibility/keywords" className={btnPrimary}>
                <ListPlus aria-hidden /> Check it in AI Visibility
              </Link>
              <Link href={keywordHref(plan.keyword)} className={btnGhost}>
                Get fan-out for it
              </Link>
            </div>
          </Empty>
        )}

        {shown === "comparison" && keyword && data && plan && cited.length > 0 && (
          <Panel
            title={
              <>
                The pages to read for “<SearchText>{plan.keyword}</SearchText>”
              </>
            }
            action={<span className="text-[11px] text-ink2">{data.sidecar ? "Read with crawl4ai (renders JavaScript) · free" : "crawl4ai isn't running: pages are read directly (no JavaScript) · free"}</span>}
          >
            <div className="flex flex-col gap-3 px-4 py-3 text-xs">
              <div className="flex flex-col gap-1">
                <label htmlFor="cmp-ours" className="text-[11px] leading-4 text-ink2">
                  Your page
                </label>
                <SiteInput id="cmp-ours" value={ours} ready={isAddress(ours)} onChange={(e) => update({ ours: e.target.value })} placeholder="https://your-site.com/page (leave empty if you have none yet)" disabled={reading} />
                <p className="text-[11px] leading-4 text-ink2">
                  {plan.ours && ours.trim() === plan.ours.url ? `Picked as ${OURS_FROM_LABEL[plan.ours.from]}. ` : plan.ours ? "" : "No page of yours was cited, read or matched for this keyword. "}
                  Change it to compare another of your pages.
                </p>
              </div>
              <fieldset disabled={reading} className="min-w-0">
                <legend className="mb-1 text-[11px] leading-4 text-ink2">
                  Cited by AI ({chosen.size} of {cited.length} chosen)
                </legend>
                <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] gap-x-3 gap-y-0.5">
                  {cited.map((c) => (
                    <li key={c.url} className="min-w-0">
                      <label className="flex min-h-7 cursor-pointer items-center gap-2 rounded-md px-1.5 hover:bg-raise">
                        <input
                          type="checkbox"
                          checked={chosen.has(c.url)}
                          onChange={(e) =>
                            update((now) => {
                              const next = new Set(now.chosen);
                              if (e.target.checked) next.add(c.url);
                              else next.delete(c.url);
                              return { chosen: next };
                            })
                          }
                          className="accent-acc"
                        />
                        <SiteIcon site={c.url} size={14} />
                        <span className="min-w-0 flex-1 truncate text-ink" title={c.url}>
                          {pathOf(c.url)}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1" title={c.platforms.map((p) => PLATFORM_LABEL[p]).join(", ")}>
                          <span className="sr-only">Cited by {c.platforms.map((p) => PLATFORM_LABEL[p]).join(", ")},</span>
                          {c.platforms.map((p) => (
                            <PlatformIcon key={p} platform={p} size={14} />
                          ))}
                          <span className="font-medium text-ink2 tabular-nums">#{c.position}</span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
              {reading && job ? (
                <div role="status" aria-live="polite" className="flex flex-col gap-2 rounded-md border border-acc bg-sunk px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <LoaderCircle aria-hidden className="size-3.5 text-acc-ink motion-safe:animate-spin" />
                    <p className="min-w-0 flex-1 font-medium text-ink">
                      {job.phase === "pages" ? `Reading pages: ${job.done} of ${job.total}` : `Reading each page's schema, dates and author: ${job.done} of ${job.total}`}
                    </p>
                    <button type="button" onClick={() => void stopReading()} className="rn-btn rn-btn-sm">
                      <CircleStop aria-hidden /> Stop
                    </button>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-sm bg-line" aria-hidden>
                    <div className="h-full rounded-r-sm bg-acc transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${job.total ? Math.round((job.done / job.total) * 100) : 5}%` }} />
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <button type="button" onClick={() => void startReading()} disabled={!chosen.size} className={comparison ? btnGhost : btnPrimary}>
                    {comparison ? <RefreshCw aria-hidden /> : <BookOpen aria-hidden />}
                    {comparison ? "Read again" : "Read and compare"} · {chosen.size + (ours.trim() ? 1 : 0)} pages · free
                  </button>
                  <span role="status" className="text-ink2">
                    {job?.status === "cancelled" ? "Stopped. Nothing was saved." : ""}
                    {job?.status === "error" && <span className="font-medium text-danger">The reading failed: {job.error}</span>}
                  </span>
                </div>
              )}
            </div>
          </Panel>
        )}

        {comparison && keyword && (
          <>
            <ComparisonView comparison={comparison} pages={pages} property={property} target={data?.target ?? ""} layout={shown} picked={picked?.url ?? null} onPick={(url) => update({ pickedUrl: url })} />
            <ReportPanel
              comparison={comparison}
              ask={data?.ask ?? null}
              writing={report.writing}
              error={report.error}
              joined={report.joined}
              notice={notice}
              canFinish={!!finish}
              onAsk={() => askFor(comparison.id, false)}
              onFinish={() => askFor(comparison.id, true)}
              onWrite={(prompt) => update({ notice: openInChat(prompt, router.push) ? null : "That fix is too long to hand to AI chat. Use the .md export instead." })}
              ourUrl={ourPage?.url ?? null}
            />
          </>
        )}
      </FanoutPage>

      {discarding && <DiscardReport report={discarding} site={site} onDiscard={() => void settle(discarding.id, "discard")} onClose={() => updateKept({ discarding: null })} />}
      {comparison && asking?.id === comparison.id && (
        <ConfirmDialog
          title={asking.finish ? "Write what's missing from the AI report?" : "Write the AI report?"}
          tone="primary"
          busy={report.writing}
          confirmLabel={asking.plan ? "Write it (1 AI call on your plan)" : "Write it (1 AI call)"}
          detail={
            <>
              {asking.finish && `Only for what's missing or cut short: ${partsText(asking.missing)}. The rest of the report stays as it is, and isn't paid for again. `}
              Uses the {comparison.pages.filter((p) => p.ok).length} pages already read (free) + <strong className="font-semibold text-ink">1 call to your AI model</strong> ({asking.model || "from Settings"}).{" "}
              {asking.plan ? "On your plan: no extra charge." : `Billed by your AI provider at its rate, for about ${fmt(asking.tokens)} tokens.`}
              {" The pages' text goes to the model as material to compare; nothing on your site changes."}
            </>
          }
          onConfirm={() => void writeReport()}
          onCancel={() => update({ asking: null })}
        />
      )}
    </>
  );
}

/** How well one passage of a page answers a search: the app's own levels for this table. */
const coverLabel = (v: number): { label: string; tone: StatusTone } => (v >= COVERED ? { label: "Yes", tone: "ok" } : v >= PARTLY ? { label: "Partly", tone: "mid" } : { label: "No", tone: "bad" });

const schemaText = (schema: string[] | null): string => (schema == null ? "not known" : schema.length ? schema.join(", ") : "none");
const answerText = (at: number | null): string => (at == null ? "never directly" : `${fmt(at)} words`);

/** The free comparison: how soon each page answers, one row per page, the fan-out coverage matrix, and each page's best passage. */
function ComparisonView({ comparison, pages, property, target, layout, picked, onPick }: { comparison: Comparison; pages: ComparedPage[]; property: string; target: string; layout: Layout; picked: string | null; onPick: (url: string) => void }) {
  const depths = useMemo(() => depthsOf(pages), [pages]);
  const sort = useTableSort(pages, {
    page: (p) => (p.ours ? "" : p.url),
    words: (p) => p.facts?.words ?? -1,
    answerAt: { value: (p) => p.facts?.answerAt ?? Number.MAX_SAFE_INTEGER, first: "asc" },
    lists: (p) => p.facts?.lists ?? -1,
    tables: (p) => p.facts?.tables ?? -1,
    questions: (p) => p.facts?.questions ?? -1,
    schema: (p) => p.facts?.schema?.length ?? -1,
    dated: (p) => p.facts?.modified ?? p.facts?.published ?? "",
  });
  const failed = pages.filter((p) => !p.ok).length;
  const matrixRows = comparison.fanOut.map((q, k) => ({ q, k }));
  const matrixCols: Record<string, (r: { q: string; k: number }) => unknown> = { query: (r) => r.q };
  pages.forEach((p) => (matrixCols[`p${p.i}`] = (r) => p.facts?.coverage[r.k] ?? -1));
  const matrix = useTableSort(matrixRows, matrixCols);
  const withPassage = pages.filter((p) => p.facts?.passage);

  return (
    <Panel
      title="Your page next to the cited pages"
      action={
        <>
          <span className="text-[11px] text-ink2">
            Read {shortDate(comparison.createdAt)} · {pages.length} pages{failed ? ` · ${failed} could not be read` : ""}
          </span>
          <LlmPromptButton
            label=".md export"
            siteUrl={property}
            hint="This comparison (and the AI report, once written) as a Markdown prompt for a writer, ChatGPT or Claude"
            build={() =>
              buildComparePrompt({
                target,
                property,
                keyword: comparison.keyword,
                fanOut: comparison.fanOut,
                pages: comparison.pages.map((p) => ({ ...p, platforms: p.platforms.map((x) => PLATFORM_LABEL[x]) })),
                report: exportedReport(comparison.report ?? comparison.earlier?.report ?? null),
                createdAt: comparison.createdAt,
              })
            }
          />
        </>
      }
    >
      {!pages.some((p) => p.ours) && <p className={noteCls}>You compared without a page of yours: the cited pages show what a new page needs.</p>}
      {depths.length > 0 && (layout === "depth" ? <DepthSheets depths={depths} picked={picked} onPick={onPick} /> : <DepthBars depths={depths} picked={picked} onPick={onPick} />)}
      <div className="overflow-x-auto">
        <table className="rn-tbl" style={{ minWidth: 1040 }}>
          <caption className="sr-only">Each page&apos;s facts: words, how soon it answers the keyword, lists, tables, question headings, schema, date and author</caption>
          <thead>
            <tr>
              <SortableTh sort={sort} col="page" className="min-w-64">Page</SortableTh>
              <SortableTh sort={sort} col="words" align="right" className="text-right">Words</SortableTh>
              <SortableTh sort={sort} col="answerAt" align="right" className="text-right" title="Words before the first passage that answers the keyword">Answers after</SortableTh>
              <SortableTh sort={sort} col="lists" align="right" className="text-right">List items</SortableTh>
              <SortableTh sort={sort} col="tables" align="right" className="text-right">Tables</SortableTh>
              <SortableTh sort={sort} col="questions" align="right" className="text-right" title="Headings phrased as questions (FAQ-like)">Questions</SortableTh>
              <SortableTh sort={sort} col="schema">Schema</SortableTh>
              <SortableTh sort={sort} col="dated">Updated</SortableTh>
              <th scope="col">Author</th>
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((p) => {
              const on = picked === p.url;
              return (
                <tr key={`${p.i} ${p.url}`} className={on ? rowOn : undefined}>
                  <td className="max-w-80">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className={`rn-tag shrink-0 ${p.ours ? "border-acc text-acc-ink" : ""}`}>{pageLabel(p)}</span>
                      <SiteIcon site={p.url} size={14} />
                      <button type="button" aria-pressed={on} title={p.url} onClick={() => onPick(p.url)} className={`min-w-0 truncate font-medium ${pickCls}`}>
                        {pathOf(p.url)}
                      </button>
                      {hrefOf(p.url) && (
                        <a href={hrefOf(p.url)!} target="_blank" rel="noopener noreferrer" aria-label={`Open ${pathOf(p.url)}`} title="Open page" className="shrink-0 rounded-sm text-ink3 hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
                          <ExternalLink aria-hidden className="size-3.5" />
                        </a>
                      )}
                    </span>
                    {!p.ours && p.platforms.length > 0 && (
                      <span className="block text-[11px] text-ink2">
                        Cited by {p.platforms.map((x) => PLATFORM_LABEL[x]).join(", ")}
                        {p.position != null && ` · #${p.position}`}
                      </span>
                    )}
                    {!p.ok && <span className="block text-[11px] font-medium text-danger">{p.error}</span>}
                  </td>
                  {p.facts ? (
                    <>
                      <td className="text-right tabular-nums">{fmt(p.facts.words)}</td>
                      <td className="text-right whitespace-nowrap tabular-nums">{answerText(p.facts.answerAt)}</td>
                      <td className="text-right tabular-nums">{fmt(p.facts.lists)}</td>
                      <td className="text-right tabular-nums">{fmt(p.facts.tables)}</td>
                      <td className="text-right tabular-nums">{fmt(p.facts.questions)}</td>
                      <td className="max-w-44">
                        <span className="block truncate" title={schemaText(p.facts.schema)}>
                          {schemaText(p.facts.schema)}
                        </span>
                      </td>
                      <td className="whitespace-nowrap">{p.facts.modified ?? p.facts.published ?? "no date"}</td>
                      <td className="max-w-36">
                        <span className="block truncate" title={p.facts.author ?? undefined}>
                          {p.facts.author ?? "none shown"}
                        </span>
                      </td>
                    </>
                  ) : (
                    <td colSpan={8} className="text-ink2">
                      Not read — nothing to compare for this page.
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {comparison.fanOut.length > 0 && (
        <div className="border-t border-line">
          <div className="flex flex-col gap-1 px-4 pt-3 pb-2">
            <h3 className="text-xs font-semibold text-ink">Which page answers which of the AI&apos;s searches</h3>
            <p className="max-w-[110ch] text-[11px] leading-4 text-ink2">
              {"Each search the AI ran for this keyword, against each page's best matching passage (word match, no AI). In a long search that lists brands, those names count for less: a page isn't marked down for not naming every competitor."}
            </p>
          </div>
          <div className="overflow-x-auto border-t border-line">
            <table className="rn-tbl" style={{ minWidth: 220 + pages.length * 96 }}>
              <caption className="sr-only">Fan-out searches by page: yes, partly or no</caption>
              <thead>
                <tr>
                  <SortableTh sort={matrix} col="query" className="min-w-56">Search</SortableTh>
                  {pages.map((p) => (
                    <SortableTh key={p.i} sort={matrix} col={`p${p.i}`} title={p.url}>
                      <span className="inline-flex items-center gap-1.5">
                        <SiteIcon site={p.url} size={14} />
                        {pageLabel(p)}
                      </span>
                    </SortableTh>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matrix.rows.map((r) => (
                  <tr key={r.k}>
                    <td>
                      <SearchText>{r.q}</SearchText>
                    </td>
                    {pages.map((p) => {
                      if (!p.facts)
                        return (
                          <td key={p.i} className="text-ink3">
                            —
                          </td>
                        );
                      const v = p.facts.coverage[r.k] ?? 0;
                      const c = coverLabel(v);
                      return (
                        <td key={p.i} className={picked === p.url ? "bg-tint" : ""} title={`${Math.round(v * 100)}% match with one passage`}>
                          <StatusMark tone={c.tone}>{c.label}</StatusMark>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-3 border-t border-line px-4 py-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-xs font-semibold text-ink">The passage that best matches the keyword</h3>
          <p className="text-[11px] leading-4 text-ink2">{"On each page, the passage with most of the keyword's words: the one an AI most likely quoted."}</p>
        </div>
        {/* Other websites' words: only ever text. */}
        <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-3 text-xs">
          {withPassage.map((p) => {
            const on = picked === p.url;
            return (
              <li key={`${p.i} ${p.url}`} className={`flex min-w-0 flex-col gap-1.5 rounded-md border p-3 ${on ? "border-acc bg-tint" : "border-line"}`}>
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className={`rn-tag shrink-0 ${p.ours ? "border-acc text-acc-ink" : ""}`}>{pageLabel(p)}</span>
                  <SiteIcon site={p.url} size={14} />
                  <button type="button" aria-pressed={on} onClick={() => onPick(p.url)} title={p.url} className={`min-w-0 truncate text-ink2 ${pickCls}`}>
                    {p.facts!.passage!.heading || pathOf(p.url)}
                  </button>
                </div>
                <p className="leading-[18px] text-ink [overflow-wrap:anywhere]">{p.facts!.passage!.text}</p>
              </li>
            );
          })}
        </ul>
        {!withPassage.length && <p className="text-xs text-ink2">No page has a passage with the keyword&apos;s words.</p>}
      </div>
    </Panel>
  );
}

/* ───────────────────────────── the AI report ───────────────────────────── */

const PRIORITY: Record<CompareFix["priority"], string> = { high: "High", medium: "Medium", low: "Low" };

/** The AI report: asked first; once written, why they are cited, what yours lacks, ranked fixes (Write each), what not to copy. */
function ReportPanel({ comparison, ask, writing, error, joined, notice, canFinish, onAsk, onFinish, onWrite, ourUrl }: { comparison: Comparison; ask: ReportAsk | null; writing: boolean; error: string | null; joined: boolean; notice: string | null; canFinish: boolean; onAsk: () => void; onFinish: () => void; onWrite: (prompt: string) => void; ourUrl: string | null }) {
  // A new reading has no report of its own yet: the last one stays on show, dated, until it gets one.
  const earlier = !comparison.report && comparison.earlier ? comparison.earlier : null;
  const report: CompareReport | null = comparison.report ?? earlier?.report ?? null;
  const missing = missingOf(report);
  const readCited = comparison.pages.filter((p) => p.ok && !p.ours).length;
  return (
    <Panel
      title="AI report"
      action={
        report ? (
          <span className="text-[11px] text-ink2">
            {report.model} · {shortDate(report.createdAt)}
          </span>
        ) : null
      }
    >
      <div className="flex flex-col gap-4 px-4 py-3 text-xs">
        {error && <Problem>{error}</Problem>}
        {joined && (
          <p role="status" className="text-ink">
            This report was already being written, or had just been written, so that one was opened. You weren&apos;t charged again.
          </p>
        )}
        {!comparison.report && (
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-[min(100%,18rem)] flex-1 leading-[18px] text-ink2">
              {readCited === 0
                ? "None of the cited pages could be read, so there is nothing for the report to compare. Read again later, or choose other pages."
                : ask && !ask.ready
                  ? "No AI model is set up. Choose one in Settings → API keys & models to write the report."
                  : `Your AI model reads the ${readCited + (comparison.pages.some((p) => p.ours && p.ok) ? 1 : 0)} pages above and writes: why the cited pages get cited, what yours lacks, a ranked list of passages to add, and what not to copy.`}
            </p>
            {ask && !ask.ready ? (
              <Link href="/settings/keys" className={btnGhost}>
                Set up an AI model
              </Link>
            ) : (
              <button type="button" onClick={onAsk} disabled={writing || readCited === 0} className={btnPrimary}>
                {writing ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Sparkles aria-hidden />}
                {writing ? "Writing the report…" : earlier ? "Write the report for this read" : "Write the AI report"}
              </button>
            )}
          </div>
        )}
        {earlier && (
          <p className="rounded-md border border-line bg-sunk px-3 py-2 text-ink">
            <StatusMark tone="mid" wrap>
              Written for the earlier read on {shortDate(earlier.readAt)}. The pages were read again since: write the report for this read to see what changed.
            </StatusMark>
          </p>
        )}
        {missing.length > 0 && (
          <div role="status" className="flex flex-col items-start gap-2 rounded-md border border-line bg-sunk px-3 py-2 text-ink">
            <StatusMark tone="bad" wrap>
              {`This report isn't complete: the AI's answer was cut off. Missing or cut short: ${partsText(missing)}.`}
            </StatusMark>
            {comparison.report && canFinish && ask?.ready && (
              <button type="button" onClick={onFinish} disabled={writing} className="rn-btn rn-btn-sm">
                {writing ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Sparkles aria-hidden />}
                {writing ? "Writing…" : "Write what's missing · asks first"}
              </button>
            )}
          </div>
        )}
        {report && (
          <>
            {report.summary && (
              <p className="max-w-[90ch] text-[13px] leading-5 text-ink">
                <SearchText>{report.summary}</SearchText>
              </p>
            )}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-4">
              <ReportList title="Why the cited pages get cited" items={report.why} />
              <ReportList title="What your page lacks" items={report.lacks} />
            </div>
            {report.fixes.length > 0 && (
              <section aria-labelledby="fixes-h" className="flex flex-col gap-2">
                <h3 id="fixes-h" className="font-semibold text-ink">
                  Fixes, most impact first
                </h3>
                {notice && (
                  <p role="alert" className="font-medium text-danger">
                    {notice}
                  </p>
                )}
                <ol className="flex flex-col gap-2">
                  {report.fixes.map((f, i) => (
                    <li key={i} className="flex items-start gap-2.5 rounded-md border border-line bg-sunk p-3">
                      <span className="font-semibold text-ink2 tabular-nums">{i + 1}.</span>
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <p className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] leading-[18px] font-semibold text-ink [overflow-wrap:anywhere]">
                            <SearchText>{f.title}</SearchText>
                          </span>
                          <span className="rn-tag">{PRIORITY[f.priority] ?? f.priority}</span>
                        </p>
                        {f.where && (
                          <p className="text-[11px] leading-4 text-ink2">
                            Where: <SearchText>{f.where}</SearchText>
                          </p>
                        )}
                        {f.why && (
                          <p className="max-w-[90ch] leading-[18px] text-ink2">
                            <SearchText>{f.why}</SearchText>
                          </p>
                        )}
                        {f.passage && (
                          <blockquote className="mt-1 rounded-md border border-line bg-panel px-3 py-2 leading-[18px] text-ink [overflow-wrap:anywhere]">
                            <SearchText>{f.passage}</SearchText>
                          </blockquote>
                        )}
                      </div>
                      <button type="button" onClick={() => onWrite(fixPrompt({ keyword: comparison.keyword, ourUrl, fix: f }))} className="rn-btn rn-btn-sm">
                        <PenLine aria-hidden /> Write
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            <ReportList title="What not to copy" items={report.dontCopy} />
            {comparison.report && (
              <button type="button" onClick={onAsk} disabled={writing} className="rn-btn self-start">
                <RefreshCw aria-hidden /> Write the report again
              </button>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}

function ReportList({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <h3 className="font-semibold text-ink">{title}</h3>
      <ul className="flex list-disc flex-col gap-1 pl-4 leading-[18px] text-ink2 marker:text-ink3">
        {items.map((t, i) => (
          <li key={i}>
            <SearchText>{t}</SearchText>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ───────────────────────────── what's selected ───────────────────────────── */

function PageDetails({ page: p, keyword, onClose }: { page: ComparedPage; keyword: string; onClose?: () => void }) {
  const href = hrefOf(p.url);
  return (
    <>
      <InspectorHead kind={p.ours ? "Your page" : `Cited page ${p.n}`} site={p.url} onClose={onClose}>
        {pathOf(p.url)}
      </InspectorHead>
      {p.facts ? (
        <InspectorSection title="Structure">
          <Facts
            two
            rows={[
              ["Words", fmt(p.facts.words)],
              ["List items", fmt(p.facts.lists)],
              ["Tables", fmt(p.facts.tables)],
              ["Questions", fmt(p.facts.questions)],
            ]}
          />
          <Facts
            rows={[
              ["Answers after", answerText(p.facts.answerAt)],
              ["Schema", schemaText(p.facts.schema)],
              ["Updated", p.facts.modified ?? p.facts.published ?? "no date"],
              ["Author", p.facts.author ?? "none shown"],
            ]}
          />
        </InspectorSection>
      ) : (
        <InspectorSection title="Structure">
          <p className="font-medium text-danger">{p.error ?? "Not read — nothing to compare for this page."}</p>
        </InspectorSection>
      )}
      <InspectorSection title="Actions">
        {href && (
          <a href={href} target="_blank" rel="noopener noreferrer" className="rn-btn w-full">
            <ExternalLink aria-hidden /> Open page
          </a>
        )}
        <Link href={keywordHref(keyword)} className="rn-btn w-full">
          <Split aria-hidden /> Open its fan-out
        </Link>
      </InspectorSection>
      {p.platforms.length > 0 && (
        <InspectorSection title="Cited by">
          <ul className="flex flex-col gap-2">
            {p.platforms.map((x) => (
              <li key={x}>
                <PlatformName platform={x} />
              </li>
            ))}
          </ul>
        </InspectorSection>
      )}
      {p.facts?.passage && (
        <InspectorSection title="Best passage">
          {p.facts.passage.heading && <p className="text-[11px] text-ink2 [overflow-wrap:anywhere]">{p.facts.passage.heading}</p>}
          <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">{p.facts.passage.text}</p>
        </InspectorSection>
      )}
    </>
  );
}
