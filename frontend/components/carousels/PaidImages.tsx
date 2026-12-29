"use client";

import { useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import type { WaitingImage } from "@/lib/ai/paid-images";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { StatusMark } from "@/components/v2/StatusMark";
import { NOT_PAINTING, onPainting, paintingOf, type KeptFailure, type Painting } from "./painting";
import { Notice } from "./parts";

/**
 * What Carousels and Thumb AI show when a paid image needs a person: images that are paid for but not
 * saved, requests that may have been charged for, and the question before paying again.
 *
 * Saving is free and never asks. Anything that could cost money or lose something asks first, about that
 * one thing. Opening a page only shows these.
 */

/** How a carousel's painting is going. */
export function usePainting(id: string): Painting {
  const subscribe = useCallback((go: () => void) => onPainting(id, go), [id]);
  return useSyncExternalStore(subscribe, () => paintingOf(id), () => NOT_PAINTING);
}

export interface WaitingItem extends Pick<WaitingImage, "token" | "state" | "message"> {
  /** Which slide it's for. */
  where?: string;
}

type Ask = { item: WaitingItem; what: "delete" } | { item: WaitingItem; what: "replace"; current: string };

/**
 * The list goes with the page's other messages, and the dialog at page level. `onSave` and `onDelete`
 * answer null when it worked. They never pay for anything.
 */
export function useWaitingImages({
  items,
  onSave,
  onDelete,
}: {
  items: readonly WaitingItem[];
  onSave: (token: string, replace?: string) => Promise<KeptFailure>;
  onDelete: (token: string) => Promise<KeptFailure>;
}): { list: ReactNode; dialog: ReactNode } {
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ token: string; message: string } | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);

  async function run(item: WaitingItem, work: Promise<KeptFailure>) {
    setBusy(item.token);
    setFailed(null);
    const failure = await work.catch((): KeptFailure => ({ message: "That didn't work. Nothing was paid for. Try again." }));
    setBusy(null);
    if (failure?.current) setAsk({ item, what: "replace", current: failure.current });
    else setAsk(null);
    if (failure && !failure.current) setFailed({ token: item.token, message: failure.message });
  }

  const list = items.length > 0 && (
    <Notice className="shrink-0">
      <ul aria-label="Paid images that need you" className="flex max-h-40 flex-col gap-2.5 overflow-y-auto">
        {items.map((item) => (
          <li key={item.token} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <div className="flex min-w-52 flex-1 flex-col gap-1">
              <StatusMark tone={item.state === "kept" ? "mid" : "bad"} wrap>
                {item.where ? `${item.where}: ${item.message}` : item.message}
              </StatusMark>
              {failed?.token === item.token && <p role="alert">{failed.message}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {item.state === "kept" && (
                <button type="button" onClick={() => void run(item, onSave(item.token))} disabled={busy !== null} className="rn-btn rn-btn-sm rn-btn-pri">
                  {busy === item.token ? "Saving…" : "Save it for free"}
                </button>
              )}
              <button type="button" onClick={() => setAsk({ item, what: "delete" })} disabled={busy !== null} className="rn-btn rn-btn-quiet rn-btn-sm">
                {item.state === "kept" ? "Delete" : "Clear warning"}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </Notice>
  );

  const kept = ask?.item.state === "kept";
  const dialog = ask && (
    <ConfirmDialog
      key={`${ask.what}-${ask.item.token}`}
      title={ask.what === "replace" ? "Replace the newer image?" : kept ? "Delete this paid image?" : "Clear this warning?"}
      detail={
        ask.what === "replace"
          ? "This slide has been given another image since this one was asked for. Saving this one replaces it. It's free."
          : kept
            ? "You've already paid for it. Once it's deleted, it can't be recovered."
            : `${ask.item.message} Once this is cleared, RanknestAI won't warn you about it before making this image again.`
      }
      confirmLabel={ask.what === "replace" ? "Replace it" : kept ? "Delete image" : "Clear warning"}
      tone={ask.what === "replace" || kept ? "danger" : "primary"}
      busy={busy !== null}
      onConfirm={() => void run(ask.item, ask.what === "replace" ? onSave(ask.item.token, ask.current) : onDelete(ask.item.token))}
      onCancel={() => setAsk(null)}
    />
  );

  return { list, dialog };
}

/** Asked before paying again when an earlier request may have been charged for, or its image was lost. */
export function SecondCharge({ certain, message, onAnswer }: { certain: boolean; message: string; onAnswer: (yes: boolean) => void }) {
  return (
    <ConfirmDialog
      title={certain ? "Pay for this image again?" : "This could be a second charge"}
      detail={message}
      confirmLabel={certain ? "Make it again" : "Try again anyway"}
      tone="primary"
      onConfirm={() => onAnswer(true)}
      onCancel={() => onAnswer(false)}
    />
  );
}
