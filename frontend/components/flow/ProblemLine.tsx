import type { ReactNode } from "react";
import { StatusMark } from "@/components/v2/StatusMark";

/** What went wrong, where it went wrong, and a way to try again. */
export function ProblemLine({ children, onRetry, className = "" }: { children: ReactNode; onRetry?: () => void; className?: string }) {
  return (
    <div role="alert" className={`flex flex-wrap items-center gap-2 text-xs leading-[18px] text-ink ${className}`}>
      <StatusMark tone="bad" wrap className="min-w-[160px] flex-1">
        {children}
      </StatusMark>
      {onRetry && (
        <button type="button" onClick={onRetry} className="rn-btn rn-btn-sm">
          Try again
        </button>
      )}
    </div>
  );
}
