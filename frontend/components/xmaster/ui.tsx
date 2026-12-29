"use client";

/**
 * Shared surfaces for X Master, built from the app's shared controls (rn-btn, rn-in, rn-tag …) so
 * the section reads as part of the app. The only thing drawn X's way is a post (./XPostPreview).
 */

import { useEffect, useId, useRef, type ReactNode } from "react";
import Link from "next/link";
import { Info, LoaderCircle, X, type LucideIcon } from "lucide-react";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc";

/** A link inside text. */
export const LINK = `rounded-sm font-medium text-acc-ink underline-offset-2 hover:underline ${FOCUS}`;

/* ------------------------------------------------------------------ panels */

export function Card({
  children,
  className = "",
  padded = true,
  as: Tag = "div",
  ...rest
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
  as?: "div" | "section" | "li" | "article";
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  return (
    <Tag {...rest} className={`min-w-0 rounded-lg border border-line bg-panel text-xs text-ink ${padded ? "p-4" : ""} ${className}`}>
      {children}
    </Tag>
  );
}

/** A panel's title row, with a line under it. */
export function CardHead({ title, children, id }: { title: ReactNode; children?: ReactNode; id?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-1.5 border-b border-line px-4 py-2.5">
      <h2 id={id} className="text-xs font-semibold text-ink">
        {title}
      </h2>
      {children}
    </div>
  );
}

/** Heading for part of a page. */
export function SectionHead({ title, aside, icon: Icon }: { title: string; aside?: ReactNode; icon?: LucideIcon }) {
  return (
    <div className="flex min-h-5 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <h2 className="flex items-center gap-1.5 text-[13px] leading-5 font-semibold text-ink">
        {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
        {title}
      </h2>
      {aside}
    </div>
  );
}

/** A row of totals. */
export function Kpis({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section
      aria-label={label}
      className="grid grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-px overflow-hidden rounded-lg border border-line bg-line text-xs"
    >
      {children}
    </section>
  );
}

export function Kpi({ label, value, children }: { label: string; value: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 bg-panel px-3.5 py-2.5">
      <span className="text-[11px] leading-4 text-ink2">{label}</span>
      <b className="text-xl leading-6 font-semibold text-ink tabular-nums">{value}</b>
      {children && <span className="text-[11px] leading-4 text-ink2">{children}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ controls */

export function Button({
  children,
  variant = "ghost",
  size = "md",
  className = "",
  ...rest
}: {
  children: ReactNode;
  variant?: "primary" | "ghost" | "quiet";
  size?: "sm" | "md";
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={`rn-btn ${variant === "primary" ? "rn-btn-pri" : variant === "quiet" ? "rn-btn-quiet" : ""} ${size === "sm" ? "rn-btn-sm" : ""} ${className}`}
    >
      {children}
    </button>
  );
}

/** A 28 px button with only an icon. Its name shows on hover too. */
export function IconButton({ label, title, children, className = "", ...rest }: { label: string; children: ReactNode } & React.ComponentProps<"button">) {
  return (
    <button type="button" aria-label={label} title={title ?? label} {...rest} className={`rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm ${className}`}>
      {children}
    </button>
  );
}

/** A spinner that stays still when the user asked for less motion. */
export const Spinner = ({ className = "" }: { className?: string }) => (
  <LoaderCircle className={`animate-spin motion-reduce:animate-none ${className}`} aria-hidden />
);

export function Field({ label, hint, children, className = "" }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`rn-label ${className}`}>
      <span>{label}</span>
      {children}
      {hint && <span>{hint}</span>}
    </label>
  );
}

export const inputClass = "rn-in";

/** A file field. */
export const fileClass =
  "rn-in cursor-pointer py-1 pl-1 file:mr-2.5 file:h-6 file:cursor-pointer file:rounded-[5px] file:border-0 file:bg-line file:px-2.5 file:text-xs file:font-medium file:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc";

/** An on/off switch with its name beside it. */
export function Switch({ label, hint, on, onChange, className = "" }: { label: string; hint?: ReactNode; on: boolean; onChange: (on: boolean) => void; className?: string }) {
  const id = useId();
  return (
    <div className={`flex min-w-0 items-start justify-between gap-3 ${className}`}>
      <span className="min-w-0 text-xs">
        <span id={id} className="block font-medium text-ink">
          {label}
        </span>
        {hint && <span className="mt-0.5 block text-[11px] leading-4 text-ink2">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={id}
        onClick={() => onChange(!on)}
        className={`mt-px inline-flex h-[18px] w-8 shrink-0 cursor-pointer rounded-full p-0.5 ${on ? "bg-acc" : "bg-ink3"} ${FOCUS}`}
      >
        <span aria-hidden className={`size-3.5 rounded-full bg-panel transition-transform motion-reduce:transition-none ${on ? "translate-x-3.5" : ""}`} />
      </button>
    </div>
  );
}

/** A choice between a few described options. */
export function ChoiceCards<V extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: V;
  onChange: (value: V) => void;
  options: readonly (readonly [value: V, title: string, hint: string])[];
}) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-1.5">
      {options.map(([key, title, hint]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className="rn-chip h-auto flex-col items-start gap-0 px-2.5 py-2 text-left whitespace-normal"
        >
          <span className="font-semibold text-ink">{title}</span>
          <span className="text-[11px]">{hint}</span>
        </button>
      ))}
    </div>
  );
}

