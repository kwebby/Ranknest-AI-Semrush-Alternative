"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { BotMessageSquare, Check, ChevronDown, Copy, FileDown, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { copyText } from "@/components/actions/RowActions";
import { useProperty } from "@/components/providers/PropertyProvider";
import { downloadParts, downloadPrompt, savePromptToLibrary, tokenLabel, type LibrarySaveResult } from "@/lib/llm-prompt/client";
import { approxTokens, type LlmPromptDoc } from "@/lib/llm-prompt/md";

/**
 * "LLM prompt ▾" — turns the list on screen into a Markdown prompt a user can hand to ChatGPT,
 * Claude, a coding agent or a writer: Download .md or Copy. Either way the whole file is kept in
 * the Library, filed under the property the data belongs to (`siteUrl`; the header's selection
 * when the data has none). The same bytes twice are one item.
 *
 * Free: the file is built in the browser from data already loaded (lib/llm-prompt/*), no AI call.
 * `build` runs only when an action does, behind a "Building…" state, after the browser has painted
 * it — a 5,000-page site takes a second or two, and a frozen button reads as a broken one.
 *
 * Too big for one chat (lib/llm-prompt/md withParts): Download gives a .zip of parts, Copy copies
 * part 1 and the toast offers the next part, one click each — a click per part is also what lets
 * the clipboard accept it. The toast says roughly how many tokens each piece is.
 *
 * The menu and the toast are portalled to <body> with fixed positions: report cards clip their
 * overflow, and a menu cut off by its own card is the classic dashboard defect.
 */

type Toast = {
  action: "copied" | "downloaded" | "copy-failed" | "build-failed";
  doc?: LlmPromptDoc;
  /** Copy flow through the parts: the 0-based index of the part just copied (or that failed). */
  part?: number;
  fileName?: string;
  library: "saving" | LibrarySaveResult | null;
};

const MENU_WIDTH = 232;
const TOAST_MS = 8000;

/** Let React paint the busy state before a long synchronous build starts. */
const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

