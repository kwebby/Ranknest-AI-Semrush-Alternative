"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { InsightsResponse, InsightsStage } from "@/lib/gsc/insights/types";
import { afterStatusCheck, brainState, errorRecheckDelay, inViewClock, pollDelay, shouldPoll } from "./home";

/**
 * Today's insight cards for the header's property, from GET /api/insights.
 *
 * The route answers at once from what it stored and recomputes in the background when Search
 * Console has a newer day, so the cards show straight away and this hook polls
 * /api/insights/status only while the status is computing or stale. A first computation's cards
 * show as soon as the engine has stored them, before its trend lines and AI notes are done
 * (afterStatusCheck). When the status settles it reads /api/insights once more for the finished
 * cards.
 *
 * Polling stops while the window is hidden (the user is in another app) and checks at once when
 * it is back; the five minutes after which it gives up and offers a retry count only time in view.
 * After the engine reports a failed recompute, it checks back by itself once the engine's
 * ten-minute wait is over (errorRecheckDelay), and says when. "Try again" doesn't wait: its read
 * says &retry=1, which skips that wait — that read only, so a recompute that keeps failing is not
 * restarted by every read that follows it.
 *
 * A property switch drops the old cards rather than showing them under the new name, and an
 * answer for the previous property that arrives late is ignored (each run checks its own abort
 * signal before it writes).
 */

interface Loaded {
  key: string;
  data: InsightsResponse | null;
  /** `data` came from a status check during a first computation; later checks fill it in. */
  provisional: boolean;
  failed: string | null;
  slow: boolean;
  /** How far a running recompute has got, from the last status check. */
  stage: InsightsStage | null;
  /** When the hook checks again by itself after an engine failure (epoch ms). */
  recheckAt: number | null;
}

const OFFLINE = "Couldn't reach the insights service.";

/** The body as an InsightsResponse, or null for anything that is not one (an HTML error page). */
async function readInsights(res: Response): Promise<InsightsResponse | null> {
  const body = (await res.json().catch(() => null)) as Partial<InsightsResponse> | null;
  return body && typeof body === "object" && typeof body.status === "string"
    ? ({ ...body, cards: Array.isArray(body.cards) ? body.cards : [] } as InsightsResponse)
    : null;
}

const isHidden = () => typeof document !== "undefined" && document.hidden;

