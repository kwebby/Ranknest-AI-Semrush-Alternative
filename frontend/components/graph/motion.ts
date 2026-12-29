import { useCallback, useState } from "react";
import type { GraphSpan } from "./growth";

/**
 * What the person has chosen with a graph's animation controls, and what the engine reports back to
 * them. React owns the choices. The engine reads them on every frame and owns the readings.
 */

export type GraphSpeed = 0.5 | 1 | 2;
export const SPEEDS: readonly GraphSpeed[] = [0.5, 1, 2];

export interface GraphMotion {
  /** false: everything stands still. Zooming, dragging, selecting and searching still work. */
  play: boolean;
  speed: GraphSpeed;
  /** Signals travelling along the links. */
  signals: boolean;
  /** Nodes lean away from the pointer. */
  lean: boolean;
  /** The most important nodes are named. Selected, hovered and found nodes always are. */
  labels: boolean;
  /** A soft cloud, or solid shapes. */
  cloud: boolean;
}

/** Saved choices, or the defaults where there's nothing valid saved. Never throws. */
export function readMotion(raw: string | null, defaults: GraphMotion): GraphMotion {
  try {
    const saved = JSON.parse(raw ?? "null") as Partial<Record<keyof GraphMotion, unknown>> | null;
    if (!saved || typeof saved !== "object") return defaults;
    const flag = (key: "play" | "signals" | "lean" | "labels" | "cloud") => (typeof saved[key] === "boolean" ? (saved[key] as boolean) : defaults[key]);
    return {
      play: flag("play"),
      speed: SPEEDS.find((s) => s === saved.speed) ?? defaults.speed,
      signals: flag("signals"),
      lean: flag("lean"),
      labels: flag("labels"),
      cloud: flag("cloud"),
    };
  } catch {
    return defaults;
  }
}

/**
 * A graph's choices, kept on this computer under `storageKey`.
 *
 * `full` is for a graph that shows the controls. One without them (the small map beside a page)
 * only follows the saved play or pause, so pausing the big map stops the small one too.
 */
export function useGraphMotion(
  storageKey: string | undefined,
  defaults: GraphMotion,
  full: boolean,
): [GraphMotion, (patch: Partial<GraphMotion>) => void] {
  // Read straight away, not in an effect: a paused graph must never start moving and then stop.
  const [motion, setMotion] = useState<GraphMotion>(() => {
    if (!storageKey || typeof window === "undefined") return defaults;
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(storageKey);
    } catch {
      /* Storage can be unavailable. The defaults are fine. */
    }
    const saved = readMotion(raw, defaults);
    return full ? saved : { ...defaults, play: saved.play };
  });
  const change = useCallback(
    (patch: Partial<GraphMotion>) => {
      setMotion((now) => {
        const next = { ...now, ...patch };
        if (storageKey && full) {
          try {
            window.localStorage.setItem(storageKey, JSON.stringify(next));
          } catch {
            /* It still applies for this visit. */
          }
        }
        return next;
      });
    },
    [storageKey, full],
  );
  return [motion, change];
}

export interface GraphReading {
  nodes: number;
  links: number;
  /** In percent. */
  zoom: number;
  /** Frames a second, measured. 0 while nothing moves. */
  fps: number;
  /** Signals sent in a minute, at the pace of the last ten seconds. */
  signals: number;
  /** The growth timeline, or null when the nodes have no dates. */
  span: GraphSpan | null;
  /** Where the timeline stands, in days from its start. null is now. */
  day: number | null;
  /** A replay is running. */
  growing: boolean;
  /** The computer asks for reduced motion, so nothing moves. */
  still: boolean;
  /** There's room for the readings. */
  wide: boolean;
}

const NOTHING: GraphReading = { nodes: 0, links: 0, zoom: 100, fps: 0, signals: 0, span: null, day: null, growing: false, still: false, wide: false };

/** A tiny store: the engine writes it up to four times a second, and the controls read it. */
export interface Readings {
  get(): GraphReading;
  initial(): GraphReading;
  set(next: GraphReading): void;
  subscribe(changed: () => void): () => void;
}

export function createReadings(): Readings {
  let shown = NOTHING;
  const listeners = new Set<() => void>();
  return {
    get: () => shown,
    initial: () => NOTHING,
    set(next) {
      if ((Object.keys(next) as (keyof GraphReading)[]).every((key) => next[key] === shown[key])) return;
      shown = next;
      for (const tell of [...listeners]) tell();
    },
    subscribe(changed) {
      listeners.add(changed);
      return () => {
        listeners.delete(changed);
      };
    },
  };
}
