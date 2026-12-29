"use client";

import { useId } from "react";
import { AtSign, Coins, Database, ImagePlus, LoaderCircle, SearchCheck, Sparkles, type LucideIcon } from "lucide-react";
import { SiteText } from "@/components/v2/SiteIcon";
import type { RunConfirm, SpendKind } from "@/lib/ai/agent/protocol";
import { SPEND_WORDS } from "./runState";
import { CHAT_CARD } from "./tone";

/**
 * The card a run stops at before it spends: what it
 * wants to do, what that costs in plain words, and Approve or Skip. It is shown for every spend,
 * every time — there is no "don't ask again" — in AI chat, the Dock and X Master's chat.
 *
 * `busy` while an answer is on its way (both buttons off, a polite "Sending" line), `error` when it
 * did not arrive (the buttons work again). AI chat answers optimistically and passes neither.
 *
 * A model can choose the words, so its site icons are only ones the app already has (`untrusted`).
 */

/** The icon of each kind of spend (the approval card that doubles as a spend's shows the same). */
export const SPEND_ICON: Record<SpendKind, LucideIcon> = {
  dataforseo: Coins,
  ai: Sparkles,
  image: ImagePlus,
  quota: SearchCheck,
  x: AtSign,
  embeddings: Database,
};

export function ConfirmCard({
  confirm,
  onAnswer,
  busy = false,
  error = null,
}: {
  confirm: RunConfirm;
  onAnswer: (approve: boolean) => void;
  busy?: boolean;
  error?: string | null;
}) {
  const titleId = useId();
  const costId = useId();
  const Icon = SPEND_ICON[confirm.spend] ?? Coins;
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      aria-describedby={costId}
      data-waiting-card={confirm.id}
      className={`${CHAT_CARD} overflow-hidden bg-sunk text-[13px] leading-5 text-ink`}
    >
      <div className="flex items-start gap-3 p-4">
        <span className="flex size-[34px] shrink-0 items-center justify-center rounded-[9px] bg-raise">
          <Icon className="size-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p id={titleId} className="text-[14px] font-semibold [overflow-wrap:anywhere]">
            <SiteText untrusted>{confirm.title}</SiteText>
          </p>
          {confirm.detail && (
            <p className="mt-[3px] text-ink2 [overflow-wrap:anywhere]">
              <SiteText untrusted>{confirm.detail}</SiteText>
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t border-line px-4 py-3">
        <SpendCost spend={confirm.spend} id={costId} className="min-w-0 flex-[1_1_240px]" />
        <div className="ml-auto flex items-center gap-2">
          <button type="button" disabled={busy} onClick={() => onAnswer(false)} className="rn-btn rn-btn-lg">
            Skip
          </button>
          <button type="button" disabled={busy} onClick={() => onAnswer(true)} className="rn-btn rn-btn-lg rn-btn-pri">
            Approve
          </button>
        </div>
        {busy && (
          <span role="status" className="inline-flex basis-full items-center gap-1.5 text-xs text-ink2">
            <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> Sending your answer…
          </span>
        )}
        {error && (
          <p role="alert" className="basis-full font-medium text-danger">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * What a spend costs and who pays, in the words every spend card says. A choice card that is also
 * a spend's approval (an outline approved before the piece is written) shows this same line.
 */
export function SpendCost({ spend, id, className = "" }: { spend: SpendKind; id?: string; className?: string }) {
  const words = SPEND_WORDS[spend] ?? SPEND_WORDS.dataforseo;
  return (
    <p id={id} className={`text-xs leading-[18px] text-ink2 [&>span]:text-ink ${className}`}>
      <span className="font-bold">{words.short}.</span> {words.cost} It runs only if you approve.
    </p>
  );
}
