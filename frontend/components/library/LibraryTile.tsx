"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Download, Ellipsis, Info, Trash2 } from "lucide-react";
import { SiteText } from "@/components/v2/SiteIcon";
import type { LibraryItem } from "@/lib/library/types";
import {
  absoluteDate,
  amountLabel,
  canDelete,
  downloadHref,
  managedNote,
  numberLabel,
  openTarget,
  originLabel,
  timeAgo,
  type OpenTarget,
} from "./format";
import { KindChip } from "./icons";
import { TilePreview } from "./Previews";

/** A link to an open target: the app's own pages through the router, a file in a new window. */
export function OpenLink({
  to,
  className,
  children,
  ...rest
}: {
  to: OpenTarget;
  className?: string;
  children: React.ReactNode;
  ref?: React.Ref<HTMLAnchorElement>;
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  if (to.type === "file") {
    return (
      <a href={to.href} target="_blank" rel="noopener" className={className} {...rest}>
        {children}
      </a>
    );
  }
  return (
    <Link href={to.href} className={className} {...rest}>
      {children}
    </Link>
  );
}

/**
 * One file in the grid: its preview, its title, what it is, where it came from, when and how
 * big, and a small menu with what can be done to it.
 *
 * The preview picks the file, which shows it in the details panel. A double-click on the preview,
 * or the title, opens it. Registered files open on their Library page, and carousels, thumbnails
 * and Flow canvases on their own. Those can't be deleted here, and the menu says where they can.
 */
export function LibraryTile({
  item,
  now,
  on,
  onPick,
  onDelete,
}: {
  item: LibraryItem;
  now: number;
  /** It's the one in the details panel. */
  on: boolean;
  onPick: (item: LibraryItem) => void;
  onDelete: (item: LibraryItem) => void;
}) {
  const title = useRef<HTMLAnchorElement | null>(null);
  const target = openTarget(item);
  const created = timeAgo(item.createdAt, now);
  const rest = [amountLabel(item), numberLabel(item)].filter(Boolean);

  return (
    <article className={`relative flex h-full flex-col rounded-lg border bg-panel ${on ? "border-acc" : "border-line"}`}>
      <button
        type="button"
        aria-pressed={on}
        aria-label={`Select ${item.title}`}
        onClick={() => onPick(item)}
        onDoubleClick={() => title.current?.click()}
        className="block w-full cursor-pointer overflow-hidden rounded-t-[7px] text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
      >
        <TilePreview item={item} />
      </button>
      <div className="flex min-w-0 flex-1 items-start gap-1 border-t border-line py-2.5 pr-1.5 pl-3">
        <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
          {/* Two lines, always reserved, so every tile in a row is the same height. */}
          <h3 className="line-clamp-2 min-h-8 text-xs font-medium text-ink [overflow-wrap:anywhere]" title={item.title}>
            {target ? (
              <OpenLink
                to={target}
                data-tile-title
                ref={title}
                className="rounded-sm hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
              >
                <SiteText untrusted>{item.title}</SiteText>
              </OpenLink>
            ) : (
              <SiteText untrusted>{item.title}</SiteText>
            )}
          </h3>
          <p className="flex min-w-0 items-center gap-1.5 text-[11px] leading-4">
            <KindChip item={item} />
            <span className="truncate text-ink2">{originLabel(item)}</span>
          </p>
          <p className="truncate text-[11px] leading-4 text-ink3 tabular-nums">
            {created && (
              <time dateTime={item.createdAt} title={absoluteDate(item.createdAt)}>
                {created}
              </time>
            )}
            {rest.length > 0 && <span>{`${created ? " · " : ""}${rest.join(" · ")}`}</span>}
          </p>
        </div>
        <ItemMenu item={item} target={target} onDelete={onDelete} />
      </div>
    </article>
  );
}

/** The final tile's shape, for the loading state: same well, same three lines. */
export function TileSkeleton() {
  return (
    <div aria-hidden className="flex h-full flex-col rounded-lg border border-line bg-panel">
      <div className="aspect-[4/3] w-full animate-pulse rounded-t-[7px] bg-raise motion-reduce:animate-none" />
      {/* The tile's own lines: a two-line title (32), the tag (20) and the date (16), 5 px apart. */}
      <div className="flex flex-col gap-[5px] border-t border-line px-3 py-2.5">
        <div className="flex h-8 flex-col justify-center gap-1.5">
          <div className="h-3 w-3/4 rounded-sm bg-raise" />
          <div className="h-3 w-2/5 rounded-sm bg-raise" />
        </div>
        <div className="flex h-5 items-center">
          <div className="h-3 w-1/2 rounded-sm bg-raise" />
        </div>
        <div className="flex h-4 items-center">
          <div className="h-2.5 w-1/3 rounded-sm bg-raise" />
        </div>
      </div>
    </div>
  );
}

/** "Open", or where a live view opens. */
export function openLabel(item: LibraryItem, target: OpenTarget): string {
  if (target.type === "file") return "Open the image";
  if (target.type === "detail") return "Open";
  switch (item.source) {
    case "carousel":
      return "Open the carousel";
    case "thumbnail":
      return "Open in Thumb AI";
    case "flow":
      return "Open in AI Flow";
    default:
      return "Open its page";
  }
}

/**
 * Open · Download · Delete…, or for a live view, where it is managed. A real menu: focus moves
 * into it on open, arrows move between items, Escape (or a click outside) closes it and hands
 * focus back. It opens upwards when the tile sits too low for it to fit below.
 */
export function ItemMenu({ item, target, onDelete }: { item: LibraryItem; target: OpenTarget | null; onDelete: (item: LibraryItem) => void }) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const download = downloadHref(item);
  const note = managedNote(item);
  const deletable = canDelete(item);

  useEffect(() => {
    if (!open) return;
    const items = () => Array.from(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    items()[0]?.focus();
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        button.current?.focus();
        return;
      }
      if (e.key === "Tab") {
        setOpen(false);
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
      const list = items();
      if (!list.length) return;
      e.preventDefault();
      const at = list.indexOf(document.activeElement as HTMLElement);
      const next =
        e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : e.key === "ArrowDown" ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
      list[next]?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = () => {
    if (!open) {
      const r = button.current?.getBoundingClientRect();
      // About the menu's height plus the toolbar's: below that, it opens upwards.
      setUp(!!r && window.innerHeight - r.bottom < 240);
    }
    setOpen((o) => !o);
  };

  return (
    <div ref={box} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Actions for ${item.title}`}
        title="Actions"
        className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm aria-expanded:bg-raise aria-expanded:text-ink"
      >
        <Ellipsis aria-hidden />
      </button>
      {open && (
        <div id={menuId} role="menu" aria-label={`Actions for ${item.title}`} className={`rn-pop absolute right-0 z-30 w-56 ${up ? "bottom-full mb-1" : "top-full mt-1"}`}>
          {/* Arrow keys move focus from code, which Chrome doesn't always mark :focus-visible, so the focused item is tinted too. */}
          {target && (
            <OpenLink to={target} role="menuitem" onClick={() => setOpen(false)} className="rn-pop-item focus:bg-raise">
              <ArrowUpRight aria-hidden className="text-ink2" />
              {openLabel(item, target)}
            </OpenLink>
          )}
          {download && (
            <a href={download} download role="menuitem" onClick={() => setOpen(false)} className="rn-pop-item focus:bg-raise">
              <Download aria-hidden className="text-ink2" />
              Download
            </a>
          )}
          {deletable && (
            <>
              <div className="my-1.5 border-t border-line" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  // Focus back on the ⋯ button first: the dialog hands focus back to whatever
                  // had it when it opened, and this menu item is about to unmount.
                  button.current?.focus();
                  onDelete(item);
                }}
                className="rn-pop-item text-danger focus:bg-raise"
              >
                <Trash2 aria-hidden />
                Delete…
              </button>
            </>
          )}
          {note && (
            <p className={`flex gap-2 px-2.5 pb-1 text-[11px] leading-4 text-ink2 ${target || download ? "mt-1.5 border-t border-line pt-2" : "pt-1.5"}`}>
              <Info className="mt-px size-3.5 shrink-0" aria-hidden />
              {note}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
