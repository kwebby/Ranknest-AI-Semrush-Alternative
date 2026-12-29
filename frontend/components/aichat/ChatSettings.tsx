"use client";

import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import Link from "next/link";
import { RotateCcw, X } from "lucide-react";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/ai/chat";
import { SPEED_WORDS, TEXT_SPEEDS } from "./answerText";
import { AVATARS, AssistantAvatar } from "./avatars";
import { setTextSpeed, useTextSpeed } from "./ChatAnswer";
import { ModelPicker } from "./ModelPicker";
import { TEXT_BUTTON } from "./tone";
import { brainName, type ChatModel, type MemoryState } from "./types";

/**
 * Chat settings: default model, text speed, system prompt, avatar and the memory panel. The dialog
 * keeps the focus inside, closes with Escape, and gives the focus back.
 *
 * Memory is the user's Brain for the selected property — each property has its own. It only
 * needs the local database; an embeddings key adds semantic recall on top, so the panel says
 * what the key would add instead of calling memory "not configured" without one.
 */

/**
 * The default prompt is the server's (lib/ai/chat.ts), re-exported for "Reset to default". It
 * used to be a second copy here: the day the two drifted, every send would have carried the old
 * text as the user's own prompt (ChatRunProvider sends one only when it differs).
 */
export { DEFAULT_SYSTEM_PROMPT };

interface Props {
  onClose: () => void;
  systemPrompt: string;
  onSystemPrompt: (value: string) => void;
  avatar: string;
  onAvatar: (id: string) => void;
  model: string;
  models: ChatModel[];
  modelsLoading: boolean;
  onModel: (id: string) => void;
  onRefreshModels: () => void;
  memory: MemoryState;
}

export function ChatSettings({ open, ...props }: Props & { open: boolean }) {
  return open ? <SettingsDialog {...props} /> : null;
}

function SettingsDialog({ onClose, systemPrompt, onSystemPrompt, avatar, onAvatar, model, models, modelsLoading, onModel, onRefreshModels, memory }: Props) {
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const speed = useTextSpeed();

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.querySelector<HTMLElement>("button")?.focus();
    return () => {
      if (before?.isConnected) before.focus();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !dialog.current) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), textarea:not([disabled]), [tabindex="0"]')];
    const first = items[0];
    const last = items[items.length - 1];
    const on = document.activeElement;
    if (e.shiftKey ? on === first || on === dialog.current : on === last) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  };

  const heading = "text-xs font-semibold text-ink";
  const note = "text-[11px] leading-4 text-ink2";
  return (
    <div className="rn-scrim z-[60] flex items-center justify-center p-6" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="rn-dialog flex max-h-full w-[560px] max-w-full flex-col overflow-hidden focus:outline-none"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-line py-2 pr-2 pl-4">
          <h2 id={`${id}-title`} className="flex-1 text-[14px] leading-5 font-semibold">
            Chat settings
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" title="Close (Esc)" className="rn-btn rn-btn-quiet rn-btn-icon">
            <X aria-hidden />
          </button>
        </div>

        <div className="flex min-h-0 flex-col gap-6 overflow-y-auto px-4 pt-4 pb-6">
          <section className="flex flex-col items-start gap-2">
            <h3 className={heading}>Default model</h3>
            <ModelPicker model={model} models={models} loading={modelsLoading} onChange={onModel} onRefresh={onRefreshModels} />
            <p className={note}>Live from your provider. Saved in Settings → API Keys; the message box can override it per chat.</p>
          </section>

          <section className="flex flex-col items-start gap-2">
            <h3 className={heading}>Text speed</h3>
            <Segmented label="Text speed" options={TEXT_SPEEDS.map((value) => ({ value, label: SPEED_WORDS[value].label }))} value={speed} onChange={setTextSpeed} />
            <p className={note}>
              This only changes how answers appear on screen. The work takes the same time and costs the same. If your computer is set to
              reduce motion, answers appear straight away.
            </p>
          </section>

          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`${id}-prompt`} className={heading}>
                System prompt
              </label>
              <button type="button" onClick={() => onSystemPrompt(DEFAULT_SYSTEM_PROMPT)} disabled={systemPrompt === DEFAULT_SYSTEM_PROMPT} className="rn-btn rn-btn-quiet rn-btn-sm">
                <RotateCcw aria-hidden /> Reset to default
              </button>
            </div>
            <textarea id={`${id}-prompt`} value={systemPrompt} onChange={(e) => onSystemPrompt(e.target.value)} rows={6} className="rn-in resize-y text-[13px] leading-5" />
          </section>

          <section className="flex flex-col gap-2">
            <h3 id={`${id}-avatar`} className={heading}>
              Assistant avatar
            </h3>
            <div role="group" aria-labelledby={`${id}-avatar`} className="flex flex-wrap gap-1.5">
              {AVATARS.map((a) => (
                <button key={a.id} type="button" aria-pressed={avatar === a.id} onClick={() => onAvatar(a.id)} className="rn-chip h-[34px] pl-[7px]">
                  <AssistantAvatar avatar={a.id} model={model} size={20} />
                  {a.label}
                </button>
              ))}
            </div>
            <p className={note}>Pick a RanknestAI mark, or “Match model” to mirror the active model&apos;s brand.</p>
          </section>

          <section className="flex flex-col gap-2">
            <h3 className={heading}>Memory — your Brain</h3>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <span className="flex min-w-0 items-center gap-1.5 font-medium">
                <SiteIcon site={memory.brainLabel} size={16} untrusted />
                <span className="truncate">
                  {memory.brainLabel === "General" ? "General Brain" : brainName(memory.brainLabel).replace(/^this/, "This")}
                </span>
              </span>
              <StatusMark tone={memory.configured ? "ok" : "off"} className="text-ink2">
                {memory.configured ? `${memory.count.toLocaleString()} remembered` : "offline"}
              </StatusMark>
              <Link href="/brain" onClick={onClose} className={`ml-auto ${TEXT_BUTTON}`}>
                Open Brain
              </Link>
            </div>
            <p className={note}>
              {memory.configured
                ? "Everything you do for this property — research, audits, chats, X drafts, reports — is remembered here, and the assistant can look through it. Each property has its own Brain; switch property to switch memory."
                : "The local database isn't running, so nothing can be remembered right now."}
            </p>
            {memory.configured && !memory.embeddingsConfigured && (
              <p className={note}>
                Works without an embeddings key. Adding one in Settings → API Keys lets it also find things by meaning, not just by words.
              </p>
            )}
            {!memory.postgres && (
              <p className={note}>
                Postgres is offline — reports &amp; chats are being saved locally and will sync automatically when it reconnects. Nothing is
                lost.
              </p>
            )}
            {memory.pending > 0 && (
              <p className={note}>
                <StatusMark tone="mid" wrap className="text-ink">
                  {memory.pending} change{memory.pending === 1 ? "" : "s"} buffered locally, awaiting sync to Postgres.
                </StatusMark>
              </p>
            )}
          </section>
        </div>

        <div className="flex shrink-0 justify-end border-t border-line px-4 py-3">
          <button type="button" onClick={onClose} className="rn-btn rn-btn-pri">
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
