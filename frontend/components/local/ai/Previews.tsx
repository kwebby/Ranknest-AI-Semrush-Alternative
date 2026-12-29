"use client";

/**
 * AI visibility's Summary tab, under the charts: a short look at each of the other tabs, worked out from the
 * check already on screen (nothing fetched, nothing paid), each with a link that opens its tab. Names and
 * sites come from AI answers: plain text, icons only the app already has (`untrusted`). The questions are the
 * user's own words.
 */

import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { AiAnalysis } from "@/lib/local/ai/analyse";
import { ENGINE_LABEL, type AiEngine } from "@/lib/local/ai/types";
import { RaceList } from "../timeline/RaceList";
import { Card, FOCUS } from "../ui";
import { EngineName } from "./Results";

/** The questions where engines answered without naming you, the most missed first. */
export function missedQuestions(a: Pick<AiAnalysis, "cells">, prompts: readonly string[], max = 5): { prompt: string; missed: AiEngine[]; answered: number }[] {
  const byPrompt = new Map<number, { missed: AiEngine[]; answered: number }>();
  for (const c of a.cells) {
    if (!c.answered) continue;
    const row = byPrompt.get(c.prompt) ?? { missed: [], answered: 0 };
    row.answered++;
    if (c.position === null) row.missed.push(c.engine);
    byPrompt.set(c.prompt, row);
  }
  return [...byPrompt.entries()]
    .filter(([, r]) => r.missed.length > 0)
    .sort((x, y) => y[1].missed.length - x[1].missed.length || x[0] - y[0])
    .slice(0, max)
    .map(([p, r]) => ({ prompt: prompts[p] ?? "", missed: r.missed, answered: r.answered }));
}

function Preview({ id, title, open, onOpen, children }: { id: string; title: string; open: string; onOpen: () => void; children: ReactNode }) {
  return (
    <Card as="section" padded={false} aria-labelledby={id} className="flex min-w-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2">
        <h2 id={id} className="truncate text-xs font-semibold text-ink">
          {title}
        </h2>
        <button type="button" onClick={onOpen} className={`inline-flex shrink-0 items-center gap-1 rounded-sm text-[11px] font-medium text-acc-ink hover:underline ${FOCUS}`}>
          {open} <ArrowRight className="size-3" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 px-3 py-2">{children}</div>
    </Card>
  );
}

export function SummaryPreviews({ a, prompts, reduced, onOpen }: { a: AiAnalysis; prompts: readonly string[]; reduced: boolean; onOpen: (tab: "recommended" | "engines" | "questions") => void }) {
  const top = a.leaderboard.slice(0, 5);
  const you = a.leaderboard.find((c) => c.you);
  const shown = you && !top.includes(you) ? [...top, you] : top;
  const missed = missedQuestions(a, prompts);
  return (
    <div className="grid grid-cols-3 items-stretch gap-3 max-[1100px]:grid-cols-2 max-[760px]:grid-cols-1 max-[1100px]:[&>section:last-child]:col-span-2 max-[760px]:[&>section:last-child]:col-span-1">
      <Preview id="pv-who" title="Who AI recommends" open="See all" onOpen={() => onOpen("recommended")}>
        {shown.length ? (
          <RaceList
            compact
            reduced={reduced}
            label="Top businesses AI names"
            ranks={shown.map((c) => a.leaderboard.indexOf(c) + 1)}
            rows={shown.map((c) => ({
              key: c.key,
              you: c.you,
              value: c.share,
              name: (
                <>
                  {c.domain && <SiteIcon site={c.domain} size={14} untrusted />}
                  <span className={`truncate ${c.you ? "font-semibold" : ""}`} title={c.name}>
                    {c.name}
                  </span>
                  {c.you && <span className="rn-tag">You</span>}
                </>
              ),
              valueText: `${c.answers} of ${a.answers}`,
            }))}
          />
        ) : (
          <p className="py-2 text-ink2">No business was named in the answers yet.</p>
        )}
      </Preview>

      <Preview id="pv-eng" title="By engine" open="Open engines" onOpen={() => onOpen("engines")}>
        <ul className="flex flex-col gap-0.5" aria-label="Share of each engine's answers naming you">
          {a.engines.map((e) => (
            <li key={e.engine} className="flex h-7 min-w-0 items-center gap-2">
              <span className="w-[42%] min-w-0 shrink-0 truncate">
                <EngineName engine={e.engine} />
              </span>
              <span aria-hidden className="block h-1.5 min-w-[40px] flex-1 overflow-hidden rounded-sm bg-raise">
                <span className="block h-full rounded-sm bg-acc transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${Math.max(2, Math.round((e.share ?? 0) * 100))}%` }} />
              </span>
              <span className="shrink-0 text-[11px] text-ink2 tabular-nums">{e.share === null ? "No answers" : `${Math.round(e.share * 100)}% · ${e.mentioned} of ${e.answers}`}</span>
            </li>
          ))}
        </ul>
      </Preview>

      <Preview id="pv-miss" title="Questions where you're not named" open="Open questions" onOpen={() => onOpen("questions")}>
        {missed.length ? (
          <ul className="flex flex-col gap-1" aria-label="Questions where engines answered without naming you, the most missed first">
            {missed.map((m) => (
              <li key={m.prompt} className="flex min-h-7 min-w-0 flex-col justify-center">
                <span className="truncate" title={m.prompt}>
                  {m.prompt}
                </span>
                <span className="truncate text-[11px] text-ink2">
                  Not named by {m.missed.map((e) => ENGINE_LABEL[e]).join(", ")} ({m.missed.length} of {m.answered})
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-2 text-ink2">Every engine that answered named you.</p>
        )}
      </Preview>
    </div>
  );
}
