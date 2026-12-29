"use client";

/**
 * Trackers: a table of what is being watched, and a live preview of what it is posting.
 *
 * Table on the left because trackers are a list of settings to scan and compare — cadence,
 * last run, kind — and a table is the honest shape for that. Cards on the right because the
 * thing being previewed is a post, and a post should look like a post.
 *
 * Previewing is a read and does NOT index: looking at an account should not silently write a
 * hundred rows into the brain and bill for embeddings.
 *
 * Everything here needs live X data (lib/x/data-provider). Without it there's no tab for this page,
 * and opening its address only says why.
 *
 * Each preview is a paid read of X, so only a Preview or Refresh button starts
 * one. Opening the page, picking a tracker and changing the view never do. The timeline only shows
 * previews that were already asked for, and they're gone when the page closes.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChartGantt, Eye, List, Plus, RefreshCw, Trash2 } from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { postsUsd, PREVIEW_POSTS, searchUsd, upToUsd, usdWords } from "@/lib/x/shapes";
import type { XTracker } from "@/lib/x/types";
import { useXData } from "@/lib/x/useXData";
import { countOf, timeSpan } from "./logic";
import { NoXData } from "./NoXData";
import { headline, postItem, trackerItem } from "./rowItems";
import {
  Busy, Button, Card, ConfirmDialog, Empty, Facts, Field, FOCUS, IconButton, inputClass, InspectorHead, InspectorSection, Notice, Pagination, Spinner, timeAgo,
} from "./ui";
import { pageOf, take, usePaid, type PaidView, type Result, type WithPaid } from "./paid";
import { PaidWork } from "./PaidWork";
import { XAvatar } from "./pictures";
import { read, remove, send } from "./send";
import { useChoice } from "./useChoice";
import { useDelete } from "./useDelete";
import { useXProfile } from "./useXProfile";
import { AuthorLink, ViewOnX } from "./XLinks";
import { XPostPreview, XText } from "./XPostPreview";
import { XShell, XWaiting } from "./XShell";

interface PreviewPost {
  id: string; handle: string; text: string; url: string; createdAt: string;
  likeCount: number | null; retweetCount: number | null; replyCount: number | null; viewCount: number | null;
  authorName?: string | null; avatarUrl?: string | null; verified?: boolean;
}

const INTERVALS = [
  { label: "Every 15 min", value: 15 },
  { label: "Hourly", value: 60 },
  { label: "Every 6 hours", value: 360 },
  { label: "Daily", value: 1440 },
  { label: "Weekly", value: 10080 },
];

const PAGE_SIZE = 8;

// Refresh sorts by how often it runs, not by its label ("Daily" vs "Hourly").
const TRACKER_SORT: SortColumns<XTracker> = {
  seq: (t) => t.seq,
  target: (t) => t.target,
  refresh: (t) => t.intervalMinutes,
  lastRun: (t) => t.lastRunAt,
};

const VIEWS: PageView<"list" | "timeline">[] = [
  { value: "list", label: "List", icon: List },
  { value: "timeline", label: "Timeline", icon: ChartGantt },
];

/** What a preview came back with: its posts, or why there are none. */
interface Preview {
  posts: PreviewPost[];
  note: string | null;
  /** Its paid job, and when it was read. The app keeps it, so coming back to the page shows it for free. */
  job: string | null;
  at: number | null;
  /** What was really read, in US dollars. */
  usd: number | null;
}
interface Read {
  posts?: PreviewPost[];
  usd?: number;
  /** Why there are none, when X says so itself. */
  message?: string;
}
const previewOf = (r: Read, job: string | null, at: number | null): Preview => {
  const posts = r.posts ?? [];
  return { posts, note: posts.length ? null : (r.message ?? "Nothing came back for this one."), job, at, usd: r.usd ?? null };
};

const nameOf = (t: Pick<XTracker, "kind" | "target">): string => (t.kind === "profile" ? `@${t.target}` : t.target);

/** A tracker's name. An account has the X logo; a topic is just words. */
function TrackerName({ tracker }: { tracker: XTracker }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {tracker.kind === "profile" && <BrandIcon name="x" size={16} showTitle={false} />}
      <span className="min-w-0 [overflow-wrap:anywhere]">{nameOf(tracker)}</span>
    </span>
  );
}

