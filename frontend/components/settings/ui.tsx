"use client";

import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { Eye, EyeOff, Info, Loader2 } from "lucide-react";
import { Segmented as SharedSegmented, type SegmentedOption } from "@/components/v2/Segmented";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { OTHER, PALETTE } from "@/components/charts/Viz";
import { INPUT_CLASS } from "./primitives";

/**
 * Building blocks for the Settings pages: cards, buttons, notes, meters and the passphrase field.
 * Each is the app's shared control (`rn-btn`, `rn-in`, Segmented, StatusMark …) with the behaviour
 * Settings needs. SettingsPage.tsx draws the page around them.
 *
 * Conventions every page follows:
 *  - Loading is a Skeleton that reserves the final height; nothing flashes a spinner for a
 *    request that takes 200ms.
 *  - Results are confirmed inline (Note tone="success") in the panel that did the work, never
 *    a toast.
 *  - Anything that removes data asks through ConfirmDialog, Cancel first, with the cost named.
 */

/* ───────────────────────────── layout ───────────────────────────── */

/** The widest a settings card gets, so its lines stay readable in a wide window. */
export const CARD_WIDTH = "w-full max-w-[1160px]";

/** Small headings inside a card. */
export const SUBHEAD = "text-xs font-semibold text-ink";

/** Where Panels are drawn: as cards in the page, or as plain sections in the side panel. */
const PanelLook = createContext<"card" | "side">("card");

/** Draws the Panels inside it as side panel sections. */
export function SidePanels({ children }: { children: ReactNode }) {
  return <PanelLook.Provider value="side">{children}</PanelLook.Provider>;
}

/** True inside <SidePanels>, where there's only 250 px of width. */
export const useInSidePanel = (): boolean => useContext(PanelLook) === "side";

/** A titled card, or a titled section inside <SidePanels>. With no children it is only its heading row. */
export function Panel({
  id,
  title,
  description,
  action,
  children,
  flush = false,
  className = "",
}: {
  /** For links that jump here (JumpTo in SettingsPage.tsx). */
  id?: string;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  /** The body has no padding: for lists and tables that reach the card's edges. */
  flush?: boolean;
  className?: string;
}) {
  const titleId = useId();
  const side = useInSidePanel();
  const body = children !== undefined && children !== null && children !== false;
  if (side) {
    return (
      <section id={id} aria-labelledby={titleId} className={`flex flex-col gap-2.5 border-b border-line px-4 pb-4 pt-3 last:border-b-0 ${className}`}>
        <div>
          <h2 id={titleId} className={SUBHEAD}>
            {title}
          </h2>
          {description && <div className="mt-0.5 text-[11px] leading-4 text-ink2">{description}</div>}
        </div>
        {action}
        {body && <div className={flush ? "-mx-4" : ""}>{children}</div>}
      </section>
    );
  }
  return (
    <section id={id} aria-labelledby={titleId} className={`${CARD_WIDTH} rounded-lg border border-line bg-panel ${className}`}>
      <div className={`flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2 px-4 py-2.5 ${body ? "border-b border-line" : ""}`}>
        {/* Only a description needs the room. Without one, a narrow card keeps its title and action on one line. */}
        <div className={`min-w-0 flex-1 ${description ? "basis-64" : ""}`}>
          <h2 id={titleId} className="text-[13px] font-semibold leading-5 text-ink">
            {title}
          </h2>
          {description && <div className="text-[11px] leading-4 text-ink2">{description}</div>}
        </div>
        {action}
      </div>
      {body && <div className={flush ? "" : "px-4 py-3.5"}>{children}</div>}
    </section>
  );
}

/* ───────────────────────────── controls ───────────────────────────── */

/** Danger is an outline: it opens the question. The filled red button is the one that answers it, in ConfirmDialog. */
const VARIANT = { primary: "rn-btn-pri", secondary: "", danger: "border-bad", quiet: "rn-btn-quiet" } as const;

export function Button({
  children,
  variant = "secondary",
  size = "md",
  busy = false,
  className = "",
  ...rest
}: {
  children: ReactNode;
  variant?: "primary" | "secondary" | "danger" | "quiet";
  size?: "sm" | "md";
  /** Shows a spinner and disables the button. */
  busy?: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      aria-busy={busy || undefined}
      className={`rn-btn ${VARIANT[variant]} ${size === "sm" ? "rn-btn-sm" : ""} ${className}`}
    >
      {busy && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}
      {children}
    </button>
  );
}

