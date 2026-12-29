"use client";

import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import { INPUT_CLASS, SiteInput } from "../primitives";
import { EYE_BUTTON } from "../ui";

/**
 * A labelled text field with its hint and its error under it, wired for screen readers
 * (aria-describedby / aria-invalid). Secrets get a show/hide toggle; nothing here stores
 * a value anywhere but component state.
 */
export function TextField({
  label,
  hint,
  error,
  secret,
  site,
  className = "",
  ...input
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  /** Masked, with a Show button; also turns off autocomplete and spellcheck. */
  secret?: boolean;
  /** It holds a web address, so its site's icon shows once `site` says the address is complete. */
  site?: boolean;
  className?: string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "className">) {
  const id = useId();
  const [show, setShow] = useState(false);
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const shared = {
    id,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": [errId, hintId].filter(Boolean).join(" ") || undefined,
  } as const;
  const edge = error ? "!border-bad" : "";
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-[11px] leading-4 text-ink2">
        {label}
      </label>
      <div className="relative">
        {site !== undefined ? (
          <SiteInput {...shared} {...input} value={String(input.value ?? "")} ready={site} className={edge} />
        ) : (
          <input
            {...shared}
            {...input}
            type={secret ? (show ? "text" : "password") : input.type}
            autoComplete={secret ? (input.autoComplete ?? "off") : input.autoComplete}
            spellCheck={secret ? false : input.spellCheck}
            className={`${INPUT_CLASS} ${secret ? "pr-9" : ""} ${edge}`}
          />
        )}
        {secret && (
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
            title={show ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
            className={EYE_BUTTON}
          >
            {show ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
          </button>
        )}
      </div>
      {error && (
        <p id={errId} className="mt-1.5 text-[11px] leading-4 text-ink">
          <StatusMark tone="bad" wrap>
            {error}
          </StatusMark>
        </p>
      )}
      {hint && (
        <p id={hintId} className="mt-1.5 text-[11px] leading-4 text-ink2">
          {hint}
        </p>
      )}
    </div>
  );
}
