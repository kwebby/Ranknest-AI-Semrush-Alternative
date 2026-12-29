"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Play, X } from "lucide-react";
import { SiteInput } from "@/components/settings/primitives";
import { BrandIcon } from "@/components/ui/BrandIcon";
import type { IlSource } from "@/lib/internal-links/types";
import { host, propertyFor } from "./address";
import { SOURCE_LABEL } from "./parts";

const SOURCES: { key: IlSource; hint: string }[] = [
  { key: "sitemap", hint: "Crawl every URL in the site's sitemap.xml" },
  { key: "kb", hint: "Use the pages already in this site's Knowledge Base" },
  { key: "gsc", hint: "Only your Google-indexed pages" },
];

/**
 * A new crawl: which site, and where its list of pages comes from. The sidebar has the app's only
 * property picker, so this starts with the property picked there and takes any other as an address.
 */
export function NewAuditDialog({
  properties,
  defaultProp,
  onClose,
  onRun,
}: {
  properties: { siteUrl: string; displayName?: string }[];
  defaultProp: string | null;
  onClose: () => void;
  onRun: (property: string, source: IlSource) => void;
}) {
  const [typed, setTyped] = useState(defaultProp ? host(defaultProp) : "");
  const [source, setSource] = useState<IlSource>("sitemap");
  const canRun = typed.trim().length > 2;
  const dialog = useRef<HTMLFormElement>(null);
  const latestClose = useRef(onClose);
  const titleId = useId();
  useEffect(() => {
    latestClose.current = onClose;
  });

  // A real modal: the focus starts in the field, stays inside, and goes back where it was.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.querySelector("input")?.focus();
    const onKey = (e: KeyboardEvent) => {
      const box = dialog.current;
      if (!box) return;
      if (e.key === "Escape") {
        e.preventDefault();
        latestClose.current();
        return;
      }
      if (e.key !== "Tab") return;
      const stops = [...box.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])")].filter((el) => el.tabIndex >= 0);
      const first = stops[0];
      const last = stops[stops.length - 1];
      const at = document.activeElement;
      if (!box.contains(at) || (!e.shiftKey && at === last)) {
        e.preventDefault();
        first?.focus();
      } else if (e.shiftKey && at === first) {
        e.preventDefault();
        last?.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (before?.isConnected) before.focus();
    };
  }, []);

  return createPortal(
    <div role="presentation" className="rn-scrim z-[80] flex items-center justify-center p-4" onClick={onClose}>
      <form
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (canRun) onRun(propertyFor(typed, properties, defaultProp), source);
        }}
        className="rn-dialog flex max-h-full w-full max-w-lg flex-col overflow-y-auto text-xs"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line py-2 pl-4 pr-2">
          <h2 id={titleId} className="text-[14px] font-semibold leading-5">
            New internal-link audit
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <X aria-hidden />
          </button>
        </div>

        <div className="flex flex-col gap-4 p-4">
          <label className="rn-label">
            Domain or URL
            <SiteInput value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="e.g. https://example.com" inputMode="url" spellCheck={false} />
          </label>

          <fieldset className="min-w-0">
            <legend className="mb-1.5 text-[11px] leading-4 text-ink2">Crawl source — which URLs to run</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {SOURCES.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  aria-pressed={source === s.key}
                  onClick={() => setSource(s.key)}
                  className={`flex cursor-pointer flex-col gap-0.5 rounded-md border px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc ${
                    source === s.key ? "border-acc bg-tint" : "border-line2 hover:bg-raise"
                  }`}
                >
                  <span className="flex items-center gap-1.5 font-medium">
                    {s.key === "gsc" && <BrandIcon name="google" size={16} showTitle={false} />}
                    {SOURCE_LABEL[s.key]}
                  </span>
                  <span className="text-[11px] leading-4 text-ink2">{s.hint}</span>
                </button>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="flex justify-end gap-2 border-t border-line px-4 py-2.5">
          <button type="button" onClick={onClose} className="rn-btn">
            Cancel
          </button>
          <button type="submit" disabled={!canRun} className="rn-btn rn-btn-pri">
            <Play aria-hidden /> Run audit
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
