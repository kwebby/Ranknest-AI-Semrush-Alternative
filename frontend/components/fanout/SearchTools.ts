"use client";

import { createContext, useContext, useState } from "react";
import { queriesPrompt } from "@/lib/geo/fanout/write";
import type { KeywordData } from "./keywordData";
import { fanoutFetch, useWriteHandoff } from "./ui";

/** Adding a search updates every row showing it: it can sit under two engines, and in the details panel. */
export const MarkTracked = createContext<(key: string) => void>(() => {});

/** What can be done with one search on a keyword's page. `track` (free) and `write` are only ever called by their own buttons. */
export function useSearchTools({ query, rowKey, view, property, page }: { query: string; rowKey: string; view: Pick<KeywordData, "site" | "tracked">; property: string; page: string | null }) {
  const { fits, send } = useWriteHandoff();
  const markTracked = useContext(MarkTracked);
  const [busy, setBusy] = useState(false);
  // For one search: the details panel keeps this hook when another one is picked.
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);

  const track = async () => {
    if (!property) return setFailed({ key: rowKey, message: "Pick a property first, with the picker at the top: it is added to its keywords." });
    setBusy(true);
    setFailed(null);
    try {
      await fanoutFetch("/api/geo/query-fan-out", { method: "POST", body: JSON.stringify({ property, action: "track", queries: [query] }) });
      markTracked(rowKey);
    } catch (err) {
      setFailed({ key: rowKey, message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const write = () => {
    if (!send(queriesPrompt([query], view.site || property, fits, page))) setFailed({ key: rowKey, message: "That is too long to hand to AI chat." });
  };
  return { tracked: view.tracked.includes(rowKey), busy, error: failed?.key === rowKey ? failed.message : null, track: () => void track(), write };
}
