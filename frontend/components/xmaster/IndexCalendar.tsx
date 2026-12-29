"use client";

/**
 * The index by date: how far back each account's posts go, and which days they cover.
 *
 * It reads posts that are already stored (GET /api/x/posts), and only while it's on screen. It
 * never asks X for anything.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { dayDate, dayId, monthDays, monthsTo, postsByDay, reachBack, shade, type IndexedPost } from "./logic";
import { longDay } from "./PlannerDetails";
import { headline } from "./rowItems";
import { Busy, Card, Empty, Facts, FOCUS, IconButton, InspectorHead, InspectorSection } from "./ui";
import { AuthorLink, ViewOnX } from "./XLinks";

/** The most the route sends back. */
const LIMIT = 500;
const SHADES = ["var(--h0)", "var(--h1)", "var(--h2)", "var(--h3)", "var(--h4)"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const bare = (h: string): string => h.replace(/^@/, "").toLowerCase();
const monthName = (m: string, long = false): string =>
  dayDate(`${m}-01`).toLocaleDateString(undefined, long ? { month: "long", year: "numeric" } : { month: "short" });
const some = (n: number): string => `${n.toLocaleString()} ${n === 1 ? "post" : "posts"}`;

/** `live`: accounts can be read from X here. */
export function useIndexCalendar({ property, handles, shown, live }: { property: string; handles: readonly string[]; shown: boolean; live: boolean }): {
  body: ReactNode;
  inspector: ReactNode;
  reload: () => void;
} {
  const [posts, setPosts] = useState<IndexedPost[] | null>(null);
  const [who, setWho] = useState<string | null>(null);
  const [month, setMonth] = useState<string | null>(null);
  // Undefined until a day is picked, null once the panel is closed.
  const [day, setDay] = useState<string | null | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const j = await fetch(`/api/x/posts?property=${encodeURIComponent(property)}&limit=${LIMIT}`, { cache: "no-store" }).then((r) => r.json());
      setPosts(j.posts ?? []);
    } catch {
      setPosts([]);
    }
  }, [property]);

  useEffect(() => {
    if (shown) void load();
  }, [shown, load]);

  const all = useMemo(() => posts ?? [], [posts]);
  const now = new Date();
  const today = dayId(now);
  const scope = useMemo(() => (who ? all.filter((p) => bare(p.handle) === bare(who)) : all), [all, who]);
  const perDay = useMemo(() => postsByDay(scope), [scope]);
  const everyDay = useMemo(() => postsByDay(all), [all]);
  const months = monthsTo(everyDay.keys(), now);
  const perMonth = months.map((m) => [...perDay].reduce((n, [d, list]) => (d.startsWith(m) ? n + list.length : n), 0));
  // Opens on the busier of the last two months, so the first days of a month don't start it nearly empty.
  const newest = months.length - 1;
  const at = month && months.includes(month) ? months.indexOf(month) : newest > 0 && perMonth[newest - 1] > perMonth[newest] ? newest - 1 : newest;
  const current = months[at];
  const tallest = Math.max(1, ...perMonth);
  const busiest = Math.max(1, ...[...perDay.values()].map((list) => list.length));
  const { lead, days } = monthDays(current);
  const rows = reachBack(all, handles, now);

  if (!shown) return { body: null, inspector: null, reload: () => undefined };
  const reload = () => void load();
  if (posts === null) return { body: <Busy>Loading…</Busy>, inspector: null, reload };
  if (!posts.length) {
    const how = live ? "Index an account and its posts appear here, day by day." : "Posts from a file with dates appear here, day by day. Add one under Your own posts.";
    return { body: <Empty title={live ? "No posts indexed" : "No posts with a date yet"}>{how}</Empty>, inspector: null, reload };
  }

  const body = (
    <>
      {rows.length > 0 && (
        <Card as="section" aria-labelledby="x-reach" className="flex flex-col gap-2.5">
          <h2 id="x-reach" className="font-semibold">
            How far back each account goes
          </h2>
          {rows.map((r) => {
            const words = `${some(r.posts)}, back to ${dayDate(r.from).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
            return (
              <div key={r.handle} className="grid grid-cols-[minmax(0,200px)_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5">
                <span className="inline-flex min-w-0 items-center gap-1.5" title={r.handle}>
                  <BrandIcon name="x" size={16} showTitle={false} />
                  <span className="truncate">{r.handle}</span>
                </span>
                <div role="img" aria-label={`${r.handle}: ${words}`} title={words} className="relative h-[22px] rounded bg-raise">
                  <span className="absolute inset-y-1 right-0 rounded-[3px] bg-s1" style={{ width: `${Math.max(0.5, r.share * 100)}%` }} />
                </div>
                <span />
                <span className="text-[11px] text-ink2 tabular-nums">{words}</span>
              </div>
            );
          })}
          <p className="text-[11px] leading-4 text-ink2">
            {live ? "A run reads the latest 25, 50 or 100 posts, so busy accounts cover fewer weeks." : "This is as far back as the posts you added go."}
            {posts.length >= LIMIT && ` This shows the newest ${LIMIT} stored posts.`}
          </p>
        </Card>
      )}

      <Card as="section" aria-label="Posts per day" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <IconButton label="Previous month" disabled={at === 0} onClick={() => setMonth(months[at - 1])}>
              <ChevronLeft aria-hidden />
            </IconButton>
            <h2 className="min-w-28 text-center font-semibold">{monthName(current, true)}</h2>
            <IconButton label="Next month" disabled={at === months.length - 1} onClick={() => setMonth(months[at + 1])}>
              <ChevronRight aria-hidden />
            </IconButton>
          </div>
          <div role="group" aria-label="Account" className="flex flex-wrap gap-1.5">
            <button type="button" aria-pressed={!who} onClick={() => setWho(null)} className="rn-chip">
              All accounts
            </button>
            {rows.map((r) => (
              <button key={r.handle} type="button" aria-pressed={who === r.handle} onClick={() => setWho(r.handle)} className="rn-chip">
                {r.handle}
              </button>
            ))}
          </div>
        </div>

        {months.length > 1 && (
          <div role="group" aria-label="Months" className="flex gap-1.5 overflow-x-auto p-px">
            {months.map((m, i) => (
              <button
                key={m}
                type="button"
                aria-pressed={i === at}
                aria-label={`${monthName(m, true)}, ${some(perMonth[i])}`}
                title={`${monthName(m, true)}: ${some(perMonth[i])}`}
                onClick={() => setMonth(m)}
                className={`flex max-w-28 min-w-11 flex-1 cursor-pointer flex-col items-center justify-end gap-1 rounded-md border px-0.5 py-1 hover:bg-raise ${i === at ? "border-acc" : "border-transparent"} focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc`}
              >
                <span className="text-[11px] text-ink2 tabular-nums">{perMonth[i]}</span>
                <span aria-hidden className="w-[70%] rounded-t-[3px] bg-s1" style={{ height: Math.max(2, Math.round((perMonth[i] / tallest) * 44)) }} />
                <span className="text-[11px]">{monthName(m)}</span>
              </button>
            ))}
          </div>
        )}

        <div className="overflow-x-auto p-px">
          <div className="grid min-w-[500px] grid-cols-7 gap-1.5">
            {WEEKDAYS.map((w) => (
              <span key={w} aria-hidden className="text-[11px] text-ink3">
                {w}
              </span>
            ))}
            {days.map((d, i) => {
              const n = perDay.get(d)?.length ?? 0;
              const level = shade(n, busiest);
              const on = day === d;
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={on}
                  aria-label={`${longDay(d)}: ${some(n)}`}
                  title={some(n)}
                  disabled={d > today}
                  onClick={() => setDay(d)}
                  className={`flex min-h-[52px] cursor-pointer flex-col justify-between rounded-md border-2 px-2 py-1.5 text-left tabular-nums disabled:cursor-default disabled:opacity-50 ${on ? "border-ink" : "border-transparent"} ${level > 2 ? "text-on-acc" : "text-ink"} ${FOCUS}`}
                  style={{ background: SHADES[level], gridColumnStart: i === 0 ? lead + 1 : undefined }}
                >
                  <span className="text-[11px]">{i + 1}</span>
                  <span className="text-sm font-semibold">{n || ""}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink2">
          <span className="inline-flex items-center gap-1.5">
            Fewer
            {SHADES.map((s) => (
              <span key={s} aria-hidden className="h-3 w-[18px] rounded-sm border border-line" style={{ background: s }} />
            ))}
            More
          </span>
          <span className="tabular-nums">{some(perMonth[at])} this month</span>
        </div>
      </Card>
    </>
  );

  // The chosen account's posts, like the calendar beside it.
  const here = day ? (perDay.get(day) ?? []) : [];
  const inspector = day ? (
    <>
      <InspectorHead kicker="Day" title={longDay(day)} onClose={() => setDay(null)} />
      <InspectorSection>
        <Facts rows={rows.filter((r) => !who || r.handle === who).map((r) => [r.handle, here.filter((p) => bare(p.handle) === bare(r.handle)).length] as const)} />
        {here.length === 0 && <p className="text-[11px] text-ink2">None of the indexed posts are from this day.</p>}
      </InspectorSection>
      {here.length > 0 && (
        <InspectorSection title="Posts that day">
          <ul className="flex flex-col gap-1.5">
            {here.map((p) => (
              <li key={p.id} className="flex flex-col gap-0.5 rounded-md bg-raise px-2.5 py-2">
                <span className="[overflow-wrap:anywhere]">{headline(p.text, 120)}</span>
                <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-ink2">
                  <BrandIcon name="x" size={16} showTitle={false} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <AuthorLink handle={p.handle}>@{p.handle.replace(/^@/, "")}</AuthorLink>
                    {p.isRetweet ? ", repost, not in the brain" : ""}
                  </span>
                </span>
                <ViewOnX url={p.url} />
              </li>
            ))}
          </ul>
        </InspectorSection>
      )}
    </>
  ) : null;

  return { body, inspector, reload };
}
