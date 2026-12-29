"use client";

/**
 * Everything worked out from the reviews already pulled (free), as the Reviews page's tabs: Summary (tiles, stars,
 * reviews a month, rating by month), By month (the month table with both charts), Topics, Targets (reviews needed and
 * passing competitors), Competitors (the race and the comparison) and Needs a reply (unhappy reviews nobody answered,
 * with reply drafting). `useNumbers` works the numbers out once; each tab draws its part.
 *
 * Laid out densely: each tab fits about one screen at 1440×900, cards in a row share a
 * height, tiles are one compact line, charts are 160–180 px, and a long table scrolls in its own box. Summary's second
 * row previews Topics, Needs a reply and Targets, each with a way to open its tab.
 */

import { useMemo, type ReactNode } from "react";
import { ArrowRight, Sparkles, Swords } from "lucide-react";
import { MonthChart } from "../timeline/MonthChart";
import { RaceList, type RaceRow } from "../timeline/RaceList";
import { useCountUp, type Timeline } from "../timeline/useTimeline";
import { PALETTE } from "@/components/charts/Viz";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  average, baseOf, compare, distribution, hasText, nameWords, priority, recencyDays, replies, shareOf, targetRows, topics,
  velocity, countAsOf, monthEndOf, snapshotAt, type MonthRow, type Topic, type Velocity, type monthRows,
} from "@/lib/local/reviews/stats";
import type { Review, ReviewSet } from "@/lib/local/reviews/types";
import type { Tab } from "@/lib/local/reviews/view";
import { Button, Card, CardHead, Empty, FOCUS, Notice, Spinner } from "../ui";
import { RatingChart } from "./RatingChart";
import { ReviewCard } from "./ReviewCard";
import type { ReplyKit } from "./ReplyBox";
import { Masonry } from "./Masonry";
import { StarMarks, StarsWord, count, dateOf, daysAgo, monthName, monthsOf, pct, plural, useWide, waitOf } from "./parts";

/** What a pace was measured over, in words. */
function paceWords(v: Velocity): string {
  const m = v.months.toFixed(1);
  return v.basis === "pulled" ? `Over the ${m} months pulled` : v.basis === "history" ? `Since its first review, ${m} months ago` : "Over the last 12 months";
}

/** "10 days", "1 day", "Today". */
const daysShort = (d: number | null): string => (d === null ? "—" : d === 0 ? "Today" : d === 1 ? "1 day" : `${count(d)} days`);

/** A card that fills its row's height, its body taking what's left. */
const FILL = "flex h-full flex-col";

/** Table rows of 28 px instead of 34 (Summary's cards). */
const SHORT_ROWS = "[&_td]:h-7 [&_th]:h-7";

/** A row's header cell keeps its line under it except in the last row, where it would stick out alone. */
const TBL = "rn-tbl w-full [&_tbody_tr:last-child>th]:border-b-0";

/* ───────────────────────────── the numbers, once ───────────────────────────── */

export interface NumbersInput {
  set: ReviewSet;
  sets: ReviewSet[];
  now: number;
  /** The months shown (lib/local/reviews/stats monthRows), worked out once by the page. */
  rows: ReturnType<typeof monthRows>;
  /** The month-by-month timeline (its bar is in the tab bar): a step per row of `rows.table`, the last now. */
  tl: Timeline;
  /** More words that aren't topics: the business's category ("dentist" says nothing on a dentist's page). */
  extraWords: string[];
}

