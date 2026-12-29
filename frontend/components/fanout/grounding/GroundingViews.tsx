"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { LoaderCircle } from "lucide-react";
import { PlatformIcon, PlatformName, fmt, plural } from "@/components/aivis/track/ui";
import { moveBetweenMarks } from "@/components/reports/kit";
import { StatusMark } from "@/components/v2/StatusMark";
import { GROUNDING_HELP, GROUNDING_LABEL, type GroundingRow, type GroundingState } from "@/lib/geo/grounding/types";
import { PLATFORM_LABEL, PLATFORM_SHORT, type VisPlatform } from "@/lib/geo/visibility/types";
import { FullScreenButton, FullView } from "../FullView";
import { cardCls } from "../MapStage";
import { Problem, SearchText } from "../ui";
import { STATE_TONE, groundingFetch, stateText } from "./ui";
import { lanesFor, type MatrixRow } from "./views";

/** The Grounding page's Matrix and Board, above its table. Both only read. */

/** The arrow keys move between the cells that hold an answer, skipping the empty ones. */
function moveInGrid(e: KeyboardEvent<HTMLElement>): void {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const from = (document.activeElement as HTMLElement | null)?.dataset;
  const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
  if (!step || from?.r === undefined || from.c === undefined) return;
  e.preventDefault();
  const rows = e.currentTarget.querySelectorAll("tbody tr").length;
  const columns = e.currentTarget.querySelectorAll("thead th").length;
  for (let r = Number(from.r) + step[0], c = Number(from.c) + step[1]; r >= 0 && r < rows && c >= 0 && c < columns; r += step[0], c += step[1]) {
    const cell = e.currentTarget.querySelector<HTMLElement>(`[data-r="${r}"][data-c="${c}"]`);
    if (cell) return cell.focus();
  }
}

const MATRIX = "Every keyword on every platform";

/**
 * Every keyword of this page of the table, on every platform. Its full-screen button (./FullView) shows the
 * same matrix over the whole window, and a cell picked there is picked on the page too.
 */
export function GroundingMatrix({ rows, platforms, picked, onPick }: { rows: MatrixRow[]; platforms: VisPlatform[]; picked: string | null; onPick: (row: GroundingRow) => void }) {
  const [full, setFull] = useState(false);
  const fullButton = useRef<HTMLButtonElement | null>(null);
  return (
    <div className="border-b border-line">
      <MatrixTable rows={rows} platforms={platforms} picked={picked} onPick={onPick} className="max-h-[clamp(300px,52vh,540px)]" />
      <div className="flex items-start gap-3 border-t border-line px-4 py-1.5">
        <p className="min-w-0 flex-1 py-0.5 text-[11px] leading-4 text-ink2">
          The same rows as this page of the table.
          {rows.some((row) => row.whole && platforms.some((p) => !row.cells[p])) ? " “None” means no answer is saved: it wasn't checked there, or the platform showed none." : ""}
          {rows.some((row) => !row.whole) ? " “—” means no saved answer, or one that isn't among these rows." : ""}
        </p>
        <FullScreenButton what="the matrix" buttonRef={fullButton} onOpen={() => setFull(true)} />
      </div>
      {full && (
        <FullView title={MATRIX} note="The same rows as this page of the table." opener={fullButton} onClose={() => setFull(false)}>
          <MatrixTable rows={rows} platforms={platforms} picked={picked} onPick={onPick} className="min-h-0 flex-1" />
        </FullView>
      )}
    </div>
  );
}

