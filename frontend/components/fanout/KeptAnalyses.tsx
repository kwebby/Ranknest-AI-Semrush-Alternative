"use client";

import { LoaderCircle, Save, Sparkles, Trash2 } from "lucide-react";
import { fmt } from "@/components/aivis/track/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { HeldAnalysis } from "@/lib/geo/fanout/analyze";
import { mdText } from "@/lib/llm-prompt/md";
import { block } from "./lookups";
import { CopyPaid, PaidText, keptWhere, paidBox } from "./PaidLookups";
import { SearchText, shortDate } from "./ui";

const calls = (n: number) => `${fmt(n)} AI call${n === 1 ? "" : "s"}`;

/** What an analysis is missing, as part of a sentence. */
export function missingText(missing: { queries: number; merged: boolean }): string {
  return [
    missing.queries ? `${fmt(missing.queries)} ${missing.queries === 1 ? "query wasn't" : "queries weren't"} analyzed` : "",
    missing.merged ? "" : "its lists weren't merged, so some things to write may repeat",
  ]
    .filter(Boolean)
    .join(", and ");
}

const foundText = (a: HeldAnalysis): string => a.opportunities.map((o) => `${o.title}\n${o.why ? `${o.why}\n` : ""}${o.queries.map((q) => `  ${q}`).join("\n")}`).join("\n\n");

/** Everything a stopped analysis holds, to copy. An AI wrote it, so it's never read as Markdown. */
export function analysisText(a: HeldAnalysis, site: string): string {
  const head = [`- Site: ${mdText(site)}`, `- AI model: ${mdText(a.model)}`, `- Started: ${mdText(a.startedAt)}`, `- AI calls answered: ${a.made}`, missingText(a.missing) ? `- Missing: ${missingText(a.missing)}` : ""].filter(Boolean).join("\n");
  const parts: [string, string][] = [["What it found", foundText(a)], ...a.unusable.map((text, i): [string, string] => [`Answer ${i + 1} that couldn't be used`, text])];
  return `${["# Stopped fan-out analysis", head, ...parts.filter(([, text]) => text.trim()).map(([name, text]) => `## ${name}\n\n${block(text)}`)].join("\n\n")}\n`;
}

/**
 * An AI analysis that was paid for, at least in part, and isn't saved. Saving and discarding it are free.
 *
 * SPENDING: `onFinish` only opens the price question for the calls that are missing.
 */
export function KeptAnalysis({
  analysis: a,
  site,
  canFinish,
  busy,
  locked,
  error,
  onFinish,
  onKeep,
  onDiscard,
}: {
  analysis: HeldAnalysis;
  site: string;
  /** An AI model is ready. */
  canFinish: boolean;
  busy: "keep" | "discard" | "finish" | null;
  /** Something else is being sent, so this has to wait. */
  locked: boolean;
  error: string | null;
  onFinish: () => void;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  const found = a.opportunities.length;
  const missing = missingText(a.missing);
  return (
    <div role="alert" className={`${paidBox} border-bad`}>
      <p className="font-medium">
        {!a.calls
          ? "An AI analysis finished and was paid for, but it could not be saved on this computer."
          : found
            ? "An AI analysis stopped part-way. It isn't complete, and what it found is kept."
            : a.unusable.length
              ? "An AI analysis was paid for, but its answer wasn't the list it was asked for."
              : "The app stopped in the middle of an AI analysis."}
      </p>
      <p className="max-w-[110ch] leading-[18px] text-ink2">
        {`Started ${shortDate(a.startedAt)} with `}
        <SearchText>{a.model}</SearchText>
        {`. ${calls(a.made)} answered, and ${fmt(found)} thing${found === 1 ? "" : "s"} to write found.`}
        {missing && ` Missing: ${missing}.`}
        {a.cutOff > 0 && ` ${calls(a.cutOff)} had been sent when the app stopped, and may have been charged: no answer came back, so finishing sends ${a.cutOff === 1 ? "it" : "them"} again.`}
        {` ${keptWhere(a.onDisk)}`}
      </p>
      {found > 0 && <PaidText title={`What it found · ${fmt(found)}`}>{foundText(a)}</PaidText>}
      {a.unusable.map((text, i) => (
        <PaidText key={i} title={a.unusable.length > 1 ? `The AI's answer ${i + 1}` : "The AI's answer"}>
          {text}
        </PaidText>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        {a.calls > 0 && (
          <button type="button" onClick={onFinish} disabled={!canFinish || locked} aria-busy={busy === "finish" || undefined} className="rn-btn rn-btn-pri">
            {busy === "finish" ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Sparkles aria-hidden />}
            {busy === "finish" ? "Finishing…" : `Finish the rest · ${calls(a.calls)}`}
          </button>
        )}
        {found > 0 && (
          <button type="button" onClick={onKeep} disabled={locked} aria-busy={busy === "keep" || undefined} className={a.calls ? "rn-btn" : "rn-btn rn-btn-pri"}>
            {busy === "keep" ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Save aria-hidden />}
            {busy === "keep" ? "Saving…" : a.calls ? "Save without the rest" : "Save again"}
          </button>
        )}
        {(found > 0 || a.unusable.length > 0) && <CopyPaid text={() => analysisText(a, site)} />}
        <button type="button" onClick={onDiscard} disabled={locked} className="rn-btn rn-btn-quiet">
          <Trash2 aria-hidden /> Discard
        </button>
      </div>
      {a.calls > 0 && (
        <p className="text-ink2">
          Finishing asks you first, and pays only for what&apos;s missing.
          {!canFinish && " It needs an AI model: pick one in Settings → API keys & models."}
          {found > 0 && " If you save without the rest, it can't be finished later."}
        </p>
      )}
      {error && <p className="font-medium text-danger">{error}</p>}
    </div>
  );
}

/** Says what would be lost, and asks. */
export function DiscardAnalysis({ analysis: a, site, onDiscard, onClose }: { analysis: HeldAnalysis; site: string; onDiscard: () => void; onClose: () => void }) {
  const lost = [a.opportunities.length ? `${fmt(a.opportunities.length)} thing${a.opportunities.length === 1 ? "" : "s"} to write` : "", a.unusable.length ? `${fmt(a.unusable.length)} answer${a.unusable.length === 1 ? "" : "s"} that couldn't be used` : ""].filter(Boolean).join(" and ");
  return (
    <ConfirmDialog
      title="Discard this paid analysis?"
      confirmLabel="Discard"
      detail={
        (lost
          ? `For ${site}: ${lost}, from ${calls(a.made)} that ${a.made === 1 ? "was" : "were"} paid for. They are not saved anywhere else, so this can't be undone. Analyzing again pays for all of it.`
          : `For ${site}: no answer came back. After this, analyzing again pays for all of it.`) + (a.cutOff ? ` ${calls(a.cutOff)} may also have been charged.` : "")
      }
      onConfirm={onDiscard}
      onCancel={onClose}
    />
  );
}
