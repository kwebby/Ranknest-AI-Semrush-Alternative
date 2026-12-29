"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { HistoryRecord } from "@/components/history/HistoryModal";

/**
 * Keeps the saved run on screen in the page's address (?saved=<id>), so the page's tab comes back to
 * it. AI Responses and Prompt Research use this: their results have no page of their own.
 *
 * SPENDING: an address can only open what's already saved. This makes one request, which reads a run
 * from History, and never runs anything. A run that was deleted, or belongs to another tool, opens the
 * empty page.
 *
 * `keep` puts a run's id in the address, or takes it out (null) when a new run starts. It does nothing
 * once the page has closed: a run can finish after the user has gone to another page, whose address
 * this must not change.
 */
export function useSavedRun(tool: string, show: (record: HistoryRecord) => void): { opening: boolean; keep: (id: string | null) => void } {
  const [opening, setOpening] = useState(false);
  const latest = useRef(show);
  useEffect(() => {
    latest.current = show;
  });
  const onPage = useRef(false);
  /** Something else is on screen now, so the run in the address must not replace it. */
  const replaced = useRef(false);

  const keep = useCallback((id: string | null) => {
    replaced.current = true;
    if (!onPage.current) return;
    setOpening(false);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("saved", id);
    else url.searchParams.delete("saved");
    window.history.replaceState(null, "", url.pathname + url.search);
  }, []);

  useEffect(() => {
    onPage.current = true;
    let wanted = true;
    const id = new URLSearchParams(window.location.search).get("saved");
    const open = async (saved: string) => {
      setOpening(true);
      const record = await fetch(`/api/history/${encodeURIComponent(saved)}`, { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<HistoryRecord>) : null))
        .catch(() => null);
      if (!wanted || replaced.current) return;
      if (record?.tool === tool && record.data) {
        latest.current(record);
        setOpening(false);
      } else keep(null);
    };
    if (id) void open(id);
    return () => {
      wanted = false;
      onPage.current = false;
    };
  }, [tool, keep]);

  return { opening, keep };
}

/** Whether AI chat made this saved run: its own AI then wrote the question, so sites in the answers are untrusted. */
export const madeByChat = (record: HistoryRecord): boolean =>
  (record as { meta?: { via?: unknown } | null }).meta?.via === "ai-chat";
