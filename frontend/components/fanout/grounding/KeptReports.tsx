"use client";

import { LoaderCircle, Save, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { HeldReport, ReportPart, SavedReport } from "@/lib/geo/fanout/report";
import type { CompareReport } from "@/lib/geo/grounding/compare";
import { mdText } from "@/lib/llm-prompt/md";
import { block } from "../lookups";
import { CopyPaid, PaidText, keptWhere, paidBox } from "../PaidLookups";
import { SearchText } from "../ui";
import { shortDate } from "./ui";

const PART_NAME: Record<ReportPart, string> = {
  summary: "the summary",
  why: "why the cited pages get cited",
  lacks: "what your page lacks",
  fixes: "the fixes",
  dontCopy: "what not to copy",
};
/** A report's parts, in words. */
export const partsText = (parts: readonly ReportPart[]): string => parts.map((p) => PART_NAME[p]).join(", ");
/** What a report is missing. */
export const missingOf = (report: CompareReport | null | undefined): readonly ReportPart[] => (report as SavedReport | null | undefined)?.missing ?? [];

/** The report to export. If it isn't complete, its summary says so: the prompt has nowhere else to. */
export function exportedReport(report: CompareReport | null): CompareReport | null {
  const missing = missingOf(report);
  return report && missing.length ? { ...report, summary: `This report isn't complete. Missing or cut short: ${partsText(missing)}. ${report.summary}`.trim() } : report;
}

/** A kept report, to copy. An AI wrote it, so it's never read as Markdown. */
export const reportText = (r: HeldReport): string =>
  `${[`# AI report for “${mdText(r.keyword)}”, as the AI sent it`, `- AI model: ${mdText(r.model)}\n- Asked: ${mdText(r.startedAt)}`, block(r.reply)].join("\n\n")}\n`;

const TITLE: Record<Exclude<HeldReport["state"], "running">, string> = {
  unsaved: "An AI report was paid for, but it could not be saved on this computer.",
  unusable: "An AI report was paid for, but the AI's answer wasn't a report.",
  cutOff: "The app stopped while an AI report was being written.",
};

/** An AI report that was paid for, or may have been, and isn't saved. Saving and discarding it are free. */
export function KeptReport({ report: r, site, busy, error, onSave, onDiscard }: { report: HeldReport; site: string; busy: "save" | "discard" | null; error: string | null; onSave: () => void; onDiscard: () => void }) {
  if (r.state === "running") return null;
  return (
    <div role="alert" className={`${paidBox} border-bad`}>
      <p className="font-medium">{TITLE[r.state]}</p>
      <p className="max-w-[110ch] leading-[18px] text-ink2">
        For “<SearchText>{r.keyword}</SearchText>
        {`” on ${site}, asked on ${shortDate(r.startedAt)} (`}
        <SearchText>{r.model}</SearchText>
        {"). "}
        {r.state === "cutOff"
          ? "No answer came back, and it may have been charged. To write it again, discard this first: you'll see the price before anything is sent."
          : `${keptWhere(r.onDisk)}${r.state === "unusable" ? " Writing the report again is a new AI call." : ""}`}
      </p>
      {r.reply && <PaidText title="The AI's answer">{r.reply}</PaidText>}
      <div className="flex flex-wrap items-center gap-2">
        {r.state === "unsaved" && (
          <button type="button" onClick={onSave} disabled={!!busy} aria-busy={busy === "save" || undefined} className="rn-btn rn-btn-pri">
            {busy === "save" ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Save aria-hidden />}
            {busy === "save" ? "Saving…" : "Save again"}
          </button>
        )}
        {r.reply && <CopyPaid text={() => reportText(r)} />}
        <button type="button" onClick={onDiscard} disabled={!!busy} className="rn-btn rn-btn-quiet">
          <Trash2 aria-hidden /> Discard
        </button>
      </div>
      {error && <p className="font-medium text-danger">{error}</p>}
    </div>
  );
}

/** Says what would be lost, and asks. */
export function DiscardReport({ report: r, site, onDiscard, onClose }: { report: HeldReport; site: string; onDiscard: () => void; onClose: () => void }) {
  return (
    <ConfirmDialog
      title={r.reply ? "Discard this paid report?" : "Discard this report's record?"}
      confirmLabel="Discard"
      detail={
        r.reply
          ? `The AI's answer for “${r.keyword}” on ${site}. It's paid for and isn't saved anywhere else, so this can't be undone. Writing the report again is a new AI call.`
          : `For “${r.keyword}” on ${site}: no answer came back, but it may have been charged. After this, the report can be written again, as a new AI call.`
      }
      onConfirm={onDiscard}
      onCancel={onClose}
    />
  );
}
