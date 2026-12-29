import type { CSSProperties, ReactNode } from "react";

/** A card with a title bar. `art` draws its body on the brand's own background, in both themes. */
export function Panel({
  title,
  aside,
  art,
  className = "",
  bodyClass = "p-4",
  children,
}: {
  title: string;
  aside?: ReactNode;
  art?: CSSProperties;
  className?: string;
  bodyClass?: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className={`flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel text-xs ${className}`}>
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-1.5">
        <h2 className="font-semibold text-ink">{title}</h2>
        {aside}
      </div>
      <div className={`min-h-0 flex-1 ${bodyClass}`} style={art}>
        {children}
      </div>
    </section>
  );
}
