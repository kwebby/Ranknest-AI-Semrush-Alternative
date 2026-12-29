"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, Download, Library, LoaderCircle, X } from "lucide-react";
import { chatDownloadHref, exportChatToLibrary } from "./chatList";
import { TEXT_BUTTON } from "./tone";

/**
 * The open chat's menu: save it to the Library as a Markdown document, or download that
 * document. Both carry what the user saw — their messages, the answers, the step lines and links
 * to what was made — never the hidden parts of a turn (lib/ai/agent/export.ts).
 *
 * The file goes to the Library of the property the chat is about, not the header's. Off while the
 * reply is being written: the export would catch it half-way.
 *
 * Keyboard: the button opens the menu with the first item focused; arrows move, Escape closes and
 * gives focus back to the button, Tab leaves. A click outside closes it.
 */

type Saved = { state: "saving" } | { state: "saved"; href: string } | { state: "failed"; error: string };

export function ChatExportMenu({
  conversationId,
  disabled = false,
  disabledReason = "Export once the reply is done",
  defaultOpen = false,
  save = exportChatToLibrary,
}: {
  conversationId: string;
  disabled?: boolean;
  disabledReason?: string;
  /** Tests draw the menu open. */
  defaultOpen?: boolean;
  save?: (id: string) => ReturnType<typeof exportChatToLibrary>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(defaultOpen);
  const [saved, setSaved] = useState<Saved | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  // Another chat opened: what was said about this one's export no longer applies.
  useEffect(() => {
    setSaved(null);
    setOpen(false);
  }, [conversationId]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    menu.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const close = (focusButton: boolean) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
      next?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  const toLibrary = async () => {
    close(true);
    setSaved({ state: "saving" });
    const result = await save(conversationId);
    setSaved(result.ok ? { state: "saved", href: result.href } : { state: "failed", error: result.error });
  };

  const openItem = (e: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setSaved(null);
    router.push(href);
  };

  return (
    <div ref={box} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        onClick={() => {
          setSaved(null);
          setOpen((o) => !o);
        }}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        aria-label="Export this chat"
        title={disabled ? disabledReason : "Export this chat"}
        className="rn-btn rn-btn-quiet"
      >
        <Download aria-hidden />
        Export
      </button>

      {open && (
        <div
          ref={menu}
          id={`${id}-menu`}
          role="menu"
          aria-label="Export this chat"
          onKeyDown={onMenuKey}
          className="rn-pop absolute right-0 top-full z-50 mt-1.5 w-[260px]"
        >
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => void toLibrary()} className="rn-pop-item">
            <Library aria-hidden />
            <span className="font-medium">
              Save to Library
              <span className="block text-[11px] font-normal text-ink2">A Markdown document of this chat</span>
            </span>
          </button>
          <a role="menuitem" tabIndex={-1} href={chatDownloadHref(conversationId)} download onClick={() => setOpen(false)} className="rn-pop-item">
            <Download aria-hidden />
            <span className="font-medium">
              Download Markdown
              <span className="block text-[11px] font-normal text-ink2">The same document, as a .md file</span>
            </span>
          </a>
        </div>
      )}

      {saved && !open && (
        <div
          role={saved.state === "failed" ? "alert" : "status"}
          className="rn-pop absolute right-0 top-full z-50 mt-1.5 w-[260px] flex-row items-center gap-2 py-2 pr-1.5 pl-3 text-xs leading-[18px]"
        >
          {saved.state === "saving" && (
            <span className="flex flex-1 items-center gap-2 text-ink2">
              <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> Saving to the Library…
            </span>
          )}
          {saved.state === "saved" && (
            <span className="flex flex-1 items-center gap-2">
              <Check className="size-3.5 shrink-0 text-acc-ink" aria-hidden />
              <span className="flex-1">Saved to the Library.</span>
              <a href={saved.href} onClick={(e) => openItem(e, saved.href)} className={TEXT_BUTTON}>
                Open
              </a>
            </span>
          )}
          {saved.state === "failed" && (
            <span className="flex flex-1 items-start gap-2 text-danger">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span className="flex-1">{saved.error}</span>
            </span>
          )}
          {saved.state !== "saving" && (
            <button type="button" onClick={() => setSaved(null)} aria-label="Dismiss" className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon">
              <X aria-hidden />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
