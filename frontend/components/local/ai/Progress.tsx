"use client";

/**
 * A check while it runs on the AI visibility page's "Ask the AI engines" tab: one card per engine, as AI
 * Responses shows its answers coming in, with each question's state as the answers arrive. Collecting is free; "Check now"
 * only looks for answers DataForSEO already has. Questions are the user's words; nothing here is AI text.
 */

import { ArrowRight, CheckCircle2 } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import type { AiAnalysis } from "@/lib/local/ai/analyse";
import { ENGINE_LABEL, isOpen, type AiRunData } from "@/lib/local/ai/types";
import { Button, Card, Spinner } from "../ui";
import { EngineName, cellWord } from "./Results";

/** A running check: how many answers are back, and each engine's answers as they come in. */
export function CheckProgress({ a, data, onNudge }: { a: AiAnalysis; data: AiRunData; onNudge?: () => void }) {
  const back = a.asked - a.waiting;
  return (
    <section aria-labelledby="ai-progress-head" className="flex flex-col gap-3">
      <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs text-ink">
        <Spinner className="size-4" />
        <h2 id="ai-progress-head" className="flex-1 font-normal">
          <span className="font-semibold tabular-nums">
            {back} of {a.asked} answers back.
          </span>{" "}
          {data.mode === "standard" ? "Standard answers come within 45 minutes; you can leave this page, and collecting them is free." : "Live answers take seconds to a couple of minutes each."}
        </h2>
        {data.mode === "standard" && onNudge && (
          <Button size="sm" onClick={onNudge}>
            Check now
          </Button>
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] items-start gap-3">
        {data.engines.map((engine) => {
          const cells = a.cells.filter((c) => c.engine === engine);
          const done = cells.filter((c) => !isOpen(c)).length;
          return (
            <Card key={engine} as="section" padded={false} aria-label={`${ENGINE_LABEL[engine]} answers`}>
              <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
                <span className="font-semibold">
                  <EngineName engine={engine} />
                </span>
                <span className="text-[11px] text-ink2 tabular-nums">
                  {done} of {cells.length} back
                </span>
              </div>
              <span aria-hidden className="block h-1 bg-raise">
                <span className="block h-full bg-acc transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${cells.length ? (done / cells.length) * 100 : 0}%` }} />
              </span>
              <ol className="flex flex-col gap-1.5 px-4 py-3">
                {cells.map((c) => {
                  const { tone, word } = cellWord(c);
                  return (
                    <li key={c.key} className="flex min-w-0 items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-ink2" title={data.prompts[c.prompt]}>
                        {data.prompts[c.prompt]}
                      </span>
                      <span className="shrink-0">{isOpen(c) ? <span className="inline-flex items-center gap-1 text-ink2"><Spinner className="size-3" /> Waiting</span> : <StatusMark tone={tone}>{word}</StatusMark>}</span>
                    </li>
                  );
                })}
              </ol>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

/** A check that finished while the page was open, and the way to its results. */
export function CheckDone({ a, onSee }: { a: AiAnalysis | null; onSee: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs text-ink">
      <CheckCircle2 className="size-4 text-ok" aria-hidden />
      <span className="flex-1">
        The check finished{a ? `: ${a.mentioned} of ${a.answers} answers named you` : ""}.
      </span>
      <Button size="sm" variant="primary" onClick={onSee}>
        See the results <ArrowRight className="size-3.5" aria-hidden />
      </Button>
    </div>
  );
}