/** Two-to-four way choice (Merge / Replace / Skip, Daily / Weekly): the shared control, with one switch to disable it all. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
  className = "",
}: {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <SharedSegmented
      label={label}
      value={value}
      onChange={onChange}
      className={className}
      options={disabled ? options.map((o) => ({ ...o, disabled: true })) : options}
    />
  );
}

export function Checkbox({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={`flex items-start gap-2 ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-px size-3.5 shrink-0 accent-acc focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc disabled:opacity-50"
      />
      <span className="min-w-0">
        {/* Only the label dims: the hint often says why it can't be changed. */}
        <span className={`block text-xs font-medium ${disabled ? "text-ink3" : "text-ink"}`}>{label}</span>
        {hint && <span className="mt-0.5 block text-[11px] leading-4 text-ink2">{hint}</span>}
      </span>
    </label>
  );
}

/* ───────────────────────────── feedback ───────────────────────────── */

const NOTE_MARK: Record<"success" | "error" | "warn", { tone: StatusTone; word: string }> = {
  success: { tone: "ok", word: "Done" },
  error: { tone: "bad", word: "Problem" },
  warn: { tone: "mid", word: "Please note" },
};

/** Inline status line: a mark, what happened, and the button that fixes it when there is one. */
export function Note({
  tone,
  children,
  action,
  className = "",
}: {
  tone: "success" | "error" | "warn" | "info";
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const mark = tone === "info" ? null : NOTE_MARK[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs leading-[18px] text-ink ${className}`}
    >
      <div className="flex min-w-0 flex-1 basis-56 items-start gap-2">
        {mark ? (
          <StatusMark tone={mark.tone} className="mt-[3px] shrink-0 leading-none">
            <span className="sr-only">{mark.word}:</span>
          </StatusMark>
        ) : (
          <Info className="mt-0.5 size-3.5 shrink-0 text-ink3" aria-hidden />
        )}
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</div>
      </div>
      {action && <div className="ml-auto flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

/** Determinate when `pct` is a number, an indeterminate sweep when null. */
export function ProgressBar({ pct, label }: { pct: number | null; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct ?? undefined}
      className="h-1.5 w-full overflow-hidden rounded-[3px] bg-line"
    >
      {pct === null ? (
        <div className="rn-indeterminate h-full w-1/3 rounded-[3px] bg-acc" />
      ) : (
        <div className="h-full bg-acc transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
      )}
      <style>{`
        @keyframes rn-sweep { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }
        .rn-indeterminate { animation: rn-sweep 1.4s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .rn-indeterminate { animation: none; width: 100%; opacity: .45; } }
      `}</style>
    </div>
  );
}

/** Placeholder that holds the final layout's height while data loads. */
export function Skeleton({ className = "h-4 w-full" }: { className?: string }) {
  return <div aria-hidden className={`animate-pulse rounded-md bg-line/70 motion-reduce:animate-none ${className}`} />;
}

/** Shows children only after `delay` ms — so a fast response never flashes a loader. */
export function Delayed({ children, delay = 300 }: { children: ReactNode; delay?: number }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), delay);
    return () => clearTimeout(t);
  }, [delay]);
  return show ? <>{children}</> : null;
}

/** Empty state: says what is missing and offers the action that fills it. */
export function Empty({ title, detail, action }: { title: string; detail?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-5 py-8 text-center">
      <p className="text-xs font-semibold text-ink">{title}</p>
      {detail && <div className="max-w-md text-xs leading-[18px] text-ink2">{detail}</div>}
      {action && <div className="mt-1 flex justify-center gap-2">{action}</div>}
    </div>
  );
}

/* ───────────────────────────── dialogs ───────────────────────────── */

/** Lives in components/ui so every tool asks the same way (Cancel first and focused, the cost
 *  named, focus trapped and handed back); re-exported so the Settings pages keep importing it
 *  from here. */
export { ConfirmDialog } from "@/components/ui/ConfirmDialog";

/* ───────────────────────────── passphrase ───────────────────────────── */

const COMMON = new Set([
  "password", "password1", "passw0rd", "123456789", "1234567890", "qwertyuiop", "iloveyou", "letmein",
  "welcome1", "admin123", "ranknest", "ranknestai", "changeme", "sunshine", "football",
]);

/**
 * 0–4 strength estimate without a 800 KB dependency: length and character variety, with
 * repeats, sequences and very common choices pulled down. 3 ("Good") is the export floor.
 */
export function passphraseScore(p: string): 0 | 1 | 2 | 3 | 4 {
  if (!p) return 0;
  const lower = p.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(p)) return 0;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length;
  const words = p.trim().split(/[\s\-_.]+/).filter((w) => w.length >= 3).length;
  let bits = p.length * Math.log2(Math.max(10, [0, 26, 36, 62, 94][classes] || 26));
  if (/(.)\1\1/.test(p)) bits -= 10;
  if (/0123|1234|2345|3456|4567|5678|6789|abcd|qwer|asdf/i.test(p)) bits -= 12;
  if (words >= 4) bits += 12;
  if (p.length < 10) return bits > 40 ? 1 : 0;
  if (bits < 50) return 1;
  if (bits < 65) return 2;
  if (bits < 85) return 3;
  return 4;
}

export const PASSPHRASE_MIN_SCORE = 3;
const SCORE_LABEL = ["Too weak", "Weak", "Fair", "Good", "Strong"];

/**
 * Passphrase with a strength meter and (when `confirm`) a second field. There is no recovery
 * if it is lost, so creating one asks twice; unlocking a file asks once and shows no meter.
 * Reports `valid` = strong enough and both fields match (or just non-empty when unlocking).
 */
export function PassphraseField({
  value,
  onChange,
  onValidChange,
  mode,
  label = "Passphrase",
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  onValidChange?: (valid: boolean) => void;
  /** "create" = meter + confirm field; "unlock" = one field. */
  mode: "create" | "unlock";
  label?: string;
  autoFocus?: boolean;
}) {
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const id = useId();
  const score = passphraseScore(value);
  const matches = mode === "unlock" || (confirm.length > 0 && confirm === value);
  const valid = mode === "unlock" ? value.length > 0 : score >= PASSPHRASE_MIN_SCORE && matches;

  useEffect(() => {
    onValidChange?.(valid);
  }, [valid, onValidChange]);

  const strong = score >= PASSPHRASE_MIN_SCORE;

  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-[11px] leading-4 text-ink2">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={show ? "text" : "password"}
          value={value}
          autoFocus={autoFocus}
          autoComplete={mode === "create" ? "new-password" : "current-password"}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          className={`${INPUT_CLASS} pr-9`}
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? "Hide passphrase" : "Show passphrase"}
          title={show ? "Hide passphrase" : "Show passphrase"}
          className={EYE_BUTTON}
        >
          {show ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
        </button>
      </div>
      {mode === "create" && (
        <>
          <div className="flex items-center gap-3" aria-live="polite">
            <div className="flex flex-1 gap-1" aria-hidden>
              {[1, 2, 3, 4].map((n) => (
                <span key={n} className={`h-[5px] flex-1 rounded-[3px] ${score >= n && value ? (strong ? "bg-ok" : "bg-mid") : "bg-line2"}`} />
              ))}
            </div>
            <span className="w-16 text-right text-[11px] text-ink2">{value ? SCORE_LABEL[score] : ""}</span>
          </div>
          {value && score < PASSPHRASE_MIN_SCORE && (
            <p className="text-[11px] leading-4 text-ink2">
              Use at least 12 characters — four unrelated words works well. This file can unlock your keys.
            </p>
          )}
          <input
            type={show ? "text" : "password"}
            value={confirm}
            aria-label="Type the passphrase again"
            placeholder="Type it again"
            autoComplete="new-password"
            spellCheck={false}
            onChange={(e) => setConfirm(e.target.value)}
            className={INPUT_CLASS}
          />
          {confirm && !matches && (
            <p className="text-[11px] text-ink">
              <StatusMark tone="bad">The two passphrases don&apos;t match.</StatusMark>
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** The show/hide button inside a secret field. */
export const EYE_BUTTON =
  "absolute right-1 top-1 inline-flex size-6 items-center justify-center rounded text-ink2 hover:bg-line hover:text-ink focus-visible:outline-2 focus-visible:outline-acc";

/* ───────────────────────────── usage bar ───────────────────────────── */

export interface UsageSegment {
  id: string;
  label: string;
  bytes: number;
}

/**
 * A horizontal bar of the five biggest segments, with the rest as "Other", against `capacity` (free
 * space shows as the empty track). Under it, every segment with its size and share, biggest first,
 * so the bar always has its numbers. Clicking a segment or its row calls `onSelect(id)`.
 */
export function UsageBar({
  segments,
  capacity,
  format,
  onSelect,
  selected,
  label,
}: {
  segments: UsageSegment[];
  /** Total the bar represents; defaults to the sum of the segments. */
  capacity?: number;
  format: (bytes: number) => string;
  onSelect?: (id: string) => void;
  selected?: string | null;
  label: string;
}) {
  const sorted = [...segments].filter((s) => s.bytes > 0).sort((a, b) => b.bytes - a.bytes);
  const used = sorted.reduce((n, s) => n + s.bytes, 0);
  const total = Math.max(capacity ?? used, used, 1);
  const head = sorted.slice(0, PALETTE.length);
  const tail = sorted.slice(PALETTE.length);
  const colorOf = (i: number) => PALETTE[i] ?? OTHER;
  const share = (bytes: number) => {
    const pct = (bytes / total) * 100;
    return pct < 0.1 ? "<0.1%" : `${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%`;
  };

  return (
    <div>
      {/* The rows below do the same for the keyboard, so the bar's buttons stay out of the Tab order. */}
      <div className="flex h-4 w-full gap-0.5 overflow-hidden rounded-lg bg-line" role="group" aria-label={label}>
        {head.map((s, i) => (
          <button
            key={s.id}
            type="button"
            tabIndex={-1}
            aria-hidden
            disabled={!onSelect}
            title={`${s.label}: ${format(s.bytes)}, ${share(s.bytes)}`}
            onClick={() => onSelect?.(s.id)}
            className={`h-full min-w-[3px] transition-opacity enabled:cursor-pointer motion-reduce:transition-none ${selected && selected !== s.id ? "opacity-40" : ""}`}
            style={{ width: `${(s.bytes / total) * 100}%`, background: colorOf(i) }}
          />
        ))}
        {tail.length > 0 && (
          <span
            title={`Other: ${format(tail.reduce((n, s) => n + s.bytes, 0))} (${tail.map((s) => s.label).join(", ")})`}
            className={`h-full min-w-[3px] ${selected && !tail.some((s) => s.id === selected) ? "opacity-40" : ""}`}
            style={{ width: `${(tail.reduce((n, s) => n + s.bytes, 0) / total) * 100}%`, background: OTHER }}
          />
        )}
      </div>
      <ul className="mt-3 grid gap-x-3 gap-y-0.5 [grid-template-columns:repeat(auto-fill,minmax(min(260px,100%),1fr))]">
        {sorted.map((s, i) => {
          const inner = (
            <>
              <span className="size-[9px] shrink-0 rounded-sm" style={{ background: colorOf(i) }} aria-hidden />
              <span className="min-w-0 flex-1 truncate text-left text-ink">{s.label}</span>
              <span className="text-ink2">{format(s.bytes)}</span>
              <span className="w-10 text-right text-[11px] text-ink2">{share(s.bytes)}</span>
            </>
          );
          const row = "flex h-7 w-full items-center gap-2 rounded-md border px-2 text-xs";
          return (
            <li key={s.id} className="min-w-0" title={i < PALETTE.length ? s.label : `${s.label} (part of Other in the bar)`}>
              {onSelect ? (
                <button
                  type="button"
                  aria-pressed={selected === s.id}
                  onClick={() => onSelect(s.id)}
                  className={`${row} cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-acc ${
                    selected === s.id ? "border-acc bg-tint" : "border-transparent hover:bg-raise"
                  }`}
                >
                  {inner}
                </button>
              ) : (
                <span className={`${row} border-transparent`}>{inner}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Used / limit meter for quotas (Drive, Supabase). It says "Getting full" from 80% and "Almost full" from 95%. */
export function QuotaMeter({
  label,
  used,
  limit,
  format,
  warnAt = 80,
  dangerAt = 95,
  quiet = false,
}: {
  label: string;
  used: number;
  limit: number | null;
  format: (bytes: number) => string;
  /** Percent used where the bar changes. A local disk passes 90 / 97: a full-ish disk is normal. */
  warnAt?: number;
  dangerAt?: number;
  /** Leave out the words, where the page already says the same thing. */
  quiet?: boolean;
}) {
  const pct = limit ? Math.min(100, (used / limit) * 100) : null;
  const level = pct == null || pct < warnAt ? "ok" : pct >= dangerAt ? "bad" : "mid";
  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
        <span className="font-medium text-ink">{label}</span>
        <span className="text-[11px] text-ink2">
          {format(used)}
          {limit ? ` of ${format(limit)}, ${format(Math.max(0, limit - used))} left` : ""}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit ?? undefined}
        aria-valuenow={used}
        className="h-1.5 w-full overflow-hidden rounded-[3px] bg-line"
      >
        <div
          className={`h-full rounded-r-[3px] ${level === "bad" ? "bg-bad" : level === "mid" ? "bg-mid" : "bg-acc"}`}
          style={{ width: `${pct ?? 100}%`, opacity: pct == null ? 0.35 : 1 }}
        />
      </div>
      {level !== "ok" && !quiet && (
        <p className="mt-1.5 text-[11px] text-ink2">
          <StatusMark tone={level}>{level === "bad" ? "Almost full" : "Getting full"}</StatusMark>
        </p>
      )}
    </div>
  );
}

/* ───────────────────────────── formatting ───────────────────────────── */

/** "24 Sep 2026, 21:30" in the user's locale. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** "3 hours ago", "yesterday", falling back to the date. */
export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.round(s / 3600), "hour");
  if (s < 86400 * 14) return rtf.format(-Math.round(s / 86400), "day");
  return formatDateTime(iso);
}
