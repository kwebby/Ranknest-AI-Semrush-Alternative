"use client";

import { useRef, useState } from "react";

/**
 * What a delete question needs. It stays open, and can't be pressed twice, until the app has answered. If
 * nothing was deleted it stays open with the reason, to try again or cancel. `run` returns that reason, or
 * null once it's really gone.
 */
export function useDelete<T>(run: (item: T) => Promise<string | null>) {
  const [item, setItem] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const running = useRef(false);

  return {
    /** What's being asked about, if anything. */
    item,
    busy,
    problem,
    ask(next: T) {
      if (running.current) return;
      setProblem(null);
      setItem(next);
    },
    cancel() {
      if (!running.current) setItem(null);
    },
    async confirm() {
      if (!item || running.current) return;
      running.current = true;
      setBusy(true);
      setProblem(null);
      let reason: string | null;
      try {
        reason = await run(item);
      } catch {
        reason = "That didn't work, so it's still here. Try again.";
      }
      running.current = false;
      setBusy(false);
      if (reason) setProblem(reason);
      else setItem(null);
    },
  };
}
