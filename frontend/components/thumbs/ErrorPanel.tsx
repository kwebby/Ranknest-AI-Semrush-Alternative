"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ChevronDown, Copy } from "lucide-react";
import { FOCUS } from "@/components/carousels/parts";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";

/**
 * What actually went wrong, in full.
 *
 * Generation here fails for reasons the user can usually fix — a dead API key, no credit, a
 * refused prompt, a model that cannot do the requested aspect ratio — but only if they can
 * READ the reason. Show a 200-character slice of the upstream body without the model, provider
 * and HTTP status, and "OpenRouter 401: User not found" reaches someone with no indication that
 * it means their key.
 *
 * So: headline in plain English, the exact upstream text kept whole underneath, and a copy
 * button, because the next thing anyone does with an error is paste it somewhere.
 */
export interface GenerationError {
  /** One-line summary already made human-readable upstream. */
  detail?: string;
  /** Every per-variation failure, untruncated. */
  errors?: string[];
  provider?: string;
  model?: string;
  /** Actionable next step, when we know one. */
  note?: string;
  /** What it's called, when nothing failed. */
  title?: string;
  /** Another thumbnail to open, such as the one that's already being made. */
  href?: string;
}

export function ErrorPanel({ error, onDismiss }: { error: GenerationError; onDismiss?: () => void }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const lines = error.errors?.length ? error.errors : error.detail ? [error.detail] : [];
  const full = [
    error.model ? `model: ${error.model}` : null,
    error.provider ? `provider: ${error.provider}` : null,
    ...lines,
  ]
    .filter(Boolean)
    .join("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(full);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard can be blocked; the text is on screen either way */
    }
  };

  // A missing or refused key is the one thing Settings can fix.
  const aboutKey = /api key|api_key|\b401\b/i.test([error.note, ...lines].join(" "));

  return (
    <section role="alert" aria-label={error.title ?? "Generation failed"} className="flex flex-col gap-2 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs text-ink">
      <StatusMark tone={error.title ? "mid" : "bad"} className="font-medium">
        {error.title ?? "Generation failed"}
      </StatusMark>
      {error.note && <p>{error.note}</p>}
      {(error.model || error.provider) && (
        <p className="flex items-center gap-1.5 text-ink2">
          <SiteIcon site={error.provider === "openrouter" ? "openrouter.ai" : "openai.com"} size={14} />
          {error.provider === "openrouter" ? "OpenRouter" : "OpenAI"}
          {error.model ? ` · ${error.model}` : ""}
        </p>
      )}

      {lines.length > 0 && <p className="text-ink2 [overflow-wrap:anywhere]">{lines[0]}</p>}
      {open && lines.length > 1 && (
        <ul className="flex flex-col gap-1.5">
          {lines.slice(1).map((l, i) => (
            <li key={i} className="rounded-md border border-line bg-panel px-2.5 py-1.5 text-ink2 [overflow-wrap:anywhere]">
              {l}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {error.href && (
          <Link href={error.href} className="rn-btn rn-btn-sm">
            Open it
          </Link>
        )}
        {aboutKey && (
          <Link href="/settings/keys" className="rn-btn rn-btn-sm">
            API keys &amp; models
          </Link>
        )}
        {lines.length > 1 && (
          <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`rn-btn rn-btn-quiet rn-btn-sm ${FOCUS}`}>
            <ChevronDown aria-hidden className={open ? "rotate-180" : ""} />
            {open ? "Hide" : `Show all ${lines.length} failures`}
          </button>
        )}
        <button type="button" onClick={() => void copy()} className="rn-btn rn-btn-quiet rn-btn-sm">
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          <span aria-live="polite">{copied ? "Copied" : "Copy details"}</span>
        </button>
        {onDismiss && (
          <button type="button" onClick={onDismiss} className="rn-btn rn-btn-quiet rn-btn-sm">
            Dismiss
          </button>
        )}
      </div>
    </section>
  );
}
