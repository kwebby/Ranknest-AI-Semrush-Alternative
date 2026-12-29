"use client";

import { useEffect, useMemo, useState } from "react";
import { LoaderCircle, Search, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Pager } from "@/components/ui/Pager";
import { SortableTh } from "@/components/ui/SortableTh";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import {
  ANSWER_PLATFORMS,
  PLATFORM_LABEL,
  PLATFORM_SHORT,
  QUEUED_PLATFORMS,
  SOURCE_LABEL,
  type KeywordFilter,
  type VisKeyword,
  type VisPlatform,
} from "@/lib/geo/visibility/types";
import type { SetRow } from "./board";
import { Panel, btnGhost, dayOf, fmt, linkCls, pickCls, plural, rowOn, tight } from "./ui";
import { trackFetch, type Track } from "./useTrack";

/**
 * The saved set: every keyword, where it came from, and what it's been checked on. The server
 * filters, sorts and pages it. A keyword that's done for the picked platforms is marked, because the
 * next batch skips it. Removing keywords asks first.
 */

const KW_COLS = ["keyword", "checked", "source", "impressions", "clicks", "position", "volume"];
export const PLATFORM_ORDER: readonly VisPlatform[] = [...QUEUED_PLATFORMS, ...ANSWER_PLATFORMS];

type Done = "all" | "unchecked" | "checked";
interface Progress {
  checked: number;
  toGo: number;
  unanswered: number;
}

/** The platforms a keyword has a result on, in the app's one platform order. */
export const checkedOnList = (k: VisKeyword): VisPlatform[] => PLATFORM_ORDER.filter((p) => !!k.checkedOn?.[p]);

/** A keyword's state for the platforms that are picked: done, done on some, or not checked. */
export function checkedState(k: SetRow): { tone: StatusTone; word: string } {
  if (!checkedOnList(k).length) return { tone: "off", word: "Not checked yet" };
  return { tone: k.done ? "ok" : "mid", word: `Checked ${dayOf(k.checkedAt)}` };
}

/**
 * "Checked 29 Oct", then the platforms. One checked on only some of the picked ones says which are
 * still to do.
 */
function Checked({ k, platforms }: { k: SetRow; platforms: VisPlatform[] }) {
  const on = checkedOnList(k);
  const { tone, word } = checkedState(k);
  const missing = PLATFORM_ORDER.filter((p) => platforms.includes(p) && !k.checkedOn?.[p]);
  return (
    <span className="flex flex-col" title={on.map((p) => `${PLATFORM_LABEL[p]}: ${new Date(k.checkedOn![p]!).toLocaleString()}`).join("\n") || undefined}>
      <StatusMark tone={tone}>{word}</StatusMark>
      {on.length > 0 && (
        <span className="text-[11px] leading-4 text-ink2">
          {on.map((p) => PLATFORM_SHORT[p]).join(", ")}
          {!k.done && missing.length > 0 && ` · not yet on ${missing.map((p) => PLATFORM_SHORT[p]).join(", ")}`}
        </span>
      )}
    </span>
  );
}

