"use client";

/**
 * Replying to one of the business's own reviews, inside its card: "Reply on Google", "Draft a reply with AI", and
 * the draft itself (editable, Regenerate, Copy, "Copy and open on Google", "Mark as replied", Discard).
 *
 * Posting is the owner's: Google's API for replies is only for projects that Google has approved, so the
 * draft is copied and the review's page on Google opens, where the owner pastes it and posts as the business. The
 * AI's words are only ever plain text in a text box.
 */

import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, RefreshCw, Sparkles } from "lucide-react";
import { openOutside } from "@/components/settings/plans/browser";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { ReplyDraft, ReplyWriter, Review } from "@/lib/local/reviews/types";
import { Button, FOCUS, Spinner } from "../ui";

/** What the page hands every card of its own business: the drafts, who writes them, and what each button does. */
export interface ReplyKit {
  /** Where "Reply on Google" goes for a review. */
  urlOf(review: Review): string | null;
  draftOf(review: Review): ReplyDraft | null;
  busy: ReadonlySet<string>;
  problems: Readonly<Record<string, string>>;
  writer: ReplyWriter | null;
  write(review: Review): void;
  save(review: Review, text: string): void;
  replied(review: Review, on: boolean): void;
  discard(review: Review): void;
}

/** Copies text: the clipboard where allowed, else a hidden field (older webviews). */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    const ok = document.execCommand("copy");
    field.remove();
    return ok;
  }
}

/** The badge under the stars: drafted, or marked as replied until Google's own answer comes in a pull. */
export function ReplyState({ review, kit }: { review: Review; kit: ReplyKit }) {
  if (review.reply) return null;
  const draft = kit.draftOf(review);
  if (draft?.repliedAt) return <StatusMark tone="ok">Marked as replied</StatusMark>;
  if (draft?.text) return <StatusMark tone="mid">Reply drafted</StatusMark>;
  return null;
}

export function ReplyBox({ review, kit }: { review: Review; kit: ReplyKit }) {
  const draft = kit.draftOf(review);
  const busy = kit.busy.has(review.id);
  const problem = kit.problems[review.id] ?? null;
  const url = kit.urlOf(review);
  const [text, setText] = useState(draft?.text ?? "");
  const [copied, setCopied] = useState<"copy" | "open" | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  // A new draft from the AI (or a reload) replaces what's in the box.
  const version = `${draft?.at ?? ""}|${draft?.text ?? ""}`;
  useEffect(() => {
    setText(version.slice(version.indexOf("|") + 1));
  }, [version]);

  const saveIfChanged = () => {
    if (draft && text !== draft.text) kit.save(review, text);
  };
  const copy = async (open: boolean) => {
    saveIfChanged();
    // Both start inside the click, so neither is blocked as a pop-up or a clipboard write without a gesture.
    const copying = copyText(text);
    if (open && url) openOutside(url);
    if (await copying) {
      setCopied(open ? "open" : "copy");
      setTimeout(() => setCopied(null), 2500);
    }
  };

  const linkLabel = review.reply ? "Open on Google" : "Reply on Google";
  const hasDraft = !!draft?.text;
  return (
    <div className="flex flex-col gap-2">
      {hasDraft && !review.reply && (
        <div className="flex flex-col gap-2 rounded-md border border-line2 bg-sunk p-2">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-ink2">Your reply (a draft: check it before posting)</span>
            <textarea
              ref={field}
              className="rn-in max-h-[260px] min-h-[104px] resize-y leading-[18px] [field-sizing:content]"
              value={text}
              maxLength={4000}
              onChange={(e) => setText(e.target.value)}
              onBlur={saveIfChanged}
              disabled={busy}
            />
          </label>
          <p className="text-[11px] leading-4 text-ink2">{draft.edited ? "Edited by you." : draft.model ? `Written by ${draft.model}.` : ""} Copy it, then paste it as the reply on Google, signed in as the business.</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="primary" onClick={() => void copy(true)} disabled={busy || !text.trim() || !url}>
              <ExternalLink className="size-3.5" aria-hidden /> {copied === "open" ? "Copied, opening…" : "Copy and open on Google"}
            </Button>
            <Button size="sm" onClick={() => void copy(false)} disabled={busy || !text.trim()}>
              <Copy className="size-3.5" aria-hidden /> {copied === "copy" ? "Copied" : "Copy"}
            </Button>
            <Button size="sm" onClick={() => kit.write(review)} disabled={busy || !kit.writer} title="Writes a new draft in place of this one">
              {busy ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" aria-hidden />} Regenerate
            </Button>
            <Button size="sm" variant="quiet" onClick={() => kit.replied(review, !draft.repliedAt)} aria-pressed={!!draft.repliedAt}>
              {draft.repliedAt ? "Not replied yet" : "Mark as replied"}
            </Button>
            <Button size="sm" variant="quiet" onClick={() => kit.discard(review)} disabled={busy}>
              Discard
            </Button>
          </div>
        </div>
      )}
      {problem && (
        <p role="alert" className="text-[11px] leading-4 text-bad [overflow-wrap:anywhere]">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {url && (
          <a href={url} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1 rounded-sm text-[11px] font-medium text-acc-ink hover:underline ${FOCUS}`}>
            <SiteIcon site="google.com" size={12} /> {linkLabel} <ExternalLink className="size-3" aria-hidden />
          </a>
        )}
        {!review.reply && !hasDraft && (
          <button
            type="button"
            onClick={() => kit.write(review)}
            disabled={busy || !kit.writer}
            title={kit.writer?.line ?? "Set up an AI provider in Settings → AI first"}
            className={`inline-flex items-center gap-1 rounded-sm text-[11px] font-medium text-acc-ink hover:underline disabled:text-ink3 disabled:no-underline ${FOCUS}`}
          >
            {busy ? <Spinner className="size-3" /> : <Sparkles className="size-3" aria-hidden />} {busy ? "Writing a draft…" : "Draft a reply with AI"}
          </button>
        )}
        {!review.reply && !hasDraft && draft?.repliedAt && (
          <button type="button" onClick={() => kit.replied(review, false)} className={`rounded-sm text-[11px] text-ink2 hover:text-ink ${FOCUS}`}>
            Not replied yet
          </button>
        )}
        {!review.reply && !hasDraft && !draft?.repliedAt && (
          <button type="button" onClick={() => kit.replied(review, true)} className={`rounded-sm text-[11px] text-ink2 hover:text-ink ${FOCUS}`}>
            Mark as replied
          </button>
        )}
      </div>
    </div>
  );
}
