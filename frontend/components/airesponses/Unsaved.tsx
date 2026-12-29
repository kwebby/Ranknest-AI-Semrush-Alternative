"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";

/**
 * Paid AI Responses runs and Prompt Research reports that couldn't be saved. The server keeps them
 * (app/api/geo/ai-responses/kept), and saving one again is free: the route can't call a paid service.
 * They're only ever this site's: the page names its property on every request.
 */

export type UnsavedTool = "airesponses" | "promptresearch";

export interface UnsavedResult {
  id: string;
  title: string;
  onDisk: boolean;
}

const API = "/api/geo/ai-responses/unsaved";
const NOT_SAVED = "It couldn’t be saved. It’s still being kept, and nothing was charged. Please try again.";

export interface UnsavedList {
  results: UnsavedResult[];
  /** One that couldn't be kept either: only the page still has it. */
  lost: string | null;
  saving: string | null;
  failed: { id: string; message: string } | null;
  /** A save just failed: the id the server keeps it under, or null when it couldn't keep it. */
  add: (kept: { id: string; onDisk: boolean } | null, title: string) => void;
  save: (result: UnsavedResult) => void;
}

/** `property`: the selected one, null for none, undefined while it isn't known (nothing is read yet). */
export function useUnsavedResults(tool: UnsavedTool, property: string | null | undefined, onSaved: (id: string) => void): UnsavedList {
  const [results, setResults] = useState<UnsavedResult[]>([]);
  const [lost, setLost] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [failed, setFailed] = useState<UnsavedList["failed"]>(null);
  const site = useRef(property);
  site.current = property;

  useEffect(() => {
    if (property === undefined) return;
    let current = true;
    void Promise.resolve().then(() => {
      if (!current) return;
      setResults([]);
      setLost(null);
      setFailed(null);
    });
    const params = new URLSearchParams({ tool, ...(property === null ? {} : { property }) });
    void fetch(`${API}?${params}`, { cache: "no-store" })
      .then((r) => r.json() as Promise<{ unsaved?: (UnsavedResult & { keptAt: number })[] }>)
      .then((json) => {
        if (current && Array.isArray(json.unsaved)) setResults(json.unsaved.map(({ id, title, onDisk }) => ({ id, title, onDisk })));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [tool, property]);

  const add = useCallback((kept: { id: string; onDisk: boolean } | null, title: string) => {
    if (!kept) return setLost(title);
    setResults((list) => [{ id: kept.id, title, onDisk: kept.onDisk }, ...list.filter((r) => r.id !== kept.id)]);
  }, []);

  const save = useCallback(
    async (result: UnsavedResult) => {
      const where = site.current;
      setSaving(result.id);
      setFailed(null);
      const answer = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool, id: result.id, ...(where === undefined ? {} : { property: where }) }),
      })
        .then((r) => r.json() as Promise<{ id?: string; error?: string; message?: string }>)
        .catch(() => null);
      setSaving(null);
      if (site.current !== where) return;
      if (!answer?.id) return setFailed({ id: result.id, message: answer?.message ?? NOT_SAVED });
      setResults((list) => list.filter((r) => r.id !== result.id));
      onSaved(answer.id);
    },
    [tool, onSaved],
  );

  return { results, lost, saving, failed, add, save: (r) => void save(r) };
}

/** The notice. Nothing when everything is saved. */
export function UnsavedResults({ list, what }: { list: UnsavedList; /** "answers" or "research" */ what: string }) {
  const { results, lost, saving, failed, save } = list;
  if (!results.length && !lost) return null;
  return (
    <section aria-label="Results that aren’t saved yet" className="flex flex-col gap-2 rounded-lg border border-mid bg-panel px-4 py-3 text-xs text-ink">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="font-semibold">
          <StatusMark tone="mid">Not saved yet</StatusMark>
        </h2>
        <p className="text-ink2">Saving failed, so these {what} aren’t in History. You’ve already paid for them, and saving them is free.</p>
      </div>
      {lost && (
        <p role="alert" className="border-t border-line pt-2 font-medium text-bad [overflow-wrap:anywhere]">
          “<SiteText untrusted>{lost}</SiteText>” couldn’t be saved, and there was no room to keep it. It’s only on this page now, so export it before you leave.
        </p>
      )}
      {results.length > 0 && (
        <ul className="flex flex-col gap-2">
          {results.map((result) => (
            <li key={result.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line pt-2">
              <span className="min-w-0 flex-[1_1_260px] leading-[18px] [overflow-wrap:anywhere]">
                <SiteText untrusted>{result.title}</SiteText>
                {!result.onDisk && <span className="block text-ink2">It couldn’t be written to disk, so save it before you close RanknestAI.</span>}
                {failed?.id === result.id && (
                  <span role="alert" className="block font-medium text-bad">
                    {failed.message}
                  </span>
                )}
              </span>
              <button type="button" onClick={() => save(result)} disabled={saving !== null} aria-busy={saving === result.id || undefined} aria-label={`Save ${result.title}`} className="rn-btn rn-btn-pri rn-btn-sm">
                {saving === result.id && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
                {saving === result.id ? "Saving…" : "Save"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
