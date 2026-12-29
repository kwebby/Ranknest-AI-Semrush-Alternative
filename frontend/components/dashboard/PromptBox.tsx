"use client";

import { useId, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import { SiteText } from "@/components/v2/SiteIcon";
import { HANDOFF_MAX_CHARS, enterIntent, handoffProblem } from "./home";

/**
 * The dashboard's one input: a slim box that grows from one line to six as the user writes,
 * then scrolls. Enter sends, Shift+Enter starts a new line.
 *
 * Deliberately not the chat's Composer: that carries a model picker and its own property picker,
 * and the header's picker is the only one. Nothing streams here either. Sending hands the prompt
 * to AI chat (AiHome does the navigation), which starts the run and shows it.
 *
 * The growing is CSS (field-sizing: content, capped at six line-heights), so it costs no script
 * and never measures on every keystroke. A browser without it scrolls the box instead.
 *
 * The line under the box is its one place for words, in order of what matters: why the prompt
 * can't be handed over, then a warning that it names a property the header no longer shows, then
 * what Enter does. It is a polite live region, so a screen reader hears the first two arrive.
 */

export interface PromptBoxHandle {
  /** Focus the box with the caret after the last character, e.g. after a card filled it. */
  focusEnd: () => void;
}

export function PromptBox({
  ref,
  value,
  onChange,
  onSend,
  onFocusChange,
  placeholder,
  sending = false,
  stale = null,
  aside,
}: {
  ref?: Ref<PromptBoxHandle>;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onFocusChange?: (focused: boolean) => void;
  placeholder: string;
  /** The hand-off is under way: the button says so and can't be pressed twice. */
  sending?: boolean;
  /** The prompt names `from`, a property the header has since switched away from (to `to`). */
  stale?: { from: string; to: string | null } | null;
  /** Sits beside the line under the box, and moves below it when there's no room. */
  aside?: ReactNode;
}) {
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const problem = handoffProblem(value);
  const tooLong = problem !== null;
  const canSend = !!value.trim() && !tooLong && !sending;

  useImperativeHandle(
    ref,
    () => ({
      focusEnd() {
        // After React has written the new value: the caret goes after the text that is there.
        requestAnimationFrame(() => {
          const el = area.current;
          if (!el) return;
          el.focus({ preventScroll: true });
          const end = el.value.length;
          el.setSelectionRange(end, end);
          el.scrollTop = el.scrollHeight;
        });
      },
    }),
    [],
  );

  return (
    <div className="w-full">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canSend) onSend();
        }}
        // A click in the padding still lands in the text, as it would in a plain field.
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            area.current?.focus();
          }
        }}
        className="flex cursor-text items-end gap-2 rounded-xl border border-line2 bg-panel p-1 pl-2.5 transition-colors focus-within:border-acc focus-within:ring-1 focus-within:ring-acc motion-reduce:transition-none"
      >
        <label htmlFor={id} className="sr-only">
          Ask AI chat
        </label>
        <textarea
          ref={area}
          id={id}
          rows={1}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => onFocusChange?.(true)}
          onBlur={() => onFocusChange?.(false)}
          onKeyDown={(e) => {
            const intent = enterIntent({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode });
            if (intent !== "send") return;
            e.preventDefault();
            if (canSend) onSend();
          }}
          aria-describedby={`${id}-hint`}
          aria-invalid={tooLong || undefined}
          className="field-sizing-content max-h-[calc(6lh+1rem)] min-h-[calc(1lh+1rem)] flex-1 resize-none overflow-y-auto bg-transparent py-2 text-sm leading-5 text-ink placeholder:text-ink3 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!canSend}
          className="rn-btn rn-btn-pri rn-btn-lg"
        >
          {sending ? "Opening…" : "Ask"}
        </button>
      </form>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <p
        id={`${id}-hint`}
        aria-live="polite"
        className={`min-w-[260px] flex-1 text-[11px] leading-4 ${tooLong ? "font-medium text-danger" : stale ? "font-medium text-ink" : "text-ink2"}`}
      >
        {problem === "chars" ? (
          <>
            AI chat takes up to {HANDOFF_MAX_CHARS.toLocaleString("en-US")} characters in one message
            {/* The count changes with every key: shown, but kept out of the live region's announcements. */}
            <span aria-hidden>, and this is {value.trim().length.toLocaleString("en-US")}</span>. Shorten it before you send it.
          </>
        ) : problem === "encoded"
            ? "That's too long to hand over to AI chat. Shorten it, or paste it straight into AI chat."
            : stale
              ? stale.to
                ? <SiteText>{`This names ${stale.from}, but AI chat will work on ${stale.to}, the property in the sidebar. Change the words or the property before you send it.`}</SiteText>
                : <SiteText>{`This names ${stale.from}, but no property is selected in the sidebar. Pick it there, or change the words, before you send it.`}</SiteText>
              : "Enter sends it to AI chat · Shift+Enter for a new line · AI chat asks before it spends money"}
      </p>
      {aside}
      </div>
    </div>
  );
}
