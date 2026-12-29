"use client";

import { useEffect, useMemo, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Key, MARK, moveBetweenMarks, useTip } from "@/components/reports/kit";
import { SiteText } from "@/components/v2/SiteIcon";
import type { MergedPrompt } from "@/lib/geo/visibility/mentions";
import { fmt, plural } from "../track/ui";
import { PlatformLabel } from "./parts";
import { MentionState } from "./MentionState";
import { WEEKS, dayOfKey, daysOf, weeksOf } from "./weeks";

/**
 * When each mention was first seen: the last 16 weeks as bars, then the picked week's mentions by day.
 * Free: it reads what's saved on this computer, under the same search and platform as the table.
 */

/** The most rows it reads: the newest ones. It says so when there are more. */
const MOST = 5000;
/** A week shows this many mentions. The table below has them all. */
const SHOWN = 60;

const short = (key: string) => dayOfKey(key).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** `read` gives the newest rows, up to a limit, and how many there are. `version` changes when they should be read again. */
export function Timeline({
  read,
  version,
  picked,
  rowId,
  onPick,
}: {
  read: (most: number) => Promise<{ rows: MergedPrompt[]; total: number }>;
  version: string;
  picked: string | null;
  rowId: (p: MergedPrompt) => string;
  onPick: (p: MergedPrompt) => void;
}) {
  const [data, setData] = useState<{ rows: MergedPrompt[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [week, setWeek] = useState<string | null>(null);
  const tip = useTip();
  useEffect(() => {
    let live = true;
    read(MOST)
      .then((found) => {
        if (!live) return;
        setData(found);
        setError(null);
      })
      .catch((err) => live && setError((err as Error).message));
    return () => {
      live = false;
    };
    // `version` names everything `read` depends on.
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  const { weeks, earlier, undated } = useMemo(() => weeksOf(data?.rows ?? [], new Date()), [data]);

  if (error)
    return (
      <p className="px-4 py-8 text-center text-xs text-danger" role="alert">
        {error}
      </p>
    );
  if (!data)
    return (
      <p className="flex items-center justify-center gap-1.5 px-4 py-10 text-xs text-ink2" role="status">
        <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Loading…
      </p>
    );

  // The newest week that has any, until one is picked.
  const shown = weeks.find((w) => w.start === week) ?? [...weeks].reverse().find((w) => w.rows.length) ?? weeks[weeks.length - 1];
  const most = Math.max(1, ...weeks.map((w) => w.rows.length));
  const cited = shown.rows.filter((r) => r.cited).length;
  const listed = daysOf(shown.rows);
  const unread = data.total - data.rows.length;
  let left = SHOWN;

  return (
    <div className="flex flex-col gap-3 border-b border-line px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 className="font-semibold text-ink">Mentions by the week they were first seen</h3>
        <span className="flex flex-wrap gap-4">
          <Key color="var(--s1)" shape="square">
            In the AI mentions database
          </Key>
          <Key color="var(--s2)" shape="square">
            Only in your checks and searches
          </Key>
        </span>
      </div>
      <div ref={tip.box} className="relative">
        <div className="overflow-x-auto">
          <div role="group" aria-label={`Mentions first seen in each of the last ${WEEKS} weeks. Use the arrow keys to move between them.`} onKeyDown={moveBetweenMarks} className="flex h-[172px] min-w-[680px] items-stretch gap-1 p-0.5">
            {weeks.map((w) => {
              const on = w.start === shown.start;
              const total = w.rows.length;
              return (
                <button
                  key={w.start}
                  type="button"
                  data-mark
                  tabIndex={on ? 0 : -1}
                  aria-pressed={on}
                  aria-label={`Week of ${short(w.start)}: ${plural(total, "mention")}, ${fmt(w.database)} in the AI mentions database, ${fmt(w.own)} only in your checks and searches`}
                  onClick={() => setWeek(w.start)}
                  {...tip.on({ title: `Week of ${short(w.start)}`, rows: [["In the database", fmt(w.database)], ["Only your checks", fmt(w.own)], ["Total", fmt(total)]] })}
                  className={`flex min-w-0 flex-1 flex-col items-center justify-end gap-0.5 rounded-md pb-1 ${MARK} ${on ? "bg-tint" : "hover:bg-raise"}`}
                >
                  <span className="text-[11px] leading-4 text-ink tabular-nums">{total ? fmt(total) : ""}</span>
                  {w.own > 0 && <span aria-hidden className="w-[70%] rounded-t-[3px] bg-s2" style={{ height: Math.max(2, (w.own / most) * 118) }} />}
                  {w.database > 0 && <span aria-hidden className={`w-[70%] bg-s1 ${w.own ? "" : "rounded-t-[3px]"}`} style={{ height: Math.max(2, (w.database / most) * 118) }} />}
                  <span className="text-[11px] leading-4 whitespace-nowrap text-ink2">{short(w.start)}</span>
                </button>
              );
            })}
          </div>
        </div>
        {tip.card}
      </div>
      {(earlier > 0 || undated > 0 || unread > 0) && (
        <p className="text-[11px] leading-4 text-ink2">
          {[
            earlier > 0 && `${fmt(earlier)} first seen before ${short(weeks[0].start)}`,
            undated > 0 && `${fmt(undated)} with no date saved`,
            unread > 0 && `${fmt(unread)} older ones aren't read here`,
          ]
            .filter(Boolean)
            .join(" · ")}
          . The table below has them all.
        </p>
      )}
      <h3 className="text-[13px] leading-5 font-semibold text-ink" aria-live="polite">
        Week of {short(shown.start)}: {shown.rows.length ? `${plural(shown.rows.length, "mention")} first seen, ${fmt(cited)} cite you` : "nothing new was seen"}
      </h3>
      {listed.map(({ day, rows }) => {
        if (left <= 0) return null;
        const cards = rows.slice(0, left);
        left -= cards.length;
        return (
          <section key={day} aria-label={short(day)} className="grid grid-cols-[3.75rem_minmax(0,1fr)] gap-x-3">
            <h4 className="pt-2 text-right font-medium text-ink">{short(day)}</h4>
            <ul className="overflow-hidden rounded-lg border border-line [&>li+li]:border-t [&>li+li]:border-line">
              {cards.map((p) => {
                const on = picked === rowId(p);
                return (
                  <li key={rowId(p)}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => onPick(p)}
                      className={`flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${on ? "bg-tint" : "hover:bg-raise"}`}
                    >
                      <span className="min-w-0 flex-1 text-ink [overflow-wrap:anywhere]">
                        <SiteText untrusted>{p.question}</SiteText>
                      </span>
                      <PlatformLabel label={p.platform} />
                      <span className="w-24 shrink-0">
                        <MentionState p={p} />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {shown.rows.length > SHOWN && <p className="text-[11px] text-ink2">And {fmt(shown.rows.length - SHOWN)} more that week, in the table below.</p>}
    </div>
  );
}
