"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { KeyRound, LoaderCircle, MessageCircle, RefreshCw, Sprout } from "lucide-react";
import type { BrainNodeKind } from "@/lib/brain/types";
import { ACTIVITY_KINDS, AREAS, MEMORY_KINDS, kindMeta } from "@/components/brain/palette";
import type { BackfillState, BrainGrowth } from "@/components/brain/useBrainGraph";
import { GraphLegend } from "@/components/graph/GraphLegend";
import { SiteText } from "@/components/v2/SiteIcon";

/**
 * Everything that floats over the Brain canvas, and the notice above it.
 *
 * Overlays are deliberately small: the graph is the page, and anything that covers it has to earn
 * the space. The one with its own motion (the ticker's slide) respects reduced motion itself; the
 * engine only governs the canvas.
 */

/** Re-render on a slow clock so relative times ("2m") stay honest without per-row timers. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

const shortAgo = (at: number, now: number): string => {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 45) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
};

/**
 * The map's key — and its switches. Each kind has an eye: turning a tool's kind off hides its
 * runs and everything related to them (the pages llms.txt listed, the keywords a report
 * returned); turning a topic/site/page kind off hides those nodes. The rules live in hide.ts.
 * The legend itself is components/graph/GraphLegend, shared with the internal-links map.
 */
export function Legend({
  present,
  hidden,
  hiddenCount,
  onToggle,
  onShowAll,
  maxHeight,
  onOpen,
}: {
  present: ReadonlyMap<BrainNodeKind, number>;
  hidden: ReadonlySet<BrainNodeKind>;
  /** Nodes off the map because of `hidden`, knock-ons included. */
  hiddenCount: number;
  onToggle: (kind: BrainNodeKind) => void;
  onShowAll: () => void;
  maxHeight: string;
  onOpen: (open: boolean) => void;
}) {
  const items = [...ACTIVITY_KINDS, ...MEMORY_KINDS]
    .filter((k) => present.has(k))
    .map((k) => {
      const meta = kindMeta(k);
      return {
        key: k,
        label: meta.label,
        color: meta.color,
        count: present.get(k) ?? 0,
        shape: meta.shape,
        hideTitle: meta.family === "activity" ? `Hide ${meta.label} and everything related to it` : `Hide ${meta.label}`,
      };
    });
  return (
    <GraphLegend
      items={items}
      hidden={hidden}
      hiddenCount={hiddenCount}
      onToggle={(key) => onToggle(key as BrainNodeKind)}
      onShowAll={onShowAll}
      storageKey="ranknest.brain.legend"
      maxHeight={maxHeight}
      onOpen={onOpen}
      footnote={
        <ul className="flex flex-wrap gap-x-3 gap-y-0.5">
          {AREAS.map((area) => (
            <li key={area.key} className="flex items-center gap-1.5">
              <span aria-hidden className="size-2 rounded-[2px]" style={{ background: area.color }} />
              {area.label}
            </li>
          ))}
        </ul>
      }
    />
  );
}

/** What has just joined the Brain, newest first. `bottom` keeps it above the animation bar. */
export function ActivityTicker({ items, bottom }: { items: BrainGrowth[]; bottom: number }) {
  const now = useNow(20000);
  const rows = items.slice(0, 5);
  if (!rows.length) return null;
  return (
    <div className="pointer-events-none absolute left-2.5 z-[5] w-[208px]" style={{ bottom }} aria-hidden="true">
      <ul className="flex flex-col gap-1">
        {rows.map((g, i) => {
          const meta = kindMeta(g.kind);
          return (
            <li
              key={`${g.id}-${g.at}`}
              title={meta.label}
              className="brain-tick flex items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-[3px] text-[11px] leading-4 text-ink"
              style={{ opacity: 1 - i * 0.07 }}
            >
              <span className={`size-2 shrink-0 ${meta.shape === "square" ? "rounded-[2px]" : "rounded-full"}`} style={{ background: meta.color }} />
              <span className="min-w-0 flex-1 truncate">
                <SiteText size={12} untrusted>
                  {g.label}
                </SiteText>
              </span>
              <span className="shrink-0">{shortAgo(g.at, now)}</span>
            </li>
          );
        })}
      </ul>
      <style>{`
        @keyframes brain-tick-in { from { opacity: 0; } }
        .brain-tick { animation: brain-tick-in 0.45s ease-out; }
        @media (prefers-reduced-motion: reduce) { .brain-tick { animation: none; } }
      `}</style>
    </div>
  );
}

function ProgressBar({ backfill }: { backfill: BackfillState }) {
  const pct = backfill.total ? Math.min(100, Math.round((backfill.processed / backfill.total) * 100)) : 0;
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-label="Backfill progress"
      className="h-1.5 w-full overflow-hidden rounded-full bg-line"
    >
      <div
        className="h-full rounded-full bg-acc transition-[width] duration-500 ease-out motion-reduce:transition-none"
        style={{ width: `${Math.max(pct, backfill.running ? 3 : 0)}%` }}
      />
    </div>
  );
}

