"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { NavTree } from "./NavTree";
import { PropertyPicker } from "./PropertyPicker";
import { SidebarVersion } from "./SidebarVersion";

/**
 * The sidebar: the property picker, the tools, then the footer (collapse, updates, version). It's
 * 248 px wide, or 56 px collapsed, and remembers which in this browser. Only the list of tools scrolls.
 */

const MINI_KEY = "ranknest.sidebar.mini";

const useSyncEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function Sidebar({ version }: { version: string }) {
  // Open on the server and the first render, so the two match. The saved choice follows before the next paint.
  const [mini, setMini] = useState(false);
  useSyncEffect(() => {
    try {
      setMini(window.localStorage.getItem(MINI_KEY) === "1");
    } catch {
      /* storage can't be read: stay open */
    }
  }, []);

  // Keeps the open page's link in view, once its group has opened.
  const list = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  useEffect(() => {
    const frame = requestAnimationFrame(() => list.current?.querySelector('a[aria-current="page"]')?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [pathname, mini]);

  const toggle = () => {
    const next = !mini;
    setMini(next);
    try {
      window.localStorage.setItem(MINI_KEY, next ? "1" : "0");
    } catch {
      /* not remembered, but it still works */
    }
  };

  const label = mini ? "Expand the sidebar" : "Collapse the sidebar";
  const Icon = mini ? PanelLeftOpen : PanelLeftClose;
  return (
    <aside aria-label="Sidebar" data-mini={mini || undefined} className="wb-side print:hidden">
      <PropertyPicker mini={mini} />
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto">
        <NavTree mini={mini} />
      </div>
      <div className={`flex flex-none border-t border-line ${mini ? "flex-col-reverse items-center gap-1 px-1 py-2" : "items-center justify-between gap-2 px-3 py-2"}`}>
        <button type="button" onClick={toggle} aria-label={label} title={label} className="wb-ibtn">
          <Icon aria-hidden className="size-4" />
        </button>
        <SidebarVersion version={version} mini={mini} />
      </div>
    </aside>
  );
}
