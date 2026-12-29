"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { Check, ChevronDown, Globe, Link2 } from "lucide-react";
import { useProperty, type Property } from "@/components/providers/PropertyProvider";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { closeAndReturn, Popover } from "@/components/v2/shell/Popover";
import { siteHost } from "@/lib/site-icons/host";

/**
 * The property picker, at the top of the sidebar. It's the only one in the app: every page follows
 * it, so never add another. With nothing to pick, it says whether Search Console is connected, and
 * its menu leads to Properties.
 */

const cleanName = (siteUrl: string) => siteUrl.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "");

function PropertyIcon({ property, size }: { property: Property | null; size: number }) {
  const site = property ? cleanName(property.siteUrl) : "";
  if (siteHost(site)) return <SiteIcon site={site} size={size} />;
  return (
    <span aria-hidden className="inline-flex shrink-0 items-center justify-center rounded-[5px] bg-raise text-ink2" style={{ width: size, height: size }}>
      <Globe className="size-3.5" />
    </span>
  );
}

export function PropertyPicker({ mini }: { mini: boolean }) {
  const { properties, selected, select, connected, loading } = useProperty();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const done = () => closeAndReturn(() => setOpen(false), button);

  const name = selected ? cleanName(selected.siteUrl) : loading ? "Loading properties…" : "Connect a property";
  const note = loading ? "" : selected || connected ? (selected ? (connected ? "Search Console connected" : "Search Console not connected") : "No properties found") : "Search Console not connected";

  return (
    <div className="flex-none border-b border-line p-2">
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={selected ? `${name}: change property` : name}
        title={note ? `${name} (${note})` : name}
        onClick={() => setOpen((v) => !v)}
        className="wb-site"
      >
        <PropertyIcon property={selected} size={24} />
        {!mini && (
          <>
            <span className="flex min-w-0 flex-1 flex-col gap-px">
              <span className="truncate text-[13px] leading-[17px] font-semibold text-ink">{name}</span>
              <span className="truncate text-[11px] leading-4 text-ink3">{note || " "}</span>
            </span>
            <ChevronDown aria-hidden className="size-3.5 shrink-0" />
          </>
        )}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement={mini ? "right-start" : "below-start"} width={mini ? 260 : 300} label="Choose a property" id={menuId}>
        {properties.length === 0 && <p className="px-2.5 py-2 text-ink2">{loading ? "Loading properties…" : "No properties connected yet."}</p>}
        <div role="none" className="max-h-72 shrink overflow-y-auto">
          {properties.map((p) => {
            const on = selected?.siteUrl === p.siteUrl;
            return (
              <button
                key={p.siteUrl}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                tabIndex={-1}
                title={p.siteUrl}
                onClick={() => {
                  select(p.siteUrl);
                  done();
                }}
                className="wb-item"
              >
                <PropertyIcon property={p} size={20} />
                <span className="min-w-0 flex-1 truncate">{p.displayName || cleanName(p.siteUrl)}</span>
                {on && <Check aria-hidden className="size-4 shrink-0 text-acc-ink" />}
              </button>
            );
          })}
        </div>
        <div role="separator" className="my-1.5 h-px shrink-0 bg-line" />
        <Link role="menuitem" tabIndex={-1} href="/properties" prefetch={false} onClick={done} className="wb-item">
          <Link2 aria-hidden className="size-4 text-ink2" />
          <span className="flex-1">{connected ? "Manage properties" : "Connect a property"}</span>
        </Link>
      </Popover>
    </div>
  );
}