/** A card in the middle of the map, for when there's nothing on it. Around it, the map still works. */
export function MiddleCard({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-[15] flex items-center justify-center overflow-y-auto p-4">
      <div className="pointer-events-auto m-auto flex w-full max-w-[400px] flex-col items-center gap-3 rounded-lg border border-line2 bg-panel px-5 py-6 text-center text-xs text-ink2">
        {title && <h2 className="text-[14px] font-semibold leading-5 text-ink">{title}</h2>}
        {children}
        {actions && <div className="flex flex-wrap justify-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

/** The big invitation shown over an empty brain that has history waiting to be folded in. */
export function BackfillCta({
  pending,
  backfill,
  onStart,
  compact,
}: {
  pending: number;
  backfill: BackfillState;
  onStart: () => void;
  /** Once nodes exist, shrink to a pill so the growth behind it stays visible. */
  compact: boolean;
}) {
  if (compact) {
    return (
      <div
        role="status"
        className="absolute left-[228px] top-2.5 z-[12] flex w-[280px] max-w-[calc(100%-238px)] flex-col gap-2 rounded-lg border border-line2 bg-panel px-3.5 py-2.5 text-xs"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-medium text-ink">
            <LoaderCircle className="size-3.5 animate-spin text-ink2 motion-reduce:animate-none" aria-hidden /> Growing your brain
          </span>
          <span className="text-[11px] text-ink2">
            {backfill.processed.toLocaleString()} / {backfill.total.toLocaleString()}
          </span>
        </div>
        <ProgressBar backfill={backfill} />
      </div>
    );
  }
  return (
    <MiddleCard
      title={`Grow your brain from ${pending.toLocaleString()} past run${pending === 1 ? "" : "s"}`}
      actions={
        !(backfill.running || backfill.finished) && (
          <button type="button" onClick={onStart} className="rn-btn rn-btn-pri">
            <Sprout aria-hidden /> {backfill.error ? "Try again" : "Grow my brain"}
          </button>
        )
      }
    >
      <p>Your saved keyword research, audits, AI visibility checks and chats get connected into one map. It all stays on this device.</p>
      {(backfill.running || backfill.finished) && (
        <div className="flex w-full flex-col gap-1.5">
          <ProgressBar backfill={backfill} />
          <p role="status">
            {backfill.finished
              ? "Done. Settling in..."
              : `${backfill.processed.toLocaleString()} of ${backfill.total.toLocaleString()} folded in`}
          </p>
        </div>
      )}
      {backfill.error && (
        <p role="alert" className="text-ink">
          {backfill.error}
        </p>
      )}
    </MiddleCard>
  );
}

/** Nothing in the brain and nothing to backfill: point at the two tools that feed it most. */
export function EmptyInvite() {
  return (
    <MiddleCard
      title="Your brain is waiting for its first thought"
      actions={
        <>
          <Link href="/seo/keyword-research" className="rn-btn rn-btn-pri">
            <KeyRound aria-hidden /> Research a keyword
          </Link>
          <Link href="/ai/chat" className="rn-btn">
            <MessageCircle aria-hidden /> Start a chat
          </Link>
        </>
      }
    >
      <p>Research a keyword or ask the AI a question. Every run lands here and connects to what came before.</p>
    </MiddleCard>
  );
}

export function LoadFailed({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <MiddleCard
      title="Your brain did not load"
      actions={
        <button type="button" onClick={onRetry} className="rn-btn rn-btn-pri">
          <RefreshCw aria-hidden /> Try again
        </button>
      }
    >
      <p role="alert">{error}</p>
    </MiddleCard>
  );
}

/** When the brain already has nodes but history is still waiting. */
export function BackfillBanner({
  pending,
  backfill,
  onStart,
  onDismiss,
}: {
  pending: number;
  backfill: BackfillState;
  onStart: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="flex min-h-10 flex-wrap items-center gap-2 rounded-lg border border-line2 bg-panel py-[5px] pl-3 pr-1.5 text-xs">
      {backfill.running ? (
        <div role="status" className="flex min-w-48 flex-1 items-center gap-3 pr-1.5">
          <span className="shrink-0">Growing from past runs</span>
          <ProgressBar backfill={backfill} />
          <span className="shrink-0 text-ink2">
            {backfill.processed.toLocaleString()} / {backfill.total.toLocaleString()}
          </span>
        </div>
      ) : (
        <>
          <span className="min-w-40 flex-1">
            {pending.toLocaleString()} past run{pending === 1 ? " is" : "s are"} not in your brain yet.
            {backfill.error && (
              <span role="alert" className="ml-2">
                {backfill.error}
              </span>
            )}
          </span>
          <button type="button" onClick={onStart} className="rn-btn rn-btn-sm">
            {backfill.error ? "Try again" : "Grow them in"}
          </button>
          <button type="button" onClick={onDismiss} className="rn-btn rn-btn-quiet rn-btn-sm">
            Dismiss
          </button>
        </>
      )}
    </div>
  );
}

/** A calm stand-in while the first graph loads: a few soft nodes, no spinner. */
export function GraphSkeleton() {
  const dots = [
    { x: 50, y: 48, r: 18 },
    { x: 34, y: 36, r: 10 },
    { x: 64, y: 30, r: 12 },
    { x: 70, y: 60, r: 9 },
    { x: 40, y: 66, r: 11 },
    { x: 24, y: 54, r: 7 },
    { x: 58, y: 74, r: 7 },
    { x: 80, y: 44, r: 6 },
  ];
  return (
    <div role="status" className="absolute inset-0 flex items-center justify-center" aria-busy="true" aria-label="Loading your brain">
      <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet" className="h-2/3 max-h-96 w-2/3 max-w-md">
        {dots.slice(1).map((d, i) => (
          <line key={i} x1={50} y1={48} x2={d.x} y2={d.y} stroke="var(--line2)" strokeWidth={0.4} />
        ))}
        {dots.map((d, i) => (
          <circle
            key={i}
            cx={d.x}
            cy={d.y}
            r={d.r / 4}
            fill="var(--line2)"
            className="animate-pulse motion-reduce:animate-none"
            style={{ animationDelay: `${i * 180}ms` }}
          />
        ))}
      </svg>
    </div>
  );
}
