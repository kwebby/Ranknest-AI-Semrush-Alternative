"use client";

/**
 * Local AI visibility: ask ChatGPT, Gemini and Google AI Mode (and, if wanted, Perplexity and Claude)
 * what a customer would, and see whether they name this business, where in their list, who they name
 * instead, and which sites they read.
 *
 * Two tabs in the header, kept in the address (`&tab=ask`), the way GEO's AI Responses separates asking
 * from reading:
 *  - Results: the check's numbers, a timeline to play through the finished checks (who AI recommends and
 *    the sites it reads move between checks; each engine's share has the timeline's cursor), every prompt
 *    on every engine, each question over time, and an answer to read.
 *  - Ask the AI engines: the tracked questions (saved on the business), engines and speed, the price card,
 *    and a running check's answers coming in. When one finishes here, "See the results" opens it.
 *
 * The asking is paid (price card first, nothing on a timer). The answers are read on the page: who's named
 * is matched against the places this business's scans know, so a later scan improves earlier answers too.
 * Reading earlier checks for the timeline is free (their saved answers). AI text stays plain text.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bot, Crown, LayoutDashboard, ListChecks, Send } from "lucide-react";
import { PageTools } from "@/components/v2/PageTools";
import { aiSummary, analyse, type AiAnalysis } from "@/lib/local/ai/analyse";
import type { QuestionHistory } from "@/lib/local/ai/history";
import { ignoreWords, type KnownBusiness } from "@/lib/local/ai/match";
import { cleanPrompts } from "@/lib/local/ai/prompts";
import { DEFAULT_ENGINES, type AiEngine, type AiMode, type AiRunData } from "@/lib/local/ai/types";
import type { LocalRun, LocalRunSummary } from "@/lib/local/types";
import { AnswerViewer } from "./ai/AnswerViewer";
import { PromptEditor, type EnginePrices } from "./ai/PromptEditor";
import { History } from "./ai/History";
import { EngineTrend, MAX_CHECKS, OverTime, useAiRuns } from "./ai/Playback";
import { SummaryPreviews } from "./ai/Previews";
import { CheckDone, CheckProgress } from "./ai/Progress";
import { EngineResults, Leaderboard, Matrix, Sources } from "./ai/Results";
import { Tiles, checkWhen } from "./keywords/Tiles";
import { useCheck } from "./keywords/useCheck";
import { LocalShell, LocalWaiting } from "./LocalShell";
import { LocalTabs, useLocalView, type LocalTab } from "./LocalTabs";
import { TimelineBar } from "./timeline/TimelineBar";
import { stepLabels } from "./timeline/timeline";
import { useTimeline } from "./timeline/useTimeline";
import { Busy, Button, Empty, Notice, Spinner, timeAgo, usd, usePaid } from "./ui";
import { useBusiness } from "./useBusiness";

interface AiReply {
  suggestions: string[];
  known: KnownBusiness[];
  scans: number;
  prices: EnginePrices;
  runs: LocalRunSummary[];
  run: LocalRun<AiRunData> | null;
  where: AiRunData["where"];
  history: QuestionHistory;
}

/** Where an earlier version kept the list in this browser: moved onto the business once, then removed. */
const draftKey = (id: string) => `local-ai-prompts:${id}`;

type AiView = "summary" | "recommended" | "engines" | "questions" | "ask";
const VIEW_KEYS: readonly AiView[] = ["summary", "recommended", "engines", "questions", "ask"];

/** "13 prompts × ChatGPT, Gemini, Google AI Mode" → "13 prompts × 3 engines"; the full one is the tooltip. */
function shortLabel(label: string): string {
  const [asked, on = ""] = label.split(" × ");
  const n = on.split(", ").filter(Boolean).length;
  return `${asked}${n ? ` × ${n} engine${n === 1 ? "" : "s"}` : ""}`;
}

