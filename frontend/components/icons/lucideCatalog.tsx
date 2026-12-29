"use client";

import { useEffect, useState, type CSSProperties } from "react";
import type { LucideIcon, LucideProps } from "lucide-react";
import { STICKER_ICONS } from "@/components/flow/shapes";

/**
 * Every Lucide icon, for the canvases' shape library (AI Flow and the Planner).
 *
 * The full set is ~1,750 icons — about 190 KB gzipped — so it is never in a page's first load:
 * `loadLucideIcons()` pulls it in as one lazy chunk the first time the library opens, or the
 * first time a board draws an icon that is not one of the few AI Flow ships with
 * (STICKER_ICONS). Pages that never show an icon never download it.
 *
 * Icons are stored on a node by their Lucide component name ("Rocket", "ChartNoAxesColumn"),
 * the same key STICKER_ICONS already uses, so old boards keep working unchanged.
 *
 * Lucide 1.x has no brand marks (Instagram, Facebook… were removed in 1.0). Brand logos come
 * from components/icons/brands.tsx; the shape library shows both side by side.
 */

export type LucideMap = Record<string, LucideIcon>;

let cache: LucideMap | null = null;
let pending: Promise<LucideMap> | null = null;
/** Mounted users of the set: told when it arrives, so a node that failed earlier recovers when
 *  anything else (the library's "Try again") loads it later. */
const listeners = new Set<(map: LucideMap) => void>();

/** The whole set, loaded once per session. Rejects (and can be retried) if the chunk fails. */
export function loadLucideIcons(): Promise<LucideMap> {
  if (cache) return Promise.resolve(cache);
  pending ??= import("lucide-react")
    .then((m) => {
      const map = m.icons as unknown as LucideMap;
      cache = map;
      for (const fn of listeners) fn(map);
      return map;
    })
    .catch((err) => {
      pending = null;
      throw err;
    });
  return pending;
}

/** The set if it has already loaded, else null (no side effects). */
export const lucideIconsIfLoaded = (): LucideMap | null => cache;

/** The loaded set, or null while it loads; `error` is true when the chunk could not load. */
export function useLucideIcons(enabled = true): { icons: LucideMap | null; error: boolean; retry: () => void } {
  const [icons, setIcons] = useState<LucideMap | null>(cache);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const onLoad = (map: LucideMap) => {
      setIcons(map);
      setError(false);
    };
    listeners.add(onLoad);
    return () => {
      listeners.delete(onLoad);
    };
  }, []);
  useEffect(() => {
    if (!enabled || cache) {
      if (cache) setIcons(cache);
      return;
    }
    let alive = true;
    setError(false);
    loadLucideIcons().then(
      (map) => alive && setIcons(map),
      () => alive && setError(true),
    );
    return () => {
      alive = false;
    };
  }, [enabled, attempt]);
  return { icons, error, retry: () => setAttempt((n) => n + 1) };
}

/** "ChartNoAxesColumn" → "Chart No Axes Column", "Grid2x2" → "Grid 2x2". */
export const lucideLabel = (name: string): string =>
  name
    .replace(/([a-z])([A-Z0-9])/g, "$1 $2")
    .replace(/([0-9])([A-Z])/g, "$1 $2")
    .trim();

/** An icon we can draw right now without loading anything, or null. */
export function lucideIconSync(name: string | null | undefined): LucideIcon | null {
  if (!name) return null;
  return STICKER_ICONS[name] ?? cache?.[name] ?? null;
}

/**
 * Draw a Lucide icon by name. The built-in handful draws at once; any other name loads the set
 * (once) and then draws. While loading — or if the name does not exist in this Lucide version —
 * it keeps the space empty rather than showing a wrong glyph.
 */
export function LucideGlyph({
  name,
  className,
  style,
  strokeWidth = 2,
  ...rest
}: { name: string; className?: string; style?: CSSProperties } & Omit<LucideProps, "ref">) {
  const direct = lucideIconSync(name);
  const { icons } = useLucideIcons(!direct);
  const Icon = direct ?? icons?.[name] ?? null;
  if (!Icon) return <span aria-hidden className={className} style={{ display: "inline-block", ...style }} />;
  return <Icon className={className} style={style} strokeWidth={strokeWidth} {...rest} />;
}

/**
 * Rank icon names for a search. Matches the whole name, the start of it, the start of any word
 * in it, then anywhere — so "arrow" lists Arrow… icons before ones that merely contain it.
 */
export function searchLucideNames(names: readonly string[], query: string, limit = Infinity): string[] {
  const q = query.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!q) return names.slice(0, limit === Infinity ? undefined : limit);
  const scored: [number, string][] = [];
  for (const name of names) {
    const flat = name.toLowerCase();
    let score = -1;
    if (flat === q) score = 0;
    else if (flat.startsWith(q)) score = 1;
    else if (lucideLabel(name).toLowerCase().split(" ").some((w) => w.startsWith(q))) score = 2;
    else if (flat.includes(q)) score = 3;
    if (score >= 0) scored.push([score * 10_000 + name.length, name]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
  return scored.slice(0, limit === Infinity ? undefined : limit).map(([, n]) => n);
}
