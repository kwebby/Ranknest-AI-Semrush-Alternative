"use client";

import { useState, type ReactNode } from "react";

/**
 * Hover/focus tooltip anchored above its trigger. Used wherever a table cell
 * shows a logo instead of the raw source string.
 */
export function Tooltip({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <span
      className={`relative inline-flex ${className ?? ""}`}
      onMouseOver={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open && (
        <span
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-[5px] bg-ink px-2 py-1 text-[11px] font-medium leading-4 text-panel shadow-lg"
        >
          {label}
        </span>
      )}
    </span>
  );
}