export function useNumbers({ set, sets, now, rows, tl, extraWords }: NumbersInput) {
  const calc = useMemo(
    () => ({
      pace: velocity(set.reviews, now, set.coverage),
      rep: replies(set.reviews),
      text: shareOf(set.reviews, hasText),
      guides: shareOf(set.reviews, (r) => r.localGuide),
      recency: recencyDays(set.reviews, now),
      avg: average(set.reviews),
      topics: topics(set.reviews, { exclude: [...nameWords(set.name), ...extraWords] }),
      compare: compare(sets, now),
      priority: priority(set.reviews),
    }),
    [set, sets, now, extraWords],
  );
  const { months, rated, table } = rows;
  const steps = table.map((r) => r.month);
  const cursor = steps[tl.index] ?? null;
  const isNow = tl.index >= steps.length - 1;
  const at = cursor ? monthEndOf(cursor, now) : now;
  const then = useMemo(() => snapshotAt(set, at), [set, at]);
  const upTo = useMemo(() => set.reviews.filter((r) => r.at && Date.parse(r.at) <= at), [set.reviews, at]);
  const when = isNow ? "" : `by ${monthName(cursor ?? "")}`;

  // Each business's review count as of then, ranked: the race. A count from before a business's pulls reach isn't known.
  const race = useMemo(() => {
    const counted = sets.map((s) => ({ s, c: countAsOf(s, at, now) }));
    counted.sort((a, b) => (b.c ?? -1) - (a.c ?? -1) || Number(b.s.own) - Number(a.s.own));
    const top = Math.max(1, ...counted.map((x) => x.c ?? 0));
    const out: RaceRow[] = counted.map(({ s, c }) => ({
      key: s.cid,
      you: s.own,
      value: c === null ? 0 : c / top,
      name: (
        <span className={`min-w-0 truncate ${s.own ? "font-semibold" : "font-medium"}`} title={s.name}>
          {s.own ? `You (${s.name})` : s.name}
        </span>
      ),
      valueText: c === null ? "not known this far back" : plural(c, "review"),
    }));
    let rank = 0;
    return { rows: out, ranks: counted.map(({ c }) => (c === null ? null : ++rank)) };
  }, [sets, at, now]);

  const n = set.reviews.length;
  const oldest = set.reviews[n - 1]?.at ?? null;
  const { pace, rep } = calc;
  // Now: what Google shows and everything pulled. Back in time: only what was there by the end of that month.
  const tiles = isNow
    ? {
        rating: { n: set.rating ?? calc.avg, fmt: (v: number) => v.toFixed(set.rating !== null ? 1 : 2), sub: `${set.reviewsCount !== null ? `Google, ${plural(set.reviewsCount, "review")}` : "From the reviews pulled"}${calc.avg !== null && set.rating !== null ? ` · ${calc.avg.toFixed(2)} across ${count(n)} pulled` : ""}` },
        pace: { n: pace.perMonth, sub: pace.perMonth === null ? "Pull more to tell" : paceWords(pace) },
        answered: { n: rep.rate, sub: `${count(rep.answered)} of ${count(rep.total)}${rep.medianHours !== null ? ` · median reply ${waitOf(rep.medianHours).toLowerCase()}` : ""}` },
        text: { n: calc.text, sub: `${count(set.reviews.filter(hasText).length)} wrote more than stars` },
        guides: { n: calc.guides, sub: plural(set.reviews.filter((r) => r.localGuide).length, "review") },
        recency: { n: calc.recency, sub: `${dateOf(set.reviews[0]?.at)}${oldest ? `; oldest pulled ${dateOf(oldest)}` : ""}` },
      }
    : {
        rating: { n: then.average, fmt: (v: number) => v.toFixed(2), sub: `Average of ${plural(then.count, "review")} ${when}` },
        pace: { n: then.pace.perMonth, sub: then.pace.perMonth === null ? "Not known this far back" : `${paceWords(then.pace)}, ${when}` },
        answered: { n: then.answeredRate, sub: `${count(then.answered)} of ${count(then.count)} answered ${when}` },
        text: { n: then.withText, sub: `Of the ${plural(then.count, "review")} ${when}` },
        guides: { n: then.guides, sub: `Of the ${plural(then.count, "review")} ${when}` },
        recency: { n: then.recency, sub: `Before the end of ${monthName(cursor ?? "")}` },
      };

  const coverageNote = set.coverage.complete
    ? null
    : `These numbers come from the ${count(n)} reviews pulled${set.reviewsCount ? ` of ${count(set.reviewsCount)} on Google` : ""}${set.coverage.since ? `; counts over time start ${dateOf(set.coverage.since)}` : ""}.${set.coverage.gap ? " A later pull didn’t reach back to the earlier ones, so some reviews in between are missing: pull the newest 100 or more to fill the gap." : " Pull more to see further back."}`;

  return { set, sets, now, tl, calc, months, rated, table, thisMonth: months[months.length - 1]?.month ?? "", cursor, isNow, when, upTo, race, tiles, coverageNote };
}

export type NumbersData = ReturnType<typeof useNumbers>;

/* ───────────────────────────── parts ───────────────────────────── */

/** A compact tile: the label, then the number with its detail on one line. The number counts to a new value as the timeline moves. */
function Tile({ label, n, format, sub, reduced }: { label: string; n: number | null; format: (v: number) => string; sub: string; reduced: boolean }) {
  const shown = useCountUp(n, reduced);
  return (
    <div className="flex min-w-0 flex-col justify-center gap-0.5 bg-panel px-3 py-2" title={sub}>
      <span className="truncate text-[11px] leading-4 text-ink2">{label}</span>
      <span className="flex min-w-0 items-baseline gap-1.5">
        <b className="shrink-0 text-xl leading-6 font-semibold text-ink tabular-nums">{shown === null ? "—" : format(shown)}</b>
        <span className="min-w-0 truncate text-[11px] leading-4 text-ink2">{sub}</span>
      </span>
    </div>
  );
}

