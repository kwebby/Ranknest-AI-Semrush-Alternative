"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle, Maximize2, PauseCircle, Settings2, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import type { BrainNodeKind, BrainSearchHit, BrainStats } from "@/lib/brain/types";
import { ACTIVITY_KINDS, MEMORY_KINDS, kindMeta } from "@/components/brain/palette";
import { nodeSite } from "@/components/brain/rows";
import { fetchJson } from "@/components/brain/useBrainGraph";
import { AllChip, ChipGroupLabel, ChipRow, FilterChip } from "@/components/graph/FilterChip";
import { GraphSearchBox, type SearchOption } from "@/components/graph/GraphSearchBox";

/**
 * The strip above the Brain: search, zoom-to-fit, memory, the views and the kind filters.
 *
 * Search is the user's way back INTO their own history ("what did I find about ai seo?"),
 * so it does two things at once: it lights up every match in the graph (the engine dims the
 * rest) and it lists them, so a match that is off-screen or filtered out is still one click
 * away. The request is debounced and the previous one aborted, because the endpoint may run
 * an embedding call per keystroke otherwise.
 *
 * Kind chips are split into Activity (runs) and Memory (entities) — the same split the graph
 * makes with squares and dots, so the filter teaches the legend.
 *
 * The search box and the chips are components/graph's, shared with the internal-links map.
 */

/** Search inside one Brain (`scope`; "" = General). */
export function useBrainSearch(query: string, scope: string) {
  const [hits, setHits] = useState<BrainSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      setSearching(false);
      setFailed(false);
      return;
    }
    const ctl = new AbortController();
    setSearching(true);
    const t = setTimeout(() => {
      fetchJson<{ hits: BrainSearchHit[] }>(`/api/brain/search?${new URLSearchParams({ q, k: "20", scope })}`, {
        signal: ctl.signal,
      })
        .then((res) => {
          setHits(res.hits ?? []);
          setFailed(false);
        })
        .catch((e: unknown) => {
          if ((e as { name?: string }).name === "AbortError") return;
          setHits([]);
          setFailed(true);
        })
        .finally(() => {
          if (!ctl.signal.aborted) setSearching(false);
        });
    }, 300);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [query, scope]);

  return { hits, searching, failed };
}

/** The Brain's hits as the shared search box lists them. */
function SearchBox({
  query,
  setQuery,
  hits,
  searching,
  failed,
  onPick,
}: {
  query: string;
  setQuery: (q: string) => void;
  hits: BrainSearchHit[];
  searching: boolean;
  failed: boolean;
  onPick: (hit: BrainSearchHit) => void;
}) {
  // Memoised: a new options array resets the highlighted row.
  const options = useMemo<SearchOption[]>(
    () =>
      hits.map((hit) => {
        const meta = kindMeta(hit.node.kind);
        const site = nodeSite(hit.node);
        return {
          id: hit.node.id,
          label: hit.node.label,
          detail: `${meta.label}${hit.via !== "lexical" ? " · meaning match" : ""}${hit.snippet ? ` · ${hit.snippet}` : ""}`,
          color: meta.color,
          shape: meta.shape,
          ...(site ? { site } : {}),
        };
      }),
    [hits],
  );
  return (
    <GraphSearchBox
      query={query}
      setQuery={setQuery}
      options={options}
      searching={searching}
      failed={failed}
      onPick={(id) => {
        const hit = hits.find((h) => h.node.id === id);
        if (hit) onPick(hit);
      }}
      placeholder="Search your brain: a keyword, a site, a question..."
      ariaLabel="Search your brain"
      searchingText="Searching your brain..."
      failedText="Search is unavailable right now."
      emptyText="Nothing in your brain matches that yet."
      // AI chat and AI tools write some of these names and summaries.
      untrusted
      className="max-w-100 flex-[1_1_200px]"
    />
  );
}

function KindChip({ kind, count, on, onToggle }: { kind: BrainNodeKind; count: number; on: boolean; onToggle: (kind: BrainNodeKind) => void }) {
  const meta = kindMeta(kind);
  return <FilterChip label={meta.label} color={meta.color} shape={meta.shape} count={count} on={on} onToggle={() => onToggle(kind)} />;
}

