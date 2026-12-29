"use client";

/**
 * The overview's other view: the account's own latest posts by the hour they went out, over the
 * hours the study found strongest. It's drawn from the posts the overview already has, and the
 * table of those posts sits under the chart. Picking one in either picks it in both.
 *
 * Posts from a paste or a file can come without likes, views or a time. What's missing is said in
 * words, and never drawn as 0.
 */

import { useMemo, useState } from "react";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { Segmented } from "@/components/v2/Segmented";
import { along, axisRange, bestHours, clock, countOf, formatOf, FORMATS, median, niceTop, postedAt, signed, type LocalHour, type PostFormat } from "./logic";
import { headline } from "./rowItems";
import { Card, FOCUS } from "./ui";

export interface OwnPost {
  id: string;
  text: string;
  createdAt: string;
  /** Null when only the day is known. */
  hourUtc?: number | null;
  likeCount: number | null;
  retweetCount: number | null;
  replyCount: number | null;
  viewCount: number | null;
  mediaKind: string;
}

type Metric = "likes" | "reposts" | "replies" | "views";
const METRICS: { value: Metric; label: string }[] = [
  { value: "likes", label: "Likes" },
  { value: "reposts", label: "Reposts" },
  { value: "replies", label: "Replies" },
  { value: "views", label: "Views" },
];

/** Null when it isn't known, which isn't the same as 0. */
const valueOf = (p: OwnPost, m: Metric): number | null =>
  m === "likes" ? p.likeCount : m === "reposts" ? p.retweetCount : m === "replies" ? p.replyCount : p.viewCount;

