"use client";

import type { ReactNode } from "react";
import { Dock } from "@/components/minichat/Dock";
import { useBar } from "@/components/v2/shell/useBar";

/**
 * The page area: <main>, with the floating toolbar or the small corner buttons over it (the Dock
 * draws both). `data-bar` sets how much room pages leave at the bottom (shell.css, --tools-room).
 *
 * There's one <main> for the whole app, and it stays mounted between pages. StickyTableHeaders looks
 * for it once, when the app opens.
 */
export function ShellPage({ children }: { children: ReactNode }) {
  const { mode, covers } = useBar();
  return (
    <div data-shell-page data-bar={mode} data-covers={covers || undefined} className="wb-page">
      <main className="wb-main">{children}</main>
      <Dock />
    </div>
  );
}
