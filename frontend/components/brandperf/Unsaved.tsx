import { LoaderCircle } from "lucide-react";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { describeRun, type Unsaved } from "./model";

/**
 * Reports that are paid for but couldn't be saved. Saving one is free, and never runs anything. They're
 * kept until they're saved (lib/geo/brandperf-unsaved), so there's nothing here to throw them away.
 */
export function UnsavedReports({
  reports,
  saving,
  failed,
  busy,
  onSave,
  onOpen,
}: {
  reports: readonly Unsaved[];
  /** The one being saved. */
  saving: string | null;
  /** Why the last one couldn't be. */
  failed: { id: string; message: string } | null;
  /** An analysis is on screen, so opening one would replace it. */
  busy: boolean;
  onSave: (report: Unsaved) => void;
  onOpen: (report: Unsaved) => void;
}) {
  if (!reports.length) return null;
  return (
    <section aria-label="Reports that aren’t saved yet" className="flex flex-col gap-2 rounded-lg border border-mid bg-panel px-4 py-3 text-xs text-ink">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="font-semibold">
          <StatusMark tone="mid">Not saved yet</StatusMark>
        </h2>
        <p className="text-ink2">You’ve already paid for {reports.length === 1 ? "this report" : "these reports"}. Saving is free.</p>
      </div>
      <ul className="flex flex-col gap-2">
        {reports.map((report) => {
          const name = describeRun(report.choices);
          return (
            <li key={report.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line pt-2">
              <span className="min-w-0 flex-[1_1_260px] leading-[18px] [overflow-wrap:anywhere]">
                <SiteText untrusted>{name}</SiteText>
                {!report.onDisk && <span className="block text-ink2">It couldn’t be written to disk, so save it before you close RanknestAI.</span>}
                {failed?.id === report.id && (
                  <span role="alert" className="block font-medium text-bad">
                    {failed.message}
                  </span>
                )}
              </span>
              <span className="flex gap-2">
                <button type="button" onClick={() => onOpen(report)} disabled={busy} aria-label={`Open ${name}`} className="rn-btn rn-btn-sm">
                  Open
                </button>
                <button type="button" onClick={() => onSave(report)} disabled={saving !== null} aria-busy={saving === report.id || undefined} aria-label={`Save ${name}`} className="rn-btn rn-btn-pri rn-btn-sm">
                  {saving === report.id && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
                  {saving === report.id ? "Saving…" : "Save"}
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
