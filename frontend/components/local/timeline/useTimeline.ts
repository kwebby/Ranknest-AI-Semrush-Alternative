"use client";

/**
 * A timeline's state: the step shown, Play and Pause, stepping and scrubbing, and the keys. Play moves
 * one step a second and stops on the last one; Play there starts again from the first. With less motion
 * asked for, Play still steps (the change is the point) but nothing tweens: `reduced` tells the parts.
 *
 *   const tl = useTimeline(steps.length);
 *   <section tabIndex={0} onKeyDown={tl.onKeyDown}> <TimelineBar tl={tl} labels={…} /> … </section>
 *
 * Keys, when the panel (or anything in it that doesn't use them itself) has the focus: Space plays and
 * pauses, ← and → step, Home and End go to the first and last step.
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useReducedMotion } from "../map/motion";
import { STEP_MS, TWEEN_MS, easeOut, keepIndex, playFrom, stepBy, tick } from "./timeline";

export interface Timeline {
  count: number;
  index: number;
  playing: boolean;
  /** The user asked for less motion: show each step's end state at once. */
  reduced: boolean;
  /** The step shown before this one (for "since …" and for tweening from), or null on the first. */
  previous: number | null;
  setIndex: (i: number) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  step: (by: number) => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}

/** Elements that use these keys themselves: the key is theirs. */
const OWN_KEYS = "input:not([type=range]), textarea, select, [contenteditable=''], [contenteditable='true'], [role=slider], [role=listbox], [role=menu], [role=tablist], [role=radiogroup]";

export function useTimeline(count: number, opts: { initial?: number; stepMs?: number } = {}): Timeline {
  const reduced = useReducedMotion();
  const stepMs = opts.stepMs ?? STEP_MS;
  const [index, setIndexState] = useState(() => (opts.initial === undefined ? Math.max(0, count - 1) : Math.max(0, Math.min(count - 1, opts.initial))));
  const [playing, setPlaying] = useState(false);
  const [previous, setPrevious] = useState<number | null>(null);
  // The index as last set, ahead of the render, so two quick steps don't both start from the same one;
  // and the count the effects last saw.
  const now = useRef(index);
  const seen = useRef(count);

  const go = useCallback((next: number) => {
    const i = now.current;
    if (next === i) return;
    now.current = next;
    setPrevious(i);
    setIndexState(next);
  }, []);

  // New steps (a scan finished while the page was open): the last step stays the last.
  useEffect(() => {
    const before = seen.current;
    seen.current = count;
    if (before === count) return;
    now.current = keepIndex(now.current, before, count);
    setIndexState(now.current);
    setPrevious(null);
    if (count < 2) setPlaying(false);
  }, [count]);

  // One step a second while playing; it stops by itself on the last step.
  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => {
      const next = tick(now.current, seen.current);
      go(next.index);
      if (!next.playing) setPlaying(false);
    }, stepMs);
    return () => clearTimeout(t);
  }, [playing, index, stepMs, go]);

  const play = useCallback(() => {
    const n = seen.current;
    if (n < 2) return;
    go(playFrom(now.current, n));
    setPlaying(true);
  }, [go]);
  const pause = useCallback(() => setPlaying(false), []);
  const toggle = useCallback(() => (playing ? pause() : play()), [playing, pause, play]);
  const setIndex = useCallback(
    (i: number) => {
      setPlaying(false);
      go(stepBy(i, 0, seen.current));
    },
    [go],
  );
  const step = useCallback(
    (by: number) => {
      setPlaying(false);
      go(stepBy(now.current, by, seen.current));
    },
    [go],
  );

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || count < 1) return;
      const target = e.target as HTMLElement;
      if (target.closest?.(OWN_KEYS)) return;
      const range = target.matches?.("input[type=range]");
      if (e.key === " " || e.key === "Spacebar") {
        // Space on a button presses that button.
        if (target.closest?.("button, a, summary, [role=button]")) return;
        e.preventDefault();
        toggle();
        return;
      }
      // The scrubber moves itself with these.
      if (range) return;
      if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else if (e.key === "Home") setIndex(0);
      else if (e.key === "End") setIndex(count - 1);
      else return;
      e.preventDefault();
    },
    [count, toggle, step, setIndex],
  );

  return { count, index: Math.max(0, Math.min(count - 1, index)), playing, reduced, previous, setIndex, play, pause, toggle, step, onKeyDown };
}

/**
 * 0 → 1 over `ms` each time `key` changes (eased), for tweening one step into the next. 1 at once when
 * motion is reduced, and on the first render.
 */
export function useStepTween(key: string | number | null, reduced: boolean, ms = TWEEN_MS): number {
  const [state, setState] = useState({ key, t: 1 });
  // A new key starts at 0 in the same render, so the new step never flashes in before it tweens.
  const t = reduced ? 1 : Object.is(state.key, key) ? state.t : 0;
  useEffect(() => {
    if (Object.is(state.key, key) && state.t === 1) return;
    if (reduced || typeof requestAnimationFrame === "undefined") {
      setState({ key, t: 1 });
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const frame = (clock: number) => {
      const p = Math.min(1, (clock - t0) / ms);
      setState({ key, t: easeOut(p) });
      if (p < 1) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // Only a new key (or motion setting) starts a tween; `state` is what it writes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reduced, ms]);
  return t;
}

export { useCountUp } from "../map/motion";
