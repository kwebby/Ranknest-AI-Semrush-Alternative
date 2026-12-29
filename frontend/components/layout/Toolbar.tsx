"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Download, Images, LoaderCircle, MessagesSquare, ScanSearch, Search, Workflow } from "lucide-react";
import { OPEN_COMMAND_EVENT } from "@/components/CommandPalette";
import { shortcut } from "@/components/minichat/frame";
import { Segmented } from "@/components/v2/Segmented";
import { pickView, runExport, usePageTools } from "@/components/v2/shell/pageTools";
import { closeAndReturn, Popover } from "@/components/v2/shell/Popover";

/**
 * The floating toolbar, at the bottom centre of the page: search, quick note, the page's export and
 * views (a page adds those with <PageTools>), New, and Ask AI. The Dock draws this and passes in its
 * own two buttons, because it owns what they open.
 *
 * It reports its height to the page (`--tools-h`), so every page leaves room to scroll past it, even
 * when the buttons wrap to a second line.
 */

const NEW_ITEMS = [
  { label: "Site Audit", href: "/seo/audit", icon: ScanSearch },
  { label: "AI Chat", href: "/ai/chat", icon: MessagesSquare },
  { label: "AI Flow", href: "/flow", icon: Workflow },
  { label: "Carousel", href: "/ai/carousels", icon: Images },
];

const useSyncEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const Separator = () => <span aria-hidden className="h-6 w-px bg-line2" />;

export function Toolbar({ note, chat }: { note: ReactNode; chat: ReactNode }) {
  const { views, view, canExport, exportLabel, exporting } = usePageTools();
  const bar = useRef<HTMLDivElement>(null);

  useSyncEffect(() => {
    const el = bar.current;
    const page = el?.closest<HTMLElement>("[data-shell-page]");
    if (!el || !page) return;
    const measure = () => page.style.setProperty("--tools-h", `${el.offsetHeight}px`);
    const sizes = new ResizeObserver(measure);
    sizes.observe(el);
    measure();
    return () => {
      sizes.disconnect();
      page.style.removeProperty("--tools-h");
    };
  }, []);

  const searchLabel = `Search tools, chats and documents (${shortcut("K")})`;
  return (
    <div className="wb-tools-row">
      <div ref={bar} role="group" aria-label="Page tools" className="wb-tools">
        <button
          type="button"
          aria-label={searchLabel}
          title={searchLabel}
          suppressHydrationWarning
          onClick={() => window.dispatchEvent(new Event(OPEN_COMMAND_EVENT))}
          className="wb-tbtn"
        >
          <Search aria-hidden className="size-4" />
          <span data-tools-key className="font-normal text-ink2" suppressHydrationWarning>
            {shortcut("K")}
          </span>
        </button>
        {note}
        {canExport && (
          <button
            type="button"
            onClick={runExport}
            // Not `disabled`: that would drop the focus from the button while the export runs.
            aria-disabled={exporting}
            aria-label={exporting ? `${exportLabel}, working` : exportLabel}
            title={exportLabel}
            className="wb-tbtn wb-tbtn-icon"
          >
            {exporting ? <LoaderCircle aria-hidden className="size-[18px] animate-spin motion-reduce:animate-none" /> : <Download aria-hidden className="size-[18px]" />}
          </button>
        )}
        {views.length > 1 && (
          <>
            <Separator />
            <Segmented label="View" size="lg" options={views} value={view} onChange={pickView} />
          </>
        )}
        <Separator />
        <NewMenu />
        {chat}
      </div>
    </div>
  );
}

function NewMenu() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <>
      <button ref={button} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((v) => !v)} className="wb-tbtn">
        New
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement="above-end" width={200} gap={14} label="New" id={id}>
        {NEW_ITEMS.map(({ label, href, icon: Icon }) => (
          <button
            key={href}
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              closeAndReturn(() => setOpen(false), button);
              router.push(href);
            }}
            className="wb-item"
          >
            <Icon aria-hidden className="size-4" />
            <span className="flex-1">{label}</span>
          </button>
        ))}
      </Popover>
    </>
  );
}
