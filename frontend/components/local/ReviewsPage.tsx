"use client";

/**
 * A business's Google reviews: getting them (paid, queued, price card first), everything worked out from them
 * (free), and the review wall. The business shown, the wall's filters and its sort are kept in the address, so
 * the tab reopens where it was left; nothing in the address ever buys anything.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CalendarDays, Download, LayoutDashboard, LayoutGrid, MessageSquareWarning, Swords, Tags, Target } from "lucide-react";
import { PageTools } from "@/components/v2/PageTools";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { downloadCsv } from "@/lib/export";
import { applyFilter, filterFromParams, filterToParams, NO_FILTER, type WallFilter } from "@/lib/local/reviews/filter";
import { viewFromParams, viewToParams, type PageSize, type Tab, type WallView } from "@/lib/local/reviews/view";
import { monthRows, nameWords, phrasesOf } from "@/lib/local/reviews/stats";
import { TimelineBar } from "./timeline/TimelineBar";
import { useTimeline } from "./timeline/useTimeline";
import { draftKey, replyUrlOf } from "@/lib/local/reviews/reply";
import type { ActivePull, ReplyDraft, Review, TargetStatus } from "@/lib/local/reviews/types";
import type { ReplyKit } from "./reviews/ReplyBox";
import { LocalShell, LocalWaiting } from "./LocalShell";
import { Busy, Button, Empty, FOCUS, Notice, timeAgo, usd } from "./ui";
import { useBusiness } from "./useBusiness";
import { CompetitorsTab, MonthsTab, ReplyTab, SummaryTab, TargetsTab, TopicsTab, useNumbers, type NumbersInput } from "./reviews/Numbers";
import { LocalTabs, type LocalTab } from "./LocalTabs";
import { PullPanel } from "./reviews/PullPanel";
import { useReviews } from "./reviews/useReviews";
import { Wall } from "./reviews/Wall";
import { count, dateOf, monthName, plural, useWide } from "./reviews/parts";

/** Each target's state, as it reads after its name ("Your reviews: back, newest 20"). */
const TARGET: Record<TargetStatus, [StatusTone, string]> = {
  posting: ["mid", "sending"],
  posted: ["mid", "waiting for DataForSEO"],
  done: ["ok", "back"],
  failed: ["bad", "failed"],
  unconfirmed: ["bad", "not confirmed"],
};

const backOf = (pull: ActivePull): number => pull.targets.filter((t) => t.status === "done" || t.status === "failed" || t.status === "unconfirmed").length;