function Tiles({ d }: { d: NumbersData }) {
  const { tiles, tl, isNow, when, set } = d;
  // Six to a row from 900 px: below 1240 the longer labels get their short form.
  const wide = useWide(1240);
  const percent = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <section
      aria-label={`${set.name}: reviews at a glance${when ? `, ${when}` : ""}`}
      className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line text-xs min-[700px]:grid-cols-3 min-[900px]:grid-cols-6"
    >
      <Tile reduced={tl.reduced} label={isNow ? "Rating" : "Rating so far"} n={tiles.rating.n} format={tiles.rating.fmt} sub={tiles.rating.sub} />
      <Tile reduced={tl.reduced} label={wide ? "New reviews a month" : "New a month"} n={tiles.pace.n} format={(v) => v.toFixed(1)} sub={tiles.pace.sub} />
      <Tile reduced={tl.reduced} label={isNow ? "Answered" : "Answered so far"} n={tiles.answered.n} format={percent} sub={tiles.answered.sub} />
      <Tile reduced={tl.reduced} label="With words" n={tiles.text.n} format={percent} sub={tiles.text.sub} />
      <Tile reduced={tl.reduced} label={wide ? "From Local Guides" : "Local Guides"} n={tiles.guides.n} format={percent} sub={tiles.guides.sub} />
      <Tile reduced={tl.reduced} label="Newest review" n={tiles.recency.n} format={(v) => (isNow ? daysAgo(Math.round(v)) : daysShort(Math.round(v)))} sub={tiles.recency.sub} />
    </section>
  );
}

