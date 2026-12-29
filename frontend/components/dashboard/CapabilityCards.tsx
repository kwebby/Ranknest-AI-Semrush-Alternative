"use client";

import { FileCodeCorner, FileSearch, Images, NotebookPen, ScanSearch, TrendingDown, type LucideIcon } from "lucide-react";
import { CAPABILITIES, type CapabilityId } from "./home";

/**
 * "What AI chat can do": six jobs a user can hand over, each one click from the prompt box.
 *
 * A click fills the box and puts the caret at the end; it never sends. Most of these spend
 * DataForSEO, AI or image credits, and a run starts only from a message the user sent. The
 * prompts that need a topic end in ": " so typing it is the next thing to do.
 *
 * Compact on purpose (one icon, one title, one line): at 1280×800 the AI Insights below must
 * still start above the fold. The icons are the sidebar's for the same tools, as a second label.
 */

const ICON: Record<CapabilityId, LucideIcon> = {
  "audit-pdf": FileSearch,
  "losing-keywords": TrendingDown,
  "content-brief": NotebookPen,
  carousel: Images,
  "not-indexed": ScanSearch,
  "llms-txt": FileCodeCorner,
};

export function CapabilityCards({
  site,
  current,
  onPick,
}: {
  site: string | null;
  /** What the prompt box holds: the job that wrote it is shown as picked. */
  current?: string;
  /** The card's prompt for `site`, and the way to write it for another property after a switch. */
  onPick: (prompt: string, rebuild: (site: string | null) => string) => void;
}) {
  return (
    <section aria-labelledby="ai-can-do" className="shrink-0">
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
        <h2 id="ai-can-do" className="text-xs leading-4 font-semibold text-ink">
          What AI chat can do
        </h2>
        <p id="ai-can-do-hint" className="text-[11px] leading-4 text-ink2">
          Pick one to fill the box. Nothing runs until you send it.
        </p>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(250px,100%),1fr))] gap-x-2 gap-y-1.5">
        {CAPABILITIES.map((cap) => {
          const Icon = ICON[cap.id];
          const on = current !== undefined && current === cap.prompt(site);
          return (
            <li key={cap.id} className="min-w-0">
              <button
                type="button"
                onClick={() => onPick(cap.prompt(site), cap.prompt)}
                aria-describedby="ai-can-do-hint"
                aria-pressed={current === undefined ? undefined : on}
                className={`flex h-full w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-1 text-left text-xs transition-colors hover:bg-raise focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc motion-reduce:transition-none ${on ? "border-acc bg-tint" : "border-line bg-panel"}`}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] bg-tint text-acc-ink">
                  <Icon className="h-4 w-4" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span title={cap.title} className="block truncate font-medium text-ink">{cap.title}</span>
                  <span className="block truncate text-[11px] text-ink2">{cap.detail}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