/** A word that can be removed, such as a blocked word or a topic. */
export function RemovableTag({ children, label, onRemove }: { children: ReactNode; label: string; onRemove: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onRemove} className="rn-chip h-[26px] px-2">
      {children}
      <X aria-hidden className="!size-3" />
    </button>
  );
}

/* ------------------------------------------------------------------ states */

export function Empty({ title, children, action, icon: Icon }: { title: string; children?: ReactNode; action?: ReactNode; icon?: LucideIcon }) {
  return (
    <Card padded={false} className="flex flex-col items-center gap-2 px-5 py-8 text-center">
      {/* An empty screen is an invitation to act, so it always names the next step. */}
      {Icon && <Icon className="size-4 text-ink2" aria-hidden />}
      <h2 className="text-xs font-semibold text-ink">{title}</h2>
      {children && <div className="max-w-[56ch] leading-[18px] text-ink2">{children}</div>}
      {action}
    </Card>
  );
}

export function Busy({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 py-6 text-xs text-ink2">
      <Spinner className="size-4" /> {children}
    </p>
  );
}

/**
 * What an action came back with. A message that says to add a key links to where that's done. Its
 * words can come from an AI service or another site, so only icons the app already has are shown.
 */
export function Notice({ children, tone }: { children: string; tone?: "bad" }) {
  return (
    <p
      role={tone === "bad" ? "alert" : "status"}
      className="flex items-start gap-2 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs leading-[18px] text-ink"
    >
      {tone === "bad" ? (
        <StatusMark tone="bad" className="mt-[3px]">
          <span className="sr-only">Problem</span>
        </StatusMark>
      ) : (
        <Info className="mt-0.5 size-3.5 shrink-0 text-ink2" aria-hidden />
      )}
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <SiteText untrusted>{children}</SiteText>
        {/\bkey\b.*\bin Settings\b/.test(children) && (
          <>
            {" "}
            <Link href="/settings/keys" className={LINK}>
              Open Settings
            </Link>
          </>
        )}
      </span>
    </p>
  );
}

