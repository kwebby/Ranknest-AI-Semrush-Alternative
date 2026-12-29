"use client";

import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { MergedPrompt } from "@/lib/geo/visibility/mentions";

/** Whether a mention cites you, only names you, or neither: a shape and a word, never colour alone. */
export function mentionState(p: Pick<MergedPrompt, "cited" | "named">): { tone: StatusTone; word: string; title: string } {
  if (p.cited) return { tone: "ok", word: "Cited", title: "Cited" };
  if (p.named) return { tone: "mid", word: "Named", title: "Named in the answer, not linked" };
  return { tone: "bad", word: "Not cited", title: "Not cited" };
}

export function MentionState({ p }: { p: Pick<MergedPrompt, "cited" | "named"> }) {
  const { tone, word, title } = mentionState(p);
  return (
    <span title={title}>
      <StatusMark tone={tone}>{word}</StatusMark>
    </span>
  );
}
