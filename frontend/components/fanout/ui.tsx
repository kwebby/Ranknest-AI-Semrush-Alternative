"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { markHandoff } from "@/components/aichat/handoff";
import { linkCls, pathOf } from "@/components/aivis/track/ui";
import { handoffHref } from "@/components/dashboard/home";
import { COVERAGE_LABEL, ENGINE_ICON, ENGINE_LABEL, bestBrand, brandText, type BrandState, type CoverageLevel, type CoverageRow, type FanoutQueryRow } from "@/lib/geo/fanout/model";
import type { FanoutEngine } from "@/lib/geo/fanout/types";
import { hrefOf } from "@/lib/geo/grounding/url";

/**
 * Query Fan-Out's small pieces, in AI Visibility's look (components/aivis/track/ui.tsx is the kit:
 * Panel, Empty, buttons, links, table rows). A state is never colour alone: each has its own mark and
 * its words, and the same state has the same ones on every page (coverage, your brand and tracked).
 *
 * Text an AI or another website wrote only ever goes through `SearchText`, or is plain text: it never
 * makes the app fetch an icon.
 */

/** A keyword, a search or other text we didn't write: as text, and any icon is one the app already has. */
export function SearchText({ children }: { children: string }) {
  return <SiteText untrusted>{children}</SiteText>;
}

export function EngineChip({ engine, size = 14 }: { engine: FanoutEngine; size?: number }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-ink">
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <BrandIcon name={ENGINE_ICON[engine]} size={size} showTitle={false} />
        {engine === "google_predicted" ? "Google" : ENGINE_LABEL[engine]}
      </span>
      {engine === "google_predicted" && <PredictedBadge />}
    </span>
  );
}

/** "ChatGPT", "ChatGPT and Google (predicted)", "ChatGPT, Gemini and Claude": the AIs that ran a search, in words. */
export function enginesText(engines: readonly FanoutEngine[]): string {
  const names = engines.map((e) => ENGINE_LABEL[e]);
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The AIs that ran a search, as their logos, for a map's card or list item where their names don't fit.
 * Each logo is named in its tooltip, the card's own name says them in words, and the map's key
 * (EngineKey) puts a name to each logo, so it's never the logo alone.
 */
export function EngineIcons({ engines, size = 14 }: { engines: readonly FanoutEngine[]; size?: number }) {
  if (!engines.length) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5" title={`Searched by ${enginesText(engines)}`}>
      {engines.map((e) => (
        <BrandIcon key={e} name={ENGINE_ICON[e]} size={size} showTitle={false} />
      ))}
    </span>
  );
}

/** A map's key: each AI's logo with its name, for the AIs on the map. */
export function EngineKey({ engines, className = "" }: { engines: readonly FanoutEngine[]; className?: string }) {
  if (!engines.length) return null;
  return (
    <span className={`inline-flex flex-wrap items-center gap-x-3 gap-y-1 ${className}`}>
      <span>Searched by:</span>
      {engines.map((e) => (
        <span key={e} className="inline-flex items-center gap-1 whitespace-nowrap text-ink">
          <BrandIcon name={ENGINE_ICON[e]} size={14} showTitle={false} />
          {ENGINE_LABEL[e]}
        </span>
      ))}
    </span>
  );
}

/** Google's sub-queries are a model's guess: always said, never passed off as observed. */
export function PredictedBadge() {
  return (
    <span className="rn-tag border-dashed" title="Predicted by your AI model: Google does not show the searches AI Mode runs">
      Predicted
    </span>
  );
}

const BRAND_TONE: Record<BrandState, StatusTone> = { cited: "ok", named: "mid", absent: "bad", none: "off" };
/** A brand state for one answer. */
export const BRAND_WORD: Record<BrandState, string> = { cited: "Cited", named: "Named, not cited", absent: "Not mentioned", none: "No answer to check" };
/** One answer's state, as the counts BrandCell reads. */
export const brandRow = (b: BrandState) => ({ brand: { cited: b === "cited" ? 1 : 0, named: b === "named" ? 1 : 0, absent: b === "absent" ? 1 : 0, answers: b === "none" ? 0 : 1 } });

