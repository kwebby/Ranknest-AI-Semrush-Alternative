import { RotateCw } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import type { Problem } from "@/lib/gsc/ask";

/** Over data that's still on screen: why it couldn't be updated. */
export function NotUpdated({ problem, onRetry, busy = false }: { problem: Problem | null; onRetry: () => void; busy?: boolean }) {
  if (!problem) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-line2 bg-raise px-3 py-2 text-xs">
      <StatusMark tone="bad" className="font-medium">
        Not updated
      </StatusMark>
      <span className="min-w-60 flex-1 text-ink2 [overflow-wrap:anywhere]">{`${problem.text} This is what was loaded before.`}</span>
      {problem.again && (
        <button type="button" onClick={onRetry} disabled={busy} className="rn-btn rn-btn-sm">
          <RotateCw aria-hidden className={busy ? "animate-spin motion-reduce:animate-none" : undefined} /> Try again
        </button>
      )}
    </div>
  );
}
