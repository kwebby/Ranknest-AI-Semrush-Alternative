"use client";

/**
 * Profile overview: the week planner, the account's own latest posts, and what needs attention.
 *
 * The latest posts render as posts rather than a table, because the whole product promise is
 * "see it the way X shows it" — and reading your own timeline in the same shape you write into
 * is what makes the score and the preview feel like one tool. "What works" shows the same posts
 * by the hour they went out, with their table.
 *
 * Everything here reads what's already stored. Picking a day, an hour or a post only opens its
 * details; marking something published is the one thing that indexes, and it has its own button.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarDays, ChartScatter, FileText, Images, Sparkles, Video } from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import type { XDraft, XIdea } from "@/lib/x/types";
import { useXData } from "@/lib/x/useXData";
import { countOf, draftsOn, draftStage, fieldTime, postedAt, dayDate, formatOf, FORMATS, localHours, openingDay, weekOf, dayId, type UtcHour } from "./logic";
import { DayDetails, HourDetails } from "./PlannerDetails";
import { postItem } from "./rowItems";
import { pageOf, usePaid } from "./paid";
import { PaidWork } from "./PaidWork";
import { read } from "./send";
import { Card, Empty, Facts, InspectorHead, InspectorSection, Kpi, Kpis, LINK, SectionHead, timeAgo } from "./ui";
import { useChoice } from "./useChoice";
import { useXProfile } from "./useXProfile";
import { WeekCalendar } from "./WeekCalendar";
import { WhatWorks } from "./WhatWorks";
import { XPostPreview, XText } from "./XPostPreview";
import { profileHref, ProfilesLink, XShell, XWaiting } from "./XShell";

interface StoredPost {
  id: string; text: string; url: string; createdAt: string;
  likeCount: number | null; retweetCount: number | null; replyCount: number | null;
  viewCount: number | null; mediaKind: string; isRetweet?: boolean;
  /** Null when only the day is known. */
  hourUtc?: number | null;
}

/** What the details panel shows. */
type Picked =
  | { kind: "day"; day: string }
  | { kind: "slot"; day: string; hour: number }
  | { kind: "hour"; hour: number }
  | { kind: "post"; id: string };

const VIEWS: PageView<"week" | "works">[] = [
  { value: "week", label: "Week", icon: CalendarDays },
  { value: "works", label: "What works", icon: ChartScatter },
];

