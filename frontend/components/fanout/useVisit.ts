"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

/** Counts every visit, so a later one always has a higher number. */
let visits = 0;

export interface Visit<T> {
  state: T;
  /** Changes this visit's state. After the visit is over it does nothing, however late it's called. */
  update: (change: Partial<T> | ((now: T) => Partial<T>)) => void;
  /** Whether this visit is still the one on the page. */
  isCurrent: () => boolean;
}

/**
 * State that belongs to one visit to one thing, such as one keyword of one property.
 *
 * When `key` changes, the state is `start` again in that same render: nothing of the old one can be
 * seen, or pressed, under the new one. `update` and `isCurrent` belong to the visit they were taken in,
 * so a reply to an old request can't change a newer visit. That includes a later visit to the same
 * thing (A, then B, then A again). `start` must be the same object every time.
 */
export function useVisit<T extends object>(key: string, start: T): Visit<T> {
  const visit = useMemo(() => ({ key, number: (visits += 1) }), [key]);
  const [kept, setKept] = useState<{ number: number; state: T } | null>(null);
  const current = useRef(0);
  useLayoutEffect(() => {
    current.current = visit.number;
    return () => {
      current.current = 0;
    };
  }, [visit]);

  const update = useCallback<Visit<T>["update"]>(
    (change) =>
      setKept((was) => {
        if (was && was.number > visit.number) return was;
        const now = was?.number === visit.number ? was.state : start;
        return { number: visit.number, state: { ...now, ...(typeof change === "function" ? change(now) : change) } };
      }),
    [visit, start],
  );
  const isCurrent = useCallback(() => current.current === visit.number, [visit]);

  return { state: kept?.number === visit.number ? kept.state : start, update, isCurrent };
}
