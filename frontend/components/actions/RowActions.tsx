"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, NotebookPen, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { dayKey } from "@/lib/planner/types";
import {
  requestDock,
  resolveItem,
  rowMarkdown,
  rowPlainText,
  rowPrompt,
  type RowActionItem,
  type RowActionSource,
} from "./actionItems";

// The pure half (item type, formatting, the dock request) lives in ./actionItems. It was
// ./rowActions, which on macOS's case-insensitive disk made "./RowActions" resolve to it.
export * from "./actionItems";

/**
 * The three row actions as icons — Add to notes, Copy, Ask AI — for a table row or a card.
 *
 * Put it in a row's last cell (`<RowActionsCell>` does the <td> for you) or in a card's action
 * row. Pass the row as a function when building it costs anything: it is only called when an
 * action runs. The icons sit quietly until the row is hovered or one of them has focus
 * (`group` on the row, or `alwaysVisible`), so dense tables stay readable.
 */

type Size = "sm" | "md";

const BTN: Record<Size, string> = {
  sm: "h-7 w-7 [&_svg]:h-3.5 [&_svg]:w-3.5",
  md: "h-8 w-8 [&_svg]:h-4 [&_svg]:w-4",
};

/** Copy text, with a fallback for contexts where the async clipboard is refused. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function RowActions({
  item,
  size = "sm",
  alwaysVisible = false,
  className = "",
}: {
  item: RowActionSource;
  size?: Size;
  /** Show the icons at full strength even when the row is not hovered (cards, touch). */
  alwaysVisible?: boolean;
  className?: string;
}) {
  const router = useRouter();
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  const [noted, setNoted] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const flash = (set: () => void, reset: () => void) => {
    set();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(reset, 1600);
  };

  const withItem = (run: (it: RowActionItem) => void) => (e: React.MouseEvent) => {
    // A row is often clickable (open the keyword, expand the page): the icons must not do that too.
    e.stopPropagation();
    e.preventDefault();
    const it = resolveItem(item);
    if (it) run(it);
  };

  const addToNotes = withItem((it) => {
    if (requestDock({ kind: "note", markdown: rowMarkdown(it) })) return;
    // No dock on this page (the full-screen chats): file it on today's page directly.
    void fetch("/api/planner/note", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ day: dayKey(new Date()), markdown: rowMarkdown(it) }),
    })
      .then((r) => (r.ok ? flash(() => setNoted(true), () => setNoted(false)) : null))
      .catch(() => null);
  });

  const copy = withItem((it) => {
    void copyText(rowPlainText(it)).then((ok) =>
      flash(
        () => setCopied(ok ? "ok" : "fail"),
        () => setCopied(null),
      ),
    );
  });

  const askAi = withItem((it) => {
    if (!requestDock({ kind: "chat", prompt: rowPrompt(it) })) router.push("/ai/chat");
  });

  const tone = alwaysVisible
    ? "opacity-100"
    : "opacity-45 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100 max-md:opacity-100";
  const button = `inline-flex ${BTN[size]} shrink-0 items-center justify-center rounded-md text-ink2 transition-colors hover:bg-raise hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc motion-reduce:transition-none`;

  return (
    <div
      role="group"
      aria-label="Row actions"
      className={`inline-flex items-center gap-0.5 transition-opacity motion-reduce:transition-none ${tone} ${className}`}
    >
      <button type="button" className={button} onClick={addToNotes} title="Add to notes" aria-label="Add to notes">
        {noted ? <Check className="text-primary" /> : <NotebookPen />}
      </button>
      <button
        type="button"
        className={button}
        onClick={copy}
        title={copied === "ok" ? "Copied" : copied === "fail" ? "Couldn't copy" : "Copy to clipboard"}
        aria-label="Copy to clipboard"
      >
        {copied === "ok" ? <Check className="text-primary" /> : <Copy />}
      </button>
      <button type="button" className={button} onClick={askAi} title="Ask AI about this" aria-label="Ask AI about this">
        <Sparkles />
      </button>
      {/*
        The live region is `sr-only`, so position: absolute, and it needs a positioned ancestor
        close by. Without one it resolves against <main>, outside any scroll box the row sits in:
        the rows hidden in a max-h table still stretched <main> by thousands of px, and a wide
        table's last column pushed <main> sideways. The root can't be that ancestor because
        callers position it (AiVisibilityView passes `absolute right-2 top-2`). The wrapper is one
        more flex item, so -ml-0.5 takes back the gap-0.5 it adds and the icons stay where they were.
      */}
      <span className="relative -ml-0.5">
        <span aria-live="polite" className="sr-only">
          {copied === "ok" ? "Copied to clipboard" : copied === "fail" ? "Couldn't copy" : noted ? "Added to today's notes" : ""}
        </span>
      </span>
    </div>
  );
}

/** A table cell holding the row actions: last column, as narrow as its icons, never wrapping. */
export function RowActionsCell({ item, className = "" }: { item: RowActionSource; className?: string }) {
  return (
    <td className={`w-px whitespace-nowrap px-2 py-1 text-right align-middle ${className}`}>
      <RowActions item={item} />
    </td>
  );
}

/**
 * The matching header cell (visually quiet, but named for screen readers). `relative` holds its
 * `sr-only` label: in a header that isn't sticky, the label would otherwise resolve against <main>
 * and a wide table's last column would push the whole page sideways.
 */
export function RowActionsHeader({ className = "" }: { className?: string }) {
  return (
    <th scope="col" className={`relative w-px px-2 ${className}`}>
      <span className="sr-only">Actions</span>
    </th>
  );
}