const refreshLabel = (minutes: number) => INTERVALS.find((i) => i.value === minutes)?.label ?? `Every ${minutes} min`;

export function TrackersPage({ handle }: { handle: string }) {
  const narrow = useNarrow();
  const x = useXData();
  const { profile, owner, property, loading } = useXProfile(handle);
  const [trackers, setTrackers] = useState<XTracker[]>([]);
  const [target, setTarget] = useState("");
  const [kind, setKind] = useState<"profile" | "topic">("topic");
  const [interval, setIntervalMinutes] = useState(1440);
  const [busy, setBusy] = useState<string | null>(null);
  // The tracker whose posts the list shows, and every preview that was asked for.
  const [selected, setSelected] = useState<XTracker | null>(null);
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [view, setView] = useChoice("view", ["list", "timeline"] as const, "list");
  // The timeline's details. Undefined until something is picked, null once closed.
  const [picked, setPicked] = useState<{ tracker: string; post?: string } | null | undefined>(undefined);
  const [page, setPage] = useState(0);
  // Why the last change wasn't made.
  const [problem, setProblem] = useState<string | null>(null);
  const sort = useTableSort(trackers, TRACKER_SORT, { onSort: () => setPage(0) });

  const load = useCallback(async () => {
    const j = await read<{ trackers?: XTracker[] }>(`/api/x/trackers?property=${encodeURIComponent(property)}`);
    if (j) setTrackers(j.trackers ?? []);
  }, [property]);

  useEffect(() => { void load(); }, [load]);

  const deletion = useDelete<XTracker>(async (t) => {
    const reason = await remove(`/api/x/trackers?id=${t.id}`);
    if (reason) return reason;
    if (selected?.id === t.id) setSelected(null);
    if (picked?.tracker === t.id) setPicked(undefined);
    const kept = previews[t.id]?.job;
    if (kept) void take(property, kept);
    setPreviews((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== t.id)));
    setTrackers((all) => all.filter((x) => x.id !== t.id));
    void load();
    return null;
  });

  async function add() {
    if (!target.trim()) return;
    setBusy("add");
    try {
      const r = await send("POST", "/api/x/trackers", { property, kind, target: target.trim(), intervalMinutes: interval });
      setProblem(r.reason && `That tracker wasn't added. ${r.reason}`);
      if (r.ok) setTarget("");
      await load();
    } finally { setBusy(null); }
  }

  async function patch(t: XTracker, changes: Partial<XTracker>) {
    const r = await send("POST", "/api/x/trackers", {
      property, kind: t.kind, target: t.target,
      enabled: changes.enabled ?? t.enabled,
      intervalMinutes: changes.intervalMinutes ?? t.intervalMinutes,
    });
    setProblem(r.reason && `${nameOf(t)} wasn't changed. ${r.reason}`);
    await load();
  }

  // Previews are only shown, so the app keeps each one until Refresh, or until its tracker goes.
  const paid = usePaid(property, (job) => pageOf(job) === "trackers", (job: PaidView, r: Result) => {
    const id = /^tracker (\S+)$/.exec(job.place ?? "")?.[1];
    if (id) setPreviews((all) => ((all[id]?.at ?? 0) > (job.endedAt ?? 0) ? all : { ...all, [id]: previewOf(r as Read, job.id, job.endedAt) }));
  });
  const beingRead = (t: XTracker) => paid.jobs.some((job) => job.state === "running" && job.place === `tracker ${t.id}`);
  const fetching = (t: XTracker) => busy === `preview:${t.id}` || beingRead(t);

  /**
   * A paid read. Only a Preview or Refresh button may call this, and only Refresh (`again`) pays for one
   * that's already here.
   */
  async function runPreview(t: XTracker, again = false) {
    if (busy || beingRead(t)) return;
    setSelected(t);
    const had = previews[t.id];
    if (!again && had?.job) return;
    setBusy(`preview:${t.id}`);
    // The app stops giving the old one. It's still shown here until the new one arrives.
    if (had?.job) await take(property, had.job);
    const qs = t.kind === "profile" ? `handle=${encodeURIComponent(t.target)}` : `topic=${encodeURIComponent(t.target)}`;
    const r = await send<WithPaid<Read>>("GET", `/api/x/preview?property=${encodeURIComponent(property)}&${qs}&limit=${PREVIEW_POSTS}`, undefined, `tracker ${t.id}`);
    if (r.ok) setPreviews((all) => ({ ...all, [t.id]: previewOf(r.data, r.data.paid?.id ?? null, r.data.paid?.at ?? Date.now()) }));
    else {
      const why = `${r.reason}${r.status === 0 ? " If the posts were read, they'll be here when RanknestAI answers." : ""}`;
      setPreviews((all) => ({ ...all, [t.id]: { posts: all[t.id]?.posts ?? [], note: why, job: null, at: all[t.id]?.at ?? null, usd: all[t.id]?.usd ?? null } }));
    }
    setBusy(null);
    paid.check();
  }

  // Until one is picked, the one being read, or else the newest that was read.
  const latest = useMemo(
    () => trackers.filter((t) => previews[t.id]).sort((a, b) => (previews[b.id].at ?? 0) - (previews[a.id].at ?? 0))[0] ?? null,
    [trackers, previews],
  );
  const chosen = selected ?? trackers.find(beingRead) ?? latest;

  // Under the list, the posts may be out of view when they arrive.
  const panel = useRef<HTMLElement>(null);
  const arrived = selected ? previews[selected.id] : undefined;
  useEffect(() => {
    if (narrow && arrived) panel.current?.scrollIntoView({ block: "start" });
  }, [narrow, arrived]);

  // Every post from the previews asked for, newest first.
  const feed = useMemo(
    () =>
      trackers
        .flatMap((t) => (previews[t.id]?.posts ?? []).map((post) => ({ tracker: t, post, at: Date.parse(post.createdAt) })))
        .filter((x) => Number.isFinite(x.at))
        .map((x) => ({ ...x, isNew: !!x.tracker.lastRunAt && x.at > Date.parse(x.tracker.lastRunAt) }))
        .sort((a, b) => b.at - a.at),
    [trackers, previews],
  );

  if (!profile) return <XWaiting handle={handle} loading={loading} />;
  if (!x?.on) {
    return (
      <XShell profile={profile} owner={owner} title="Trackers" subtitle="Watch accounts and topics.">
        {x ? <NoXData off={x} /> : <Busy>Loading…</Busy>}
      </XShell>
    );
  }

  const shown = sort.rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const current = chosen ? previews[chosen.id] : undefined;

  /** Somebody else's post, unless the tracker happens to watch this profile's own account. */
  const actionsFor = (p: PreviewPost) => () => postItem(p, p.handle.replace(/^@/, "").toLowerCase() === profile.handle.toLowerCase());
  const previewButton = (t: XTracker, className = "") => (
    <Button size="sm" className={className} onClick={() => void runPreview(t)} disabled={!!busy || fetching(t)}>
      {fetching(t) ? <Spinner /> : <Eye aria-hidden />}
      Preview
    </Button>
  );

  /* ---------------------------------------------------------------- list */

  // Side by side, each scrolling by itself. In a small window the posts go under the list, so the
  // Preview buttons don't end up off its side.
  const list = (
    <div className={narrow ? "flex flex-col gap-4" : "flex min-h-0 flex-1 gap-4 overflow-x-auto px-4"}>
      <div className={`flex flex-col gap-2 *:shrink-0 ${narrow ? "" : "min-w-[400px] flex-[1.8_1_0] overflow-y-auto pb-(--tools-room)"}`}>
        {trackers.length === 0 ? (
          <Empty title="No trackers yet">Add an account or a topic above to start watching it.</Empty>
        ) : (
          <Card as="section" padded={false} aria-label="Trackers" className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="rn-tbl">
                <thead>
                  <tr>
                    <SortableTh sort={sort} col="seq">
                      <span aria-hidden>#</span>
                      <span className="sr-only">Number</span>
                    </SortableTh>
                    <SortableTh sort={sort} col="target">Target</SortableTh>
                    <SortableTh sort={sort} col="refresh">Refresh</SortableTh>
                    <SortableTh sort={sort} col="lastRun">Last run</SortableTh>
                    <th scope="col" className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((t) => (
                    <tr key={t.id} className={`group ${chosen?.id === t.id ? "[&>td]:!bg-tint" : ""}`}>
                      <td className="text-ink3 tabular-nums">{t.seq}</td>
                      <td className="min-w-[196px]">
                        <span className="flex flex-col items-start gap-1 font-medium">
                          <TrackerName tracker={t} />
                          <span className="rn-tag font-normal">{t.kind}</span>
                        </span>
                      </td>
                      <td>
                        <select
                          value={t.intervalMinutes}
                          aria-label={`Refresh ${nameOf(t)}`}
                          onChange={(e) => void patch(t, { intervalMinutes: Number(e.target.value) })}
                          className={`${inputClass} !w-[128px]`}
                        >
                          {INTERVALS.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
                        </select>
                      </td>
                      <td className="whitespace-nowrap text-ink2">{timeAgo(t.lastRunAt)}</td>
                      <td>
                        <div className="flex items-center justify-end gap-0.5">
                          <RowActions item={() => trackerItem(t, refreshLabel(t.intervalMinutes))} />
                          {previewButton(t)}
                          <IconButton label={`Delete tracker ${t.target}`} onClick={() => deletion.ask(t)}>
                            <Trash2 aria-hidden />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
        <Pagination page={page} pageSize={PAGE_SIZE} total={trackers.length} onPage={setPage} />
      </div>

      <section ref={panel} aria-label="Preview" className={`flex scroll-mt-3 flex-col gap-2 text-xs ${narrow ? "" : "min-w-[290px] flex-[1_1_0]"}`}>
        <div className="flex min-h-8 shrink-0 items-center justify-between gap-2">
          <h2 className="min-w-0 text-[13px] leading-5 font-semibold">{chosen ? <TrackerName tracker={chosen} /> : "Preview"}</h2>
          {chosen && (
            <Button size="sm" onClick={() => void runPreview(chosen, true)} disabled={!!busy || fetching(chosen)}>
              <RefreshCw aria-hidden /> Refresh
            </Button>
          )}
        </div>
        <div className={`flex flex-col gap-3 *:shrink-0 ${narrow ? "" : "min-h-0 flex-1 overflow-y-auto pb-(--tools-room)"}`}>
          {current?.note && <Notice>{current.note}</Notice>}
          {chosen && !fetching(chosen) && current?.at && current.posts.length > 0 && (
            <p className="text-[11px] leading-4 text-ink2">Data from X, read {timeAgo(new Date(current.at).toISOString())}{current.usd ? ` for ${usdWords(current.usd)}` : ""}. Only Refresh reads X again.</p>
          )}
          {!chosen ? (
            <Empty title="Pick a tracker">Preview shows the latest posts without indexing them.</Empty>
          ) : fetching(chosen) ? (
            <Busy>Fetching…</Busy>
          ) : (
            (current?.posts ?? []).map((p) => (
              <Card key={p.id} padded={false} className="px-3.5 pt-3 pb-1.5">
                <XPostPreview
                  author={{
                    name: p.authorName ?? p.handle,
                    handle: p.handle,
                    avatarUrl: p.avatarUrl ?? null,
                    verified: !!p.verified,
                  }}
                  text={p.text}
                  timestamp={timeAgo(p.createdAt)}
                  live={p.url}
                  stats={{
                    replies: p.replyCount, reposts: p.retweetCount,
                    likes: p.likeCount, views: p.viewCount,
                  }}
                  counts="words"
                  aside={<RowActions item={actionsFor(p)} alwaysVisible className="-mr-1.5 ml-auto" />}
                />
              </Card>
            ))
          )}
        </div>
      </section>
    </div>
  );

  /* ---------------------------------------------------------------- timeline */

  const now = Date.now();
  const span = timeSpan(feed.map((x) => x.at), now);
  const atX = (t: number) => (span ? Math.min(100, Math.max(0, ((t - span.from) / (span.to - span.from)) * 100)) : 0);
  const most = Math.max(1, ...feed.map((f) => f.post.likeCount ?? 0));
  const tick = (t: number) =>
    new Date(t).toLocaleString(
      undefined,
      span && span.to - span.from < 3 * 86_400_000
        ? { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
        : { month: "short", day: "numeric" },
    );
  const open = view !== "timeline" ? null : picked === undefined ? (narrow || !trackers[0] ? null : { tracker: trackers[0].id, post: undefined }) : picked;
  const openTracker = open ? (trackers.find((t) => t.id === open.tracker) ?? null) : null;
  const openPost = open?.post ? (feed.find((x) => x.post.id === open.post && x.tracker.id === open.tracker) ?? null) : null;
  const fresh = feed.filter((x) => x.isNew).length;

  const timeline =
    trackers.length === 0 ? (
      <Empty title="No trackers yet">Add an account or a topic above to start watching it.</Empty>
    ) : (
      <>
        <Card as="section" padded={false} aria-labelledby="x-time" className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-line px-4 py-2.5">
            <h2 id="x-time" className="font-semibold">
              {fresh} {fresh === 1 ? "new post" : "new posts"} since the last runs
            </h2>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink2">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-3 rounded-full bg-acc" /> New since the last run
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-3 rounded-full border-2 border-s1" /> Older
              </span>
              <span>Bigger: more likes</span>
            </div>
          </div>
          <div className="overflow-x-auto">
            <div className="min-w-[600px]">
              {trackers.map((t) => {
                const mine = feed.filter((x) => x.tracker.id === t.id);
                const preview = previews[t.id];
                const ran = t.lastRunAt ? Date.parse(t.lastRunAt) : null;
                return (
                  <div key={t.id} className="grid grid-cols-[200px_minmax(0,1fr)] border-b border-line">
                    <div className="min-w-0 py-2 pr-2 pl-4">
                      <button
                        type="button"
                        aria-pressed={!openPost && openTracker?.id === t.id}
                        onClick={() => setPicked({ tracker: t.id })}
                        className={`max-w-full cursor-pointer rounded-sm text-left font-medium hover:text-acc-ink aria-pressed:text-acc-ink ${FOCUS}`}
                      >
                        <TrackerName tracker={t} />
                      </button>
                      <p className="text-[11px] text-ink3">{t.lastRunAt ? `Last run ${timeAgo(t.lastRunAt)}` : "Never run"}</p>
                    </div>
                    <div className="relative mx-4 min-h-14">
                      <span aria-hidden className="absolute inset-y-0 left-1/2 w-px bg-line" />
                      {ran !== null && span && ran >= span.from && (
                        <span aria-hidden title="Last run" className="absolute inset-y-1.5 border-l border-dashed border-ink3" style={{ left: `${atX(ran)}%` }} />
                      )}
                      {fetching(t) ? (
                        <span role="status" className="absolute top-5 left-2 inline-flex items-center gap-1.5 text-[11px] text-ink2">
                          <Spinner className="size-3" /> Fetching…
                        </span>
                      ) : !preview ? (
                        <Button size="sm" className="absolute top-3.5 left-2" onClick={() => void runPreview(t)} disabled={!!busy || fetching(t)}>
                          Preview to see its posts
                        </Button>
                      ) : (
                        preview.note && <span className="absolute top-5 left-2 text-[11px] text-ink2">{preview.note}</span>
                      )}
                      {mine.map((x) => {
                        const on = openPost?.post.id === x.post.id && openPost.tracker.id === t.id;
                        const size = Math.round(10 + Math.sqrt((x.post.likeCount ?? 0) / most) * 18);
                        const words = `@${x.post.handle.replace(/^@/, "")}, ${timeAgo(x.post.createdAt)}${x.post.likeCount === null ? "" : `, ${x.post.likeCount.toLocaleString()} likes`}${x.isNew ? ", new since the last run" : ""}`;
                        return (
                          <button
                            key={x.post.id}
                            type="button"
                            aria-pressed={on}
                            aria-label={words}
                            title={words}
                            onClick={() => setPicked({ tracker: t.id, post: x.post.id })}
                            className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full border-2 hover:z-10 focus-visible:z-10 ${x.isNew ? "border-acc bg-acc" : "border-s1 bg-panel"} ${on ? "z-10 ring-2 ring-ink" : ""} ${FOCUS}`}
                            style={{ left: `${atX(x.at)}%`, width: size, height: size }}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              <div className="grid grid-cols-[200px_minmax(0,1fr)] text-[11px] text-ink3">
                <span className="py-2 pl-4">Dashed line: last run</span>
                <span aria-hidden className="flex justify-between gap-2 px-4 py-2 tabular-nums">
                  {span && [0, 0.25, 0.5, 0.75, 1].map((f) => <span key={f}>{tick(span.from + (span.to - span.from) * f)}</span>)}
                </span>
              </div>
            </div>
          </div>
        </Card>

        <Card as="section" padded={false} aria-labelledby="x-newest" className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
            <h2 id="x-newest" className="font-semibold">Newest first</h2>
            <span className="text-[11px] text-ink2">
              {feed.length} {feed.length === 1 ? "post" : "posts"} from previewed trackers
            </span>
          </div>
          {feed.length === 0 ? (
            <p className="px-4 py-6 text-center text-ink2">Preview a tracker to see its latest posts here. Nothing is indexed.</p>
          ) : (
            <ol className="divide-y divide-line">
              {feed.map((x) => {
                const on = openPost?.post.id === x.post.id && openPost.tracker.id === x.tracker.id;
                const when = new Date(x.at);
                return (
                  <li key={`${x.tracker.id}-${x.post.id}`}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => setPicked({ tracker: x.tracker.id, post: x.post.id })}
                      className={`flex w-full cursor-pointer items-start gap-3 px-4 py-2.5 text-left hover:bg-raise focus-visible:-outline-offset-2 ${on ? "bg-tint" : ""} ${FOCUS}`}
                    >
                      <span className="flex w-[76px] shrink-0 flex-col tabular-nums">
                        <span className="font-medium">{when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</span>
                        <span className="text-[11px] text-ink3">{when.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</span>
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="text-[13px] leading-5 [overflow-wrap:anywhere]">
                          <XText>{headline(x.post.text, 160)}</XText>
                        </span>
                        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink2 tabular-nums">
                          <span className="inline-flex items-center gap-1.5">
                            <BrandIcon name="x" size={16} showTitle={false} /> @{x.post.handle.replace(/^@/, "")}
                          </span>
                          <span>{x.tracker.kind === "profile" ? "Profile" : x.tracker.target}</span>
                          {x.post.likeCount !== null && <span>{x.post.likeCount.toLocaleString()} likes</span>}
                        </span>
                      </span>
                      {x.isNew && <StatusMark tone="ok">New</StatusMark>}
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </Card>
      </>
    );

  const inspector = openPost ? (
    <>
      <InspectorHead
        kicker={`X post, from ${nameOf(openPost.tracker)}`}
        title={
          <span className="inline-flex items-center gap-1.5">
            <XAvatar src={openPost.post.avatarUrl} name={openPost.post.authorName ?? openPost.post.handle} size={20} />
            <AuthorLink handle={openPost.post.handle}>
              {openPost.post.authorName ? `${openPost.post.authorName} ` : ""}@{openPost.post.handle.replace(/^@/, "")}
            </AuthorLink>
          </span>
        }
        onClose={() => setPicked(null)}
      />
      <InspectorSection>
        <p className="text-[13px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <XText>{openPost.post.text}</XText>
        </p>
        <Facts
          two
          rows={[
            ["Likes", countOf(openPost.post.likeCount)],
            ["Reposts", countOf(openPost.post.retweetCount)],
            ["Replies", countOf(openPost.post.replyCount)],
            ["Views", countOf(openPost.post.viewCount)],
          ]}
        />
        <p className="text-[11px] text-ink2">
          <a href={openPost.post.url} target="_blank" rel="noopener noreferrer" className={`hover:underline ${FOCUS}`}>
          {new Date(openPost.at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
          </a>
        </p>
        <ViewOnX url={openPost.post.url} />
        <RowActions item={actionsFor(openPost.post)} alwaysVisible className="-ml-1.5" />
        <p className="text-[11px] leading-4 text-ink2">Looking at a post doesn&apos;t add it to your index.</p>
      </InspectorSection>
    </>
  ) : openTracker ? (
    <>
      <InspectorHead
        kicker={openTracker.kind === "profile" ? "Profile tracker" : "Topic tracker"}
        title={<TrackerName tracker={openTracker} />}
        onClose={() => setPicked(null)}
      />
      <InspectorSection>
        <Facts
          rows={[
            ["Number", `#${openTracker.seq}`],
            ["Used for ideas", openTracker.enabled ? "On" : "Off"],
            ["Refresh", refreshLabel(openTracker.intervalMinutes)],
            ["Last run", timeAgo(openTracker.lastRunAt)],
            ["Preview", previews[openTracker.id] ? `${previews[openTracker.id].posts.length} posts` : "Not read yet"],
          ]}
        />
        <Button variant="primary" onClick={() => void runPreview(openTracker)} disabled={!!busy}>
          {fetching(openTracker) ? <Spinner /> : <Eye aria-hidden />} Preview
        </Button>
        <Button onClick={() => deletion.ask(openTracker)}>
          <Trash2 aria-hidden /> Stop tracking
        </Button>
        <RowActions item={() => trackerItem(openTracker, refreshLabel(openTracker.intervalMinutes))} alwaysVisible className="-ml-1.5" />
      </InspectorSection>
    </>
  ) : null;

  const flush = view === "list" && !narrow;
  return (
    <>
      <PageTools views={VIEWS} view={view} onView={setView} ask={`What should @${profile.handle} track on X to find better post ideas?`} />
      <XShell
        profile={profile}
        owner={owner}
        title="Trackers"
        subtitle="Watch accounts and topics. Previewing reads live and never indexes."
        flush={flush}
        inspector={inspector}
        inspectorLabel="Details"
        actions={
          <p className="text-[11px] leading-4 text-ink2">
            A preview reads {PREVIEW_POSTS} posts through <SiteIcon site={x.site} size={14} className="mr-1" />
            {x.label}: {upToUsd(postsUsd(x, PREVIEW_POSTS))} for an account, {upToUsd(searchUsd(x, PREVIEW_POSTS))} for a topic.
            {x.searchDays ? ` A topic covers the last ${x.searchDays} days.` : ""}
          </p>
        }
      >
        <div className={flush ? "!shrink-0 px-4 pb-3" : ""}>
          <Card as="section" padded={false} aria-label="Add a tracker" className="px-4 py-3">
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Kind" className="flex-[0_1_120px]">
                <select value={kind} onChange={(e) => setKind(e.target.value as "profile" | "topic")} className={inputClass}>
                  <option value="topic">Topic</option>
                  <option value="profile">Profile</option>
                </select>
              </Field>
              <Field label={kind === "topic" ? "Keyword or hashtag" : "Handle"} className="min-w-0 flex-[1_1_200px]">
                <span className="relative block">
                  {kind === "profile" && (
                    <span className="pointer-events-none absolute top-2 left-2.5 flex">
                      <BrandIcon name="x" size={16} showTitle={false} />
                    </span>
                  )}
                  <input
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && void add()}
                    placeholder={kind === "topic" ? "winter hiking" : "@example_peakgear"}
                    className={`${inputClass} ${kind === "profile" ? "pl-9" : ""}`}
                  />
                </span>
              </Field>
              <Field label="Refresh" className="flex-[0_1_150px]">
                <select value={interval} onChange={(e) => setIntervalMinutes(Number(e.target.value))} className={inputClass}>
                  {INTERVALS.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
                </select>
              </Field>
              <Button variant="primary" onClick={() => void add()} disabled={!target.trim() || !!busy}>
                {busy === "add" ? <Spinner /> : <Plus aria-hidden />} Add
              </Button>
            </div>
            <p className="mt-2 text-[11px] leading-4 text-ink2">
              Refreshes run while RanknestAI is running, so a cadence is a rhythm, not a guarantee.
            </p>
            {problem && (
              <div className="mt-2">
                <Notice tone="bad">{problem}</Notice>
              </div>
            )}
            {/* A tracker being read says so itself. */}
            <div className="not-empty:mt-2">
              <PaidWork work={paid} jobs={paid.jobs.filter((job) => job.state !== "running" || !trackers.some((t) => job.place === `tracker ${t.id}`))} />
            </div>
          </Card>
        </div>
        {view === "list" ? list : timeline}
      </XShell>

      {deletion.item && (
        <ConfirmDialog
          title={`Stop tracking ${nameOf(deletion.item)}?`}
          detail="Ideas will stop drawing on it. Nothing already indexed is removed."
          confirmLabel="Stop tracking"
          busy={deletion.busy}
          onCancel={deletion.cancel}
          onConfirm={() => void deletion.confirm()}
        >
          {deletion.problem && <Notice tone="bad">{deletion.problem}</Notice>}
        </ConfirmDialog>
      )}
    </>
  );
}
