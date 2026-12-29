import type { ReactNode } from "react";

export type StatusTone = "ok" | "mid" | "bad" | "off";

/**
 * Each tone has its own shape, so the mark reads without its colour. A component, not a constant: some
 * test runners compile JSX the older way, where a file that draws anything while loading fails.
 */
function Shape({ tone }: { tone: StatusTone }) {
  if (tone === "ok") return <circle cx="6" cy="6" r="6" fill="var(--ok)" />;
  if (tone === "bad") return <circle cx="6" cy="6" r="5.25" fill="none" stroke="var(--bad)" strokeWidth="1.5" />;
  if (tone === "off") return <circle cx="6" cy="6" r="5.25" fill="none" stroke="var(--ink3)" strokeWidth="1.5" strokeDasharray="2.4 1.8" />;
  return (
    <g>
      <circle cx="6" cy="6" r="5.25" fill="none" stroke="var(--mid)" strokeWidth="1.5" />
      <path d="M6 0.75a5.25 5.25 0 0 0 0 10.5z" fill="var(--mid)" />
    </g>
  );
}

/**
 * A status: a shape and a word, never colour alone.
 *
 *   <StatusMark tone="ok">Indexed</StatusMark>
 *
 * ok is a full circle, mid is half full, bad is an empty ring, and off is a dashed ring (not started,
 * not checked, switched off). The text stays on one line unless `wrap` is set.
 */
export function StatusMark({ tone, children, wrap = false, className = "" }: { tone: StatusTone; children: ReactNode; wrap?: boolean; className?: string }) {
  return (
    <span className={`inline-flex min-w-0 gap-[7px] ${wrap ? "items-start [overflow-wrap:anywhere]" : "items-center whitespace-nowrap"} ${className}`}>
      <svg aria-hidden viewBox="0 0 12 12" width={12} height={12} className={`shrink-0 ${wrap ? "mt-[0.2em]" : ""}`}>
        <Shape tone={tone} />
      </svg>
      <span className={wrap ? "min-w-0" : "min-w-0 truncate"}>{children}</span>
    </span>
  );
}
