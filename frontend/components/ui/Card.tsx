import { type ReactNode } from "react";

/**
 * The two layout primitives every tool page is built from.
 *
 * Note: Card does NOT forward onClick. Clickable cards in the app are plain <div>s
 * styled to match (see the internal-links property gallery).
 */

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`rounded-lg border border-line bg-panel ${className}`}
    >
      {children}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-col justify-between gap-3 md:flex-row md:items-center">
      <div>
        <h1 className="text-[16px] font-bold leading-[22px] text-ink">{title}</h1>
        {subtitle && <p className="mt-0.5 max-w-[90ch] text-xs leading-[18px] text-ink2">{subtitle}</p>}
      </div>
      {action && <div className="flex items-center gap-3">{action}</div>}
    </div>
  );
}
