"use client";

/**
 * One answer, in the side panel: who it names in order, its words with this business's name marked, and
 * the sites it cites. Everything here is the AI's: drawn as text, never as HTML or Markdown, links not
 * followed, icons only the app already has.
 */

import { Fragment, useMemo } from "react";
import type { Cell } from "@/lib/local/ai/analyse";
import { findAll, type KnownBusiness } from "@/lib/local/ai/match";
import { ENGINE_LABEL, type AiTask } from "@/lib/local/ai/types";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { InspectorHead, InspectorSection } from "../ui";
import { EngineName, cellWord } from "./Results";

/** Markdown's marks off, for reading: bold, headings and quote marks; list numbers and bullets stay. */
const readable = (text: string): string =>
  text
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/(^|\s)[*_]([^*_\n]+)[*_](?=\s|$|[.,;:!?])/g, "$1$2")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ");

export function AnswerViewer({ prompt, task, cell, you, ignore, onClose }: { prompt: string; task: AiTask; cell: Cell; you: Pick<KnownBusiness, "name" | "domain">; ignore: Set<string>; onClose: () => void }) {
  const text = useMemo(() => readable(task.answer?.text ?? ""), [task.answer?.text]);
  const marks = useMemo(() => findAll(text, you, ignore), [text, you, ignore]);
  const { tone, word } = cellWord(cell);
  const pieces: { t: string; mark: boolean }[] = [];
  let at = 0;
  for (const [s, e] of marks) {
    if (s > at) pieces.push({ t: text.slice(at, s), mark: false });
    pieces.push({ t: text.slice(s, e), mark: true });
    at = e;
  }
  if (at < text.length) pieces.push({ t: text.slice(at), mark: false });

  return (
    <div className="flex min-h-0 flex-col">
      <InspectorHead kicker={<EngineName engine={task.engine} />} title={<span className="[overflow-wrap:anywhere]">{prompt}</span>} onClose={onClose} />
      <InspectorSection>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <StatusMark tone={tone}>{word}</StatusMark>
          <span className="text-[11px] text-ink2 tabular-nums">
            {task.cost ? `$${task.cost.toFixed(4)}` : ""}
            {task.answer?.model ? ` · ${task.answer.model}` : ""}
          </span>
        </div>
        {task.error && <p className="text-[11px] leading-4 text-ink2">{task.error}</p>}
      </InspectorSection>
      {cell.named.length > 0 && (
        <InspectorSection title={`Businesses named, in order (${cell.named.length})`}>
          <ol className="flex flex-col gap-1">
            {cell.named.map((n) => (
              <li key={n.key} className="flex min-w-0 items-center gap-1.5">
                <span className="w-5 shrink-0 text-right text-[11px] text-ink3 tabular-nums">{n.position}</span>
                {n.domain && <SiteIcon site={n.domain} size={14} untrusted />}
                <span className={`truncate ${n.you ? "font-semibold" : ""}`}>{n.name}</span>
                {n.you && <span className="rn-tag">You</span>}
              </li>
            ))}
          </ol>
        </InspectorSection>
      )}
      {task.answer?.answered ? (
        <InspectorSection title="The answer">
          <p className="text-[11px] leading-4 text-ink2">{marks.length ? `Your name is marked (${marks.length}×).` : `It doesn't name ${you.name}.`} The AI wrote this: it's shown as plain text.</p>
          <div className="rounded-md bg-raise px-2.5 py-2 text-xs leading-[18px] whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
            {pieces.map((p, i) => (
              <Fragment key={i}>{p.mark ? <mark className="rounded-[2px] bg-tint px-0.5 font-semibold text-ink ring-1 ring-acc">{p.t}</mark> : p.t}</Fragment>
            ))}
          </div>
        </InspectorSection>
      ) : (
        <InspectorSection>
          <p className="text-ink2">{task.status === "done" ? `${ENGINE_LABEL[task.engine]} gave no answer to this.` : "There's no answer to show yet."}</p>
        </InspectorSection>
      )}
      {task.answer && task.answer.sources.length > 0 && (
        <InspectorSection title={`Sources (${task.answer.sources.length})`}>
          <ol className="flex flex-col gap-1">
            {task.answer.sources.map((s, i) => (
              <li key={`${s.url}-${i}`} className="flex min-w-0 items-start gap-1.5">
                <span className="w-5 shrink-0 text-right text-[11px] text-ink3 tabular-nums">{i + 1}</span>
                <SiteIcon site={s.domain} size={14} untrusted className="mt-0.5" />
                <span className="min-w-0">
                  <span className={`block truncate ${you.domain && (s.domain === you.domain || s.domain.endsWith(`.${you.domain}`)) ? "font-semibold" : ""}`}>{s.domain}</span>
                  {s.url && <span className="block truncate text-[11px] text-ink2" title={s.url}>{s.url.replace(/^https?:\/\//, "")}</span>}
                </span>
              </li>
            ))}
          </ol>
        </InspectorSection>
      )}
    </div>
  );
}
