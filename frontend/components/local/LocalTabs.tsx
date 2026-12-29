"use client";

/**
 * The tab bar every Local page uses for its own sections. Every tab has an icon and a label;
 * the chosen tab is kept in the address (default `?view=`), so a reload or a shared link opens it.
 *
 * Put it in LocalShell's `tabs` prop, so it sits in the fixed header:
 *
 *   const [view, setView] = useLocalView(VIEWS, "summary");
 *   <LocalShell business={b} title="Reviews" tabs={<LocalTabs tabs={VIEWS} value={view} onChange={setView} label="Review sections" />}>
 *     {view === "summary" && …}
 *
 * Keyboard: ←/→ move between tabs, Home/End jump, as the app's other tab bars do.
 */

import { useCallback, useRef, type KeyboardEvent, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { LucideIcon } from "lucide-react";

export interface LocalTab<K extends string = string> {
  key: K;
  label: string;
  icon: LucideIcon;
  /** A small count after the label ("Review wall 300"). */
  count?: number | null;
  /** A word or mark after the label ("Asking", a spinner). */
  badge?: ReactNode;
  /** Shown on hover: what's in it. */
  title?: string;
}

/** The current tab from the address (or `fallback`), and a setter that writes it back without a reload. */
export function useLocalView<K extends string>(tabs: readonly LocalTab<K>[], fallback: K, param = "view"): [K, (next: K) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const asked = params.get(param);
  const value = (tabs.find((t) => t.key === asked)?.key ?? fallback) as K;
  const set = useCallback(
    (next: K) => {
      const q = new URLSearchParams(window.location.search);
      if (next === fallback) q.delete(param);
      else q.set(param, next);
      const s = q.toString();
      router.replace(`${pathname}${s ? `?${s}` : ""}`, { scroll: false });
    },
    [fallback, param, pathname, router],
  );
  return [value, set];
}

export function LocalTabs<K extends string>({
  tabs,
  value,
  onChange,
  label,
  aside,
}: {
  tabs: readonly LocalTab<K>[];
  value: K;
  onChange: (next: K) => void;
  /** The bar's name for screen readers ("Review sections"). */
  label: string;
  /** Controls at the right end of the bar (a timeline, a filter). */
  aside?: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((t) => t.key === value);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length];
    onChange(next.key);
    requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>(`[data-tab="${next.key}"]`)?.focus());
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div
        ref={bar}
        role="tablist"
        aria-label={label}
        onKeyDown={onKey}
        className="-mx-1 flex min-w-0 gap-1 overflow-x-auto px-1 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((t) => {
          const on = t.key === value;
          const Icon = t.icon;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              data-tab={t.key}
              aria-selected={on}
              tabIndex={on ? 0 : -1}
              title={t.title}
              onClick={() => onChange(t.key)}
              className={`flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-[7px] text-xs focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-acc ${on ? "bg-line font-medium text-ink" : "text-ink2 hover:text-ink"}`}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden />
              {t.label}
              {t.count != null && <span className="text-ink2 tabular-nums">{t.count.toLocaleString("en-US")}</span>}
              {t.badge}
            </button>
          );
        })}
      </div>
      {aside && <div className="flex min-w-0 flex-wrap items-center gap-2">{aside}</div>}
    </div>
  );
}
