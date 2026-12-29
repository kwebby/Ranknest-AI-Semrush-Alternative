"use client";

import { useEffect, useMemo, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { PLATFORM_SHORT, type KeywordFilter, type SkippedCheck, type VisPlatform } from "@/lib/geo/visibility/types";
import { CARDS, PAGE_ROWS, POOL_ROWS, afterBatch, isNextBatch, laneCounts, sentTo, splitNext, splitPool, type BatchChoice, type SetPage, type SetRow } from "./board";
import { dayOf, fmt, plural } from "./ui";
import { trackFetch, type Track } from "./useTrack";

/**
 * The batch on the price card, as three columns: what's waiting, what the batch would check, and what
 * it skips because it's checked already. Only reads, so it's free: picking a card shows its details,
 * and only the Check button can start a run, after its price question.
 */

interface Lists {
  waiting: SetRow[];
  batch: SetRow[];
  skipped: SetRow[];
}

export interface BoardBatch {
  /** The price card's count for the chosen option. Null while it's being worked out. */
  keywords: number | null;
  /** Of those, how many aren't in the set yet: they're fetched from Labs when the run starts. */
  fromLabs: number;
  progress: { checked: number; toGo: number; unanswered: number; notFetched: number } | null;
  skipped: SkippedCheck[];
}

/** The first keywords of each column, read from the set in the order a run takes them. */
function useLists(track: Track, filter: KeywordFilter, platforms: VisPlatform[], language: string, choice: BatchChoice, version: number): { lists: Lists | null; error: string | null } {
  const trackQs = track.qs;
  const platformList = platforms.join(",");
  const { mode, top, recheck, kind } = choice;
  const [state, setState] = useState<{ lists: Lists | null; error: string | null }>({ lists: null, error: null });
  useEffect(() => {
    let live = true;
    const read = async (extra: Record<string, string | number | undefined>): Promise<SetPage<SetRow>> => {
      const qs = trackQs({ filter: JSON.stringify(filter), platforms: platformList, language, ...extra });
      const json = await trackFetch<Partial<SetPage<SetRow>>>(`/api/geo/ai-visibility/track/keywords?${qs}`);
      return { rows: json.rows ?? [], page: json.page ?? 1 };
    };
    const load = async (): Promise<Lists> => {
      if (!isNextBatch({ recheck, kind })) {
        const { batch, rest } = splitPool((await read({ size: POOL_ROWS })).rows, { mode, top, recheck, kind });
        return { batch, waiting: rest, skipped: [] };
      }
      const after = afterBatch({ mode, top });
      const [first, later, skipped] = await Promise.all([
        read({ size: PAGE_ROWS, done: "unchecked" }),
        after && after.page > 1 ? read({ size: PAGE_ROWS, done: "unchecked", page: after.page }) : null,
        read({ size: PAGE_ROWS, done: "checked", sort: "checked", dir: "desc" }),
      ]);
      return { ...splitNext({ mode, top }, first.rows, later), skipped: skipped.rows };
    };
    const timer = setTimeout(() => {
      load()
        .then((lists) => live && setState({ lists, error: null }))
        .catch((err) => live && setState({ lists: null, error: (err as Error).message }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [trackQs, filter, platformList, language, mode, top, recheck, kind, version]);
  return state;
}

export function KeywordBoard({
  track,
  filter,
  platforms,
  language,
  choice,
  version,
  batch,
  pricing,
  picked,
  onPick,
}: {
  track: Track;
  filter: KeywordFilter;
  platforms: VisPlatform[];
  language: string;
  choice: BatchChoice;
  version: number;
  batch: BoardBatch;
  pricing: boolean;
  picked: string | null;
  onPick: (k: SetRow) => void;
}) {
  const { lists, error } = useLists(track, filter, platforms, language, choice, version);
  const next = isNextBatch(choice);
  const own = !!track.data?.own;
  const counts = useMemo(() => (batch.keywords !== null && batch.progress ? laneCounts(next, batch.keywords, batch.progress) : null), [next, batch.keywords, batch.progress]);

  if (error)
    return (
      <p className="rounded-lg border border-line bg-panel px-4 py-8 text-center text-xs text-danger" role="alert">
        The keywords could not be loaded: {error}
      </p>
    );
  if (!lists)
    return (
      <p className="flex h-[clamp(300px,52vh,540px)] items-center justify-center gap-1.5 text-xs text-ink2" role="status">
        <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Loading…
      </p>
    );

  const size = (k: SetRow) => (own ? (k.impressions != null ? plural(k.impressions, "impression") : "No impressions known") : k.volume != null ? `${fmt(k.volume)} searches a month` : "No search volume known");
  const checked = (k: SetRow) => (k.checkedAt ? `Checked ${dayOf(k.checkedAt)}` : "");
  // What a card in the batch sends. Not shown when the server's list of skipped checks may be cut short.
  const sends = (k: SetRow) => {
    if (batch.skipped.length >= 500) return size(k);
    const to = sentTo(k, platforms, next, batch.skipped);
    if (!to.length) return "Nothing to send";
    return to.length < platforms.length ? `Only ${to.map((p) => PLATFORM_SHORT[p]).join(", ")}: ${plural(to.length, "check")}` : plural(to.length, "check");
  };
  const shared = { picked, onPick, busy: pricing };

  return (
    <div className="flex flex-col gap-2">
      <div aria-busy={pricing || undefined} className={`flex h-[clamp(300px,52vh,540px)] gap-3 overflow-x-auto pb-1 ${pricing ? "opacity-70 transition-opacity motion-reduce:transition-none" : ""}`}>
        <Lane {...shared} title={next ? "Waiting" : "Not in this batch"} tone="off" count={counts?.waiting ?? null} rows={lists.waiting} line={(k) => [size(k), next ? "" : checked(k)]} none="Nothing is waiting" />
        <Lane
          {...shared}
          current
          title="In this batch"
          tone="mid"
          count={counts?.batch ?? null}
          rows={lists.batch}
          line={(k) => [size(k), sends(k)]}
          none="Nothing to check"
          fromLabs={batch.fromLabs}
        />
        <Lane
          {...shared}
          title="Checked, skipped"
          tone="ok"
          count={counts?.skipped ?? null}
          rows={lists.skipped}
          line={(k) => [size(k), checked(k)]}
          none={next ? "Nothing is checked on every chosen platform yet" : "Nothing is skipped: a re-check includes keywords already checked"}
        />
      </div>
      {counts && counts.unanswered > 0 && <p className="text-[11px] text-ink2">{plural(counts.unanswered, "keyword")} in a language none of these platforms answers. A check that isn&apos;t sent isn&apos;t charged.</p>}
    </div>
  );
}

function Lane({
  title,
  tone,
  count,
  rows,
  line,
  none,
  fromLabs = 0,
  current,
  busy,
  picked,
  onPick,
}: {
  title: string;
  tone: StatusTone;
  count: number | null;
  rows: SetRow[];
  line: (k: SetRow) => string[];
  none: string;
  /** How many of them aren't in the set yet, so they can't be listed. */
  fromLabs?: number;
  current?: boolean;
  busy: boolean;
  picked: string | null;
  onPick: (k: SetRow) => void;
}) {
  // Never more cards than the lane's own count says it has.
  const cards = rows.slice(0, count === null ? CARDS : Math.min(CARDS, count));
  const labs = Math.min(fromLabs, count ?? 0);
  const more = Math.max(0, (count ?? cards.length) - cards.length - labs);
  return (
    <section aria-label={count === null ? title : `${title}: ${plural(count, "keyword")}`} className={`flex min-w-70 flex-1 flex-col overflow-hidden rounded-lg border bg-panel text-xs ${current ? "border-acc" : "border-line"}`}>
      <div className={`flex min-h-10 items-center justify-between gap-2 border-b border-line px-3 py-1.5 ${current ? "bg-tint" : ""}`}>
        <h3 className="font-semibold text-ink">
          <StatusMark tone={tone}>{title}</StatusMark>
        </h3>
        <span className="font-medium text-ink2 tabular-nums">{count === null || busy ? "…" : fmt(count)}</span>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5">
        {cards.map((k) => {
          const on = picked === k.key;
          return (
            <li key={k.key}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => onPick(k)}
                className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-[7px] text-left focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${on ? "bg-tint" : "hover:bg-raise"}`}
              >
                <span className="text-ink [overflow-wrap:anywhere]">
                  <SiteText untrusted>{k.keyword}</SiteText>
                </span>
                <span className="text-[11px] leading-4 text-ink2">{line(k).filter(Boolean).join(" · ")}</span>
              </button>
            </li>
          );
        })}
        <li className="px-2.5 py-2 text-[11px] leading-4 text-ink2">
          {labs > 0 && <span className="block">{`${cards.length ? "And " : ""}${plural(labs, "keyword")} from Labs, fetched when the run starts`}</span>}
          {more > 0 ? `And ${fmt(more)} more` : labs > 0 ? null : cards.length ? "That is all of them" : none}
        </li>
      </ul>
    </section>
  );
}