export function LlmPromptButton({
  build,
  disabled,
  disabledReason,
  siteUrl,
  label = "LLM prompt",
  hint = "A Markdown prompt with the full list and how to fix it — for ChatGPT, Claude, a coding agent or a writer",
  className = "",
}: {
  /** Builds the file; called on click. Return null when there is nothing to export. */
  build: () => LlmPromptDoc | null | Promise<LlmPromptDoc | null>;
  disabled?: boolean;
  /** Shown next to the button while it is disabled ("Nothing to fix"), so the reason is visible. */
  disabledReason?: string;
  /** The property the data belongs to — where the Library copy is filed. Leave it out for sample data. */
  siteUrl?: string | null;
  label?: string;
  hint?: string;
  className?: string;
}) {
  const { selected } = useProperty();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const run = useRef(0);
  const menuId = useId();
  const reasonId = useId();

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const place = useCallback(() => {
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r) return;
    // Hang the menu off the trigger's own edge: a trigger on the left of the window opens rightward
    // instead of reaching back across the sidebar.
    const preferred = r.left + r.width / 2 < window.innerWidth / 2 ? r.left : r.right - MENU_WIDTH;
    const left = Math.max(8, Math.min(preferred, window.innerWidth - MENU_WIDTH - 8));
    // Opens upward when there is no room below (a button near the bottom of the window).
    const below = r.bottom + 4;
    const top = below + 140 > window.innerHeight && r.top > 150 ? r.top - 4 - 128 : below;
    setPos({ top, left });
  }, []);

  // Placed in the same event that opens it, so the menu is in the DOM by the time focus moves
  // into it — a fast Enter-then-ArrowDown must not land on the button instead.
  const toggle = () => {
    if (!open) place();
    setOpen((o) => !o);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !triggerRef.current?.contains(t)) setOpen(false);
    };
    // A fixed menu would float away from its button on scroll: close it instead.
    const onScroll = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onScroll);
    window.addEventListener("scroll", onScroll, true);
    menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const showToast = (t: Toast) => {
    setToast(t);
    if (timer.current) clearTimeout(timer.current);
    // A toast still offering the next part stays until the user is done with it.
    const morePartsToCopy = t.doc?.parts && t.part !== undefined && t.part < t.doc.parts.length - 1;
    if (!morePartsToCopy && t.action !== "copy-failed") timer.current = setTimeout(() => setToast(null), TOAST_MS);
  };

  /** Copy one piece (the whole file, or part `index`) — called from a click every time. */
  const copyPiece = async (doc: LlmPromptDoc, index: number | undefined, library: Toast["library"]) => {
    const text = index === undefined ? doc.markdown : (doc.parts?.[index]?.markdown ?? doc.markdown);
    const ok = await copyText(text);
    showToast({ action: ok ? "copied" : "copy-failed", doc, part: index, library });
  };

  const act = async (kind: "copy" | "download") => {
    setOpen(false);
    triggerRef.current?.focus();
    setBusy(true);
    let doc: LlmPromptDoc | null = null;
    try {
      await nextPaint();
      doc = await build();
    } catch (err) {
      console.error("[llm-prompt] build failed:", (err as Error).message);
    } finally {
      setBusy(false);
    }
    if (!doc) {
      showToast({ action: "build-failed", library: null });
      return;
    }
    const token = ++run.current;
    const split = !!doc.parts?.length;
    if (kind === "copy") {
      // A long build can outlast the click's permission to write the clipboard: the toast then
      // offers a Copy button, a fresh click that always works.
      await copyPiece(doc, split ? 0 : undefined, "saving");
    } else if (split) {
      showToast({ action: "downloaded", doc, fileName: downloadParts(doc), library: "saving" });
    } else {
      downloadPrompt(doc);
      showToast({ action: "downloaded", doc, fileName: doc.fileName, library: "saving" });
    }
    const saved = await savePromptToLibrary(doc, siteUrl || selected?.siteUrl || null);
    if (run.current !== token) return;
    setToast((cur) => (cur ? { ...cur, library: saved } : cur));
  };

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
      next?.focus();
    } else if (e.key === "Tab") {
      // The menu lives at the end of <body>: hand focus back to the trigger first, so Tab moves on
      // from the button instead of jumping to the top of the page.
      triggerRef.current?.focus();
      setOpen(false);
    }
  };

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      disabled={disabled}
      // Busy is aria-disabled, not disabled: a disabled button drops the keyboard focus it holds.
      aria-disabled={busy || undefined}
      onClick={() => !busy && toggle()}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      aria-busy={busy || undefined}
      aria-describedby={disabled && disabledReason ? reasonId : undefined}
      title={hint}
      className={`rn-btn rn-btn-sm ${busy ? "cursor-progress" : ""} ${className}`}
    >
      {busy ? (
        <LoaderCircle className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
      ) : (
        <BotMessageSquare className="h-3.5 w-3.5" aria-hidden />
      )}
      <span className="max-sm:sr-only">{busy ? "Building…" : label}</span>
      <ChevronDown className="h-3 w-3" aria-hidden />
    </button>
  );

  const item =
    "rn-pop-item focus-visible:outline-none";

  return (
    <>
      {trigger}
      {disabled && disabledReason && (
        <span id={reasonId} className="text-[11px] text-brand-text/70 dark:text-brand-bg/60">
          {disabledReason}
        </span>
      )}
      {open &&
        pos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            onKeyDown={onMenuKey}
            style={{ top: pos.top, left: pos.left, width: MENU_WIDTH }}
            className="rn-pop fixed z-[97]"
          >
            <div id={menuId} role="menu" aria-label={label}>
              <button type="button" role="menuitem" className={item} onClick={() => void act("download")}>
                <FileDown className="h-3.5 w-3.5 text-primary" aria-hidden /> Download .md
              </button>
              <button type="button" role="menuitem" className={item} onClick={() => void act("copy")}>
                <Copy className="h-3.5 w-3.5 text-primary" aria-hidden /> Copy prompt
              </button>
            </div>
            <div className="mt-1 border-t border-line px-2.5 pb-1 pt-2 text-[11px] leading-4 text-ink2">
              Free, no AI credits. A copy is kept in your Library. Long lists come in parts that each fit a chat.
            </div>
          </div>,
          document.body,
        )}
      {toast &&
        typeof document !== "undefined" &&
        createPortal(
          <PromptToast
            toast={toast}
            onDismiss={() => setToast(null)}
            onCopyPart={(index) => toast.doc && void copyPiece(toast.doc, index, toast.library)}
          />,
          document.body,
        )}
    </>
  );
}

