"use client";

import { useEffect, useState } from "react";
import { LoaderCircle, Search } from "lucide-react";
import { LOCAL_ROWS_KEPT, MENTION_ROWS_KEPT } from "@/lib/geo/mentions/types";

/**
 * The search box over the local mentions database: everything this site's checks and searches ever
 * found, free and instant, with or without a paid report. The input is a plain string, sent to the
 * server as it is typed (a moment after the last key): the server does the looking, so it reads every
 * row, not a page.
 */

const n = (v: number) => v.toLocaleString("en-US");

export function LocalSearch({ value, onChange, rows, dropped, catchingUp, loading }: { value: string; onChange: (q: string) => void; rows: number | null; dropped: number; catchingUp: boolean; loading: boolean }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return;
    const timer = setTimeout(() => onChange(draft), 250);
    return () => clearTimeout(timer);
  }, [draft, value, onChange]);

  return (
    <div className="flex flex-col gap-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <label htmlFor="mentions-search" className="text-ink2">
          Search your mentions
        </label>
        <div className="relative min-w-0 flex-[1_1_280px]">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" />
          <input
            id="mentions-search"
            type="search"
            value={draft}
            maxLength={200}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onChange(draft);
            }}
            placeholder="A question, a page, a platform or a source"
            className="rn-in h-9 border-line2 bg-panel pl-9 [&::-webkit-search-cancel-button]:grayscale"
          />
        </div>
      </div>
      <p className="flex flex-wrap items-center gap-x-1.5 text-[11px] leading-4 text-ink2" role="status">
        {loading && <LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" />}
        <span>
          {rows == null ? "Reading what is saved on this computer." : rows ? <b className="font-medium text-ink">{n(rows)} saved on this computer, free to search.</b> : "Nothing saved for this site yet. Mentions land here as your checks and searches find them."}{" "}
          {catchingUp ? "Bringing your earlier finds in; more may appear." : ""}
        </span>
        <span>
          It keeps up to {n(LOCAL_ROWS_KEPT)} found by your checks and searches, and {n(MENTION_ROWS_KEPT)} fetched from the AI mentions database, per site; the oldest seen go first.
          {dropped > 0 ? ` ${n(dropped)} older ${dropped === 1 ? "row was" : "rows were"} dropped to stay under that.` : ""}
        </span>
      </p>
    </div>
  );
}