/** A pull being collected: one compact card, each business on one line. */
function Collecting({ pull, first }: { pull: ActivePull; first: boolean }) {
  return (
    <section
      id={first ? "rv-collecting" : undefined}
      aria-label="Reviews being collected"
      className="flex scroll-mt-3 flex-col gap-1.5 rounded-lg border border-line2 bg-raise px-3.5 py-2.5 text-xs text-ink"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <StatusMark tone="mid">
          <span className="font-semibold">Collecting reviews: {backOf(pull)} of {pull.targets.length} back</span>
        </StatusMark>
        <span className="text-[11px] text-ink2 tabular-nums">
          {pull.label} · started {timeAgo(pull.createdAt)}
          {pull.cost ? ` · ${usd(pull.cost)} so far` : ""}
        </span>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {pull.targets.map((t) => {
          // A POST whose answer never came is being looked for, not sent again.
          const [tone, word] = t.status === "posting" && t.note ? (["mid", "looking for it"] as [StatusTone, string]) : TARGET[t.status];
          return (
            <li key={t.cid} className="flex min-w-0 items-center gap-1.5">
              <StatusMark tone={tone}>
                <span className="font-medium">{t.own ? "Your reviews" : t.name}</span>
                <span className="text-ink2">: {word}, newest {count(t.depth)}</span>
              </StatusMark>
            </li>
          );
        })}
      </ul>
      {pull.targets.some((t) => t.note) && (
        <ul className="flex flex-col gap-0.5 text-[11px] text-ink2 [overflow-wrap:anywhere]">
          {pull.targets.filter((t) => t.note).map((t) => (
            <li key={t.cid}>{`${t.own ? "Your reviews" : t.name}: ${t.note}`}</li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-ink2">Usually back within minutes, always within 45 (Standard). It carries on if you leave or the app restarts, at no extra cost.</p>
    </section>
  );
}

/**
 * While a pull runs and its card is scrolled out of sight, a slim status stays at the top of the page. It takes no
 * room in the page (it hangs from a line of no height), and pressing it brings the card back.
 */
function CollectingPin({ pulls }: { pulls: ActivePull[] }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const card = document.getElementById("rv-collecting");
    if (!card || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setHidden(!e.isIntersecting), { threshold: 0 });
    io.observe(card);
    return () => io.disconnect();
  }, [pulls.length]);
  const back = pulls.reduce((s, p) => s + backOf(p), 0);
  const all = pulls.reduce((s, p) => s + p.targets.length, 0);
  return (
    <div className="sticky top-0 z-[6] -mb-3 flex h-0 justify-center overflow-visible">
      {hidden && (
        <button
          type="button"
          onClick={() => document.getElementById("rv-collecting")?.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" })}
          className={`mt-1 flex h-7 items-center gap-2 rounded-md border border-line2 bg-raise px-3 text-xs text-ink hover:bg-sunk ${FOCUS}`}
        >
          <StatusMark tone="mid">
            <span className="font-medium">Collecting reviews: {back} of {all} back</span>
          </StatusMark>
          <span className="text-ink2">Show</span>
        </button>
      )}
    </div>
  );
}

const reducedMotion = (): boolean => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;


/** The tabs that move with the timeline: its bar shows beside them. */
const TIMED: readonly Tab[] = ["summary", "months", "competitors"];

/** One of the number tabs, worked out once from the business's reviews. */
function NumbersPanel({ tab, input, kit, onTab, onTopic, onUnanswered, onPull, onYours }: {
  tab: Exclude<Tab, "wall">;
  input: NumbersInput;
  kit: ReplyKit | null;
  onTab: (tab: Tab) => void;
  onTopic: (phrase: string) => void;
  onUnanswered: () => void;
  onPull: () => void;
  onYours: () => void;
}) {
  const d = useNumbers(input);
  if (tab === "months") return <MonthsTab d={d} />;
  if (tab === "topics") return <TopicsTab d={d} onTopic={onTopic} />;
  if (tab === "targets") return <TargetsTab d={d} onPull={onPull} onYours={onYours} />;
  if (tab === "competitors") return <CompetitorsTab d={d} onPull={onPull} />;
  if (tab === "reply") return <ReplyTab d={d} kit={kit} onShowOnWall={onUnanswered} />;
  return <SummaryTab d={d} kit={kit} onTab={onTab} onTopic={onTopic} onPull={onPull} onYours={onYours} />;
}

export function ReviewsPage({ id }: { id: string }) {
  const { business, loading } = useBusiness(id);
  const { reply, loading: loadingReviews, problem, at, reload } = useReviews(id);
  const params = useSearchParams();
  const filter = useMemo(() => filterFromParams(new URLSearchParams(params.toString())), [params]);
  const who = params.get("who");
  const [pulling, setPulling] = useState(false);
  /** A pull was just started here: bring its progress into view once it shows. */
  const [reveal, setReveal] = useState(false);
  const activeCount = reply?.active.length ?? 0;
  useEffect(() => {
    if (!reveal || !activeCount) return;
    setReveal(false);
    document.getElementById("rv-collecting")?.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
  }, [reveal, activeCount]);

  const view = useMemo(() => viewFromParams(new URLSearchParams(params.toString())), [params]);
  /** One change to the address: a filter or another business (both go back to page 1), the tab, the page. */
  const go = useCallback((change: { filter?: WallFilter; who?: string | null; view?: Partial<WallView> }) => {
    const url = new URL(window.location.href);
    const p = url.searchParams;
    const was = viewFromParams(p);
    if (change.filter) filterToParams(change.filter, p);
    if (change.who !== undefined) {
      if (change.who) p.set("who", change.who);
      else p.delete("who");
    }
    const back = change.filter || change.who !== undefined ? { page: 1 } : {};
    viewToParams({ ...was, ...back, ...change.view }, p);
    // Next keeps useSearchParams in step with replaceState, without loading the page again.
    window.history.replaceState(null, "", url.pathname + url.search);
  }, []);
  const write = useCallback((next: WallFilter, nextWho?: string | null) => go({ filter: next, who: nextWho }), [go]);
  const onPage = useCallback((page: number, size: PageSize) => go({ view: { page, size } }), [go]);
  /** Where to go once the next render is on screen: the top of the page, the wall, or one review on it. */
  const [arrive, setArrive] = useState<{ to: "top" | "wall" | "review"; id?: string; n: number } | null>(null);
  const openTab = useCallback(
    (tab: Tab) => {
      go({ view: { tab } });
      setArrive((a) => ({ to: "top", n: (a?.n ?? 0) + 1 }));
    },
    [go],
  );

  const sets = useMemo(() => reply?.sets ?? [], [reply]);
  const ownSet = sets.find((s) => s.own) ?? null;
  const current = sets.find((s) => s.cid === who) ?? ownSet ?? sets[0] ?? null;
  // Words that aren't topics: the business's own name and its category.
  const categoryWords = useMemo(() => nameWords((business?.categories ?? []).join(", ")), [business?.categories]);
  const exclude = useMemo(() => new Set([...nameWords(current?.name), ...categoryWords]), [current?.name, categoryWords]);
  const topicIds = useMemo(
    () => (current && filter.topic ? new Set(current.reviews.filter((r) => r.text && phrasesOf(r.text, exclude).has(filter.topic!)).map((r) => r.id)) : null),
    [current, filter.topic, exclude],
  );
  // Reply drafts for the business's own reviews: what the server has, plus what's changed since it loaded.
  const [drafts, setDrafts] = useState<Record<string, ReplyDraft>>({});
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [problems, setProblems] = useState<Record<string, string>>({});
  const loadedDrafts = reply?.drafts;
  useEffect(() => {
    if (loadedDrafts) setDrafts(loadedDrafts);
  }, [loadedDrafts]);
  const businessId = business?.id ?? "";
  const ownCid = ownSet?.cid ?? "";
  const actions = useMemo(() => {
    const send = async (method: "POST" | "PUT" | "DELETE", review: Review, extra: Record<string, unknown> = {}) => {
      const key = draftKey(ownCid, review.id);
      setProblems(({ [review.id]: _gone, ...rest }) => rest);
      try {
        const res = await fetch("/api/local/reviews/draft", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ business: businessId, cid: ownCid, reviewId: review.id, ...extra }) });
        const json = (await res.json().catch(() => ({}))) as { draft?: ReplyDraft; message?: string; error?: string };
        if (!res.ok) throw new Error(json.message ?? json.error ?? `HTTP ${res.status}`);
        setDrafts(({ [key]: _was, ...rest }) => (method === "DELETE" || !json.draft ? rest : { ...rest, [key]: json.draft }));
      } catch (err) {
        setProblems((p) => ({ ...p, [review.id]: (err as Error).message }));
      }
    };
    return {
      write: async (review: Review) => {
        setBusy((b) => new Set(b).add(review.id));
        await send("POST", review);
        setBusy((b) => {
          const next = new Set(b);
          next.delete(review.id);
          return next;
        });
      },
      save: (review: Review, text: string) => void send("PUT", review, { text }),
      replied: (review: Review, on: boolean) => void send("PUT", review, { replied: on }),
      discard: (review: Review) => void send("DELETE", review),
    };
  }, [businessId, ownCid]);
  const writer = reply?.writer ?? null;
  const kit = useMemo<ReplyKit | null>(
    () =>
      current?.own
        ? {
            urlOf: (r) => replyUrlOf(r.url, current.cid, current.placeId),
            draftOf: (r) => drafts[draftKey(current.cid, r.id)] ?? null,
            busy,
            problems,
            writer,
            write: (r) => void actions.write(r),
            save: actions.save,
            replied: actions.replied,
            discard: actions.discard,
          }
        : null,
    [current, drafts, busy, problems, writer, actions],
  );
  const draftedIds = useMemo(
    () => (current?.own ? new Set(current.reviews.filter((r) => drafts[draftKey(current.cid, r.id)]?.text).map((r) => r.id)) : null),
    [current, drafts],
  );
  const list = useMemo(() => (current ? applyFilter(current.reviews, filter, at, topicIds, draftedIds) : []), [current, filter, at, topicIds, draftedIds]);

  // The Numbers tab's timeline: a step a month through the months it shows, the last one now. Its bar sits in the
  // header beside the tabs, so it stays in view while the tab scrolls.
  const monthly = useMemo(() => (current ? monthRows(current, at) : null), [current, at]);
  const steps = monthly?.table ?? [];
  const tl = useTimeline(steps.length);
  const stepLabels = steps.map((r, i) => (i === steps.length - 1 ? `${monthName(r.month)} (now)` : monthName(r.month)));
  const stepDetails = steps.map((r) => `${plural(r.count, "new review")}${r.covered ? "" : " pulled"}`);

  /** From Numbers: the wall, filtered, from its first page. */
  const showOnWall = useCallback(
    (next: WallFilter) => {
      go({ filter: next, view: { tab: "wall", page: 1 } });
      setArrive((a) => ({ to: "wall", n: (a?.n ?? 0) + 1 }));
    },
    [go],
  );
  useEffect(() => {
    if (!arrive || arrive.to === "review") return;
    const target = document.getElementById(arrive.to === "wall" && view.tab === "wall" ? "review-wall" : "rv-top");
    target?.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
    // Once there: a reload of the same page doesn't move it again.
    setArrive(null);
  }, [arrive, view.tab]);

  const exportCsv = useCallback(() => {
    if (!current || !business) return;
    downloadCsv(
      `${current.name} reviews`,
      ["Date", "Stars", "Reviewer", "Local Guide", "Review", "Owner reply", "Reply date", "Review id"],
      list.map((r) => [r.at ?? "", r.rating ?? "", r.author ?? "", r.localGuide ? "yes" : "no", r.text ?? "", r.reply ?? "", r.replyAt ?? "", r.id]),
    );
  }, [current, business, list]);

  const wide = useWide(1100);
  const unanswered = useMemo(() => (current ? current.reviews.filter((r) => r.rating !== null && r.rating <= 2 && !r.reply).length : 0), [current]);
  const tabs: LocalTab<Tab>[] = [
    { key: "summary", label: "Summary", icon: LayoutDashboard, title: "Tiles, stars, reviews a month and rating by month" },
    { key: "months", label: "By month", icon: CalendarDays, title: "Every month's reviews and ratings, with both charts" },
    { key: "topics", label: "Topics", icon: Tags, title: "What happy and unhappy reviewers mention" },
    { key: "targets", label: "Targets", icon: Target, title: "5★ reviews needed, and months to pass each competitor" },
    { key: "competitors", label: "Competitors", icon: Swords, title: "Review counts over time, and the comparison" },
    { key: "reply", label: "Needs a reply", icon: MessageSquareWarning, count: unanswered, title: "Unhappy reviews nobody answered, with reply drafting" },
    // In a narrow window the bar has room for every tab only without the wall's count (it's on the wall itself).
    { key: "wall", label: "Review wall", icon: LayoutGrid, count: wide ? (current?.reviews.length ?? null) : null, title: `Every review${current ? ` (${count(current.reviews.length)})` : ""}, with filters, search and reply drafting` },
  ];

  if (!business) return <LocalWaiting id={id} loading={loading} />;

  const active = reply?.active ?? [];
  const last = reply?.last ?? null;
  const showPanel = pulling || (!!reply && !ownSet && !active.length && !sets.length);
  const subtitle = ownSet
    ? `${plural(ownSet.reviews.length, "review")} pulled${ownSet.pulledAt ? ` · newest pull ${dateOf(ownSet.pulledAt)}` : ""} · the numbers are free`
    : "Pull the business’s Google reviews once; every number here is then worked out from them for free.";

  return (
    <>
      <LocalShell
        business={business}
        title="Reviews"
        subtitle={subtitle}
        tabs={
          current ? (
            <LocalTabs
              tabs={tabs}
              value={view.tab}
              onChange={openTab}
              label="Review sections"
            />
          ) : undefined
        }
        actions={
          <>
            {sets.length > 1 && (
              <select
                className="rn-in rn-btn-sm h-7 w-auto max-w-[150px] min-[1100px]:max-w-[220px]"
                aria-label="Whose reviews"
                value={current?.cid}
                onChange={(e) => write(NO_FILTER, e.target.value === ownSet?.cid ? null : e.target.value)}
              >
                {sets.map((s) => (
                  <option key={s.cid} value={s.cid}>{s.own ? `Yours: ${s.name}` : s.name}</option>
                ))}
              </select>
            )}
            {!showPanel && (
              <Button size="sm" variant="primary" onClick={() => setPulling(true)}>
                <Download className="size-3.5" aria-hidden /> Get reviews
              </Button>
            )}
          </>
        }
      >
        <div id="rv-top" className="-mb-3 h-0 scroll-mt-0" />
        {active.length > 0 && <CollectingPin pulls={active} />}
        {problem && <Notice tone="bad">{problem}</Notice>}
        {active.map((p, i) => (
          <Collecting key={p.id} pull={p} first={i === 0} />
        ))}
        {last?.note && !active.length && <Notice>{`The last pull (${last.label}, ${dateOf(last.finishedAt ?? last.createdAt)}): ${last.note}`}</Notice>}
        {showPanel && reply && (
          <PullPanel
            business={business}
            sets={sets}
            candidates={reply.candidates}
            onStarted={() => {
              setPulling(false);
              setReveal(true);
              void reload();
            }}
            onClose={sets.length || active.length ? () => setPulling(false) : undefined}
          />
        )}
        {loadingReviews && !reply ? (
          <Busy>Loading the reviews…</Busy>
        ) : current ? (
          <div role="tabpanel" aria-label={tabs.find((t) => t.key === view.tab)?.label} className="flex flex-col gap-3">
            {view.tab === "wall" ? (
              <Wall
                set={current}
                list={list}
                filter={filter}
                onFilter={write}
                page={view.page}
                size={view.size}
                onPage={onPage}
                focus={arrive?.to === "review" && arrive.id ? { id: arrive.id, n: arrive.n } : null}
                kit={kit}
                drafted={draftedIds?.size ?? 0}
              />
            ) : current.reviews.length && monthly ? (
              <>
                {/* The tabs that move with the timeline start with its bar: one slim row, the scrubber as wide as the page. */}
                {TIMED.includes(view.tab) && steps.length > 0 && (
                  <div onKeyDown={tl.onKeyDown}>
                    <TimelineBar
                      tl={tl}
                      labels={stepLabels}
                      details={stepDetails}
                      label="Reviews month by month"
                      className="rounded-lg border border-line bg-panel px-3 py-1.5"
                      aside={tl.index < steps.length - 1 ? <Button size="sm" variant="quiet" onClick={() => tl.setIndex(steps.length - 1)}>Back to now</Button> : undefined}
                    />
                  </div>
                )}
              <NumbersPanel
                tab={view.tab}
                input={{ set: current, sets, now: at, rows: monthly, tl, extraWords: categoryWords }}
                kit={kit}
                onTab={openTab}
                onTopic={(topic) => showOnWall({ ...NO_FILTER, sort: filter.sort, topic })}
                onUnanswered={() => showOnWall({ ...NO_FILTER, stars: [2, 1], answered: "no" })}
                onPull={() => setPulling(true)}
                onYours={() => write(NO_FILTER, null)}
              />
              </>
            ) : (
              <Empty title="No reviews on Google">{`Google showed no reviews for ${current.name} when it was pulled.`}</Empty>
            )}
          </div>
        ) : !showPanel && !active.length ? (
          <Empty title="No reviews pulled yet" action={<Button variant="primary" onClick={() => setPulling(true)}>Get reviews</Button>}>
            Pull this business’s Google reviews to see its numbers and its review wall.
          </Empty>
        ) : null}
      </LocalShell>
      {/* No ready-made Ask AI question yet: sample mode's AI can't answer one about reviews (see the report). */}
      <PageTools onExport={current?.reviews.length ? exportCsv : undefined} exportLabel="Export the wall as CSV" />
    </>
  );
}
