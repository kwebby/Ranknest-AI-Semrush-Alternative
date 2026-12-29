import { useSyncExternalStore, type ComponentType } from "react";

/**
 * What the page on screen puts in the floating toolbar. <PageTools> (components/v2/PageTools.tsx)
 * adds an entry here, and the toolbar reads them all.
 *
 * - Handlers never go stale: an entry is a function that returns the page's latest props, and it's
 *   called at the moment of the click.
 * - It can't cause a render loop: the toolbar is told only when something it shows has changed, so a
 *   page can pass new arrays and functions on every render.
 * - For each part (views, export, question, bar, corner), the newest entry that sets it wins, so a
 *   tab inside a page can add its own views and keep the page's export.
 */

/** One choice in a segmented control (Segmented) or the toolbar's view switch. */
export interface Choice<V extends string = string> {
  value: V;
  label: string;
  /** An icon component, such as one from lucide-react. Use the component itself, not an element. */
  icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  /** Shown on hover. */
  title?: string;
  disabled?: boolean;
}

export interface PageToolsProps<V extends string = string> {
  /** The page's views. The switch shows when there are two or more. */
  views?: readonly Choice<V>[];
  /** The view on screen. */
  view?: V;
  onView?: (view: V) => void;
  /** The page's export. Leave it out when there's nothing to export. */
  onExport?: () => unknown;
  /** The export button's name. "Export" if left out. */
  exportLabel?: string;
  /** True while an export runs: the button spins and can't be pressed. */
  exporting?: boolean;
  /**
   * A question about this page. Ask AI puts it in the mini chat's box, and never sends it. Pass a
   * function to write it at the moment of the click.
   */
  ask?: string | (() => string | null | undefined) | null;
  /**
   * false: no toolbar on this page. Quick note and AI chat become small buttons in the corner
   * instead. For pages that have their own bar along the bottom.
   */
  bar?: boolean;
  /**
   * Where the corner buttons go: how far they are above the window's bottom edge, in px, or
   * { bottom, right } to move them sideways too. They always stay inside the window. For pages that
   * show them: bar={false}, Planner and AI Flow's canvas. Set it only while something is in the way.
   * Left out, they're where they normally are (14 px up, 16 px in, and 172 px up on AI Flow's canvas).
   */
  corner?: number | { bottom?: number; right?: number };
}

type Read = () => PageToolsProps;

/** What the toolbar shows. */
export interface PageToolsView {
  views: readonly Choice[];
  view: string | null;
  canExport: boolean;
  exportLabel: string;
  exporting: boolean;
  bar: boolean;
  /** Where the page wants the corner buttons. null: their normal place. */
  cornerBottom: number | null;
  cornerRight: number | null;
}

const NOTHING: PageToolsView = {
  views: [], view: null, canExport: false, exportLabel: "Export", exporting: false, bar: true, cornerBottom: null, cornerRight: null,
};

const entries: Read[] = [];
const listeners = new Set<() => void>();
let shown = NOTHING;

/** The newest entry that sets this part. */
function newest(has: (p: PageToolsProps) => boolean): PageToolsProps | null {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const props = entries[i]();
    if (has(props)) return props;
  }
  return null;
}
const viewsFrom = () => newest((p) => !!p.views);
const exportFrom = () => newest((p) => !!p.onExport);
const askFrom = () => newest((p) => !!p.ask);
const barFrom = () => newest((p) => p.bar !== undefined);
const cornerFrom = () => newest((p) => p.corner !== undefined);

/** A distance from an edge, or null when it isn't one. */
const distance = (px: number | undefined): number | null => (typeof px === "number" && Number.isFinite(px) && px >= 0 ? px : null);

const sameViews = (a: readonly Choice[], b: readonly Choice[]): boolean =>
  a.length === b.length &&
  a.every((v, i) => v.value === b[i].value && v.label === b[i].label && v.icon === b[i].icon && v.title === b[i].title && !v.disabled === !b[i].disabled);

/** Works out what to show, and tells the toolbar only if that has changed. */
export function refreshPageTools(): void {
  const views = viewsFrom();
  const exporter = exportFrom();
  const corner = cornerFrom()?.corner;
  const { bottom, right } = typeof corner === "object" ? corner : { bottom: corner, right: undefined };
  const list = views?.views ?? NOTHING.views;
  const next: PageToolsView = {
    views: sameViews(list, shown.views) ? shown.views : list.map((v) => ({ ...v })),
    view: views?.view ?? null,
    canExport: !!exporter,
    exportLabel: exporter?.exportLabel ?? NOTHING.exportLabel,
    exporting: !!exporter?.exporting,
    bar: barFrom()?.bar ?? true,
    cornerBottom: distance(bottom),
    cornerRight: distance(right),
  };
  if ((Object.keys(next) as (keyof PageToolsView)[]).every((k) => next[k] === shown[k])) return;
  shown = next;
  for (const tell of [...listeners]) tell();
}

/** Adds an entry. Call the returned function when its page closes. */
export function addPageTools(read: Read): () => void {
  entries.push(read);
  refreshPageTools();
  return () => {
    const i = entries.lastIndexOf(read);
    if (i >= 0) entries.splice(i, 1);
    refreshPageTools();
  };
}

export const pickView = (view: string): void => viewsFrom()?.onView?.(view);
export const runExport = (): void => {
  const from = exportFrom();
  if (!from?.exporting) void from?.onExport?.();
};

/** The page's question right now, if it has one. */
export function pageQuestion(): string | null {
  const ask = askFrom()?.ask;
  try {
    const text = typeof ask === "function" ? ask() : ask;
    return text?.trim() || null;
  } catch {
    // The chat should still open when a page can't write its question.
    return null;
  }
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
export const readPageTools = (): PageToolsView => shown;
const readServer = () => NOTHING;

/** What the page on screen put in the toolbar. */
export function usePageTools(): PageToolsView {
  return useSyncExternalStore(subscribe, readPageTools, readServer);
}
