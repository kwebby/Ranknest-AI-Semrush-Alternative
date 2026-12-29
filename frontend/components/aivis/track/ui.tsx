"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { PLATFORM_LABEL, STATE_LABEL, type CheckState, type VisPlatform } from "@/lib/geo/visibility/types";

/**
 * AI Visibility's small pieces. Query Fan-Out (components/fanout) uses PlatformIcon, PlatformName,
 * Panel, Empty, the class names, fmt and pathOf too, so keep their names, props and behaviour.
 */

/** The brand chip for a platform (AI Mode and AI Overviews share Google's). */
const ICON: Record<VisPlatform, string> = { ai_mode: "googleai", ai_overview: "googleai", chatgpt: "chatgpt", gemini: "gemini", claude: "claude", perplexity: "perplexity" };

export function PlatformIcon({ platform, size = 16 }: { platform: VisPlatform; size?: number }) {
  return <BrandIcon name={ICON[platform]} size={size} showTitle={false} />;
}

export function PlatformName({ platform, short }: { platform: VisPlatform; short?: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <PlatformIcon platform={platform} />
      <span>{short ?? PLATFORM_LABEL[platform]}</span>
    </span>
  );
}

/** A check's outcome as a mark and words. `null` is still waiting for its answer. */
export function stateWord(state: CheckState | null, position?: number | null): { tone: StatusTone; word: string } {
  if (state === null) return { tone: "off", word: "Waiting" };
  if (state === 3) return { tone: "ok", word: position != null ? `#${position} cited` : "Cited" };
  if (state === 2) return { tone: "mid", word: "Named" };
  if (state === 1) return { tone: "bad", word: "Absent" };
  if (state === 0) return { tone: "off", word: "No answer" };
  return { tone: "off", word: STATE_LABEL[state] };
}

const STATE_TITLE: Partial<Record<CheckState, string>> = {
  2: "Named in the answer, not linked",
  0: "The platform showed no AI answer for this query",
};

/** One keyword × platform outcome: a shape and a word, never colour alone. */
export function StateCell({ state, position }: { state: CheckState | null | undefined; position?: number | null }) {
  if (state === undefined) return <span className="text-ink3">—</span>;
  const { tone, word } = stateWord(state, position);
  return (
    <span title={state === null ? "Waiting for the answer" : (STATE_TITLE[state] ?? STATE_LABEL[state])} className="text-xs">
      <StatusMark tone={tone}>{word}</StatusMark>
    </span>
  );
}

export function Panel({ title, icon, action, children, className = "" }: { title: ReactNode; icon?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={typeof title === "string" ? title : undefined} className={`min-w-0 overflow-hidden rounded-lg border border-line bg-panel ${className}`}>
      <div className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line px-4 py-1.5">
        {icon}
        <h2 className="min-w-0 text-xs leading-4 font-semibold text-ink [overflow-wrap:anywhere]">{title}</h2>
        {action && <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">{action}</div>}
      </div>
      {children}
    </section>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <section className="flex flex-col items-center gap-2 rounded-lg border border-line bg-panel px-5 py-10 text-center">
      {icon && <span className="text-ink3 [&_svg]:size-5">{icon}</span>}
      <h2 className="text-[13px] leading-5 font-semibold text-ink">{title}</h2>
      {children && <div className="max-w-[52ch] text-xs leading-[18px] text-ink2">{children}</div>}
    </section>
  );
}

export const btn = "rn-btn";
export const btnPrimary = `${btn} rn-btn-pri`;
export const btnGhost = btn;
/** A field with no width of its own, so the caller chooses one. Everywhere else, use rn-in. */
export const inputCls =
  "min-h-8 rounded-md border border-transparent bg-raise px-2.5 py-1.5 text-xs leading-4 text-ink placeholder:text-ink3 hover:border-line2 focus:border-acc focus:outline-none";
export const thCls = "h-8 px-3 text-left text-[11px] font-medium text-ink2";
export const tdCls = "px-3 py-1.5";

/** A text link. */
export const linkCls = "rounded-sm font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
/** A name in a table or list that selects its row. */
export const pickCls = "cursor-pointer rounded-sm text-left [overflow-wrap:anywhere] hover:text-acc-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
/** The row that's selected. */
export const rowOn = "[&>td]:bg-tint [&>th]:bg-tint";

/** A table with many columns: less space between them, the usual space at its edges. */
export const tight = "[&_:is(td,th)]:px-2! [&_:is(td,th):first-child]:pl-4! [&_:is(td,th):last-child]:pr-4!";

export const fmt = (n: number | null | undefined, digits = 0) => (n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: digits }));
export const pct = (v: number | null | undefined, digits = 1) => (v == null ? "—" : `${(v * 100).toFixed(digits)}%`);
/** "1 keyword", "60 keywords". */
export const plural = (n: number, word: string) => `${fmt(n)} ${word}${n === 1 ? "" : "s"}`;

/** "example.com/blog/post" for a URL, the URL itself when it does not parse. */
export const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
};

/** "Nov 28" */
export const dayOf = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");
/** "Nov 28, 2026" */
export const dateOf = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

/** Starts a file's download. The app's export addresses answer with the file, so the page stays. */
export function download(href: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * A panel over the right side of the window. It keeps the keyboard inside, closes with Escape or a
 * click outside it, and then gives the focus back to what opened it.
 */
export function Drawer({ label, title, meta, width = "max-w-[560px]", onClose, children }: { label: string; title: ReactNode; meta?: ReactNode; width?: string; onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) latest.current();
      if (e.key !== "Tab") return;
      const node = panel.current;
      if (!node) return;
      const items = Array.from(
        node.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), summary, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      ).filter((el) => el.tagName === "SUMMARY" || !el.closest("details:not([open])")); // what a closed <details> holds can't take focus
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!active || !node.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return (
    <div className="rn-scrim z-[90] flex justify-end" onClick={onClose}>
      <aside ref={panel} role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()} className={`flex h-full w-full flex-col border-l border-line2 bg-panel text-ink ${width}`}>
        <div className="flex items-start gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">{title}</h2>
            {meta && <div className="mt-1 text-xs text-ink2">{meta}</div>}
          </div>
          <button ref={close} type="button" onClick={onClose} aria-label="Close" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <X aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
      </aside>
    </div>
  );
}

/** A share as a bar. `max` is the longest bar's value. The number beside it carries the value. */
export function ShareBar({ value, you, max = 1 }: { value: number; you?: boolean; max?: number }) {
  return (
    <span aria-hidden className="block h-1.5 w-full overflow-hidden rounded-sm bg-line">
      <span className={`block h-full rounded-r-sm ${you ? "bg-acc" : "bg-(--ref)"}`} style={{ width: `${Math.max(1.5, Math.min(100, (value / (max || 1)) * 100))}%` }} />
    </span>
  );
}
