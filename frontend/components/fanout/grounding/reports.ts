"use client";

import { useCallback, useSyncExternalStore } from "react";
import type { Comparison } from "@/lib/geo/grounding/compare";
import { fanoutFetch } from "../ui";

/**
 * The AI reports being written, and how each one ended, by property and comparison.
 *
 * They're kept outside the page because a report costs money and can take a minute. Someone can open
 * another keyword or property and come back while it's still being written: coming back shows that one.
 * The server never writes the same report twice, whichever window asks (lib/geo/fanout/report). It also
 * keeps a paid report that couldn't be saved (./KeptReports).
 */

const API = "/api/geo/query-fan-out/grounding/compare";

export interface ReportState {
  writing: boolean;
  error: string | null;
  /** The comparison with its new report. */
  written: Comparison | null;
  /** The last one was already being written, or had just been, so nothing was paid for it again. */
  joined: boolean;
}

/** A report to buy: exactly what its price question showed. */
export interface ReportOrder {
  property: string;
  /** The comparison it's for. */
  id: string;
  /** Only the parts a cut-off report is missing. */
  finish: boolean;
  tokens: number;
  model: string;
  card?: string;
}

const NONE: ReportState = { writing: false, error: null, written: null, joined: false };
const reports = new Map<string, ReportState>();
const listeners = new Set<() => void>();

const keyOf = (property: string, id: string) => JSON.stringify([property, id]);
const put = (key: string, next: ReportState) => {
  reports.set(key, next);
  for (const tell of [...listeners]) tell();
};
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};

/**
 * SPENDING: one AI call. Only ComparePage.writeReport may call this, from its question's own button.
 * While this comparison's report is being written, calling it again sends nothing.
 */
export async function buyReport({ property, id, finish, tokens, model, card }: ReportOrder): Promise<void> {
  const key = keyOf(property, id);
  const was = reports.get(key) ?? NONE;
  if (was.writing) return;
  put(key, { ...was, writing: true, error: null, joined: false });
  try {
    const order = { action: finish ? "finish" : "report", id, approved: true, approvedTokens: tokens, approvedModel: model, card };
    const j = await fanoutFetch<{ comparison: Comparison; joined?: boolean }>(`${API}?property=${encodeURIComponent(property)}`, { method: "POST", body: JSON.stringify(order) });
    put(key, { writing: false, error: null, written: j.comparison, joined: !!j.joined });
  } catch (err) {
    const e = err as Error & { code?: string };
    const message = e.code === "network" ? `${e.message} The report may still be being written, and may have been paid for. If it is, it shows on this page: check before you ask for another.` : e.message;
    put(key, { ...was, writing: false, error: message, joined: false });
  }
}

/** Takes the last try's error off the page. */
export function clearReportError(property: string, id: string): void {
  const now = reports.get(keyOf(property, id));
  if (now?.error) put(keyOf(property, id), { ...now, error: null });
}

/** One comparison's report: being written, how it ended, or neither. */
export function useReport(property: string, id: string | null): ReportState {
  const get = useCallback(() => (id === null ? NONE : (reports.get(keyOf(property, id)) ?? NONE)), [property, id]);
  return useSyncExternalStore(subscribe, get, () => NONE);
}

/** The comparisons of a property whose reports this window is having written. */
export function useWriting(property: string): (id: string) => boolean {
  const get = useCallback(() => JSON.stringify([...reports].filter(([, r]) => r.writing).map(([key]) => key)), []);
  const keys = useSyncExternalStore(subscribe, get, () => "[]");
  return (id) => (JSON.parse(keys) as string[]).includes(keyOf(property, id));
}

/** The newer of a comparison that was just read and the one its report came back with. */
export function withReport(read: Comparison | null, report: ReportState): Comparison | null {
  const { written } = report;
  return read && written && written.id === read.id && written.updatedAt >= read.updatedAt ? written : read;
}

/** For tests: forgets every report. */
export function forgetReports(): void {
  reports.clear();
}