const whole = (n: number): string => Math.round(n).toLocaleString();
const listed = (words: readonly string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(", ")} or ${words.at(-1)}` : (words[0] ?? ""));

/** Each format has its own shape, so a point reads without its colour. */
const SHAPE: Record<PostFormat, string> = { text: "rounded-full", image: "rounded-[2px]", video: "rotate-45 rounded-[1px]" };
const colourOf = (f: PostFormat): string => FORMATS.find((x) => x.key === f)?.colour ?? "var(--ref)";

const SORT: SortColumns<OwnPost> = {
  post: (p) => headline(p.text),
  posted: (p) => p.createdAt,
  format: (p) => formatOf(p.mediaKind),
  likes: (p) => p.likeCount,
  reposts: (p) => p.retweetCount,
  replies: (p) => p.replyCount,
  views: (p) => p.viewCount,
};

const PLOT = 270;
const BARS = 124;

export function WhatWorks({
  posts,
  hours,
  pickedPost,
  pickedHour,
  onPost,
  onHour,
}: {
  posts: readonly OwnPost[];
  hours: readonly LocalHour[];
  pickedPost: string | null;
  pickedHour: number | null;
  onPost: (id: string) => void;
  onHour: (hour: number) => void;
}) {
  const [chosen, setMetric] = useState<Metric>("likes");
  const known = METRICS.filter((m) => posts.some((p) => valueOf(p, m.value) !== null));
  const metric = known.some((m) => m.value === chosen) ? chosen : (known[0]?.value ?? "likes");
  const missing = METRICS.filter((m) => !known.includes(m)).map((m) => m.label.toLowerCase());
  const name = METRICS.find((m) => m.value === metric)!.label;
  const ranked = useMemo(() => [...posts].sort((a, b) => (valueOf(b, metric) ?? -1) - (valueOf(a, metric) ?? -1)), [posts, metric]);
  const sort = useTableSort(ranked, SORT);
  const best = useMemo(() => bestHours(hours), [hours]);

  const measured = posts.flatMap((p) => {
    const value = valueOf(p, metric);
    return value === null ? [] : [{ post: p, value }];
  });
  const timed = measured.flatMap((m) => {
    const at = new Date(m.post.createdAt);
    return m.post.hourUtc === null || Number.isNaN(at.getTime()) ? [] : [{ ...m, hour: at.getHours() + at.getMinutes() / 60 }];
  });
  const untimed = measured.length - timed.length;
  const top = niceTop(Math.max(0, ...timed.map((m) => m.value)));
  const formats = FORMATS.map((f) => {
    const mine = measured.filter((m) => formatOf(m.post.mediaKind) === f.key);
    return { ...f, n: mine.length, value: median(mine.map((m) => m.value)) };
  });
  const tallest = Math.max(1, ...formats.map((f) => f.value));

  const [lo, hi] = axisRange(hours.map((h) => h.lift), 10);
  const zero = (hi / (hi - lo)) * BARS;

  return (
    <>
      <Card as="section" aria-labelledby="x-by-hour" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="x-by-hour" className="font-semibold">
            {known.length ? `${name} by the hour you posted` : "By the hour you posted"}
          </h2>
          {known.length > 0 && <Segmented label="Measure" size="sm" options={known} value={metric} onChange={setMetric} />}
        </div>
        {missing.length > 0 && (
          <p className="text-[11px] leading-4 text-ink2">
            {known.length
              ? `These posts came without ${listed(missing)}, so those aren't shown.`
              : "These posts came without likes, reposts, replies or views, so there's nothing to compare yet. The CSV X Analytics exports has them."}
          </p>
        )}
        {untimed > 0 && (
          <p className="text-[11px] leading-4 text-ink2">
            {timed.length
              ? `${untimed} of ${measured.length} posts have a date but no time, so they aren't on this chart.`
              : "These posts have a date but no time, so there's no hour to show them by. They're in the table and the formats below."}
          </p>
        )}
        {timed.length > 0 && (
          <>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink2">
              {FORMATS.map((f) => (
                <span key={f.key} className="inline-flex items-center gap-[7px]">
                  <span aria-hidden className={`size-2.5 ${SHAPE[f.key]}`} style={{ background: f.colour }} />
                  {f.label}
                </span>
              ))}
              {best.length > 0 && (
                <span className="inline-flex items-center gap-[7px]">
                  <span aria-hidden className="h-3 w-[18px] rounded-[3px] bg-tint ring-1 ring-line ring-inset" />
                  Best hours in the corpus
                </span>
              )}
            </div>

            {/* Room for the top number, which sits level with the top line. */}
            <div className="overflow-x-auto px-px pt-2 pb-px">
              <div className="grid min-w-[480px] grid-cols-[48px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-[11px] leading-4 text-ink3 tabular-nums">
                <div aria-hidden className="-my-2 flex flex-col justify-between text-right" style={{ height: PLOT + 16 }}>
                  {[top, top / 2, 0].map((t) => (
                    <span key={t}>{t.toLocaleString()}</span>
                  ))}
                </div>
                <div role="group" aria-label={`${name} of ${timed.length} posts by the hour they were posted`} className="relative border-b border-l border-line2" style={{ height: PLOT }}>
                  {best.map((h) => (
                    <span key={h.hour} aria-hidden className="absolute inset-y-0 bg-tint" style={{ left: `${(h.hour / 24) * 100}%`, width: `${100 / 24}%` }} />
                  ))}
                  {[0, 50].map((y) => (
                    <span key={y} aria-hidden className="absolute inset-x-0 border-t border-line" style={{ top: `${y}%` }} />
                  ))}
                  {timed.map(({ post, value, hour }) => {
                    const format = formatOf(post.mediaKind);
                    const on = pickedPost === post.id;
                    const words = `${whole(value)} ${name.toLowerCase()}, ${postedAt(post)}`;
                    const x = (hour / 24) * 100;
                    return (
                      <button
                        key={post.id}
                        type="button"
                        aria-pressed={on}
                        aria-label={`${words}, ${format}: ${headline(post.text, 60)}`}
                        onClick={() => onPost(post.id)}
                        className={`group/dot absolute flex size-6 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full hover:z-20 focus-visible:z-20 ${on ? "z-10" : ""} ${FOCUS}`}
                        style={{ left: `${x}%`, top: `${100 - along(value, 0, top)}%` }}
                      >
                        <span aria-hidden className={`size-3.5 border-2 ${on ? "border-ink" : "border-panel"} ${SHAPE[format]}`} style={{ background: colourOf(format) }} />
                        <span
                          aria-hidden
                          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-md border border-line2 bg-panel px-2 py-1 whitespace-nowrap text-ink ${x > 60 ? "right-full" : "left-full"} ${on ? "" : "opacity-0 group-hover/dot:opacity-100 group-focus-visible/dot:opacity-100"}`}
                        >
                          {words}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <span />
                <div aria-hidden className="flex justify-between">
                  {[0, 6, 12, 18, 24].map((h) => (
                    <span key={h}>{clock(h)}</span>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}
      </Card>

      <Card as="section" padded={false} aria-label="Recent posts" className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="rn-tbl min-w-[660px]">
            <thead>
              <tr>
                <SortableTh sort={sort} col="post">Recent posts</SortableTh>
                <SortableTh sort={sort} col="posted">Posted</SortableTh>
                <SortableTh sort={sort} col="format">Format</SortableTh>
                <SortableTh sort={sort} col="likes" align="right" className="text-right">Likes</SortableTh>
                <SortableTh sort={sort} col="reposts" align="right" className="text-right">Reposts</SortableTh>
                <SortableTh sort={sort} col="replies" align="right" className="text-right">Replies</SortableTh>
                <SortableTh sort={sort} col="views" align="right" className="text-right">Views</SortableTh>
              </tr>
            </thead>
            <tbody>
              {sort.rows.map((p) => {
                const on = pickedPost === p.id;
                return (
                  <tr key={p.id} className={on ? "[&>td]:!bg-tint" : undefined}>
                    {/* Takes what the other columns leave, so they always fit. */}
                    <td className="w-full max-w-0">
                      <button type="button" aria-pressed={on} title={headline(p.text)} onClick={() => onPost(p.id)} className={`block max-w-full cursor-pointer truncate rounded-sm text-left hover:text-acc-ink ${FOCUS}`}>
                        {headline(p.text)}
                      </button>
                    </td>
                    <td className="whitespace-nowrap text-ink2">{postedAt(p)}</td>
                    <td className="text-ink2">{FORMATS.find((f) => f.key === formatOf(p.mediaKind))?.label}</td>
                    <td className="text-right tabular-nums">{countOf(p.likeCount)}</td>
                    <td className="text-right tabular-nums">{countOf(p.retweetCount)}</td>
                    <td className="text-right tabular-nums">{countOf(p.replyCount)}</td>
                    <td className="text-right tabular-nums">{countOf(p.viewCount)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-3">
        {known.length > 0 && (
          <Card as="section" aria-labelledby="x-formats" className="flex flex-col gap-3">
            <h2 id="x-formats" className="font-semibold">
              Median {name.toLowerCase()} by format
            </h2>
            {formats.map((f) => (
              <div key={f.key} className="flex flex-col gap-1.5" title={`${f.label}: ${whole(f.value)}`}>
                <div className="flex justify-between gap-2">
                  <span>
                    {f.label}, {f.n} {f.n === 1 ? "post" : "posts"}
                  </span>
                  <span className="font-semibold tabular-nums">{f.n ? whole(f.value) : "—"}</span>
                </div>
                <span aria-hidden className="block h-2 overflow-hidden rounded-full bg-line">
                  <span className="block h-full rounded-r-full" style={{ width: `${(f.value / tallest) * 100}%`, background: f.colour }} />
                </span>
              </div>
            ))}
            <p className="text-[11px] leading-4 text-ink2">
              {measured.length} {measured.length === 1 ? "post" : "posts"} is a small sample. Treat it as a hint.
            </p>
          </Card>
        )}

        {hours.length > 0 && (
          <Card as="section" aria-labelledby="x-hours" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <h2 id="x-hours" className="font-semibold">
                Lift in median likes by posting hour
              </h2>
              <span className="text-[11px] text-ink2">Compared with the corpus&apos;s own median</span>
            </div>
            <div role="group" aria-label={`Lift by hour. Highest: ${best.slice(0, 2).map((h) => clock(h.hour)).join(" and ")}`} className="relative flex" style={{ height: BARS }}>
              <span aria-hidden className="absolute inset-x-0 h-px bg-line2" style={{ top: zero }} />
              {hours.map((h) => {
                const on = pickedHour === h.hour;
                const height = Math.max(2, (Math.abs(h.lift) / (hi - lo)) * BARS);
                const strong = best.some((b) => b.hour === h.hour);
                return (
                  <button
                    key={h.hour}
                    type="button"
                    aria-pressed={on}
                    aria-label={`${clock(h.hour)}, ${signed(h.lift)}`}
                    title={`${clock(h.hour)}: ${signed(h.lift)}`}
                    onClick={() => onHour(h.hour)}
                    className={`relative min-w-0 flex-1 cursor-pointer rounded-[3px] hover:bg-raise focus-visible:z-10 ${on ? "bg-line" : ""} ${FOCUS}`}
                  >
                    <span
                      aria-hidden
                      className="absolute inset-x-0.5 rounded-[2px]"
                      style={{ top: h.lift > 0 ? zero - height : zero + 1, height, background: strong ? "var(--acc)" : "var(--ref)" }}
                    />
                  </button>
                );
              })}
            </div>
            <div aria-hidden className="flex justify-between text-[11px] text-ink3 tabular-nums">
              {[0, 6, 12, 18, 23].map((h) => (
                <span key={h}>{clock(h)}</span>
              ))}
            </div>
            {best.length > 0 && (
              <p className="text-[11px] leading-4 text-ink2 tabular-nums">
                Best {best.length}: {best.map((h) => `${clock(h.hour)} (${signed(h.lift)})`).join(", ")}. Press a bar for its sample size.
              </p>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
