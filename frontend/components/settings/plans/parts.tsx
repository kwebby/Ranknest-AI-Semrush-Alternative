"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import { INPUT_CLASS } from "../primitives";
import { Button, Delayed, Skeleton } from "../ui";
import { copyText } from "./browser";
import type { BadgeTone, ModelOption } from "./logic";

/**
 * Small pieces of the "Where AI runs" card, in the Settings kit's vocabulary (ui.tsx): the same
 * buttons and fields, Note for anything that needs saying, Skeleton for loading. No product logos.
 */

/** A problem has a coloured edge as well as its words ("Not signed in"). */
const PILL: Record<BadgeTone, string> = {
  success: "border-acc text-ink",
  neutral: "",
  outline: "",
  danger: "border-bad text-ink",
};

export function Pill({ tone, children }: { tone: BadgeTone; children: ReactNode }) {
  return <span className={`rn-tag shrink-0 ${PILL[tone]}`}>{children}</span>;
}

/**
 * One source in the radio group. The head (radio, name, state, description) is the label; the
 * body holds the source's own controls and is never inside the label, so its buttons stay buttons.
 */
export function SourceOption({
  name,
  value,
  label,
  checked,
  inUse,
  beta,
  badge,
  description,
  onChoose,
  disabled,
  children,
}: {
  name: string;
  value: string;
  label: string;
  checked: boolean;
  /** AI runs here now (shown when another option is only being set up). */
  inUse: boolean;
  beta?: boolean;
  badge: { label: string; tone: BadgeTone };
  description: ReactNode;
  onChoose: () => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div
      data-ai-source={value}
      className={`rounded-lg border transition-colors motion-reduce:transition-none ${
        checked ? "border-acc bg-raise" : "border-line bg-sunk"
      }`}
    >
      <label className={`flex items-start gap-2 px-3.5 py-3 ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
        <input
          type="radio"
          name={name}
          value={value}
          checked={checked}
          disabled={disabled}
          onChange={onChoose}
          aria-labelledby={`${id}-name`}
          aria-describedby={`${id}-state ${id}-desc`}
          className="mt-0.5 size-3.5 shrink-0 accent-acc focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span id={`${id}-name`} className="text-xs font-semibold text-ink">
              {label}
            </span>
            {beta && <Pill tone="outline">Beta</Pill>}
            <span id={`${id}-state`}>
              <Pill tone={badge.tone}>{badge.label}</Pill>
            </span>
            {inUse && <Pill tone="success">In use</Pill>}
          </span>
          <span id={`${id}-desc`} className="mt-0.5 block text-[11px] leading-4 text-ink2">
            {description}
          </span>
        </span>
      </label>
      {children && <div className="space-y-2.5 pb-3.5 pl-9 pr-3.5 empty:hidden">{children}</div>}
    </div>
  );
}

/**
 * Keeps keyboard focus in a plan's body when the control that had it goes away. A face swap
 * (signed out → waiting for the browser → signed in) unmounts that control, and a busy button is
 * disabled, and either drops focus to <body> — for a keyboard or screen-reader member, back to the
 * top of the page. When `key` changes (pass the face and the busy action) and focus fell to <body>
 * while the user was working in this body, it goes back to the same control if it is still there
 * (`data-focus-key`), else to the new face's main control (`data-autofocus`), else to its first
 * model picker or button. Focus the user moved elsewhere, or a click outside, is never taken back.
 */
export function useFocusRescue<T extends HTMLElement>(key: string) {
  const ref = useRef<T | null>(null);
  const inside = useRef(false);
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const el = ref.current;
      const target = e.target instanceof Element ? e.target : null;
      if (el && target && el.contains(target)) {
        inside.current = true;
        lastKey.current = target.closest("[data-focus-key]")?.getAttribute("data-focus-key") ?? null;
      } else if (target && target !== document.body) {
        inside.current = false;
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const el = ref.current;
      if (!el || !(e.target instanceof Node) || !el.contains(e.target)) inside.current = false;
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el || !inside.current) return;
    const now = document.activeElement;
    if (now && now !== document.body && now !== document.documentElement) return;
    const usable = (selector: string) =>
      Array.from(el.querySelectorAll<HTMLElement>(selector)).find(
        (n) => !(n as HTMLButtonElement).disabled && n.getAttribute("aria-hidden") !== "true",
      );
    const keyed = lastKey.current ? usable(`[data-focus-key="${lastKey.current.replace(/"/g, "")}"]`) : undefined;
    (keyed ?? usable("[data-autofocus]") ?? usable("select") ?? usable("button, a[href], input"))?.focus();
  }, [key]);
  return ref;
}

/** A one-line wait, shown only after 300 ms so a quick answer never flashes it. */
export function Waiting({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-center gap-2 text-xs text-ink">
      <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-acc/60 motion-reduce:animate-none" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-acc" />
      </span>
      <span>{children}</span>
    </div>
  );
}

/** Placeholder lines that hold a body's height while its status is read. */
export function BodySkeleton() {
  return (
    <Delayed>
      <div className="space-y-2" aria-hidden>
        <Skeleton className="h-3.5 w-2/3" />
        <Skeleton className="h-7 w-48" />
      </div>
    </Delayed>
  );
}

/**
 * Copy a link or a code; says "Copied" in place for two seconds, or why it couldn't. `main` marks it
 * as its face's main control, where focus goes when the face appears (useFocusRescue).
 */
export function CopyAction({ text, what, main = false }: { text: string; what: "link" | "code"; main?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        size="sm"
        data-autofocus={main ? true : undefined}
        onClick={() => void copyText(text).then((ok) => setState(ok ? "copied" : "failed"))}
      >
        {state === "copied" ? <Check className="text-acc-ink" aria-hidden /> : <Copy aria-hidden />}
        {what === "link" ? "Copy link" : "Copy code"}
      </Button>
      <span role="status" className="text-[11px] text-ink2">
        {state === "copied"
          ? `${what === "link" ? "Link" : "Code"} copied`
          : state === "failed"
            ? `Couldn't copy — select the ${what} instead`
            : ""}
      </span>
    </span>
  );
}

/** A plan's model: a plain select (standard control), with an optional refresh. */
export function ModelSelect({
  label,
  value,
  options,
  onChange,
  disabled,
  onRefresh,
  refreshing,
}: {
  label: string;
  value: string;
  options: ModelOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="text-xs text-ink2">
        Model
      </label>
      <select
        id={id}
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={`${INPUT_CLASS} w-auto min-w-0 max-w-xs flex-1 basis-48`}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {onRefresh && (
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label="Read your plan's model list again"
          title="Read your plan's model list again"
          className="rn-btn rn-btn-quiet rn-btn-icon"
        >
          <RefreshCw className={`${refreshing ? "animate-spin motion-reduce:animate-none" : ""}`} aria-hidden />
        </button>
      )}
    </div>
  );
}