export function useInsights(siteUrl: string | null) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  // Set by "Try again" and taken by the next run's first read; a property switch never sets it.
  const asked = useRef(false);

  useEffect(() => {
    if (!siteUrl) return;
    const ctl = new AbortController();
    const { signal } = ctl;
    const q = new URLSearchParams({ property: siteUrl }).toString();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let misses = 0;
    let rechecks = 0;
    let retryNow = asked.current;
    asked.current = false;

    // The polling budget runs on time in view only (inViewClock).
    const clock = inViewClock(isHidden());
    // What waits for the window to come back into view.
    let onReturn: (() => void) | null = null;

    const write = (patch: Partial<Loaded>) => {
      if (signal.aborted) return;
      setLoaded((prev) => {
        const mine = prev?.key === siteUrl ? prev : null;
        return {
          key: siteUrl,
          data: mine?.data ?? null,
          provisional: mine?.provisional ?? false,
          failed: null,
          slow: false,
          stage: null,
          recheckAt: null,
          ...patch,
        };
      });
      setRetrying(false);
    };

    // A status answer during a recompute: its stage always, its cards only while nothing finished
    // is on screen (afterStatusCheck).
    const writePolled = (body: InsightsResponse) => {
      if (signal.aborted) return;
      setLoaded((prev) => {
        const mine = prev?.key === siteUrl ? prev : null;
        const shown = afterStatusCheck({ data: mine?.data ?? null, provisional: mine?.provisional ?? false }, body);
        return { key: siteUrl, ...shown, failed: null, slow: false, stage: body.stage ?? null, recheckAt: null };
      });
      setRetrying(false);
    };

    const schedule = () => {
      if (signal.aborted) return;
      const delay = pollDelay(clock.elapsed());
      if (delay === null) {
        write({ slow: true });
        // Given up, but not for good: one more look when the user comes back to the window.
        onReturn = () => void poll();
        return;
      }
      timer = setTimeout(() => void poll(), delay);
    };

    const load = async () => {
      try {
        // This GET may start Google, URL Inspection and AI work, so the route refuses it like a
        // write unless it says JSON (refuseCrossSite): a page on another site can't send that type.
        const retry = retryNow ? "&retry=1" : "";
        retryNow = false;
        const res = await fetch(`/api/insights?${q}${retry}`, { cache: "no-store", signal, headers: { "Content-Type": "application/json" } });
        const data = await readInsights(res);
        if (!data) throw new Error(OFFLINE);
        const recheck = data.status === "error" ? errorRecheckDelay(rechecks) : null;
        write({ data, provisional: false, stage: data.stage ?? null, recheckAt: recheck === null ? null : Date.now() + recheck });
        if (shouldPoll(data.status)) schedule();
        else if (recheck !== null) {
          timer = setTimeout(() => {
            rechecks += 1;
            // Not while hidden: this one may start a recompute, and nobody would see it.
            if (isHidden()) onReturn = () => void load();
            else void load();
          }, recheck);
        }
      } catch {
        if (!signal.aborted) write({ failed: OFFLINE });
      }
    };

    const poll = async () => {
      if (signal.aborted) return;
      // Nobody is looking: check when the window is back rather than spend requests on it.
      if (isHidden()) {
        onReturn = () => void poll();
        return;
      }
      try {
        const res = await fetch(`/api/insights/status?${q}`, { cache: "no-store", signal });
        const body = await readInsights(res);
        misses = 0;
        if (body && shouldPoll(body.status)) {
          writePolled(body);
          schedule();
          return;
        }
      } catch {
        if (signal.aborted) return;
        // One dropped check is not a failure; three in a row is.
        if (++misses < 3) {
          schedule();
          return;
        }
      }
      await load();
    };

    const onVisibility = () => {
      if (isHidden()) {
        clock.hide();
        return;
      }
      clock.show();
      const resume = onReturn;
      onReturn = null;
      resume?.();
    };

    document.addEventListener("visibilitychange", onVisibility);
    void load();
    return () => {
      ctl.abort();
      document.removeEventListener("visibilitychange", onVisibility);
      if (timer) clearTimeout(timer);
    };
  }, [siteUrl, attempt]);

  const retry = useCallback(() => {
    asked.current = true;
    setRetrying(true);
    setAttempt((n) => n + 1);
  }, []);

  const current = siteUrl && loaded?.key === siteUrl ? loaded : null;
  return {
    data: current?.data ?? null,
    loading: !!siteUrl && (!current || retrying),
    failed: current?.failed ?? null,
    slow: current?.slow ?? false,
    stage: current?.stage ?? null,
    recheckAt: current?.recheckAt ?? null,
    retry,
  };
}

/**
 * "Brain on" or "Brain off" for the hero line: whether AI chat will look through this property's
 * Brain. It reads the same two things the chat does: its Memory switch (localStorage, on unless
 * turned off) and GET /api/ai/chat/memory, which says whether the local database is up.
 */
export function useBrainState(siteUrl: string | null): "on" | "off" | null {
  const [pref, setPref] = useState<string | null>(null);
  const [db, setDb] = useState<{ key: string; ready: boolean } | null>(null);

  useEffect(() => {
    // After mount: localStorage doesn't exist on the server, and reading it during render would
    // make the first client render disagree with the server's.
    void Promise.resolve().then(() => {
      try {
        setPref(window.localStorage.getItem("seofy.chat.brainMemory"));
      } catch {
        /* storage blocked: the switch is at its default, on */
      }
    });
  }, []);

  useEffect(() => {
    // Null: the property list hasn't loaded, so which Brain isn't known yet ("" is General).
    if (siteUrl === null) return;
    const ctl = new AbortController();
    fetch(`/api/ai/chat/memory?${new URLSearchParams({ property: siteUrl })}`, { cache: "no-store", signal: ctl.signal })
      .then((r) => r.json() as Promise<{ dbConfigured?: boolean }>)
      .then((json) => setDb({ key: siteUrl, ready: json.dbConfigured === true }))
      .catch(() => {
        if (!ctl.signal.aborted) setDb({ key: siteUrl, ready: false });
      });
    return () => ctl.abort();
  }, [siteUrl]);

  return brainState(pref, siteUrl !== null && db?.key === siteUrl ? db.ready : null);
}