/** "Your brand": cited / named / not mentioned in the answers that produced the query. */
export function BrandCell({ row, label }: { row: Pick<FanoutQueryRow, "brand">; label?: string }) {
  return (
    <StatusMark wrap tone={BRAND_TONE[bestBrand(row)]} className="text-xs">
      {label ?? brandText(row)}
    </StatusMark>
  );
}

export const COVERAGE_TONE: Record<CoverageLevel, StatusTone> = { covered: "ok", weak: "mid", none: "bad" };

/** The app's own coverage level for a search, on every page. Without one it hasn't been checked. */
export function CoverageBadge({ level }: { level: CoverageLevel | null | undefined }) {
  if (!level)
    return (
      <span title="Run the free Knowledge Base search on the Opportunities tab">
        <StatusMark tone="off" className="text-xs">
          Not checked
        </StatusMark>
      </span>
    );
  return (
    <StatusMark tone={COVERAGE_TONE[level]} className="text-xs">
      {COVERAGE_LABEL[level]}
    </StatusMark>
  );
}

/** Whether a search is one of your AI Visibility keywords. */
export function TrackedMark({ tracked }: { tracked: boolean }) {
  return (
    <span title={tracked ? "It is one of your AI Visibility keywords" : "It isn't one of your AI Visibility keywords"}>
      <StatusMark tone={tracked ? "ok" : "off"} className="text-xs">
        {tracked ? "Tracked" : "Not tracked"}
      </StatusMark>
    </span>
  );
}