function MatrixTable({ rows, platforms, picked, onPick, className }: { rows: MatrixRow[]; platforms: VisPlatform[]; picked: string | null; onPick: (row: GroundingRow) => void; className: string }) {
  // The cell Tab goes to: the one that's picked, or the first.
  const first = platforms.map((p) => rows[0]?.cells[p]).find((r) => r)?.id;
  const entry = rows.some((row) => platforms.some((p) => row.cells[p]?.id === picked)) ? picked : first;
  return (
    <div role="group" aria-label={`${MATRIX}. Use the arrow keys to move.`} onKeyDown={moveInGrid} className={`overflow-auto ${className}`}>
      <table className="rn-tbl" style={{ minWidth: 150 + platforms.length * 112 }}>
        <caption className="sr-only">Where you stand for each keyword, on each platform</caption>
        <thead className="sticky top-0 z-[1]">
          <tr>
            <th scope="col">Keyword</th>
            {platforms.map((p) => (
              <th key={p} scope="col" title={PLATFORM_LABEL[p]} className="px-1!">
                <span className="inline-flex items-center gap-1.5">
                  <PlatformIcon platform={p} size={14} />
                  {PLATFORM_SHORT[p]}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={row.key}>
              <th scope="row" className="min-w-40 border-b-0! border-line text-xs! [tr+tr>&]:border-t font-medium! whitespace-normal! text-ink! [overflow-wrap:anywhere]">
                <SearchText>{row.keyword}</SearchText>
              </th>
              {platforms.map((p, c) => {
                const cell = row.cells[p];
                if (!cell)
                  return (
                    <td key={p} className="px-3! text-ink3" title={row.whole ? `No answer is saved from ${PLATFORM_LABEL[p]}: it wasn't checked there, or it showed none` : "No saved answer, or one that isn't among these rows"}>
                      {row.whole ? "None" : "—"}
                    </td>
                  );
                const on = cell.id === picked;
                return (
                  <td key={p} className="px-1!">
                    <button
                      type="button"
                      data-r={r}
                      data-c={c}
                      tabIndex={cell.id === entry ? 0 : -1}
                      aria-pressed={on}
                      aria-label={`${row.keyword} on ${PLATFORM_LABEL[p]}: ${stateText(cell.state, cell.position)}`}
                      onClick={() => onPick(cell)}
                      className={`flex min-h-9 w-full min-w-26 items-center rounded-md px-2 py-0.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${cardCls(on)}`}
                    >
                      <StatusMark wrap tone={STATE_TONE[cell.state]}>
                        {stateText(cell.state, cell.position)}
                      </StatusMark>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A lane shows this many cards. Its count is always all of them. */
const CARDS = 50;

interface Lane {
  state: GroundingState;
  rows: GroundingRow[];
  total: number;
}

/** Each state's keywords, the ones with the most impressions first, under the same filters as the table. */
export function GroundingBoard({ qs, platform, state, search, version, picked, onPick }: { qs: string; platform: VisPlatform | ""; state: string; search: string; version: number; picked: string | null; onPick: (row: GroundingRow) => void }) {
  const [found, setFound] = useState<{ lanes: Lane[]; error: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      Promise.all(
        lanesFor(state).map(async (lane): Promise<Lane> => {
          const sp = new URLSearchParams(qs);
          if (platform) sp.set("platform", platform);
          if (search) sp.set("search", search);
          sp.set("state", lane);
          sp.set("size", String(CARDS));
          const json = await groundingFetch<{ rows: GroundingRow[]; total: number }>(`/api/geo/query-fan-out/grounding?${sp}`);
          return { state: lane, rows: json.rows, total: json.total };
        }),
      )
        .then((lanes) => live && setFound({ lanes, error: null }))
        .catch((err) => live && setFound({ lanes: [], error: (err as Error).message }));
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [qs, platform, state, search, version, attempt]);

  if (found?.error)
    return (
      <div className="border-b border-line p-4">
        <Problem onRetry={() => setAttempt((n) => n + 1)}>The board could not be loaded: {found.error}</Problem>
      </div>
    );
  return (
    <div className="flex h-[clamp(300px,52vh,540px)] gap-3 overflow-x-auto border-b border-line px-4 py-2.5">
      {!found && (
        <p role="status" className="m-auto flex items-center gap-1.5 text-xs text-ink2">
          <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Loading…
        </p>
      )}
      {found?.lanes.map((lane) => {
        const anyOn = lane.rows.some((r) => r.id === picked);
        return (
          <section key={lane.state} aria-label={`${GROUNDING_LABEL[lane.state]}: ${lane.total}`} className="flex w-80 shrink-0 flex-col overflow-hidden rounded-lg border border-line bg-sunk text-xs">
            <div className="flex min-h-10 items-center justify-between gap-2 border-b border-line px-3 py-1.5">
              <h3 className="font-semibold text-ink">
                <StatusMark tone={STATE_TONE[lane.state]}>{GROUNDING_LABEL[lane.state]}</StatusMark>
              </h3>
              <span className="text-ink2 tabular-nums">{fmt(lane.total)}</span>
            </div>
            <div role="group" aria-label="Cards. Use the arrow keys to move between them." onKeyDown={moveBetweenMarks} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5">
              <p className="text-[11px] leading-4 text-ink2">{GROUNDING_HELP[lane.state]}</p>
              {lane.rows.length === 0 && <p className="text-ink2">Nothing here.</p>}
              {lane.rows.map((r, i) => {
                const on = r.id === picked;
                return (
                  <button
                    key={r.id}
                    type="button"
                    data-mark
                    tabIndex={on || (!anyOn && i === 0) ? 0 : -1}
                    aria-pressed={on}
                    onClick={() => onPick(r)}
                    className={`flex shrink-0 flex-col gap-1.5 rounded-lg px-3 py-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${cardCls(on)}`}
                  >
                    <span className="font-medium [overflow-wrap:anywhere]">
                      <SearchText>{r.keyword}</SearchText>
                    </span>
                    <span className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-ink2">
                      <PlatformName platform={r.platform} short={PLATFORM_SHORT[r.platform]} />
                      <span>{r.impressions == null ? "No impressions known" : plural(r.impressions, "impression")}</span>
                    </span>
                  </button>
                );
              })}
              {lane.total > lane.rows.length && <p className="text-[11px] text-ink2">And {fmt(lane.total - lane.rows.length)} more, in the table below.</p>}
            </div>
          </section>
        );
      })}
    </div>
  );
}
