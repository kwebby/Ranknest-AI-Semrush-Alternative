"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, ExternalLink, NotebookPen, Sparkles, X } from "lucide-react";
import { copyText } from "@/components/actions/RowActions";
import { requestDock, resolveItem, rowMarkdown, rowPlainText, rowPrompt, type RowActionItem, type RowActionSource } from "@/components/actions/actionItems";
import { SiteIcon } from "@/components/v2/SiteIcon";

/**
 * The parts every report page is built from: cards with a heading, legends, chart tooltips, the
 * inspector's sections, and three small hooks (window size, and choices kept in the address).
 */

/* ------------------------------------------------------------------ hooks */

function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (changed: () => void) => {
      const mq = window.matchMedia(query);
      mq.addEventListener("change", changed);
      return () => mq.removeEventListener("change", changed);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** The inspector sits beside the page (Frame's own breakpoint), so it can be open from the start. */
export const useWide = (): boolean => useMedia("(min-width: 1061px)");
/** A short window: charts draw smaller, so the table below them is still on the first screen. */
export const useShort = (): boolean => useMedia("(max-height: 759px)");

const urlListeners = new Set<() => void>();
function watchUrl(changed: () => void): () => void {
  urlListeners.add(changed);
  window.addEventListener("popstate", changed);
  return () => {
    urlListeners.delete(changed);
    window.removeEventListener("popstate", changed);
  };
}

/**
 * A choice kept in the address (?view=map), so the page's tab comes back to it. The fallback is left
 * out of the address, and anything that isn't one of `allowed` reads as the fallback.
 */
export function useUrlChoice<V extends string>(name: string, allowed: readonly V[], fallback: V): [V, (next: V) => void] {
  const value = useSyncExternalStore(
    watchUrl,
    () => {
      const found = new URLSearchParams(window.location.search).get(name) as V | null;
      return found && allowed.includes(found) ? found : fallback;
    },
    () => fallback,
  );
  const set = useCallback(
    (next: V) => {
      const url = new URL(window.location.href);
      if (next === fallback) url.searchParams.delete(name);
      else url.searchParams.set(name, next);
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      for (const tell of [...urlListeners]) tell();
    },
    [name, fallback],
  );
  return [value, set];
}

/**
 * Takes the page back to its top when its view changes. The new view's chart is at the top, so staying
 * scrolled down would hide the very thing that was just asked for.
 */
export function useTopOnChange(view: string): void {
  const before = useRef(view);
  useEffect(() => {
    if (before.current === view) return;
    before.current = view;
    document.querySelector("main [data-frame-main]")?.scrollTo({ top: 0 });
  }, [view]);
}

/** An element's width in px, kept up to date. 0 until it has been measured. */
export function useWidth(): [(el: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const sizes = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    sizes.current?.disconnect();
    sizes.current = null;
    if (!el) return;
    const measure = () => setWidth(Math.floor(el.clientWidth));
    sizes.current = new ResizeObserver(measure);
    sizes.current.observe(el);
    measure();
  }, []);
  useEffect(() => () => sizes.current?.disconnect(), []);
  return [ref, width];
}

/* ---------------------------------------------------------------- numbers */

export const num = (value: unknown): number => (typeof value === "number" ? value : Number(value) || 0);

export function pathOf(url: unknown): string {
  try {
    return new URL(String(url)).pathname || "/";
  } catch {
    return String(url ?? "");
  }
}

/** "+120", "−35", "0". A real minus sign, so it lines up with the plus. */
export const signed = (n: number): string => {
  const rounded = Math.round(n);
  return `${rounded < 0 ? "−" : rounded > 0 ? "+" : ""}${Math.abs(rounded).toLocaleString("en-US")}`;
};

/** A round step for an axis with `parts` equal parts that reaches at least `max`. */
export function niceStep(max: number, parts: number): number {
  const need = Math.max(max, 1e-9) / parts;
  const power = 10 ** Math.floor(Math.log10(need));
  return ([1, 2, 2.5, 4, 5, 8, 10].find((m) => m * power >= need - 1e-9) ?? 10) * power;
}

/* ------------------------------------------------------------------ cards */

/** A card with a heading row. `label` names it for screen readers when the heading isn't plain text. */
export function Panel({
  title,
  count,
  subtitle,
  actions,
  label,
  className = "",
  children,
}: {
  title?: ReactNode;
  count?: number;
  subtitle?: ReactNode;
  actions?: ReactNode;
  label?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section aria-label={label ?? (typeof title === "string" ? title : undefined)} className={`min-w-0 rounded-lg border border-line bg-panel ${className}`}>
      {(title || actions) && (
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3.5 gap-y-1.5 border-b border-line px-4 py-2">
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-bold text-ink">
              {title}
              {count !== undefined && <span className="rn-tag font-normal">{count.toLocaleString("en-US")}</span>}
            </h2>
            {subtitle && <div className="mt-0.5 text-[11px] leading-4 text-ink2">{subtitle}</div>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** Figures side by side, with a line between them. A last row that isn't full stretches to fill it. */
export function Figures({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-wrap gap-px overflow-hidden rounded-lg border border-line bg-line">
      {children}
    </section>
  );
}

export function Figure({ label, tag, children, hint }: { label: ReactNode; tag?: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-[1_1_132px] flex-col gap-1 bg-panel px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2 text-[11px] leading-4 text-ink2">
        <span className="flex min-w-0 items-center gap-1.5">{label}</span>
        {tag}
      </div>
      <div className="min-w-0 text-[20px] font-bold leading-6 text-ink">{children}</div>
      {hint && <div className="text-[11px] leading-4 text-ink2">{hint}</div>}
    </div>
  );
}

/** One entry in a chart's legend. */
export function Key({ color, shape = "line", children }: { color: string; shape?: "line" | "square" | "dot" | "ring"; children: ReactNode }) {
  const mark = { line: "h-[3px] w-3 rounded-sm", square: "size-[9px] rounded-sm", dot: "size-[10px] rounded-full", ring: "size-[10px] rounded-full border-2" }[shape];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] text-ink2">
      <span aria-hidden className={mark} style={shape === "ring" ? { borderColor: color } : { backgroundColor: color }} />
      {children}
    </span>
  );
}

/** A thin bar. `share` is 0 to 1. The number it stands for is always written beside it. */
export function Meter({ share, color = "var(--s1)", className = "h-1.5" }: { share: number; color?: string; className?: string }) {
  return (
    <span aria-hidden className={`block w-full overflow-hidden rounded-sm bg-line ${className}`}>
      <span className="block h-full rounded-r-sm" style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%`, backgroundColor: color }} />
    </span>
  );
}

/** Placeholder blocks while a report loads. */
export function Loading({ label, heights }: { label: string; heights: number[] }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-3">
      {heights.map((height, i) => (
        <div key={i} className="animate-pulse rounded-lg bg-raise motion-reduce:animate-none" style={{ height }} />
      ))}
    </div>
  );
}

/** A link to one of the property's pages, in a table cell. */
export function PageLink({ url }: { url: string }) {
  if (!url) return <>—</>;
  return (
    <a href={url} target="_blank" rel="noreferrer" title={url} className="inline-flex max-w-full items-center gap-1 rounded text-ink2 hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
      <span className="max-w-40 truncate">{pathOf(url)}</span>
      <ExternalLink aria-hidden className="size-3 shrink-0" />
    </a>
  );
}

/** Shared by chart marks that are buttons: a clear outline on keyboard focus. */
export const MARK = "cursor-pointer focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/**
 * Arrow keys, Home and End move between a chart's marks, so a chart with many of them is one Tab
 * stop. Put it on the group, and `data-mark` with tabIndex 0 or -1 on each button.
 */
export function moveBetweenMarks(e: KeyboardEvent<HTMLElement>): void {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const marks = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-mark]")];
  const at = marks.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  const to =
    e.key === "ArrowRight" || e.key === "ArrowDown" ? Math.min(marks.length - 1, at + 1)
    : e.key === "ArrowLeft" || e.key === "ArrowUp" ? Math.max(0, at - 1)
    : e.key === "Home" ? 0
    : e.key === "End" ? marks.length - 1
    : -1;
  if (to < 0) return;
  e.preventDefault();
  marks[to].focus();
}

/* --------------------------------------------------------------- tooltips */

/**
 * A tooltip row with a key: a short line in a series' colour and a small logo before its name (Google's
 * and Bing's parts of a number, say). The name is always written, so neither is the only sign.
 */
export interface TipRowMarked {
  label: string;
  value: string;
  /** The series' colour, drawn as a short line before the name. */
  color?: string;
  /** A small logo (BrandIcon at 12 px), hidden from screen readers beside the written name. */
  icon?: ReactNode;
}

/** A plain row ([label, value]) or one with a colour key and an icon. */
export type TipRow = [label: string, value: string] | TipRowMarked;

/** What a chart's mark is about, so a page can add rows of its own to its tooltip (TipMore). */
export interface TipAbout {
  query?: string;
  page?: string;
}

export interface TipInfo {
  title: ReactNode;
  rows?: TipRow[];
  note?: string;
  /** Looked up in TipMore, when a page provides one, for rows to add after `rows`. */
  about?: TipAbout;
}

/**
 * Rows a page adds to every chart tooltip under it, from what each mark is `about`: a search report in
 * Bing or Both gives each query's Google and Bing parts this way. Without a provider, nothing is added.
 */
export const TipMore = createContext<((about: TipAbout) => TipRow[]) | null>(null);

function TipLine({ row }: { row: TipRow }) {
  if (Array.isArray(row)) {
    const [label, value] = row;
    return (
      <div className="mt-0.5 flex justify-between gap-4">
        <span className="text-ink2">{label}</span>
        <span className="tabular-nums">{value}</span>
      </div>
    );
  }
  return (
    <div className="mt-0.5 flex items-center gap-1.5">
      {row.color && <span aria-hidden className="h-[3px] w-3 shrink-0 rounded-sm" style={{ backgroundColor: row.color }} />}
      {row.icon && (
        <span aria-hidden className="inline-flex shrink-0 items-center">
          {row.icon}
        </span>
      )}
      <span className="text-ink2">{row.label}</span>
      <span className="ml-auto pl-4 tabular-nums">{row.value}</span>
    </div>
  );
}

/**
 * A chart's tooltip, shown on hover and on keyboard focus:
 *
 *   const tip = useTip();
 *   <div ref={tip.box} className="relative">… <button {...tip.on({ title, rows })} /> … {tip.card}</div>
 *
 * Screen readers get the same values from each mark's aria-label, so the card itself is hidden from them.
 */
export function useTip() {
  const box = useRef<HTMLDivElement>(null);
  const more = useContext(TipMore);
  const [shown, setShown] = useState<{ x: number; y: number; below: boolean; info: TipInfo } | null>(null);
  const hide = useCallback(() => setShown(null), []);

  /** Shows it over a point in the window. */
  const showAt = useCallback((clientX: number, top: number, bottom: number, info: TipInfo) => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const half = Math.min(120, r.width / 2);
    const below = top - r.top < 8 && top < 190;
    setShown({ x: Math.max(half, Math.min(r.width - half, clientX - r.left)), y: (below ? bottom : top) - r.top, below, info });
  }, []);

  const on = (info: TipInfo) => {
    const place = (e: PointerEvent<Element> | FocusEvent<Element>) => {
      const r = e.currentTarget.getBoundingClientRect();
      showAt(r.left + r.width / 2, r.top, r.bottom, info);
    };
    return { onPointerEnter: place, onPointerLeave: hide, onFocus: place, onBlur: hide };
  };

  const rows: TipRow[] = shown ? [...(shown.info.rows ?? []), ...(more && shown.info.about ? more(shown.info.about) : [])] : [];
  const card = shown ? (
    <div
      aria-hidden
      className="pointer-events-none absolute z-20 w-max max-w-60 rounded-lg border border-line2 bg-panel px-2.5 py-2 text-left text-xs text-ink shadow-lg"
      style={{ left: shown.x, top: shown.y, transform: shown.below ? "translate(-50%, 8px)" : "translate(-50%, calc(-100% - 8px))" }}
    >
      <div className="font-medium [overflow-wrap:anywhere]">{shown.info.title}</div>
      {rows.map((row, i) => (
        <TipLine key={`${Array.isArray(row) ? row[0] : row.label}-${i}`} row={row} />
      ))}
      {shown.info.note && <div className="mt-0.5 text-[11px] text-ink2">{shown.info.note}</div>}
    </div>
  ) : null;

  return { box, on, showAt, hide, card };
}

/* -------------------------------------------------------------- inspector */

/** The inspector's heading. `onClose` is for small windows, where it opens under the page. */
export function InspectorHead({ kind, site, untrusted, children, onClose }: { kind: ReactNode; site?: string; untrusted?: boolean; children: ReactNode; onClose?: () => void }) {
  return (
    <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
      <div className="min-w-0">
        <div className="text-[11px] leading-4 text-ink2">{kind}</div>
        <div className="mt-0.5 flex min-w-0 items-start gap-1.5 text-[13px] font-bold leading-5 text-ink">
          {site && <SiteIcon site={site} untrusted={untrusted} className="mt-0.5" />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
        </div>
      </div>
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Close details" title="Close details" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2 -mt-1">
          <X />
        </button>
      )}
    </div>
  );
}

export function InspectorSection({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5 border-b border-line px-4 pb-4 pt-3 text-xs text-ink last:border-b-0">
      {title && <h2 className="text-xs font-bold">{title}</h2>}
      {children}
    </div>
  );
}

/** Labels and values. Empty values are left out. */
export function Facts({ rows, two = false }: { rows: [label: string, value: ReactNode][]; two?: boolean }) {
  return (
    <dl className={two ? "grid grid-cols-2 gap-2" : "flex flex-col gap-2"}>
      {rows
        .filter(([, value]) => value !== null && value !== undefined && value !== "")
        .map(([label, value]) => (
          <div key={label} className="flex min-w-0 justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
            <dt className="shrink-0 text-ink2">{label}</dt>
            <dd className="min-w-0 text-right tabular-nums [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

/** A full address with its site's icon, and a button that opens it. */
export function PageBlock({ url, label = "Open page" }: { url: string; label?: string }) {
  return (
    <>
      <span className="flex items-start gap-1.5 rounded-md bg-raise px-2.5 py-2">
        <SiteIcon site={url} className="mt-px" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{url}</span>
      </span>
      <a href={url} target="_blank" rel="noreferrer" className="rn-btn w-full">
        <ExternalLink /> {label}
      </a>
    </>
  );
}

/** The row actions as labelled buttons, for whatever is selected. They do exactly what a row's icons do. */
export function InspectorActions({ item, children }: { item: RowActionSource; children?: ReactNode }) {
  const router = useRouter();
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const withItem = (run: (it: RowActionItem) => void) => () => {
    const it = resolveItem(item);
    if (it) run(it);
  };
  return (
    <InspectorSection title="Actions">
      <button
        type="button"
        onClick={withItem((it) => {
          if (!requestDock({ kind: "chat", prompt: rowPrompt(it) })) router.push("/ai/chat");
        })}
        className="rn-btn rn-btn-pri w-full"
      >
        <Sparkles /> Ask AI about this
      </button>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={withItem((it) => void requestDock({ kind: "note", markdown: rowMarkdown(it) }))} className="rn-btn px-2">
          <NotebookPen /> Add to notes
        </button>
        <button
          type="button"
          onClick={withItem((it) => {
            void copyText(rowPlainText(it)).then((ok) => {
              setCopied(ok ? "ok" : "fail");
              clearTimeout(timer.current);
              timer.current = setTimeout(() => setCopied(null), 1600);
            });
          })}
          className="rn-btn px-2"
        >
          {copied === "ok" ? <Check /> : <Copy />}
          <span aria-live="polite">{copied === "ok" ? "Copied" : copied === "fail" ? "Couldn't copy" : "Copy"}</span>
        </button>
      </div>
      {children}
    </InspectorSection>
  );
}