export function BrainToolbar({
  query,
  setQuery,
  search,
  selectedKinds,
  onToggleKind,
  onResetKinds,
  stats,
  onPick,
  onZoomToFit,
  paused,
  onTogglePause,
  onForgetAll,
  brainLabel,
  views,
}: {
  query: string;
  setQuery: (q: string) => void;
  search: ReturnType<typeof useBrainSearch>;
  selectedKinds: readonly BrainNodeKind[];
  onToggleKind: (kind: BrainNodeKind) => void;
  onResetKinds: () => void;
  stats: BrainStats | null;
  onPick: (hit: BrainSearchHit) => void;
  onZoomToFit: () => void;
  /** null while the preference is loading. */
  paused: boolean | null;
  onTogglePause: () => void;
  onForgetAll: () => Promise<boolean>;
  /** The Brain being shown, as the user knows it ("kelmio.example", "General"). */
  brainLabel: string;
  /** The view switch, at the end of the row. */
  views: ReactNode;
}) {
  const byKind = stats?.byKind ?? {};
  // Only kinds the user actually has — twenty empty chips would read as a to-do list.
  const visible = (kinds: readonly BrainNodeKind[]) =>
    kinds.filter((k) => (byKind[k] ?? 0) > 0 || selectedKinds.includes(k));
  const activity = visible(ACTIVITY_KINDS);
  const memory = visible(MEMORY_KINDS);
  const all = selectedKinds.length === 0;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox
          query={query}
          setQuery={setQuery}
          hits={search.hits}
          searching={search.searching}
          failed={search.failed}
          onPick={onPick}
        />
        <button type="button" onClick={onZoomToFit} title="Fit the whole brain in view" className="rn-btn bg-panel hover:bg-raise">
          <Maximize2 aria-hidden /> Fit
        </button>
        <MemoryMenu paused={paused} onTogglePause={onTogglePause} onForgetAll={onForgetAll} brainLabel={brainLabel} />
        <div className="ml-auto">{views}</div>
      </div>

      {(activity.length > 0 || memory.length > 0) && (
        <div className="-mx-0.5 -my-0.5 flex min-w-0">
          <ChipRow label="Filter by kind">
            <AllChip on={all} onClick={onResetKinds} />
            {activity.length > 0 && <ChipGroupLabel>Activity</ChipGroupLabel>}
            {activity.map((k) => (
              <KindChip key={k} kind={k} count={byKind[k] ?? 0} on={selectedKinds.includes(k)} onToggle={onToggleKind} />
            ))}
            {memory.length > 0 && <ChipGroupLabel>Memory</ChipGroupLabel>}
            {memory.map((k) => (
              <KindChip key={k} kind={k} count={byKind[k] ?? 0} on={selectedKinds.includes(k)} onToggle={onToggleKind} />
            ))}
          </ChipRow>
        </div>
      )}
    </>
  );
}

/**
 * The user's controls over what the Brain keeps. Pausing stops new recording everywhere in
 * the app (tool calls, searches, chats, runs); forgetting everything wipes the map and what AI
 * chat can recall from it. Two-step confirm for the one that cannot be undone.
 */
function MemoryMenu({
  paused,
  onTogglePause,
  onForgetAll,
  brainLabel,
}: {
  paused: boolean | null;
  onTogglePause: () => void;
  onForgetAll: () => Promise<boolean>;
  brainLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        // This Escape is used up: the node's panel stays open.
        e.preventDefault();
        if (box.current?.contains(document.activeElement)) trigger.current?.focus();
      } else if (box.current?.contains(e.target as Node)) return;
      setOpen(false);
      setConfirming(false);
    };
    document.addEventListener("mousedown", close);
    // In the capture phase, so it comes before the panel's own Escape.
    document.addEventListener("keydown", close, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close, true);
    };
  }, [open]);

  // The button that was pressed is gone. Cancel takes the focus, never the destructive one.
  useEffect(() => {
    if (confirming) cancel.current?.focus();
  }, [confirming]);

  return (
    <div ref={box} className="relative">
      <button
        ref={trigger}
        type="button"
        onClick={() => {
          setOpen((o) => !o);
          setConfirming(false);
          setFailed(false);
        }}
        aria-expanded={open}
        title="What the Brain remembers"
        className={`rn-btn bg-panel hover:bg-raise ${paused ? "border-mid" : ""}`}
      >
        {paused ? <PauseCircle aria-hidden /> : <Settings2 aria-hidden />}
        {paused ? "Paused" : "Memory"}
      </button>
      {open && (
        <div role="group" aria-label="Memory" className="rn-pop absolute left-0 top-full z-40 mt-1 w-80 gap-3! p-3! text-xs">
          <label className="flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              role="switch"
              className="peer sr-only"
              checked={paused === false}
              disabled={paused === null}
              onChange={onTogglePause}
            />
            <span
              aria-hidden
              className="relative mt-0.5 h-[18px] w-8 shrink-0 rounded-full bg-line2 transition-colors after:absolute after:left-0.5 after:top-0.5 after:size-3.5 after:rounded-full after:bg-panel after:transition-[left] after:content-[''] peer-checked:bg-acc peer-checked:after:left-4 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-acc motion-reduce:transition-none motion-reduce:after:transition-none"
            />
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">Remember my activity</span>
              <span className="text-[11px] leading-4 text-ink2">
                Tool runs, AI tool calls, searches and chats are added to the Brain of the property you are
                working in, and AI chat draws on it. Applies to every Brain. Turn off to stop recording; what
                is already here stays.
              </span>
            </span>
          </label>
          <div className="h-px shrink-0 bg-line" />
          {confirming ? (
            <div className="flex flex-col gap-2.5" role="alertdialog" aria-label="Forget this Brain?">
              <p className="text-[11px] leading-4 text-ink2">
                This removes every node and connection in the <b className="font-semibold text-ink">{brainLabel}</b> Brain, and everything AI chat
                could recall from them. Other Brains are not touched. It cannot be undone. Your tool history
                itself is not deleted.
              </p>
              <div className="flex justify-end gap-2">
                <button ref={cancel} type="button" disabled={busy} onClick={() => setConfirming(false)} className="rn-btn rn-btn-sm">
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setFailed(false);
                    const ok = await onForgetAll();
                    setBusy(false);
                    if (ok) {
                      setConfirming(false);
                      setOpen(false);
                      trigger.current?.focus();
                    } else setFailed(true);
                  }}
                  className="rn-btn rn-btn-sm rn-btn-danger"
                >
                  {busy && <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />}
                  Forget this Brain
                </button>
              </div>
              {failed && (
                <p role="alert" className="text-[11px] text-ink">
                  That didn&rsquo;t work. Try again.
                </p>
              )}
            </div>
          ) : (
            <button type="button" onClick={() => setConfirming(true)} className="rn-pop-item -mx-1.5 w-auto!">
              <Trash2 aria-hidden className="text-ink2" /> Forget this Brain…
            </button>
          )}
        </div>
      )}
    </div>
  );
}
