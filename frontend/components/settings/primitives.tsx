"use client";

import { useEffect, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { siteHost } from "@/lib/site-icons/host";

/**
 * The small building blocks the Settings pages are assembled from: the field look, labelled
 * fields, and the copy-to-clipboard widgets the Webhooks and Team pages use.
 */

/** Shared input styling — every text field on these pages uses exactly this. */
export const INPUT_CLASS = "rn-in";

/** Code inside a sentence. */
export const CODE = "rounded bg-raise px-1 font-mono text-[11px] text-ink";

export function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <label className="rn-label">
      <span className="flex min-h-4 items-center gap-1.5">{label}</span>
      {children}
    </label>
  );
}

/**
 * The address typed in a field, for its icon. It's empty while the user types, and comes back once
 * they pause for a second or leave the field (call `settle` on blur). Showing an icon can contact the
 * site, so this keeps the app from contacting a different one for every letter.
 */
export function useTypedSite(value: string): { site: string; settle: () => void } {
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), 1000);
    return () => clearTimeout(t);
  }, [value]);
  return { site: settled === value ? value : "", settle: () => setSettled(value) };
}

/** A field that can hold a web address: its site's icon shows inside, under useTypedSite's rule. */
export function SiteInput({
  value,
  ready = true,
  className = "",
  onBlur,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value"> & {
  value: string;
  /** False while the field's own check says what's typed isn't a complete address. */
  ready?: boolean;
}) {
  const { site, settle } = useTypedSite(value);
  const show = ready && !!siteHost(site);
  return (
    <span className="relative block">
      {show && (
        // A holder of its own, because the icon sets its own position.
        <span className="pointer-events-none absolute left-2.5 top-[9px] flex">
          <SiteIcon site={site} size={14} />
        </span>
      )}
      <input
        {...rest}
        value={value}
        onBlur={(e) => {
          settle();
          onBlur?.(e);
        }}
        className={`${INPUT_CLASS} ${show ? "pl-8" : ""} ${className}`}
      />
    </span>
  );
}

/** `what` names the button for screen readers: "Copy the endpoint URL". */
export function CopyButton({ value, what }: { value: string; what?: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  return (
    <button type="button" onClick={copy} aria-label={copied ? "Copied" : what} className="rn-btn rn-btn-sm">
      {copied ? <Check className="text-acc-ink" aria-hidden /> : <Copy aria-hidden />}
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

/** Numbered lines of code under their name, with a copy button. Selecting the text leaves the numbers out. */
export function CodeBlock({
  label,
  value,
  copyLabel,
  scroll = false,
}: {
  label: ReactNode;
  value: string;
  copyLabel?: string;
  /** Long code scrolls in a box of its own. */
  scroll?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-ink">{label}</h4>
        <CopyButton value={value} what={copyLabel} />
      </div>
      <pre
        tabIndex={0}
        className={`overflow-auto rounded-md border border-line bg-panel py-2.5 font-mono text-xs leading-5 text-ink focus-visible:outline-2 focus-visible:outline-acc ${scroll ? "max-h-64" : ""}`}
      >
        <code>
          {value.split("\n").map((line, i) => (
            <span key={i} className="flex w-max min-w-full pr-4">
              <span aria-hidden className="w-10 shrink-0 select-none pr-3 text-right text-ink3">
                {i + 1}
              </span>
              <span className="whitespace-pre">{line || " "}</span>
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}

/**
 * Single-line, copyable value (endpoint URLs). `site` is its address, for the icon: only pass a real
 * one, never a placeholder, because showing an icon can contact that site.
 */
export function CopyRow({ label, value, site, copyLabel }: { label: string; value: string; site?: string; copyLabel?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <h4 className="text-xs font-semibold text-ink">{label}</h4>
      <div className="flex items-center gap-2 rounded-md bg-raise py-1.5 pl-2.5 pr-1.5">
        <SiteIcon site={site} size={14} />
        <code className="min-w-0 flex-1 font-mono text-xs text-ink [overflow-wrap:anywhere]">{value}</code>
        <CopyButton value={value} what={copyLabel} />
      </div>
    </div>
  );
}
