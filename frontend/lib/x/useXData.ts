"use client";

import { useEffect, useState } from "react";
import type { XReading } from "./shapes";

/** What a page needs to know about live X data (GET /api/x/provider). */
export type XDataView =
  | ({ on: true; label: string; site: string; /** How far back a search looks, when that's not everything. */ searchDays: number | null } & XReading)
  /** `guide` is where to read how to turn it on. */
  | { on: false; why: string; guide: string };

/** The last answer, so moving between pages doesn't make tabs come and go. */
let last: XDataView | null = null;

/** Null until it's known, and if it can't be read. Show what needs live data only when `on` is true. */
export function useXData(): XDataView | null {
  const [view, setView] = useState<XDataView | null>(last);
  useEffect(() => {
    let open = true;
    void fetch("/api/x/provider", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<XDataView>) : null))
      .then((v) => {
        if (typeof v?.on !== "boolean") return;
        last = v;
        if (open) setView(v);
      })
      .catch(() => undefined);
    return () => {
      open = false;
    };
  }, []);
  return view;
}

/** For tests: as if the app had just been opened. */
export function forgetXData(): void {
  last = null;
}
