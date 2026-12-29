"use client";

import { useEffect, useState } from "react";
import { ExternalLink, X } from "lucide-react";

/** Whether this page came from a server in demo mode, which says so with every response (sample/page.ts). */
function inDemo(): boolean {
  const [page] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return !!page?.serverTiming?.some((t) => t.name === "demo");
}

/**
 * Demo mode only: links to other websites don't open. The demo's sites are made up, so nothing real is there. A short
 * message shows where the link would have gone. In the normal app this shows nothing and leaves every link alone.
 */
export function SampleLinks() {
  const [link, setLink] = useState<string | null>(null);

  useEffect(() => {
    if (!inDemo()) return;
    /** The address, when it would leave this app. */
    const outside = (to: string | URL | null | undefined): string | null => {
      try {
        const url = new URL(String(to ?? ""), window.location.href);
        return /^(data|blob|about|javascript):$/.test(url.protocol) || url.origin === window.location.origin ? null : url.toString();
      } catch {
        return null;
      }
    };
    const onClick = (e: MouseEvent) => {
      const a = e.composedPath().find((n): n is Element => n instanceof Element && (n.localName === "a" || n.localName === "area"));
      const to = a ? outside(a instanceof SVGAElement ? a.href.baseVal : a.getAttribute("href")) : null;
      if (!to) return;
      // Only the link stops here: the page still gets the click, for a menu that closes when you use it.
      e.preventDefault();
      setLink(to);
    };
    const open = window.open;
    window.open = (to, ...rest) => {
      const out = outside(to);
      if (!out) return open.call(window, to, ...rest);
      setLink(out);
      return null;
    };
    // The window's own listener runs first, before any page code can stop the event.
    window.addEventListener("click", onClick, true);
    window.addEventListener("auxclick", onClick, true);
    return () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("auxclick", onClick, true);
      window.open = open;
    };
  }, []);

  useEffect(() => {
    if (!link) return;
    const timer = setTimeout(() => setLink(null), 6000);
    return () => clearTimeout(timer);
  }, [link]);

  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-[100px] z-[220] flex justify-center px-4">
      {link && (
        <div className="rn-pop pointer-events-auto max-w-[560px] flex-row items-start gap-3 p-3 text-xs">
          <ExternalLink aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink2" />
          <div className="min-w-0">
            <p className="font-semibold text-ink">This link would open another website</p>
            <p className="mt-0.5 break-all text-ink2">{link.length > 160 ? `${link.slice(0, 160)}…` : link}</p>
            <p className="mt-0.5 text-ink3">Links to other websites don&apos;t open in demo mode, because its sites are made up.</p>
          </div>
          <button type="button" aria-label="Close" title="Close" onClick={() => setLink(null)} className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <X />
          </button>
        </div>
      )}
    </div>
  );
}
