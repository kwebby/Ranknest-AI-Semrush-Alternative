"use client";

/**
 * The business selector in every Local page's header. It switches
 * between the businesses of the property chosen in the sidebar and keeps the current tool open. It never
 * changes the property: the sidebar's property picker stays the only one.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Check, ChevronDown, List, Plus, Store } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { LocalBusiness } from "@/lib/local/types";
import { rememberBusiness } from "./current";
import { LOCAL_BASE } from "./href";
import { FOCUS, Stars } from "./ui";

const Icon = ({ b }: { b: Pick<LocalBusiness, "domain"> }) =>
  b.domain ? <SiteIcon site={b.domain} /> : <Store className="size-3.5 shrink-0 text-ink2" aria-hidden />;

export function BusinessSelect({ business }: { business: LocalBusiness }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<LocalBusiness[] | null>(null);
  const router = useRouter();
  const pathname = usePathname() ?? LOCAL_BASE;
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  // The list loads the first time the menu opens, and again on each open, so a business added elsewhere shows.
  useEffect(() => {
    if (!open) return;
    let live = true;
    fetch(`/api/local/businesses?property=${encodeURIComponent(business.property)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { businesses?: LocalBusiness[] }) => live && setList(j.businesses ?? []))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [open, business.property]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  useEffect(() => {
    if (open) box.current?.querySelector<HTMLElement>('[role="menuitem"][aria-checked="true"], [role="menuitem"]')?.focus();
  }, [open, list]);

  const choose = (b: LocalBusiness) => {
    setOpen(false);
    if (b.id === business.id) return;
    rememberBusiness(b.property, b.id);
    // Same tool, the other business. Other parameters (a keyword, filters) belonged to the old one.
    router.push(`${pathname}?business=${encodeURIComponent(b.id)}`);
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      button.current?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (e.key === "Tab") setOpen(false);
  };

  return (
    <div ref={box} className="relative inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title="Switch business"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={`inline-flex min-w-0 items-center gap-1.5 rounded-md border border-line2 bg-panel px-2 py-1 text-xs hover:bg-raise ${FOCUS}`}
      >
        <Icon b={business} />
        <span className="max-w-[220px] truncate font-medium text-ink">{business.name}</span>
        <ChevronDown className="size-3.5 shrink-0 text-ink2" aria-hidden />
      </button>
      {business.category && <span>{business.category}</span>}
      <Stars rating={business.rating} reviews={business.reviews} />
      {open && (
        <div id={menuId} role="menu" aria-label="Businesses" onKeyDown={onMenuKey} className="rn-pop absolute top-full right-0 z-30 mt-1 w-[300px] max-w-[calc(100vw-32px)] p-1">
          {list === null ? (
            <p className="px-2 py-1.5 text-ink2" role="status">Loading…</p>
          ) : (
            list.map((b) => (
              <button
                key={b.id}
                type="button"
                role="menuitem"
                aria-checked={b.id === business.id}
                onClick={() => choose(b)}
                className="rn-pop-item flex w-full items-center gap-2 text-left"
              >
                <Icon b={b} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ink">{b.name}</span>
                  <span className="block truncate text-[11px] text-ink2">{[b.category, b.city].filter(Boolean).join(" · ")}</span>
                </span>
                {b.id === business.id && <Check className="size-3.5 shrink-0 text-acc-ink" aria-label="Current" />}
              </button>
            ))
          )}
          <div className="my-1 border-t border-line" />
          <Link role="menuitem" href={LOCAL_BASE} onClick={() => setOpen(false)} className="rn-pop-item flex items-center gap-2">
            <List className="size-3.5 text-ink2" aria-hidden /> All businesses
          </Link>
          <Link role="menuitem" href={`${LOCAL_BASE}?add=1`} onClick={() => setOpen(false)} className="rn-pop-item flex items-center gap-2">
            <Plus className="size-3.5 text-ink2" aria-hidden /> Add a business
          </Link>
        </div>
      )}
    </div>
  );
}