export function KeywordTable({
  track,
  filter,
  platforms,
  language,
  version,
  picked: pickedKey,
  onPick,
  onChanged,
}: {
  track: Track;
  filter: KeywordFilter;
  platforms: VisPlatform[];
  language: string;
  version: number;
  /** The keyword in the details panel. */
  picked: string | null;
  onPick: (k: SetRow) => void;
  onChanged: () => Promise<void>;
}) {
  const trackQs = track.qs;
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<{ key: string | null; dir: "asc" | "desc" }>({ key: null, dir: "desc" });
  const [search, setSearch] = useState("");
  const [done, setDone] = useState<Done>("all");
  const [rows, setRows] = useState<SetRow[]>([]);
  const [pages, setPages] = useState(1);
  const [filtered, setFiltered] = useState(0);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Earlier checks still coming in: load again in a moment, so the highlights fill in.
  const [catchingUp, setCatchingUp] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!catchingUp) return;
    const timer = setTimeout(() => setTick((t) => t + 1), 2500);
    return () => clearTimeout(timer);
  }, [catchingUp, tick]);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [confirmRemove, setConfirmRemove] = useState(false);

  const query = useMemo(() => ({ ...filter, search: search || undefined }), [filter, search]);
  const platformList = platforms.join(",");
  useEffect(() => setPage(0), [query, sort, done, platformList]);
  useEffect(() => {
    let live = true;
    setLoading(true);
    const qs = trackQs({ page: page + 1, size: 100, sort: sort.key ?? undefined, dir: sort.dir, filter: JSON.stringify(query), platforms: platformList, language, done: done === "all" ? undefined : done });
    void trackFetch<{ rows: SetRow[]; pages: number; filtered: number; progress?: Progress; catchingUp?: boolean }>(`/api/geo/ai-visibility/track/keywords?${qs}`)
      .then((json) => {
        if (!live) return;
        setRows(json.rows ?? []);
        setPages(json.pages ?? 1);
        setFiltered(json.filtered ?? 0);
        setProgress(json.progress ?? null);
        setCatchingUp(!!json.catchingUp);
        setLoadError(null);
      })
      .catch((err) => {
        if (!live) return;
        setRows([]);
        setLoadError((err as Error).message);
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [trackQs, page, sort, query, done, platformList, language, version, tick]);

  // Keywords marked in one site's set mean nothing in another's.
  const about = `${track.property} ${track.target}`;
  useEffect(() => setMarked(new Set()), [about]);

  const sorter = {
    key: sort.key,
    dir: sort.dir,
    can: (k: string) => KW_COLS.includes(k),
    // Text columns A–Z, position best first, the rest (Checked: newest) highest first.
    toggle: (k: string) => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: k === "keyword" || k === "position" || k === "source" ? "asc" : "desc" })),
  };

  return (
    <Panel
      title="The saved set"
      action={
        <>
          {progress && (
            <span className="text-xs text-ink2">
              <b className="text-ink tabular-nums">{fmt(progress.checked)}</b> checked · <b className="text-ink tabular-nums">{fmt(progress.toGo)}</b> to go
            </span>
          )}
          <span className="text-xs text-ink2">{fmt(filtered)} shown</span>
          <label className="flex items-center gap-1.5 text-xs text-ink2">
            Show
            <select value={done} onChange={(e) => setDone(e.target.value as Done)} className="rn-in w-36" aria-label="Which keywords to show">
              <option value="all">All</option>
              <option value="unchecked">Unchecked only</option>
              <option value="checked">Checked only</option>
            </select>
          </label>
          <label className="relative">
            <span className="sr-only">Search the keywords</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search" className="rn-in w-40 pl-8" />
          </label>
          {marked.size > 0 && (
            <button type="button" className={btnGhost} onClick={() => setConfirmRemove(true)}>
              <Trash2 aria-hidden /> Remove {fmt(marked.size)}
            </button>
          )}
        </>
      }
    >
      <div className="overflow-x-auto">
        <table className={`rn-tbl min-w-[860px] ${tight}`}>
          <thead>
            <tr>
              <th scope="col" className="relative w-8">
                <span className="sr-only">Select</span>
              </th>
              <SortableTh sort={sorter} col="keyword">Keyword</SortableTh>
              <SortableTh sort={sorter} col="checked">Checked</SortableTh>
              <SortableTh sort={sorter} col="source">Source</SortableTh>
              <SortableTh sort={sorter} col="impressions" align="right" className="text-right">Impressions</SortableTh>
              <SortableTh sort={sorter} col="clicks" align="right" className="text-right">Clicks</SortableTh>
              <SortableTh sort={sorter} col="position" align="right" className="text-right">Position</SortableTh>
              <SortableTh sort={sorter} col="volume" align="right" className="text-right">Volume</SortableTh>
            </tr>
          </thead>
          <tbody>
            {loading && !rows.length ? (
              <tr>
                <td colSpan={8} className="py-8! text-center text-ink2">
                  <span role="status" className="inline-flex items-center gap-1.5">
                    <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Loading…
                  </span>
                </td>
              </tr>
            ) : loadError ? (
              <tr>
                <td colSpan={8} className="py-8! text-center text-danger" role="alert">
                  The keywords could not be loaded: {loadError}
                </td>
              </tr>
            ) : !rows.length ? (
              <tr>
                <td colSpan={8} className="py-8! text-center text-ink2">
                  {search
                    ? "No keyword matches."
                    : done === "unchecked" && progress?.checked
                      ? "Every keyword here is checked on these platforms."
                      : done === "checked"
                        ? "None of these keywords is checked on these platforms yet."
                        : "No keywords yet. Load them from the sources above."}
                  {done !== "all" && (
                    <button type="button" className={`ml-2 cursor-pointer ${linkCls}`} onClick={() => setDone("all")}>
                      Show all
                    </button>
                  )}
                </td>
              </tr>
            ) : (
              rows.map((k) => {
                const on = pickedKey === k.key;
                return (
                  <tr key={k.key} className={on ? rowOn : undefined}>
                    <td>
                      <input
                        type="checkbox"
                        className="block size-3.5 cursor-pointer accent-acc"
                        aria-label={`Select ${k.keyword}`}
                        checked={marked.has(k.key)}
                        onChange={(e) => {
                          const mark = e.target.checked;
                          setMarked((prev) => {
                            const next = new Set(prev);
                            if (mark) next.add(k.key);
                            else next.delete(k.key);
                            return next;
                          });
                        }}
                      />
                    </td>
                    <td className="min-w-[190px]">
                      <button type="button" aria-pressed={on} onClick={() => onPick(k)} className={pickCls}>
                        <SiteText untrusted>{k.keyword}</SiteText>
                      </button>
                      {k.branded && <span className="rn-tag ml-2">Brand</span>}
                      {k.gscStale && (
                        <span className="rn-tag ml-1" title="Search Console did not report it in the latest window: its numbers are from an earlier one">
                          Not in latest window
                        </span>
                      )}
                      {k.aioCited && (
                        <span className="rn-tag ml-1 border-acc" title="DataForSEO's SERP database saw this site cited in the keyword's AI Overview">
                          AIO
                        </span>
                      )}
                    </td>
                    <td className="min-w-[224px]">
                      <Checked k={k} platforms={platforms} />
                    </td>
                    <td className="text-ink2">
                      {k.sources.map((s, i) => (
                        <span key={s} className="mr-1 inline-block whitespace-nowrap last:mr-0">
                          {`${SOURCE_LABEL[s]}${i < k.sources.length - 1 ? "," : ""}`}
                        </span>
                      ))}
                    </td>
                    <td className="text-right tabular-nums">{fmt(k.impressions)}</td>
                    <td className="text-right tabular-nums">{fmt(k.clicks)}</td>
                    <td className="text-right tabular-nums">{k.position != null ? k.position.toFixed(1) : k.rank != null ? `#${k.rank}` : "—"}</td>
                    <td className="text-right tabular-nums">{fmt(k.volume)}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <div className="px-4 pb-4 empty:hidden">
        <Pager page={page} pageCount={pages} onChange={setPage} />
      </div>
      {confirmRemove && (
        <RemoveKeywords
          track={track}
          keys={[...marked]}
          onCancel={() => setConfirmRemove(false)}
          onRemoved={async () => {
            setMarked(new Set());
            setConfirmRemove(false);
            await onChanged();
          }}
        />
      )}
    </Panel>
  );
}

/** Asks before it takes keywords out of the set. It stays open, and says why, if that fails. */
export function RemoveKeywords({ track, keys, onCancel, onRemoved }: { track: Track; keys: string[]; onCancel: () => void; onRemoved: () => Promise<void> }) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setRemoving(true);
    setError(null);
    try {
      await trackFetch("/api/geo/ai-visibility/track/keywords", { method: "POST", body: JSON.stringify({ property: track.property || undefined, target: track.target || undefined, action: "remove", keys }) });
      await onRemoved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRemoving(false);
    }
  };
  return (
    <ConfirmDialog
      title={`Remove ${plural(keys.length, "keyword")} from the set?`}
      detail="They are no longer checked on re-checks. Past runs keep their results. Loading from the same source again brings them back."
      confirmLabel="Remove"
      busy={removing}
      onConfirm={() => void remove()}
      onCancel={onCancel}
    >
      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      )}
    </ConfirmDialog>
  );
}