/** The part of a page's address after its site, for where its icon already shows the site. */
export function pagePath(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname === "/" && !u.search ? u.hostname : `${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

/** A page of your own on one line: its icon and its path. */
export function OwnPage({ url, title, className = "" }: { url: string; title?: string | null; className?: string }) {
  return (
    <span className={`flex min-w-0 items-center gap-1 ${className}`}>
      <SiteIcon site={url} size={14} />
      <a href={hrefOf(url) ?? undefined} target="_blank" rel="noopener noreferrer" className={`min-w-0 truncate ${linkCls}`} title={title ? `${url}\n${title}` : url}>
        {pagePath(url)}
      </a>
    </span>
  );
}

/** A coverage row's page of yours: for a search that isn't covered, it's only the closest one. */
export function CoveragePage({ row, className = "" }: { row: Pick<CoverageRow, "level" | "url" | "heading"> | null | undefined; className?: string }) {
  if (!row?.url) return null;
  return (
    <span className={`flex min-w-0 items-center gap-1 text-[11px] leading-4 text-ink2 ${className}`}>
      {row.level === "none" && <span className="shrink-0">Closest:</span>}
      <OwnPage url={row.url} title={row.heading} />
    </span>
  );
}

/** A link to a page an AI cited or read, with its site's icon. `title` is the page's own words: plain text. */
export function PageRef({ url, domain, title, className = "" }: { url: string | null | undefined; domain?: string; title?: string | null; className?: string }) {
  const href = hrefOf(url, domain);
  const name = title || (url ? pathOf(url) : domain) || "";
  return (
    <span className={`inline-flex max-w-full min-w-0 items-start gap-1.5 ${className}`}>
      <SiteIcon site={href ?? domain} size={14} className="mt-px" />
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" title={url ?? href} className={`min-w-0 [overflow-wrap:anywhere] ${linkCls}`}>
          {name}
        </a>
      ) : (
        <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
      )}
    </span>
  );
}

/** Something went wrong, with a way to try again. */
export function Problem({ children, onRetry, retry = "Try again" }: { children: ReactNode; onRetry?: () => void; retry?: string }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-bad bg-panel px-4 py-2 text-xs text-ink">
      <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-bad" />
      <span className="min-w-0 flex-[1_1_16rem] [overflow-wrap:anywhere]">{children}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="rn-btn rn-btn-sm">
          {retry}
        </button>
      )}
    </div>
  );
}

export function Loading({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center justify-center gap-1.5 py-10 text-xs text-ink2" role="status">
      <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> {children}
    </p>
  );
}

/** A line of explanation under a panel's heading. */
export const noteCls = "border-b border-line px-4 py-2 text-[11px] leading-4 text-ink2";

/** Hand a prompt to AI chat the way the dashboard's box does: marked in this tab, then opened. */
export function useWriteHandoff() {
  const router = useRouter();
  const fits = useCallback((text: string) => handoffHref(text) !== null, []);
  const send = useCallback(
    (prompt: string | null) => {
      const href = prompt ? handoffHref(prompt) : null;
      if (!href) return false;
      // Mark exactly what the URL carries (handoffHref normalises the prompt): the chat sends it
      // only when this tab marked the same text moments ago.
      markHandoff(new URLSearchParams(href.slice(href.indexOf("?") + 1)).get("q") ?? prompt!);
      router.push(href);
      return true;
    },
    [router],
  );
  return { fits, send };
}

/** "Oct 29, 2026, 2:12 PM" in the user's locale: a saved run is told apart by its time. */
export const dateTime = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
};

/** "Oct 29" in the user's locale. */
export const shortDate = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—";
};

export async function fanoutFetch<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  } catch {
    throw Object.assign(new Error("Could not reach the app's server."), { code: "network" });
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok) throw Object.assign(new Error(json?.message || `Something went wrong (${res.status}).`), { code: json?.error, detail: json });
  return json;
}

export interface BackfillState {
  done: boolean;
  processed: number;
  total: number | null;
}

/**
 * The one-time copy of earlier AI Visibility checks into the fan-out table, step by step: each request
 * is one short step on the server (about half a second), so no request blocks for the whole copy and
 * the page shows how far it is. One loop per page; the server never runs two steps of a Brain at once.
 * `property` is the one `start` is about, and each step names it. With none, nothing is sent.
 */
export function BackfillProgress({ property, start, onDone }: { property: string | null; start: BackfillState; onDone: () => void }) {
  const [state, setState] = useState<BackfillState>(start);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(onDone);
  latest.current = onDone;
  useEffect(() => {
    if (!property) return;
    let live = true;
    // Started on the next tick: a mount that is undone at once (React's dev double-mount) never sends a
    // step, so one page drives one step at a time.
    const timer = setTimeout(() => void (async () => {
      setError(null);
      try {
        for (;;) {
          const json = await fanoutFetch<{ backfill: BackfillState }>("/api/geo/query-fan-out", { method: "POST", body: JSON.stringify({ property, action: "backfill" }) });
          if (!live) return;
          setState(json.backfill);
          if (json.backfill.done) {
            latest.current();
            return;
          }
        }
      } catch (err) {
        if (live) setError((err as Error).message);
      }
    })(), 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [property, attempt]);
  if (!property)
    return (
      <p role="status" className="rounded-lg border border-line bg-panel px-4 py-3 text-xs text-ink">
        Pick a property with the picker at the top to bring in the searches its earlier AI Visibility checks recorded.
      </p>
    );
  const pct = state.total ? Math.min(100, Math.round((state.processed / state.total) * 100)) : 0;
  return (
    <section role="status" aria-live="polite" aria-label="Bringing your earlier fan-out in" className="flex flex-col gap-2 rounded-lg border border-acc bg-panel px-4 py-3 text-xs text-ink">
      <h2 className="flex items-center gap-2 font-semibold">
        <LoaderCircle aria-hidden className="size-3.5 shrink-0 text-acc-ink motion-safe:animate-spin" /> Bringing your earlier fan-out in…
      </h2>
      <p className="leading-[18px] text-ink2">
        Once only: the searches your earlier AI Visibility checks recorded are copied into this table
        {state.total ? ` — ${state.processed.toLocaleString("en-US")} of ${state.total.toLocaleString("en-US")} checks read` : ""}. Free; you can leave this page and come back.
      </p>
      <div className="h-1.5 overflow-hidden rounded-sm bg-line" aria-hidden>
        <div className="h-full rounded-r-sm bg-acc transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
      </div>
      {error && (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <span className="font-medium text-danger">It stopped: {error}</span>
          <button type="button" onClick={() => setAttempt((n) => n + 1)} className="rn-btn rn-btn-sm">
            Go on
          </button>
        </div>
      )}
    </section>
  );
}
