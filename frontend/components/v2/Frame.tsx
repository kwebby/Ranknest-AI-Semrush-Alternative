"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

const useSyncEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * A page that fits the window: a compact heading row that stays put, a main area that scrolls by
 * itself, and an optional inspector on the right.
 *
 *   <Frame title="Site Audits" meta="Last crawl Nov 28" actions={<button …>New audit</button>}
 *     inspector={selected ? <AuditDetails audit={selected} /> : null}>
 *     …
 *   </Frame>
 *
 * - Make it the page's outermost element. It sets its own height.
 * - The inspector is 280 px wide and scrolls separately. In windows 1060 px wide or less it moves
 *   below the page, at most 38% of the window tall.
 * - The main area lays its children out in a column, 12 px apart, and leaves room to scroll past the
 *   floating toolbar.
 * - `flush` is for maps, boards and lanes. The main area doesn't scroll and has no padding, and its
 *   child can fill it (`min-h-0 flex-1`). Leave the bottom clear with `pb-(--tools-room)` where the
 *   toolbar would cover something.
 */
export function Frame({
  title,
  subtitle,
  meta,
  actions,
  tabs,
  inspector,
  inspectorLabel = "Details",
  flush = false,
  className = "",
  children,
}: {
  /** The page's h1. Leave it out only when the page draws its own. */
  title?: ReactNode;
  /** A sentence under the title. */
  subtitle?: ReactNode;
  /** Small text on the right, such as the date of the data. */
  meta?: ReactNode;
  /** Buttons on the right. */
  actions?: ReactNode;
  /** A row under the title that stays put: links to the tool's other pages, or filters. */
  tabs?: ReactNode;
  inspector?: ReactNode;
  /** The inspector's name for screen readers. */
  inspectorLabel?: string;
  flush?: boolean;
  /** Extra classes for the main area. */
  className?: string;
  children: ReactNode;
}) {
  const aside = useRef<HTMLElement>(null);
  const hasInspector = inspector !== null && inspector !== undefined && inspector !== false;

  // The toolbar is centred on the main area: beside the inspector, or above it when it's below.
  useSyncEffect(() => {
    const el = aside.current;
    const page = el?.closest<HTMLElement>("[data-shell-page]");
    if (!el || !page || !hasInspector) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const beside = box.left > page.getBoundingClientRect().left + 1;
      page.style.setProperty("--insp-w", beside ? `${box.width}px` : "0px");
      page.style.setProperty("--insp-h", beside ? "0px" : `${box.height}px`);
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(el);
    sizes.observe(page);
    measure();
    return () => {
      sizes.disconnect();
      page.style.removeProperty("--insp-w");
      page.style.removeProperty("--insp-h");
    };
  }, [hasInspector]);

  const hasRow = !!(title || subtitle || meta || actions);
  return (
    <div data-frame data-inspector={hasInspector ? "" : undefined} className="wb-frame">
      {(hasRow || tabs) && (
        <header className="wb-frame-head">
          {hasRow && (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
              <div className="min-w-0 max-w-full">
                {title && <h1 className="text-[15px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">{title}</h1>}
                {subtitle && <div className="mt-0.5 text-xs text-ink2">{subtitle}</div>}
              </div>
              {(meta || actions) && (
                <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
                  {meta && <div className="text-[11px] leading-4 text-ink3">{meta}</div>}
                  {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
                </div>
              )}
            </div>
          )}
          {tabs}
        </header>
      )}
      <div data-frame-main data-flush={flush ? "" : undefined} className={`wb-frame-main ${className}`}>
        {children}
      </div>
      {hasInspector && (
        <aside ref={aside} aria-label={inspectorLabel} className="wb-frame-insp">
          {inspector}
        </aside>
      )}
    </div>
  );
}