export function AiPage({ id }: { id: string }) {
  const { business, loading, problem: bizProblem, save, reload: reloadBusiness } = useBusiness(id);
  const check = useCheck<AiReply>(`/api/local/ai?business=${encodeURIComponent(id)}`);
  const reply = check.reply;
  // The tab is kept in the address as `tab` (so `&tab=ask` links keep working); `&tab=results` from before opens Summary.
  const [tab, setTab] = useLocalView(VIEW_KEYS.map((key) => ({ key, label: key, icon: Bot })), "summary", "tab");
  const replyRun = reply?.run ?? null;
  const replyData = replyRun?.data && Array.isArray(replyRun.data.tasks) ? replyRun.data : null;

  const [prompts, setPrompts] = useState<string[] | null>(null);
  const [engines, setEngines] = useState<AiEngine[]>([...DEFAULT_ENGINES]);
  const [mode, setMode] = useState<AiMode>("standard");
  const [selected, setSelected] = useState<string | null>(null);

  // The finished checks, oldest first: the timeline's steps. Their saved answers are read once each (free).
  const finished = useMemo(
    () =>
      (reply?.runs ?? [])
        .filter((r) => r.status === "done")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(-MAX_CHECKS),
    [reply?.runs],
  );
  const loaded = useAiRuns(
    finished.map((r) => r.id),
    replyRun?.status === "done" ? replyRun : null,
  );
  const tl = useTimeline(finished.length);
  const labels = useMemo(() => stepLabels(finished.map((r) => ({ at: r.createdAt }))), [finished]);
  const details = useMemo(() => finished.map((r) => shortLabel(r.label)), [finished]);
  // Which check the page shows: the timeline's step, or the one the server sent (a running or failed one).
  const [follow, setFollow] = useState<"timeline" | "reply">("timeline");
  useEffect(() => {
    setFollow("timeline");
  }, [tl.index]);
  const replyId = replyRun?.id ?? null, replyStatus = replyRun?.status ?? null;
  const { setIndex } = tl;
  useEffect(() => {
    if (!replyId) return;
    const i = finished.findIndex((r) => r.id === replyId);
    if (replyStatus === "done" && i >= 0) {
      setIndex(i);
      setFollow("timeline");
    } else if (replyStatus !== "done") setFollow("reply");
    // A new or finished check (or another one picked) moves the timeline; stepping doesn't come back here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyId, replyStatus, finished.length, setIndex]);

  const stepRun = finished[tl.index] ? (loaded[finished[tl.index].id] ?? null) : null;
  const run = follow === "timeline" && stepRun ? stepRun : replyRun;
  const data = run?.data && Array.isArray(run.data.tasks) ? run.data : null;

  // A check that finishes while the page is open: offer its results.
  const watching = useRef<string | null>(null);
  const [justFinished, setJustFinished] = useState<string | null>(null);
  useEffect(() => {
    if (replyStatus === "running" && replyId) watching.current = replyId;
    else if (replyStatus === "done" && replyId && watching.current === replyId) {
      watching.current = null;
      setJustFinished(replyId);
    }
  }, [replyId, replyStatus]);

  const paid = usePaid((r) => {
    const runId = typeof r.runId === "string" ? r.runId : null;
    // The server kept the questions asked on the business (always tracked): read them back.
    void reloadBusiness();
    setJustFinished(null);
    if (runId && runId !== replyRun?.id) check.show(runId);
    else void check.reload();
  });

  // The questions live on the business. First time here: a list this browser kept (an earlier version did)
  // moves onto it once, else the last check's questions (asked before tracking existed: asked = tracked);
  // with neither, the suggestions, saved when edited or asked.
  useEffect(() => {
    if (prompts !== null || !reply || !business) return;
    let draft: string[] | null = null;
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey(id)) ?? "null");
      if (Array.isArray(saved) && saved.every((s) => typeof s === "string")) draft = saved;
      localStorage.removeItem(draftKey(id));
    } catch {
      /* nothing kept here */
    }
    const earlier = draft?.length ? draft : replyData?.prompts.length ? replyData.prompts : null;
    if (business.prompts.length) setPrompts(business.prompts);
    else if (earlier) {
      setPrompts(earlier);
      void save({ prompts: cleanPrompts(earlier) }).then(() => check.reload());
    } else setPrompts(reply.suggestions);
    if (replyData) setEngines(replyData.engines);
  }, [reply, replyData, prompts, id, business, save, check]);

  // Edits are kept on the business, a moment after typing stops.
  const saving = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (saving.current) clearTimeout(saving.current);
  }, []);
  const editPrompts = (next: string[]) => {
    setPrompts(next);
    if (saving.current) clearTimeout(saving.current);
    saving.current = setTimeout(() => void save({ prompts: cleanPrompts(next) }), 800);
  };
  const followBusiness = (cid: string) => {
    if (!business) return;
    const on = business.watched.includes(cid);
    void save({ watched: on ? business.watched.filter((c) => c !== cid) : [...business.watched, cid].slice(0, 50) });
  };
  // The price card is on the Ask tab: asking from Results goes there first.
  const askTracked = () => {
    if (!business) return;
    const tracked = cleanPrompts(business.prompts.length ? business.prompts : (prompts ?? []));
    setTab("ask");
    void paid.ask("/api/local/ai", { business: business.id, prompts: tracked, engines, mode });
  };

  const ignore = useMemo(() => (business ? ignoreWords(business) : new Set<string>()), [business]);
  const you = useMemo(() => (business ? { name: business.name, domain: business.domain } : null), [business]);
  const known = reply?.known;
  // Every loaded check analysed once, for the timeline's chart (and the step shown).
  const checks = useMemo(
    () =>
      you
        ? finished
            .filter((r) => loaded[r.id])
            .map((r) => ({ id: r.id, at: r.createdAt, a: analyse(loaded[r.id].data, known ?? [], you, ignore) }))
        : [],
    [finished, loaded, known, you, ignore],
  );
  const a: AiAnalysis | null = useMemo(() => {
    if (!data || !you || !run) return null;
    return checks.find((c) => c.id === run.id)?.a ?? analyse(data, known ?? [], you, ignore);
  }, [data, you, run, checks, known, ignore]);
  const liveRun = replyRun?.status === "running" ? replyRun : null;
  const liveData = liveRun?.data && Array.isArray(liveRun.data.tasks) ? liveRun.data : null;
  const live = useMemo(() => (liveData && you ? analyse(liveData, known ?? [], you, ignore) : null), [liveData, known, you, ignore]);
  const runningId = reply?.runs.find((r) => r.status === "running")?.id ?? null;
  const done = justFinished ? (checks.find((c) => c.id === justFinished)?.a ?? null) : null;

  // Escape closes the answer, and the focus goes back to the cell that opened it (the X does the same).
  const closeAnswer = useCallback(() => {
    const key = selected;
    setSelected(null);
    if (key) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-cell="${CSS.escape(key)}"]`)?.focus());
  }, [selected]);
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      closeAnswer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, closeAnswer]);

  if (!business) return <LocalWaiting id={id} loading={loading} />;

  const running = run?.status === "running";
  const ask = () => void paid.ask("/api/local/ai", { business: business.id, prompts: (prompts ?? []).filter((p) => p.trim().length >= 3), engines, mode });
  const cell = a && selected ? a.cells.find((c) => c.key === selected) : null;
  const task = data && selected ? data.tasks.find((t) => t.key === selected) : null;
  const where = reply ? `${reply.where.city ? `${reply.where.city}, ` : ""}${reply.where.country}` : "";
  const summary = a ? aiSummary(a) : null;
  const cursor = run ? run.createdAt : null;
  const domain: [string, string] | null = finished.length ? [finished[0].createdAt, finished[finished.length - 1].createdAt] : null;
  const tracked = cleanPrompts(business.prompts).length;
  const seeResults = () => {
    setTab("summary");
    setJustFinished(null);
    if (finished.length) tl.setIndex(finished.length - 1);
  };

  const editor = reply && prompts && (
    <PromptEditor
      prompts={prompts}
      onPrompts={editPrompts}
      suggestions={reply.suggestions}
      engines={engines}
      onEngines={setEngines}
      mode={mode}
      onMode={setMode}
      prices={reply.prices}
      paid={paid}
      onAsk={ask}
      disabled={!!runningId}
      where={`asked from ${where}`}
    />
  );

  const tabs: LocalTab<AiView>[] = [
    { key: "summary", label: "Summary", icon: LayoutDashboard, title: "This check's numbers, and how the answers changed over the checks" },
    { key: "recommended", label: "Recommended", icon: Crown, title: "Who AI recommends, and the sites it reads" },
    { key: "engines", label: "Engines", icon: Bot, title: "Each engine's answers naming you" },
    { key: "questions", label: "Questions", icon: ListChecks, count: data?.prompts.length ?? null, title: "Every question on every engine, and each question over time" },
    { key: "ask", label: "Ask the AI engines", icon: Send, badge: runningId ? <span className="inline-flex items-center gap-1 text-ink2"><Spinner className="size-3" /> Asking</span> : undefined, title: "Choose the questions and engines, see the price, and ask" },
  ];
  const results = tab !== "ask";
  const timeline = results && finished.length > 0 ? <TimelineBar compact tl={tl} labels={labels} details={details} label="AI checks over time" aside={checks.length < finished.length ? <Spinner className="size-3.5 text-ink2" /> : undefined} /> : undefined;
  const nothing = reply && !reply.runs.length;

  return (
    <>
      <PageTools ask={`How can “${business.name}” show up more often in AI answers on “${business.category?.toLowerCase() ?? "its trade"}” in “${business.city ?? "its town"}”? What should it change first?`} />
      <LocalShell
        business={business}
        title="AI visibility"
        subtitle="Ask the AI engines what a customer would, and see whether they recommend you, where in their list, and who they name instead."
        tabs={<LocalTabs tabs={tabs} value={tab} onChange={setTab} label="AI visibility sections" aside={timeline} />}
        inspector={tab === "questions" && cell && task && data ? <AnswerViewer prompt={data.prompts[task.prompt]} task={task} cell={cell} you={{ name: business.name, domain: business.domain }} ignore={ignore} onClose={closeAnswer} /> : null}
        inspectorLabel="Answer"
        actions={
          results && reply && reply.runs.length > 1 ? (
            <label className="flex items-center gap-1.5 text-[11px] text-ink2">
              <span className="max-[1200px]:sr-only">Check</span>
              <select
                className="rn-in min-h-7 w-auto max-w-[300px] py-[5px]"
                value={run?.id ?? ""}
                title={run ? `${checkWhen(run.createdAt)} · ${run.label}` : undefined}
                onChange={(e) => {
                  setSelected(null);
                  const i = finished.findIndex((r) => r.id === e.target.value);
                  // A finished check is a step of the timeline (already read); another one is fetched.
                  if (i >= 0 && loaded[e.target.value]) tl.setIndex(i);
                  else check.show(e.target.value || null);
                }}
              >
                {reply.runs.map((r) => (
                  <option key={r.id} value={r.id} title={`${checkWhen(r.createdAt)} · ${r.label}`}>
                    {checkWhen(r.createdAt)} · {shortLabel(r.label)}
                    {r.status === "done" ? "" : r.status === "running" ? " (running)" : ` (${r.status})`}
                  </option>
                ))}
              </select>
            </label>
          ) : undefined
        }
      >
        {bizProblem && <Notice tone="bad">{bizProblem}</Notice>}
        {check.problem && <Notice tone="bad">{check.problem}</Notice>}
        {!reply ? (
          <Busy>Loading…</Busy>
        ) : tab === "ask" ? (
          <div role="tabpanel" aria-label="Ask the AI engines" className="flex flex-col gap-3">
            {justFinished && <CheckDone a={done} onSee={seeResults} />}
            {liveRun && live && liveData ? (
              <CheckProgress a={live} data={liveData} onNudge={() => void check.reload("&nudge=1")} />
            ) : (
              runningId && (
                <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-line2 bg-raise px-3 py-2 text-xs text-ink">
                  <Spinner className="size-4" />
                  <span className="flex-1">A check is still running. Its answers can be followed here.</span>
                  <Button size="sm" onClick={() => check.show(runningId)}>
                    Follow it
                  </Button>
                </div>
              )
            )}
            {editor ?? <Busy>Loading…</Busy>}
          </div>
        ) : nothing ? (
          <Empty title="No AI check yet" action={<Button variant="primary" onClick={() => setTab("ask")}>Ask the AI engines</Button>}>
            Ask the AI engines what a customer would. Their answers, who they recommend and the sites they read show here.
          </Empty>
        ) : (
          <div role="tabpanel" aria-label={tabs.find((t) => t.key === tab)?.label} className="flex flex-col gap-3">
            {runningId && !running && (
              <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-line2 bg-raise px-3 py-2 text-xs text-ink">
                <Spinner className="size-4" />
                <span className="flex-1">A new check is running. Its answers come in on Ask the AI engines.</span>
                <Button size="sm" onClick={() => setTab("ask")}>
                  See it coming in
                </Button>
              </div>
            )}
            {running && a && (
              <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-line2 bg-raise px-3 py-2 text-xs text-ink">
                <Spinner className="size-4" />
                <span className="flex-1">
                  {a.asked - a.waiting} of {a.asked} answers back.
                </span>
                <Button size="sm" onClick={() => setTab("ask")}>
                  See them coming in
                </Button>
              </div>
            )}
            {run && !running && run.note && <Notice tone={run.status === "done" ? undefined : "bad"}>{run.note}</Notice>}
            {!a || !data ? (
              <Busy>Loading…</Busy>
            ) : tab === "summary" ? (
              <>
                {summary && (
                  <Tiles
                    label="This check at a glance"
                    items={[
                      { label: "Named by AI", value: summary.share === null ? "—" : `${Math.round(summary.share * 100)}%`, note: `${a.mentioned} of ${a.answers} answers` },
                      { label: "Average place", value: a.avgPosition === null ? "—" : `#${a.avgPosition}`, note: "among the businesses named" },
                      { label: "Cited your site", value: a.cited, note: business.domain ? `answers citing ${business.domain}` : "No website on Google Maps" },
                      {
                        label: "Named most",
                        value: <span className="text-[15px]">{a.leaderboard[0]?.name ?? "—"}</span>,
                        note: a.leaderboard[0] ? `named in ${a.leaderboard[0].answers} of ${a.answers}` : "Nobody named yet",
                      },
                    ]}
                  />
                )}
                {run && (
                  <p className="text-[11px] leading-4 text-ink2 tabular-nums">
                    {running ? "Started" : "Asked"} {timeAgo(run.createdAt)} · {data.prompts.length} prompt{data.prompts.length === 1 ? "" : "s"} × {data.engines.length} engine{data.engines.length === 1 ? "" : "s"},{" "}
                    {data.mode === "live" ? "Live" : "Standard"} · from {data.where.city ? `${data.where.city}, ` : ""}
                    {data.where.country} · {run.cost == null ? "cost not known yet" : `cost ${usd(run.cost)}, as DataForSEO reported`}
                  </p>
                )}
                <OverTime tl={tl} checks={checks} cursor={cursor} domain={domain} tracked={tracked} onAskAll={askTracked} busy={paid.busy === "quote"} disabled={!!runningId} />
                <SummaryPreviews a={a} prompts={data.prompts} reduced={tl.reduced} onOpen={setTab} />
                {reply.scans === 0 && (
                  <p className="text-[11px] leading-4 text-ink2">
                    Names are matched against the places your map scans and nearby-business searches found. There are none yet, so other businesses are found from how the answers list them.
                  </p>
                )}
              </>
            ) : tab === "recommended" ? (
              <div className="grid grid-cols-2 items-stretch gap-3 max-[1100px]:grid-cols-1">
                <Leaderboard a={a} watched={business.watched} onFollow={followBusiness} reduced={tl.reduced} compact />
                <Sources a={a} reduced={tl.reduced} compact />
              </div>
            ) : tab === "engines" ? (
              // One column: the chart over the checks, then this check's table (a short table beside a chart left half a card empty).
              <>
                <EngineTrend checks={checks} cursor={cursor} domain={domain} />
                <EngineResults a={a} />
              </>
            ) : (
              <>
                <Matrix a={a} prompts={data.prompts} engines={data.engines} selected={selected} onSelect={(k) => setSelected((s) => (s === k ? null : k))} scroll="max-h-[calc((var(--page-h,900px)-260px)/2)]" />
                <History
                  history={reply.history}
                  tracked={tracked}
                  onTrack={(q) => void save({ prompts: cleanPrompts([...business.prompts, q]) }).then(() => setPrompts((p) => (p && !p.some((x) => x.toLowerCase() === q.toLowerCase()) ? [...p, q].slice(0, 20) : p)))}
                  onAskAll={askTracked}
                  busy={paid.busy === "quote"}
                  disabled={!!runningId}
                  scroll="max-h-[calc((var(--page-h,900px)-260px)/2)]"
                />
              </>
            )}
          </div>
        )}
      </LocalShell>
    </>
  );
}
