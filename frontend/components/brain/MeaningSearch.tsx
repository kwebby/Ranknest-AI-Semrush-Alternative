"use client";

import { useState } from "react";
import Link from "next/link";
import { LoaderCircle } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { BrainStats } from "@/lib/brain/types";
import { KEYWORD_ONLY } from "@/lib/kb/copy";


const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const LINK = "cursor-pointer rounded-sm font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/**
 * The line under the Brain's title about how it is searched.
 *
 * Without an embeddings key: keyword search only, and where to add one. With a key and run
 * summaries kept for keyword search only (indexed without a key, or by unattended work, which
 * never spends): how many wait, and "Add meaning-based search" — which spends the key, so it asks
 * first and says what it costs, then embeds them batch by batch (POST /api/brain/embed).
 */
export function MeaningSearch({ stats, scope, onDone }: { stats: BrainStats; scope: string; onDone: () => void }) {
  const [ask, setAsk] = useState(false);
  const [run, setRun] = useState<{ done: number; error?: string; finished?: boolean } | null>(null);
  const waiting = stats.unembedded ?? 0;

  async function start() {
    setAsk(false);
    setRun({ done: 0 });
    let done = 0;
    try {
      for (;;) {
        const res = await fetch("/api/brain/embed", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope, batch: 50 }),
        });
        const j = (await res.json().catch(() => ({}))) as { embedded?: number; remaining?: number; refused?: boolean; message?: string };
        if (!res.ok) throw new Error(j.message || "Meaning-based search could not be added.");
        done += j.embedded ?? 0;
        setRun({ done });
        if (j.refused) throw new Error("Your embeddings key was refused, so the rest stay keyword-only. Check the key in Settings, then try again.");
        // Done, or nothing more this run can embed (not a refusal): stop either way.
        if (!j.remaining || !j.embedded) break;
      }
      setRun({ done, finished: true });
    } catch (err) {
      setRun({ done, error: (err as Error).message });
    } finally {
      onDone();
    }
  }

  if (!stats.embeddings) {
    return (
      <p className="text-[11px] leading-4 text-ink2">
        {KEYWORD_ONLY}{" "}
        <Link href="/settings/keys" prefetch={false} className={LINK}>
          Add a key
        </Link>
      </p>
    );
  }

  const running = !!run && !run.finished && !run.error;
  if (!waiting && !run) return null;

  return (
    <>
      <p className="text-[11px] leading-4 text-ink2" aria-live="polite">
        {running ? (
          <>
            <LoaderCircle className="mr-1 inline size-3 animate-spin align-[-2px] motion-reduce:animate-none" aria-hidden />
            Adding meaning-based search… {plural(run?.done ?? 0, "summary", "summaries")} so far
          </>
        ) : run?.error ? (
          <span className="text-ink">{run.error}</span>
        ) : run?.finished && !waiting ? (
          <>Meaning-based search added to {plural(run?.done ?? 0, "run summary", "run summaries")}.</>
        ) : (
          <>
            {plural(waiting, "run summary", "run summaries")} {waiting === 1 ? "is" : "are"} found by keywords only and{" "}
            {waiting === 1 ? "waits" : "wait"} for meaning-based search.
          </>
        )}
        {!running && waiting > 0 && (
          <>
            {" "}
            <button type="button" onClick={() => setAsk(true)} className={LINK}>
              {run?.error ? "Try again" : "Add meaning-based search"}
            </button>
          </>
        )}
      </p>
      {ask && (
        <ConfirmDialog
          title={`Add meaning-based search to ${plural(waiting, "run summary", "run summaries")}?`}
          tone="primary"
          confirmLabel="Add it"
          detail={
            <>
              Uses your {stats.embeddingsVia ?? "embeddings"} key for embeddings: billed to it, a small amount for each summary. Until
              then they are still found by keywords. Nothing else is spent.
            </>
          }
          onConfirm={() => void start()}
          onCancel={() => setAsk(false)}
        />
      )}
    </>
  );
}
