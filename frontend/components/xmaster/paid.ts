"use client";

/**
 * A page's side of X Master's paid work (lib/x/paid). The app runs each paid job, whatever happens to its
 * page. So a page that's opened again shows what's still being made, and puts each finished result where it
 * was asked for. Nothing here can start or pay for anything.
 *
 * A result is only said to be taken (`take`) once it's somewhere safe. Until then, the app keeps it, and
 * asking for the same thing again gives it for free. If saying so fails, it's said again later: this browser
 * remembers, so a result is never put in twice.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { PaidView } from "@/lib/x/paid";
import { read, send, type Sent } from "./send";

export type { PaidView } from "@/lib/x/paid";

/** How a request got its answer. Only "new" can have paid for anything. */
export interface Paid {
  id: string;
  how: "new" | "joined" | "earlier" | "refused";
  /** When it finished. */
  at: number | null;
}
export type WithPaid<T> = T & { paid?: Paid };

const url = (property: string) => `/api/x/paid?property=${encodeURIComponent(property)}`;
const act = <T extends object>(property: string, id: string, action: "open" | "taken" | "finish" | "dismiss") =>
  send<T>("POST", "/api/x/paid", { property, id, action });

/** What to say when nothing new was paid for, or null. */
export function reused(paid: Paid | undefined): string | null {
  if (paid?.how === "joined") return "This was already being made, so you get the same result. Nothing more was paid for.";
  if (paid?.how === "earlier") return "This had already been made, so nothing new was paid for.";
  return null;
}

/* ------------------------------------------------------------------ results this window has */

/** Results that are in this window, so the list never puts one in a second time. */
const here = new Set<string>();
export const isHere = (id: string): boolean => here.has(id);
export const arrived = (paid: Paid | undefined): void => void (paid && here.add(paid.id));