function StarsCard({ reviews, when, compact = false }: { reviews: Review[]; when?: string; /** Shorter rows (Summary). */ compact?: boolean }) {
  const rows = distribution(reviews);
  const peak = Math.max(1, ...rows.map((r) => r.count));
  const rated = rows.reduce((s, r) => s + r.count, 0);
  return (
    <Card as="section" padded={false} aria-labelledby="rv-stars" className={FILL}>
      <CardHead id="rv-stars" title="Stars">
        <span className="text-[11px] text-ink2">{plural(rated, "rated review")}{when ? ` ${when}` : ""}</span>
      </CardHead>
      <div className={`flex-1 overflow-x-auto px-1 ${compact ? "py-0.5" : "py-1"}`}>
        <table className={`${TBL} ${compact ? SHORT_ROWS : ""}`}>
          <caption className="sr-only">How many reviews gave each number of stars</caption>
          <thead>
            <tr>
              <th scope="col">Stars</th>
              <th scope="col" className="w-full"><span className="sr-only">Bar</span></th>
              <th scope="col" className="text-right">Reviews</th>
              <th scope="col" className="text-right">Share</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.stars}>
                <th scope="row" className="font-normal whitespace-nowrap"><StarsWord n={r.stars} /></th>
                <td aria-hidden>
                  <div className="h-2 min-w-16 overflow-hidden rounded-sm bg-raise">
                    <div className="h-full rounded-sm transition-[width] duration-700 ease-out motion-reduce:transition-none" style={{ width: `${r.count ? Math.max(2, (r.count / peak) * 100) : 0}%`, backgroundColor: PALETTE[0] }} />
                  </div>
                </td>
                <td className="text-right tabular-nums">{count(r.count)}</td>
                <td className="text-right tabular-nums text-ink2">{pct(r.share)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function PaceCard({ d, height = 200 }: { d: NumbersData; height?: number }) {
  return (
    <Card as="section" padded={false} aria-labelledby="rv-pace" className={FILL}>
      <CardHead id="rv-pace" title="New reviews a month" />
      <div className="flex flex-1 flex-col justify-center px-4 py-3">
        <MonthChart
          kind="bars"
          label="New reviews a month"
          unit="new reviews"
          format={(v) => count(Math.round(v))}
          cursor={d.cursor}
          height={height}
          rows={d.table.map((r) => ({ month: r.month, value: r.count, partial: !r.covered || r.month === d.thisMonth, note: r.month === d.thisMonth ? "This month so far" : undefined }))}
          color={PALETTE[0]}
        />
      </div>
    </Card>
  );
}

function RatingCard({ d, height = 178 }: { d: NumbersData; height?: number }) {
  return (
    <Card as="section" padded={false} aria-labelledby="rv-rating" className={FILL}>
      <CardHead id="rv-rating" title="Rating by month" />
      <div className="flex flex-1 flex-col justify-center px-4 py-3">
        <RatingChart points={d.rated.map((r) => ({ month: r.month, average: r.average, rolling: r.rolling }))} cursor={d.cursor} height={height} />
      </div>
    </Card>
  );
}

/** The month table, filling the height of what's beside it and scrolling inside (its header stays). */
function MonthsTable({ rows, current, cursor }: { rows: MonthRow[]; current: string; /** The timeline's month: its row is marked. */ cursor: string | null }) {
  return (
    <Card as="section" padded={false} aria-labelledby="rv-months" className={`${FILL} min-h-[320px]`}>
      <CardHead id="rv-months" title="By month">
        <span className="text-[11px] text-ink2">The two charts’ numbers, newest first</span>
      </CardHead>
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0 overflow-auto">
          <table className={TBL}>
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col" className="text-right">New reviews</th>
                <th scope="col" className="text-right">Average</th>
                <th scope="col" className="text-right">3-month average</th>
              </tr>
            </thead>
            <tbody>
              {[...rows].reverse().map((r) => (
                <tr key={r.month} aria-current={r.month === cursor ? "date" : undefined} className={r.month === cursor ? "[&>*]:bg-tint" : ""}>
                  <th scope="row" className="font-normal whitespace-nowrap">{monthName(r.month)}{r.month === current ? " (so far)" : ""}</th>
                  <td className="text-right tabular-nums" title={r.covered ? undefined : "Not every review of this month was pulled"}>
                    {r.covered ? count(r.count) : r.count ? `${count(r.count)}+` : "Not pulled"}
                  </td>
                  <td className="text-right tabular-nums">{r.average === null ? "—" : r.average.toFixed(2)}</td>
                  <td className="text-right tabular-nums">{r.rolling === null ? "—" : r.rolling.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
}

function TopicCard({ id, title, list, by, onTopic, empty }: { id: string; title: string; list: Topic[]; by: "happy" | "unhappy"; onTopic: (phrase: string) => void; empty: string }) {
  return (
    <Card as="section" padded={false} aria-labelledby={id} className={FILL}>
      <CardHead id={id} title={title}>
        <span className="text-[11px] text-ink2">Pick one to see those reviews on the wall</span>
      </CardHead>
      {list.length ? (
        <div className="flex-1 overflow-x-auto">
          <table className={TBL}>
            <thead>
              <tr>
                <th scope="col">Topic</th>
                <th scope="col" className="text-right">{by === "happy" ? "4–5★ reviews" : "1–2★ reviews"}</th>
                <th scope="col" className="text-right">All reviews</th>
                <th scope="col" className="text-right">Average</th>
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <tr key={t.phrase}>
                  <td className="max-w-[260px]">
                    <button
                      type="button"
                      onClick={() => onTopic(t.phrase)}
                      title={`Show the ${plural(t.count, "review")} that mention “${t.phrase}”`}
                      className={`max-w-full truncate rounded-sm text-left font-medium text-acc-ink hover:underline ${FOCUS}`}
                    >
                      {t.phrase}
                    </button>
                  </td>
                  <td className="text-right tabular-nums">{count(t[by])}</td>
                  <td className="text-right tabular-nums text-ink2">{count(t.count)}</td>
                  <td className="text-right tabular-nums">{t.average === null ? "—" : `${t.average.toFixed(1)}★`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="flex-1 p-4 text-ink2">{empty}</p>
      )}
    </Card>
  );
}

function NeededCard({ set, now }: { set: ReviewSet; now: number }) {
  const base = baseOf(set);
  const pace = velocity(set.reviews, now, set.coverage);
  const rows = base ? targetRows(base, pace) : [];
  const current = base ? base.sum / base.n : null;
  return (
    <Card as="section" padded={false} aria-labelledby="rv-needed" className={FILL}>
      <CardHead id="rv-needed" title="Reviews needed">
        <span className="text-[11px] text-ink2">
          {current === null ? "No rating yet" : base!.exact ? `Now ${current.toFixed(2)}★ from all ${count(base!.n)} reviews` : `Now ${current.toFixed(1)}★ from Google’s ${count(base!.n)} reviews (rounded, so ± a few)`}
        </span>
      </CardHead>
      {base ? (
        <div className="flex-1 overflow-x-auto">
          <table className={TBL}>
            <thead>
              <tr>
                <th scope="col">To reach</th>
                <th scope="col" className="text-right">5★ reviews needed</th>
                <th scope="col" className="text-right">At your pace, all 5★</th>
                <th scope="col" className="text-right">At your pace and mix</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.target}>
                  <th scope="row" className="font-normal tabular-nums">{r.target.toFixed(1)}★</th>
                  <td className="text-right tabular-nums">{r.already ? <StatusMark tone="ok">Already there</StatusMark> : count(r.needed)}</td>
                  <td className="text-right tabular-nums">{r.already ? "—" : monthsOf(r.monthsAllFive, "Pace not known")}</td>
                  <td className="text-right tabular-nums">{r.already ? "—" : monthsOf(r.monthsAtMix, pace.perMonth ? "Not at this mix" : "Pace not known")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="flex-1 p-4 text-ink2">Pull reviews to work this out.</p>
      )}
      <p className="border-t border-line px-4 py-2.5 text-[11px] leading-4 text-ink2">
        5★ reviews needed = (target × reviews − stars so far) ÷ (5 − target), rounded up. Your pace:{" "}
        {pace.perMonth === null ? "not known yet (pull more reviews)" : `${pace.perMonth.toFixed(1)} new reviews a month${pace.average === null ? "" : `, averaging ${pace.average.toFixed(2)}★`}, ${paceWords(pace).toLowerCase()}`}.
      </p>
    </Card>
  );
}

function PassCard({ rows, onPull }: { rows: ReturnType<typeof compare>; onPull: () => void }) {
  const rivals = rows.filter((r) => !r.own);
  return (
    <Card as="section" padded={false} aria-labelledby="rv-pass" className={FILL}>
      <CardHead id="rv-pass" title="Passing competitors’ review counts">
        <span className="text-[11px] text-ink2">Both growing at their current pace</span>
      </CardHead>
      {rivals.length ? (
        <div className="flex-1 overflow-x-auto">
          <table className={TBL}>
            <thead>
              <tr>
                <th scope="col">Competitor</th>
                <th scope="col" className="text-right">Their reviews</th>
                <th scope="col" className="text-right">Their pace</th>
                <th scope="col" className="text-right">You pass them in</th>
              </tr>
            </thead>
            <tbody>
              {rivals.map((r) => (
                <tr key={r.cid}>
                  <td className="max-w-[220px] truncate" title={r.name}>{r.name}</td>
                  <td className="text-right tabular-nums">{r.reviewsCount === null ? "—" : count(r.reviewsCount)}</td>
                  <td className="text-right tabular-nums">{r.perMonth === null ? "Not known" : `${r.perMonth.toFixed(1)} a month`}</td>
                  <td className="text-right tabular-nums">{r.monthsToPass === 0 ? <StatusMark tone="ok">Ahead already</StatusMark> : monthsOf(r.monthsToPass, "Not at these paces")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <NoRivals onPull={onPull} />
      )}
    </Card>
  );
}

function NoRivals({ onPull }: { onPull: () => void }) {
  return (
    <div className="flex flex-1 flex-wrap items-center justify-between gap-3 p-4">
      <p className="text-ink2">Pull up to three competitors’ reviews to compare ratings, review pace and replies.</p>
      <Button onClick={onPull}>
        <Swords className="size-3.5" aria-hidden /> Pull competitors’ reviews
      </Button>
    </div>
  );
}

function CompareTable({ rows }: { rows: ReturnType<typeof compare> }) {
  return (
    <div className="flex-1 overflow-x-auto">
      <table className={TBL}>
        <thead>
          <tr>
            <th scope="col">Business</th>
            <th scope="col" className="text-right">Rating</th>
            <th scope="col" className="text-right">Reviews on Google</th>
            <th scope="col" className="text-right">New a month</th>
            <th scope="col" className="text-right">Answered</th>
            <th scope="col" className="text-right">Median reply</th>
            <th scope="col" className="text-right">Pulled</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.cid}>
              <th scope="row" className="max-w-[260px] truncate text-left font-medium" title={r.name}>
                {r.name}
                {r.own && <span className="font-normal text-ink2"> (you)</span>}
              </th>
              <td className="text-right tabular-nums">{r.rating === null ? "—" : r.rating.toFixed(1)}</td>
              <td className="text-right tabular-nums">{r.reviewsCount === null ? "—" : count(r.reviewsCount)}</td>
              <td className="text-right tabular-nums" title={r.partial ? "Measured over the months pulled only" : undefined}>
                {r.perMonth === null ? "—" : `${r.perMonth.toFixed(1)}${r.partial ? "*" : ""}`}
              </td>
              <td className="text-right tabular-nums">{pct(r.responseRate)}</td>
              <td className="text-right tabular-nums">{waitOf(r.medianHours)}</td>
              <td className="text-right tabular-nums">{count(r.pulled)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.some((r) => r.partial) && <p className="px-4 py-2 text-[11px] text-ink2">* Measured over the months the pulled reviews reach back to, not a full year.</p>}
    </div>
  );
}

/** Three cards (or two) side by side, sharing a height. */
const Row = ({ children, min = 320 }: { children: ReactNode; min?: number }) => (
  <div className="grid items-stretch gap-3" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(min(${min}px, 100%), 1fr))` }}>
    {children}
  </div>
);

/**
 * Three cards in a row sharing a height; in a narrower space two, with the third across both; stacked when narrow.
 * Measured on the space it has (a container query), so the sidebar's width doesn't matter.
 */
const Trio = ({ children }: { children: ReactNode }) => (
  <div className="@container">
    <div className="grid items-stretch gap-3 @min-[620px]:grid-cols-2 @min-[620px]:[&>*:nth-child(3)]:col-span-2 @min-[960px]:grid-cols-3 @min-[960px]:[&>*:nth-child(3)]:col-span-1">
      {children}
    </div>
  </div>
);

/* ───────────────────────────── Summary's previews of the other tabs ───────────────────────────── */

/** "Open tab →" in a preview's title row. */
function OpenTab({ to, name, onTab }: { to: Tab; name: string; onTab: (tab: Tab) => void }) {
  return (
    <button
      type="button"
      onClick={() => onTab(to)}
      aria-label={`Open the ${name} tab`}
      className={`inline-flex shrink-0 items-center gap-1 rounded-sm text-[11px] font-medium text-acc-ink hover:underline ${FOCUS}`}
    >
      Open tab <ArrowRight className="size-3" aria-hidden />
    </button>
  );
}

/** A preview's title: "(now)" when the timeline is back in time, since previews show today's reviews. */
const nowOf = (d: NumbersData, title: string): string => (d.isNow ? title : `${title} (now)`);

function TopicsPreview({ d, onTab, onTopic }: { d: NumbersData; onTab: (tab: Tab) => void; onTopic: (phrase: string) => void }) {
  const { happy, unhappy } = d.calc.topics;
  const column = (title: string, list: Topic[], by: "happy" | "unhappy", empty: string) => (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="text-[11px] leading-4 font-medium text-ink2">{title}</h3>
      {list.length ? (
        <ul className="flex flex-col">
          {list.slice(0, 5).map((t) => (
            <li key={t.phrase} className="flex h-6 min-w-0 items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onTopic(t.phrase)}
                title={`Show the ${plural(t.count, "review")} that mention “${t.phrase}”`}
                className={`min-w-0 truncate rounded-sm text-left font-medium text-acc-ink hover:underline ${FOCUS}`}
              >
                {t.phrase}
              </button>
              <span className="shrink-0 text-ink2 tabular-nums">
                {count(t[by])}
                <span className="sr-only">{` ${by === "happy" ? "4–5★" : "1–2★"} ${t[by] === 1 ? "review" : "reviews"}`}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-ink2">{empty}</p>
      )}
    </div>
  );
  return (
    <Card as="section" padded={false} aria-labelledby="rv-sum-topics" className={FILL}>
      <CardHead id="rv-sum-topics" title={nowOf(d, "Topics")}>
        <OpenTab to="topics" name="Topics" onTab={onTab} />
      </CardHead>
      <div className="grid flex-1 grid-cols-2 gap-4 px-4 py-2.5">
        {column("Happy reviewers (4–5★)", happy, "happy", "Not enough 4–5★ reviews with words yet.")}
        {column("Unhappy reviewers (1–2★)", unhappy, "unhappy", "Not enough 1–2★ reviews with words.")}
      </div>
    </Card>
  );
}

/** One unanswered unhappy review in Summary's preview: who, when, two lines of it, and "Draft a reply". */
function ReplyLine({ review: r, kit, onTab }: { review: Review; kit: ReplyKit | null; onTab: (tab: Tab) => void }) {
  const draft = kit?.draftOf(r) ?? null;
  const busy = kit?.busy.has(r.id) ?? false;
  const problem = kit?.problems[r.id] ?? null;
  const name = r.author ?? "A Google user";
  const link = `inline-flex items-center gap-1 rounded-sm text-[11px] font-medium text-acc-ink hover:underline disabled:text-ink3 disabled:no-underline ${FOCUS}`;
  const action = !kit ? null : draft?.repliedAt ? (
    <StatusMark tone="ok">Marked as replied</StatusMark>
  ) : draft?.text ? (
    <button type="button" onClick={() => onTab("reply")} className={link}>
      See the draft <ArrowRight className="size-3" aria-hidden />
    </button>
  ) : (
    <button type="button" onClick={() => kit.write(r)} disabled={busy || !kit.writer} title={kit.writer?.line ?? "Set up an AI provider in Settings → AI first"} className={link}>
      {busy ? <Spinner className="size-3" /> : <Sparkles className="size-3" aria-hidden />} {busy ? "Writing…" : "Draft a reply"}
    </button>
  );
  return (
    <li className="flex min-w-0 flex-col gap-1 px-4 py-2">
      <div className="flex h-[18px] min-w-0 items-center gap-2">
        <StarMarks rating={r.rating} className="shrink-0" />
        <span className="min-w-0 truncate font-medium" title={name}>{name}</span>
        <time dateTime={r.at ?? undefined} className="shrink-0 text-[11px] text-ink2 tabular-nums">{dateOf(r.at)}</time>
        {action && <span className="ml-auto shrink-0 pl-1">{action}</span>}
      </div>
      <p className={`line-clamp-2 leading-[18px] [overflow-wrap:anywhere] ${r.text ? "" : "text-ink2"}`}>{r.text || "A rating with no words."}</p>
      {problem && (
        <p role="alert" className="line-clamp-2 text-[11px] leading-4 text-bad [overflow-wrap:anywhere]">
          {problem}
        </p>
      )}
    </li>
  );
}

function ReplyPreview({ d, kit, onTab }: { d: NumbersData; kit: ReplyKit | null; onTab: (tab: Tab) => void }) {
  const list = d.calc.priority;
  return (
    <Card as="section" padded={false} aria-labelledby="rv-sum-reply" className={FILL}>
      <CardHead id="rv-sum-reply" title={nowOf(d, list.length ? `Needs a reply (${count(list.length)})` : "Needs a reply")}>
        <OpenTab to="reply" name="Needs a reply" onTab={onTab} />
      </CardHead>
      {list.length ? (
        <ul aria-label={`The newest ${Math.min(3, list.length)} unhappy reviews without a reply`} className="flex-1 divide-y divide-line">
          {list.slice(0, 3).map((r) => (
            <ReplyLine key={r.id} review={r} kit={kit} onTab={onTab} />
          ))}
        </ul>
      ) : (
        <div className="flex-1 p-4">
          <StatusMark tone="ok" wrap>
            {d.set.reviews.some((r) => r.rating !== null && r.rating <= 2) ? "Every 1–2★ review pulled has a reply." : "No 1–2★ reviews among those pulled."}
          </StatusMark>
        </div>
      )}
    </Card>
  );
}

/** Reviews needed for each target, compact, and the next competitor to pass. */
function NeededPreview({ d, onTab, onPull, onYours }: { d: NumbersData; onTab: (tab: Tab) => void; onPull: () => void; onYours: () => void }) {
  const head = (
    <CardHead id="rv-sum-needed" title={nowOf(d, "Reviews needed")}>
      <OpenTab to="targets" name="Targets" onTab={onTab} />
    </CardHead>
  );
  if (!d.set.own) {
    return (
      <Card as="section" padded={false} aria-labelledby="rv-sum-needed" className={FILL}>
        {head}
        <div className="flex flex-1 flex-col items-start justify-center gap-2 p-4">
          <p className="text-ink2">Reviews needed and months to pass a competitor are worked out for your own business.</p>
          <Button size="sm" onClick={onYours}>Show yours</Button>
        </div>
      </Card>
    );
  }
  const base = baseOf(d.set);
  const rows = base ? targetRows(base, d.calc.pace) : [];
  const ownRow = d.calc.compare.find((r) => r.own) ?? null;
  const yours = ownRow ? (ownRow.reviewsCount ?? ownRow.pulled) : null;
  const rivals = d.calc.compare.filter((r) => !r.own);
  // The next one up: the competitor with the fewest reviews of those still ahead.
  const next = rivals.filter((r) => r.monthsToPass !== 0).sort((a, b) => (a.reviewsCount ?? a.pulled) - (b.reviewsCount ?? b.pulled))[0] ?? null;
  return (
    <Card as="section" padded={false} aria-labelledby="rv-sum-needed" className={FILL}>
      {head}
      {base ? (
        <div className="flex-1 overflow-x-auto">
          <table className={`${TBL} ${SHORT_ROWS}`}>
            <thead>
              <tr>
                <th scope="col">To reach</th>
                <th scope="col" className="text-right">5★ reviews needed</th>
                <th scope="col" className="text-right">At your pace</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.target}>
                  <th scope="row" className="font-normal tabular-nums">{r.target.toFixed(1)}★</th>
                  <td className="text-right tabular-nums">{r.already ? <StatusMark tone="ok">Already there</StatusMark> : count(r.needed)}</td>
                  <td className="text-right tabular-nums">{r.already ? "—" : monthsOf(r.monthsAllFive, "Pace not known")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="flex-1 p-4 text-ink2">Pull reviews to work this out.</p>
      )}
      <div className="border-t border-line px-4 py-2 text-[11px] leading-4">
        {!rivals.length ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink2">
            No competitors pulled yet.
            <button type="button" onClick={onPull} className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>Pull competitors’ reviews</button>
          </span>
        ) : next ? (
          <span className="block text-ink2">
            <span className="block truncate" title={next.name}>
              Next to pass: <b className="font-semibold text-ink">{next.name}</b>
            </span>
            {`${next.reviewsCount === null ? "Count not known" : plural(next.reviewsCount, "review")}${yours === null ? "" : ` to your ${count(yours)}`}; ${next.monthsToPass === null ? "at these paces you don’t pass them" : `you pass them in ${monthsOf(next.monthsToPass).toLowerCase()}`}.`}
          </span>
        ) : (
          <StatusMark tone="ok">{`Ahead of ${rivals.length === 1 ? "the competitor" : `all ${rivals.length} competitors`} pulled`}</StatusMark>
        )}
      </div>
    </Card>
  );
}

/* ───────────────────────────── the tabs ───────────────────────────── */

export interface SummaryActions {
  kit: ReplyKit | null;
  onTab: (tab: Tab) => void;
  onTopic: (phrase: string) => void;
  onPull: () => void;
  onYours: () => void;
}

export function SummaryTab({ d, kit, onTab, onTopic, onPull, onYours }: { d: NumbersData } & SummaryActions) {
  return (
    <>
      {d.coverageNote && <Notice>{d.coverageNote}</Notice>}
      <Tiles d={d} />
      <Trio>
        <StarsCard reviews={d.upTo} when={d.when || undefined} compact />
        <PaceCard d={d} height={160} />
        <RatingCard d={d} height={138} />
      </Trio>
      <Trio>
        <TopicsPreview d={d} onTab={onTab} onTopic={onTopic} />
        <ReplyPreview d={d} kit={kit} onTab={onTab} />
        <NeededPreview d={d} onTab={onTab} onPull={onPull} onYours={onYours} />
      </Trio>
    </>
  );
}

export function MonthsTab({ d }: { d: NumbersData }) {
  return (
    <>
      {d.coverageNote && <Notice>{d.coverageNote}</Notice>}
      <Row min={400}>
        <div className="flex flex-col gap-3">
          <PaceCard d={d} height={170} />
          <RatingCard d={d} height={150} />
        </div>
        <MonthsTable rows={d.table} current={d.thisMonth} cursor={d.isNow ? null : d.cursor} />
      </Row>
    </>
  );
}

export function TopicsTab({ d, onTopic }: { d: NumbersData; onTopic: (phrase: string) => void }) {
  const t = d.calc.topics;
  return (
    <Row min={380}>
      <TopicCard id="rv-happy" title="Happy reviewers (4–5★) mention" list={t.happy} by="happy" onTopic={onTopic} empty="Not enough 4–5★ reviews with words yet." />
      <TopicCard id="rv-unhappy" title="Unhappy reviewers (1–2★) mention" list={t.unhappy} by="unhappy" onTopic={onTopic} empty="Not enough 1–2★ reviews with words to find topics." />
    </Row>
  );
}

export function TargetsTab({ d, onPull, onYours }: { d: NumbersData; onPull: () => void; onYours: () => void }) {
  if (!d.set.own) {
    return (
      <Empty title="Targets are for your own business" action={<Button onClick={onYours}>Show yours</Button>}>
        Reviews needed and months to pass a competitor are worked out from your business’s reviews.
      </Empty>
    );
  }
  return (
    <Row min={420}>
      <NeededCard set={d.set} now={d.now} />
      <PassCard rows={d.calc.compare} onPull={onPull} />
    </Row>
  );
}

export function CompetitorsTab({ d, onPull }: { d: NumbersData; onPull: () => void }) {
  const rivals = d.calc.compare.filter((r) => !r.own);
  if (!rivals.length) {
    return (
      <Card as="section" padded={false} aria-labelledby="rv-compare">
        <CardHead id="rv-compare" title="Against competitors" />
        <NoRivals onPull={onPull} />
      </Card>
    );
  }
  return (
    <Row min={360}>
      <Card as="section" padded={false} aria-labelledby="rv-race" className={FILL}>
        <CardHead id="rv-race" title="Review count on Google">
          <span className="text-[11px] text-ink2">{d.when ? `As of the end of ${monthName(d.cursor ?? "")}` : "Now"}: press Play to see it change</span>
        </CardHead>
        <div className="flex-1 px-4 py-3">
          <RaceList rows={d.race.rows} ranks={d.race.ranks} reduced={d.tl.reduced} label={`Reviews on Google${d.when ? ` ${d.when}` : ", now"}, most first`} />
        </div>
      </Card>
      <Card as="section" padded={false} aria-labelledby="rv-compare" className={`${FILL} min-[1100px]:col-span-2`}>
        <CardHead id="rv-compare" title="Against competitors">
          <span className="text-[11px] text-ink2">From the reviews pulled for each</span>
        </CardHead>
        <CompareTable rows={d.calc.compare} />
      </Card>
    </Row>
  );
}

/** Unhappy reviews nobody answered, newest first, each with the reply tools on the business's own. */
export function ReplyTab({ d, kit, onShowOnWall }: { d: NumbersData; kit: ReplyKit | null; onShowOnWall: () => void }) {
  const list = d.calc.priority;
  if (!list.length) {
    return (
      <Card>
        <StatusMark tone="ok" wrap>
          {d.set.reviews.some((r) => r.rating !== null && r.rating <= 2) ? "Every 1–2★ review pulled has a reply." : "No 1–2★ reviews among those pulled."}
        </StatusMark>
      </Card>
    );
  }
  const recent = list.filter((r) => r.at && d.now - Date.parse(r.at) < 90 * 86_400_000).length;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink2">
          {plural(list.length, "review")} of 1–2★ without a reply{recent ? `, ${count(recent)} from the last 90 days` : ""}. Newest first: answer these before anything else.
        </p>
        <Button size="sm" onClick={onShowOnWall}>Show them on the wall</Button>
      </div>
      <Masonry label="Unhappy reviews without a reply" items={list.map((r) => ({ key: r.id, node: <ReviewCard review={r} kit={kit} /> }))} />
    </>
  );
}