/** Relative time, for "last updated" on cards. Absolute past ~a week, because "9 days ago" is
 *  harder to act on than a date. */
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "never";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "never";
  const mins = Math.round((Date.now() - then) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days <= 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
  className = "",
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (p: number) => void;
  className?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  const from = page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  return (
    <div className={`flex items-center justify-between gap-3 text-[11px] text-ink2 tabular-nums ${className}`}>
      <p>
        {from}–{to} of {total.toLocaleString()}
      </p>
      <div className="flex items-center gap-1.5">
        <Button size="sm" disabled={page === 0} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <span className="px-1">
          {page + 1} / {pages}
        </span>
        <Button size="sm" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ boards */

/** Columns 320 px wide that scroll sideways together, each scrolling down by itself. Goes in a flush Frame. */
export function Lanes({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 pb-(--tools-room)">{children}</div>;
}

/** `wide` leaves room for a card's row of buttons. */
export function Lane({ title, count, note, wide = false, children }: { title: ReactNode; count: number; note?: string; wide?: boolean; children: ReactNode }) {
  return (
    <section className={`flex max-h-full max-w-80 flex-[1_1_320px] flex-col self-start overflow-hidden rounded-lg border border-line bg-panel text-xs ${wide ? "min-w-64" : "min-w-[232px]"}`}>
      <div className="flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2">
        <h2 className="font-semibold text-ink">{title}</h2>
        <span className="text-ink3 tabular-nums">{count}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5 *:shrink-0">
        {note && <p className="text-[11px] leading-4 text-ink2">{note}</p>}
        {children}
        {count === 0 && <p className="text-[11px] text-ink3">Nothing here</p>}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ details panel */

export function InspectorHead({ kicker, title, onClose }: { kicker: ReactNode; title: ReactNode; onClose?: () => void }) {
  return (
    <section className="border-b border-line px-4 py-3 text-xs">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-ink2 [overflow-wrap:anywhere]">{kicker}</span>
        {onClose && (
          <IconButton label="Close this panel" title="Close" onClick={onClose} className="-mr-2">
            <X aria-hidden />
          </IconButton>
        )}
      </div>
      <p className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">{title}</p>
    </section>
  );
}

export function InspectorSection({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-b border-line px-4 py-3 text-xs last:border-b-0">
      {title && <h2 className="font-semibold text-ink">{title}</h2>}
      {children}
    </section>
  );
}

/** Names and values. */
export function Facts({ rows, two = false }: { rows: readonly (readonly [string, ReactNode])[]; two?: boolean }) {
  return (
    <dl className={two ? "grid grid-cols-2 gap-2" : "flex flex-col gap-2"}>
      {rows.map(([label, value]) => (
        <div key={label} className="flex min-w-0 justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5 text-xs">
          <dt className="shrink-0 text-ink2">{label}</dt>
          <dd className="min-w-0 text-right text-ink tabular-nums [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ------------------------------------------------------------------ dialogs */

/** Lives in components/ui so every tool asks the same way; re-exported so the X Master pages
 *  keep importing it from here. */
export { ConfirmDialog } from "@/components/ui/ConfirmDialog";

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A dialog that isn't a question. It keeps the focus inside, closes with Escape or a click outside
 * (unless `busy`), and gives the focus back to whatever opened it.
 */
export function Dialog({
  title,
  onClose,
  busy = false,
  className = "max-w-lg",
  children,
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const latest = useRef({ busy, onClose });
  useEffect(() => {
    latest.current = { busy, onClose };
  });

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      const el = box.current;
      if (!el) return;
      if (e.key === "Escape") {
        if (!latest.current.busy) latest.current.onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const items = [...el.querySelectorAll<HTMLElement>(TABBABLE)];
      const first = items[0];
      const last = items[items.length - 1];
      const on = document.activeElement;
      if (!first) {
        e.preventDefault();
      } else if (!on || !el.contains(on) || (e.shiftKey ? on === first || on === el : on === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (before?.isConnected) before.focus();
    };
  }, []);

  return (
    <div role="presentation" onClick={() => !busy && onClose()} className="rn-scrim z-[60] flex items-center justify-center p-4">
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={`rn-dialog flex max-h-full w-full flex-col overflow-hidden focus:outline-none ${className}`}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line py-2.5 pr-2.5 pl-4">
          <h2 id={titleId} className="min-w-0 text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">
            {title}
          </h2>
          <IconButton label="Close" onClick={onClose} disabled={busy}>
            <X aria-hidden />
          </IconButton>
        </div>
        {children}
      </div>
    </div>
  );
}