function PromptToast({ toast, onDismiss, onCopyPart }: { toast: Toast; onDismiss: () => void; onCopyPart: (index: number | undefined) => void }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  const doc = toast.doc;
  const parts = doc?.parts;
  const index = toast.part;
  // The size of what the user handles: the part just copied, the largest part of a download, or the file.
  const tokens =
    parts && index !== undefined
      ? approxTokens(parts[index].markdown)
      : parts
        ? Math.max(...parts.map((x) => approxTokens(x.markdown)))
        : doc
          ? approxTokens(doc.markdown)
          : 0;
  const size = doc ? tokenLabel(tokens) : "";
  const failed = toast.action === "copy-failed" || toast.action === "build-failed";

  const headline =
    toast.action === "copied"
      ? parts && index !== undefined
        ? `Part ${index + 1} of ${parts.length} copied`
        : "Prompt copied"
      : toast.action === "downloaded"
        ? parts
          ? `${parts.length} parts downloaded`
          : "Prompt downloaded"
        : toast.action === "copy-failed"
          ? "The clipboard didn't take it"
          : "Couldn't build the prompt";
  const detail =
    toast.action === "copied"
      ? parts && index !== undefined
        ? `${size}. Paste it into your chat; when it has answered, copy the next part.`
        : `${size}. Paste it into ChatGPT, Claude or your coding agent.`
      : toast.action === "downloaded"
        ? parts
          ? `${toast.fileName} — each part ${size} or less, so it fits a chat. A coding agent can read them all.`
          : `${toast.fileName} · ${size}`
        : toast.action === "copy-failed"
          ? "The browser didn't let the copy through (it can ask for a fresh click after a long build). Press Copy, or use Download .md."
          : "Reload the page and try again.";

  const next = parts && index !== undefined && toast.action === "copied" && index < parts.length - 1 ? index + 1 : null;
  const retry = toast.action === "copy-failed" && doc ? index : null;
  const lib = toast.library;
  const btn =
    "rn-btn rn-btn-pri rn-btn-sm";

  return (
    <div
      role={failed ? "alert" : "status"}
      aria-live={failed ? "assertive" : "polite"}
      className={`fixed bottom-[100px] left-1/2 z-[96] w-[min(24rem,calc(100vw-2rem))] -translate-x-1/2 rounded-[10px] border bg-panel p-3 shadow-lg motion-safe:transition motion-safe:duration-200 ${
        failed ? "border-red-500/30 dark:border-red-400/40" : "border-line2"
      } ${shown ? "opacity-100 motion-safe:translate-y-0" : "opacity-0 motion-safe:translate-y-1"}`}
    >
      <div className="flex items-start gap-3">
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${failed ? "bg-red-500/10 text-red-600 dark:text-red-300" : "bg-primary/10 text-primary"}`}
        >
          {failed ? <TriangleAlert className="h-4 w-4" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold leading-[18px] text-ink">{headline}</p>
          {detail && <p className="mt-0.5 break-words text-xs text-brand-text/80 dark:text-brand-bg/70">{detail}</p>}
          {(next !== null || retry !== null) && (
            <div className="mt-2">
              <button type="button" className={btn} onClick={() => onCopyPart(next ?? retry ?? undefined)}>
                <Copy className="h-3.5 w-3.5" aria-hidden />
                {next !== null ? `Copy part ${next + 1} of ${parts?.length}` : "Copy"}
              </button>
            </div>
          )}
          {lib && (
            <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-xs text-brand-text/80 dark:text-brand-bg/70">
              {lib === "saving" ? (
                <>
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> Saving a copy to your Library…
                </>
              ) : lib.ok ? (
                <>
                  <span>
                    {lib.deduped ? "Already in your Library" : "Saved to your Library"}
                    {lib.seq != null ? ` as #${lib.seq}` : ""}
                    {parts ? " (the whole list, as one file)" : ""}.
                  </span>
                  <Link href={lib.href} onClick={onDismiss} className="font-bold text-primary hover:underline focus-visible:underline focus-visible:outline-none">
                    Open
                  </Link>
                </>
              ) : (
                <span className="text-danger">
                  {lib.code === "too_large" ? "Too large for the Library (over 7 MB) — your download is complete." : "Couldn't keep a copy in the Library."}
                </span>
              )}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="shrink-0 rounded-lg p-1 text-brand-text/60 transition hover:bg-brand-muted/60 hover:text-brand-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 dark:text-brand-bg/60 dark:hover:bg-brand-dark-border/60"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
