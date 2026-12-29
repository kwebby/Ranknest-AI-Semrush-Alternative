"use client";

import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Check, Copy } from "lucide-react";
import { Markdown } from "@/components/ui/Markdown";
import { answerBlocks, isTextSpeed, partOf, revealed, type TextSpeed } from "./answerText";

/**
 * An answer: the app's own Markdown, with each code block in a box that names its language and has a
 * Copy button. Parts that have finished arriving aren't drawn again as more text comes in.
 *
 * images="local": a model that has just read the Brain could otherwise leak it in an image URL the
 * window fetches by itself. Other sites' pictures show as links.
 */
export const ChatAnswer = memo(function ChatAnswer({ text, compact = false }: { text: string; compact?: boolean }) {
  const blocks = useMemo(() => answerBlocks(text), [text]);
  return (
    <div className={`chat-answer ${compact ? "chat-answer-compact" : ""}`}>
      {blocks.map((b, i) =>
        b.kind === "code" ? <CodeBlock key={i} code={b.text} lang={b.lang} /> : <Markdown key={i} text={b.text} compact={compact} images="local" />,
      )}
    </div>
  );
});

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  return (
    <figure className="m-0 min-w-0 overflow-hidden rounded-[10px] border border-line bg-sunk">
      <figcaption className="flex items-center justify-between gap-2 border-b border-line py-1 pr-1 pl-3.5 text-xs text-ink2">
        <span className="truncate">{lang || "Code"}</span>
        <CopyButton text={code} label="Copy the code" words />
      </figcaption>
      <pre tabIndex={0} aria-label={lang ? `${lang} code` : "Code"} className="overflow-x-auto px-3.5 py-3 font-mono text-xs leading-5 text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc">
        <code>{code}</code>
      </pre>
    </figure>
  );
}

/** Copies text, and says so for a moment. It says when the browser wouldn't let it, too. */
export function CopyButton({ text, label, words = false, className = "" }: { text: string; label: string; words?: boolean; className?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 1800);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  };
  const said = state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : label;
  const Icon = state === "copied" ? Check : Copy;
  return (
    <>
      <button type="button" onClick={() => void copy()} aria-label={words ? undefined : said} title={said} className={`rn-btn rn-btn-quiet rn-btn-sm ${words ? "" : "rn-btn-icon"} ${className}`}>
        <Icon aria-hidden />
        {words && (state === "idle" ? "Copy" : said)}
      </button>
      <span role="status" className="sr-only">
        {state === "idle" ? "" : said}
      </span>
    </>
  );
}

/* ───────────────────────────── text speed ───────────────────────────── */

const SPEED_PREF = "seofy.chat.textSpeed";
const SPEED_CHANGED = "rn:chat-text-speed";

function readSpeed(): TextSpeed {
  try {
    const saved = window.localStorage.getItem(SPEED_PREF);
    return isTextSpeed(saved) ? saved : "normal";
  } catch {
    return "normal";
  }
}

const onSpeed = (changed: () => void) => {
  window.addEventListener(SPEED_CHANGED, changed);
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener(SPEED_CHANGED, changed);
    window.removeEventListener("storage", changed);
  };
};

/** How answers appear, on the chat page, in the mini chat and in other windows. */
export const useTextSpeed = (): TextSpeed => useSyncExternalStore(onSpeed, readSpeed, () => "normal" as const);

export function setTextSpeed(speed: TextSpeed): void {
  try {
    window.localStorage.setItem(SPEED_PREF, speed);
  } catch {
    // Storage blocked: the choice can't be kept, so nothing changes.
  }
  window.dispatchEvent(new Event(SPEED_CHANGED));
}

/** Skips to the end of each answer still appearing on screen, for the message box's "Show it all now". */
const appearing = new Set<() => void>();
const appearingChanged = new Set<() => void>();
const tellAppearing = () => appearingChanged.forEach((tell) => tell());
const onAppearing = (changed: () => void) => {
  appearingChanged.add(changed);
  return () => void appearingChanged.delete(changed);
};
export const useAppearing = (): boolean => useSyncExternalStore(onAppearing, () => appearing.size > 0, () => false);
export const showAllNow = () => [...appearing].forEach((show) => show());

/** Steady, not one redraw per frame: an answer is drawn about 30 times a second while it arrives. */
const DRAW_MS = 33;

/**
 * The part of a growing answer to show, at the user's text speed. Text that was already there when
 * the reply came on screen shows at once. With reduced motion, so does everything. `done` is true once
 * all of it shows.
 */
export function useReveal(text: string, speed: TextSpeed): { text: string; done: boolean } {
  const [shown, setShown] = useState(text.length);
  const total = useRef(text.length);
  useEffect(() => {
    total.current = text.length;
  }, [text.length]);
  const waiting = shown < text.length;

  useEffect(() => {
    if (!waiting) return;
    // To what has arrived so far. What comes after keeps its pace.
    const showAll = () => setShown(total.current);
    appearing.add(showAll);
    tellAppearing();
    return () => {
      appearing.delete(showAll);
      tellAppearing();
    };
  }, [waiting]);

  useEffect(() => {
    if (!waiting) return;
    const still = speed === "instant" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let last = performance.now();
    const draw = (now: number) => {
      const ms = now - last;
      if (still || ms >= DRAW_MS) {
        last = now;
        // A hidden window draws nothing, so it catches up when it's back.
        setShown((s) => revealed(s, total.current, Math.min(ms, 1000), still ? "instant" : speed));
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [waiting, speed]);

  return { text: waiting ? partOf(text, shown) : text, done: !waiting };
}