const shortDay = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function OverviewPage({ handle }: { handle: string }) {
  const router = useRouter();
  const narrow = useNarrow();
  const x = useXData();
  const { profile, owner, property, loading } = useXProfile(handle);
  const [drafts, setDrafts] = useState<XDraft[]>([]);
  const [posts, setPosts] = useState<StoredPost[]>([]);
  const [ideas, setIdeas] = useState<XIdea[]>([]);
  const [hourCurve, setHourCurve] = useState<UtcHour[]>([]);
  const [week, setWeek] = useState(() => new Date());
  const [pending, setPending] = useState(0);
  const [ready, setReady] = useState(false);
  // Where the panel starts, worked out once. Publishing reloads the drafts, and the day being
  // worked on must stay open, with what just happened and its way back.
  const [start, setStart] = useState<string | null>(null);
  const [view, setView] = useChoice("view", ["week", "works"] as const, "week");
  // Undefined until something is picked, null once the panel is closed.
  const [picked, setPicked] = useState<Picked | null | undefined>(undefined);

  const load = useCallback(async () => {
    const [d, p, i, idx, m] = await Promise.all([
      read<{ drafts?: XDraft[] }>(`/api/x/drafts?property=${encodeURIComponent(property)}`),
      read<{ posts?: StoredPost[] }>(`/api/x/posts?property=${encodeURIComponent(property)}&handle=${encodeURIComponent(handle)}&limit=12`),
      read<{ ideas?: XIdea[] }>(`/api/x/ideas?property=${encodeURIComponent(property)}`),
      read<{ summary?: { pending?: number } }>(`/api/x/indexation?property=${encodeURIComponent(property)}`),
      read<{ hourCurveUtc?: UtcHour[] }>(`/api/x/model`),
    ]);
    const list = d?.drafts ?? [];
    if (d) setDrafts(list);
    setStart((day) => day ?? openingDay(list, new Date()));
    if (p) setPosts((p.posts ?? []).filter((x) => !x.isRetweet));
    if (i) setIdeas(i.ideas ?? []);
    if (idx) setPending(idx.summary?.pending ?? 0);
    if (m) setHourCurve(m.hourCurveUtc ?? []);
    setReady(true);
  }, [property, handle]);

  // Marking something published pays to index it. The drafts change by themselves, so there's no result to use.
  const paid = usePaid(property, (job) => pageOf(job) === "overview", () => void load());
  const publishing = paid.jobs.filter((job) => job.state === "running").map((job) => job.place?.replace(/^publish /, "") ?? "");

  // Also when one ends, even if another window or an earlier visit asked for it.
  useEffect(() => { void load(); }, [load, publishing.length]);

  const hours = useMemo(() => localHours(hourCurve, -new Date().getTimezoneOffset()), [hourCurve]);

  if (!profile) return <XWaiting handle={handle} loading={loading} />;

  /** An empty slot opens the composer pre-set to that time — no empty row is written until
   *  the user actually saves something, so the calendar never fills with "Untitled". */
  function planAt(when: Date) {
    router.push(`${profileHref(handle, "compose")}?at=${encodeURIComponent(fieldTime(when))}`);
  }
  /** "Plan a post" for a whole day: a time on it that's free to change, an hour after its last one. */
  function planOn(day: string) {
    const last = draftsOn(drafts, day).at(-1);
    const when = dayDate(day);
    when.setHours(last ? Math.min(23, new Date(last.scheduledAt ?? last.postedAt ?? when).getHours() + 1) : 9);
    planAt(when);
  }

  const author = {
    name: owner?.displayName ?? profile.name,
    handle: profile.handle,
    avatarUrl: owner?.avatarUrl ?? null,
    verified: owner?.isVerified ?? false,
  };

  // Where the panel has its own column, it starts on what matters first.
  const best = posts.reduce<StoredPost | null>((top, p) => (top && (top.likeCount ?? 0) >= (p.likeCount ?? 0) ? top : p), null);
  const usual: Picked | null = narrow || !ready ? null : view === "week" ? (start ? { kind: "day", day: start } : null) : best ? { kind: "post", id: best.id } : null;
  const shown = picked === undefined ? usual : picked;
  const post = shown?.kind === "post" ? posts.find((p) => p.id === shown.id) : undefined;
  const close = () => setPicked(null);
  const changeView = (next: "week" | "works") => {
    setView(next);
    setPicked(undefined);
  };
  const changeWeek = (next: Date) => {
    setWeek(next);
    // A day that's no longer on screen shouldn't stay in the panel.
    const days = weekOf(next).map(dayId);
    if (shown && "day" in shown && !days.includes(shown.day)) {
      const first = days.find((d) => draftsOn(drafts, d).length);
      setPicked(first && !narrow ? { kind: "day", day: first } : null);
    }
  };

  const inspector = !shown ? null : shown.kind === "day" ? (
    <DayDetails
      key={shown.day}
      drafts={draftsOn(drafts, shown.day)}
      day={shown.day}
      property={property}
      author={author}
      onClose={close}
      onEdit={(d) => router.push(`${profileHref(handle, "compose")}?draft=${d.id}`)}
      onPlan={() => planOn(shown.day)}
      onChanged={() => {
        void load();
        paid.check();
      }}
      publishing={publishing}
    />
  ) : shown.kind === "slot" ? (
    <HourDetails
      day={shown.day}
      hour={shown.hour}
      stat={hours.find((h) => h.hour === shown.hour)}
      onClose={close}
      onPlan={() => {
        const when = dayDate(shown.day);
        when.setHours(shown.hour);
        planAt(when);
      }}
    />
  ) : shown.kind === "hour" ? (
    <HourDetails hour={shown.hour} stat={hours.find((h) => h.hour === shown.hour)} onClose={close} />
  ) : post ? (
    <>
      <InspectorHead
        kicker={
          <>
            <BrandIcon name="x" size={16} showTitle={false} /> X post, {FORMATS.find((f) => f.key === formatOf(post.mediaKind))?.label.toLowerCase()}
          </>
        }
        title={postedAt(post, true)}
        onClose={close}
      />
      <InspectorSection>
        <p className="text-[13px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <XText>{post.text}</XText>
        </p>
        <Facts
          two
          rows={[
            ["Likes", countOf(post.likeCount)],
            ["Reposts", countOf(post.retweetCount)],
            ["Replies", countOf(post.replyCount)],
            ["Views", countOf(post.viewCount)],
          ]}
        />
      </InspectorSection>
      <InspectorSection title="Actions">
        <RowActions item={() => postItem({ ...post, handle: profile.handle }, true)} alwaysVisible className="-ml-1.5" />
      </InspectorSection>
    </>
  ) : null;

  const stages = drafts.map(draftStage);
  const count = (stage: string) => stages.filter((s) => s === stage).length;
  const draftWords = [
    `${count("planned")} planned`,
    `${count("published")} published`,
    count("draft") ? `${count("draft")} no date` : "",
  ].filter(Boolean);

  const noPosts = (
    <Empty
      title={x?.on ? "No posts indexed" : "No posts with a date yet"}
      action={<Link href={profileHref(handle, "index")} className="rn-btn rn-btn-pri">Go to Index</Link>}
    >
      {x?.on
        ? "Index your account to teach the generator how you write."
        : "Posts you paste teach the generator how you write. Ones from a file with dates, such as the CSV X Analytics exports, show here too."}
    </Empty>
  );

  return (
    <>
      <PageTools views={VIEWS} view={view} onView={changeView} ask={`What should @${profile.handle} post on X this week?`} />
      <XShell profile={profile} owner={owner} inspector={inspector} inspectorLabel="Details">
        <PaidWork work={paid} />
        <Kpis label="Profile totals">
          <Kpi label="Followers" value={x?.on || owner?.followers ? (owner?.followers ?? 0).toLocaleString() : "—"}>
            {x?.on ? "Read from X, not typed in" : owner?.followers ? "Picks what your drafts are scored against" : <Link href={`${profileHref(handle, "settings")}?section=sources`} className={LINK}>Set it in Settings</Link>}
          </Kpi>
          <Kpi label="Recent posts" value={posts.length}>
            {posts.length > 0 ? `${shortDay(posts[posts.length - 1].createdAt)} to ${shortDay(posts[0].createdAt)}` : "None yet"}
          </Kpi>
          <Kpi label="Drafts" value={drafts.length}>{draftWords.join(", ")}</Kpi>
          <Kpi label="Open ideas" value={ideas.length}>
            {pending > 0 ? (
              <Link href={profileHref(handle, "index")} className={LINK}>
                {pending} to index
              </Link>
            ) : (
              "Nothing left to index"
            )}
          </Kpi>
        </Kpis>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            {([
              ["Write a post", FileText, "post"],
              ["Write a thread", Images, "thread"],
              ["Plan a video", Video, "video"],
            ] as const).map(([label, Icon, kind]) => (
              <Link key={label} href={`${profileHref(handle, "compose")}?mode=${kind}`} className="rn-btn">
                <Icon aria-hidden /> {label}
              </Link>
            ))}
            <Link href={profileHref(handle, "chat")} className="rn-btn rn-btn-pri">
              <Sparkles aria-hidden /> Ask the agent
            </Link>
          </div>
          <ProfilesLink />
        </div>

        {view === "works" ? (
          posts.length > 0 ? (
            <WhatWorks
              posts={posts}
              hours={hours}
              pickedPost={post?.id ?? null}
              pickedHour={shown?.kind === "hour" ? shown.hour : null}
              onPost={(id) => setPicked({ kind: "post", id })}
              onHour={(hour) => setPicked({ kind: "hour", hour })}
            />
          ) : (
            noPosts
          )
        ) : (
          <>
            <WeekCalendar
              week={week}
              drafts={drafts}
              hours={hours}
              ready={ready}
              picked={shown?.kind === "day" ? { day: shown.day } : shown?.kind === "slot" ? shown : null}
              onWeekChange={changeWeek}
              onSlot={(day, hour) => setPicked({ kind: "slot", day, hour })}
              onDay={(day) => setPicked({ kind: "day", day })}
              onPlan={planAt}
            />

            <section aria-label="Your latest posts" className="flex flex-col gap-2">
              <SectionHead
                title="Your latest posts"
                aside={
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-ink2">
                    <BrandIcon name="x" size={16} showTitle={false} />
                    {posts.length > 0 ? `newest ${timeAgo(posts[0]?.createdAt)}` : x?.on ? "nothing indexed yet" : "none with a date yet"}
                  </span>
                }
              />
              {posts.length === 0 ? (
                noPosts
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(min(340px,100%),1fr))] gap-3">
                  {posts.slice(0, 6).map((p) => (
                    <Card key={p.id} padded={false} className="px-3.5 pt-3 pb-1.5">
                      <XPostPreview
                        author={author}
                        text={p.text}
                        timestamp={timeAgo(p.createdAt)}
                        live={p.url}
                        stats={{
                          replies: p.replyCount, reposts: p.retweetCount,
                          likes: p.likeCount, views: p.viewCount,
                        }}
                        counts="words"
                        aside={<RowActions item={() => postItem({ ...p, handle: profile.handle }, true)} alwaysVisible className="-mr-1.5 ml-auto" />}
                      />
                    </Card>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </XShell>
    </>
  );
}
