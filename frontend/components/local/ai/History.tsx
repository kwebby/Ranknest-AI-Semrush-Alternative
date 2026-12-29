"use client";

/**
 * Every tracked question across the last checks: in each check, how many engines named this business and
 * at what average place, with each engine's result on hover. "Ask all tracked questions again" is one paid
 * order through the price card; nothing is asked on a timer.
 */

import { ArrowDown, ArrowUp, Minus, Plus, RefreshCw } from "lucide-react";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { trendOf, type HistoryCell, type QuestionHistory } from "@/lib/local/ai/history";
import { ENGINE_LABEL } from "@/lib/local/ai/types";
import { Button, Card, CardHead, Spinner } from "../ui";
import { checkWhen } from "../keywords/Tiles";

function cellWord(c: HistoryCell): { tone: StatusTone; word: string } {
  if (!c.answered) return { tone: "off", word: c.engines.some((e) => e.state === "waiting") ? "Waiting" : "No answer" };
  if (!c.named) return { tone: "bad", word: `0 of ${c.answered}` };
  return { tone: c.avgPosition !== null && c.avgPosition <= 3 ? "ok" : "mid", word: `${c.named} of ${c.answered} · #${c.avgPosition}` };
}

const detail = (c: HistoryCell): string =>
  c.engines.map((e) => `${ENGINE_LABEL[e.engine]}: ${e.state === "named" ? `#${e.position}${e.cited ? ", cited" : ""}` : e.state}`).join("\n");

const TREND = {
  up: { icon: ArrowUp, word: "Better", cls: "text-ok" },
  down: { icon: ArrowDown, word: "Worse", cls: "text-bad" },
  same: { icon: Minus, word: "Same", cls: "text-ink2" },
} as const;

export function History({
  history,
  tracked,
  onTrack,
  onAskAll,
  busy,
  disabled,
  scroll,
}: {
  history: QuestionHistory;
  tracked: number;
  onTrack: (question: string) => void;
  onAskAll: () => void;
  busy: boolean;
  disabled: boolean;
  /** Height classes: the table scrolls in its own box with its header in place. */
  scroll?: string;
}) {
  const { checks, rows } = history;
  return (
    <Card as="section" padded={false} aria-labelledby="hist-head">
      <CardHead id="hist-head" title="Each question over time">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-ink2">Engines naming you · average place, in each check</span>
          <Button size="sm" variant="primary" onClick={onAskAll} disabled={disabled || busy || !tracked} title="One order for every tracked question, on the engines chosen below. You see the price first.">
            {busy ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" aria-hidden />} Ask all {tracked} tracked question{tracked === 1 ? "" : "s"} again
          </Button>
        </div>
      </CardHead>
      {!checks.length || !rows.length ? (
        <p className="px-4 py-3 text-ink2">The history starts with the first finished check.</p>
      ) : (
        <div className={scroll ? `overflow-auto ${scroll}` : "overflow-x-auto"}>
          <table className="rn-tbl min-w-[620px]">
            <thead className={scroll ? "sticky top-0 z-[1]" : undefined}>
              <tr>
                <th scope="col">Question</th>
                {checks.map((c) => (
                  <th key={c.id} scope="col" title={`${c.engines.map((e) => ENGINE_LABEL[e]).join(", ")}, ${c.mode === "live" ? "Live" : "Standard"}`}>
                    {checkWhen(c.at)}
                  </th>
                ))}
                <th scope="col">Change</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const trend = trendOf(r);
                const T = trend ? TREND[trend] : null;
                return (
                  <tr key={r.text}>
                    <td className="max-w-[320px]">
                      <span className="[overflow-wrap:anywhere]">{r.text}</span>
                      <div className="mt-0.5">
                        {r.tracked ? (
                          <span className="rn-tag">Tracked</span>
                        ) : (
                          <Button size="sm" variant="quiet" onClick={() => onTrack(r.text)} disabled={tracked >= 20} title={tracked >= 20 ? "20 questions are tracked already" : "Ask it in every check from now on"}>
                            <Plus className="size-3.5" aria-hidden /> Track
                            <span className="sr-only"> “{r.text}”</span>
                          </Button>
                        )}
                      </div>
                    </td>
                    {r.cells.map((c, i) => {
                      if (!c) return <td key={checks[i].id} className="text-ink3" title="Not asked in this check">—</td>;
                      const { tone, word } = cellWord(c);
                      return (
                        <td key={checks[i].id} title={detail(c)}>
                          <StatusMark tone={tone}>{word}</StatusMark>
                        </td>
                      );
                    })}
                    <td>
                      {T ? (
                        <span className={`inline-flex items-center gap-1 ${T.cls}`}>
                          <T.icon className="size-3.5" aria-hidden />
                          {T.word}
                        </span>
                      ) : (
                        <span className="text-ink3">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