const TAKEN = "seofy.xmaster.taken";
/** Results that are safe, though the app hasn't confirmed it knows. */
function taken(): string[] {
  try {
    const ids: unknown = JSON.parse(window.localStorage.getItem(TAKEN) ?? "[]");
    return Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function setTaken(ids: readonly string[]): void {
  try {
    if (ids.length) window.localStorage.setItem(TAKEN, JSON.stringify(ids.slice(-100)));
    else window.localStorage.removeItem(TAKEN);
  } catch {
    /* it's only so that a reload can't put one in twice */
  }
}

/** A result is safe, so the app needn't keep it. */
export async function take(property: string, id: string): Promise<void> {
  here.add(id);
  setTaken([...taken().filter((x) => x !== id), id]);
  const r = await act(property, id, "taken");
  // 404: the app doesn't have it any more, so there's nothing left to say.
  if (r.ok || r.status === 404) setTaken(taken().filter((x) => x !== id));
}

let life = 0;

/** Says so as soon as it's safe, which can be after a save. */
export function takeWhen(property: string, id: string, kept: { subscribe(listener: () => void): () => void }, safe: () => boolean): void {
  here.add(id);
  if (safe()) return void take(property, id);
  const mine = life;
  const stop = kept.subscribe(() => {
    if (mine === life && !safe()) return;
    stop();
    if (mine === life) void take(property, id);
  });
}

/** What the tests use to reload the page, which nothing that was waiting survives. The browser's storage stays. */
export function forgetPaid(): void {
  life += 1;
  here.clear();
}

/* ------------------------------------------------------------------ where each result goes */

/** The page that shows a job, and uses its result. */
export function pageOf(job: Pick<PaidView, "kind" | "place">): "composer" | "chat" | "ideas" | "index" | "trackers" | "overview" {
  switch (job.kind) {
    case "write":
    case "read":
      return "composer";
    case "picture":
      return job.place?.startsWith("chat ") ? "chat" : "composer";
    case "chat":
      return "chat";
    case "ideas":
      return "ideas";
    case "preview":
      return "trackers";
    case "publish":
      return "overview";
    default:
      return "index";
  }
}

/** A short mark of some text, to tell whether it has changed. */
export function shortMark(text: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(b >>> 0).toString(16).padStart(8, "0")}${(a >>> 0).toString(16).padStart(8, "0")}`;
}

/* ------------------------------------------------------------------ the list */

/** How often to look while something is being made. */
const EVERY = 2000;
/** How often to try again when the list can't be read. */
const RETRY = 5000;

export type Result = Record<string, unknown> & { paid: Paid };

export interface PaidWork {
  /** This page's jobs that are running or stopped, and results that are waiting for another window. */
  readonly jobs: readonly PaidView[];
  /** The list couldn't be read, so this page can't say what's being made. */
  readonly unknown: boolean;
  /** Looks again now. */
  check(): void;
  /** Saves a stopped job's work with what was already bought. It never pays. Returns why it couldn't, or null. */
  finish(job: PaidView): Promise<string | null>;
  dismiss(job: PaidView): Promise<string | null>;
}

/** Puts a result where it belongs, and calls `take` when it's safe there. False: it can't be put there yet, so try again later. */
export type Land = (job: PaidView, result: Result) => void | boolean | Promise<boolean>;

/**
 * A profile's paid work. `mine` says which jobs belong on this page, and `land` is given each finished
 * result once. Results that are only shown (previews) stay with the app, so every visit is given them.
 */
export function usePaid(property: string, mine: (job: PaidView) => boolean, land: Land): PaidWork {
  const [list, setList] = useState<{ property: string; jobs: PaidView[]; unknown: boolean }>({ property, jobs: [], unknown: false });
  const now = useRef({ mine, land });
  useEffect(() => {
    now.current = { mine, land };
  });
  const look = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!property) return;
    let open = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let turn = 0;
    /** Results this visit has been given. */
    const given = new Set<string>();

    const check = async () => {
      clearTimeout(timer);
      const mineTurn = ++turn;
      const j = await read<{ jobs?: PaidView[] }>(url(property));
      if (!open || mineTurn !== turn) return;
      if (!Array.isArray(j?.jobs)) {
        setList((was) => ({ property, jobs: was.property === property ? was.jobs : [], unknown: true }));
        timer = setTimeout(() => void check(), RETRY);
        return;
      }
      const safe = new Set(taken());
      const jobs = j.jobs.filter((job) => now.current.mine(job) && !given.has(job.id));
      const ready: PaidView[] = [];
      const left: PaidView[] = [];
      for (const job of jobs) {
        if (job.state !== "done") left.push(job);
        else if (safe.has(job.id)) void take(property, job.id);
        else if (job.kind !== "preview" && here.has(job.id)) continue;
        else (job.ready ? ready : left).push(job);
      }
      setList({ property, jobs: left, unknown: false });
      // One that another window is about to have is looked at again, in case it never takes it.
      if (left.some((job) => job.state !== "stopped")) timer = setTimeout(() => void check(), EVERY);
      for (const job of ready) {
        given.add(job.id);
        const r = await act<Result>(property, job.id, "open");
        let put = false;
        if (r.ok) {
          // Even if the page has gone by now: it goes where it was asked for, not on this page.
          if (job.kind !== "preview") here.add(job.id);
          put = open || job.kind !== "preview" ? (await now.current.land(job, r.data)) !== false : true;
          if (!put) here.delete(job.id);
        }
        if (!put) {
          // Another window has just been given it, the app didn't answer, or there's nowhere to put it yet.
          given.delete(job.id);
          if (open && mineTurn === turn) {
            clearTimeout(timer);
            timer = setTimeout(() => void check(), EVERY);
          }
        }
      }
    };

    look.current = () => void check();
    void check();
    // Another window may have started or finished something.
    const again = () => void check();
    window.addEventListener("focus", again);
    return () => {
      open = false;
      look.current = () => undefined;
      clearTimeout(timer);
      window.removeEventListener("focus", again);
    };
  }, [property]);

  const check = useCallback(() => look.current(), []);

  const finish = useCallback(async (job: PaidView): Promise<string | null> => {
    const r: Sent<Result> = await act<Result>(property, job.id, "finish");
    if (r.ok) {
      here.add(job.id);
      // If it can't be put there yet, it's a finished result now, so the list gives it again.
      if ((await now.current.land(job, r.data)) === false) here.delete(job.id);
    }
    look.current();
    return r.reason;
  }, [property]);

  const dismiss = useCallback(async (job: PaidView): Promise<string | null> => {
    const r = await act(property, job.id, "dismiss");
    look.current();
    return r.ok || r.status === 404 ? null : r.reason;
  }, [property]);

  return { jobs: list.property === property ? list.jobs : [], unknown: list.property === property && list.unknown, check, finish, dismiss };
}
