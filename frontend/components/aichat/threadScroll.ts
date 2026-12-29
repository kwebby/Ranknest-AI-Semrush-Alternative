"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCardScroll, type CardScroller } from "./cardScroll";

/**
 * Where a conversation's view sits, on the chat page and in the mini chat:
 *
 *   - Asking puts the question near the top. The answer fills the space under it and the view stays
 *     still, so the reader can start reading.
 *   - The view follows new text only while the reader is at its end: they scrolled there, or pressed
 *     the jump button. Scrolling up stops it.
 *   - An opened chat starts at its last question.
 *   - A card waiting for an answer has the view first (./cardScroll).
 *
 * The view is measured to the end of the text (`data-end`), not to the bottom of the box: the last
 * question keeps room under it for its answer (`data-fresh`, in Messages), which isn't text to follow.
 */

/** How close to the end counts as being there. */
const NEAR = 12;
const ROOM_ABOVE = 20;
const ROOM_BELOW = 18;

interface Asked {
  id: string;
  role: string;
}

/** What changed in a conversation: a question was asked here, another chat was opened, or neither. Pure, for the tests. */
export function threadChange(
  before: { conversationId: string | null; question: string | null },
  now: { conversationId: string | null; question: string | null },
): "asked" | "opened" | null {
  if (!now.question) return null;
  // Asked in this window: the provider names a question "local:…" until the server has saved it.
  if (now.question.startsWith("local:")) return now.question !== before.question ? "asked" : null;
  // Its saved name replaces that one, and a new chat gets its id. Neither is another chat.
  const sameChat = now.conversationId === before.conversationId || (before.conversationId === null && before.question !== null);
  return sameChat ? null : "opened";
}

export const lastQuestion = (messages: readonly Asked[]): string | null => messages.findLast((m) => m.role === "user")?.id ?? null;

export interface ThreadScroll {
  /** Put these on the box that scrolls. */
  ref: (el: HTMLDivElement | null) => void;
  onScroll: () => void;
  /** The last question was asked here, so room is kept under it. */
  fresh: boolean;
  /** There's text below the view. */
  below: boolean;
  cards: CardScroller;
  /** Go to the end, and follow it from there while the reply is still being written. */
  toEnd: (how: { behavior: ScrollBehavior }) => void;
  /** The box is on screen again: back to a card that's waiting, or the end. */
  shown: () => void;
  /** Call after something in the conversation changes size. */
  measure: () => void;
}

export function useThreadScroll({
  messages,
  views,
  conversationId,
}: {
  messages: readonly Asked[];
  /** Changes whenever a reply does. */
  views: unknown;
  conversationId: string | null;
}): ThreadScroll {
  const box = useRef<HTMLDivElement | null>(null);
  const follow = useRef(false);
  const cards = useCardScroll(follow);
  const [below, setBelow] = useState(false);
  /** The question that was asked here and is still the last one. */
  const [freshId, setFreshId] = useState<string | null>(null);
  const seen = useRef<{ conversationId: string | null; question: string | null }>({ conversationId: null, question: null });
  /** The next place to go, once the room for the answer is on the page. */
  const goTo = useRef<"question" | "opened" | null>(null);
  const last = useRef({ top: 0, height: 0 });
  /** Until when scrolling is the app's own, not the reader's. */
  const ownUntil = useRef(0);

  /** How far the end of the text is below the box's bottom edge. Negative while it's above it. */
  const past = () => {
    const el = box.current;
    const end = el?.querySelector("[data-end]");
    return el && end && el.clientHeight ? end.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom : null;
  };
  const measure = useCallback(() => {
    const over = past();
    setBelow(over !== null && over > NEAR);
  }, []);
  const scroll = (top: number, behavior: ScrollBehavior) => {
    ownUntil.current = performance.now() + (behavior === "smooth" ? 800 : 120);
    box.current?.scrollTo({ top: Math.max(0, top), behavior });
  };
  const followEnd = (behavior: ScrollBehavior) => {
    const over = past();
    if (box.current && over !== null && over > -ROOM_BELOW) scroll(box.current.scrollTop + over + ROOM_BELOW, behavior);
  };

  const question = lastQuestion(messages);
  useLayoutEffect(() => {
    const now = { conversationId, question };
    const change = threadChange(seen.current, now);
    seen.current = now;
    if (change === "asked") {
      follow.current = false;
      goTo.current = "question";
      // The next pass goes there, once the room under the question is on the page.
      setFreshId(question);
    } else if (change === "opened") {
      follow.current = false;
      goTo.current = "opened";
      setFreshId(null);
    } else if (!question) {
      goTo.current = null;
      setFreshId(null);
    }
  }, [conversationId, question]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const card = cards.settle(el);
    if (goTo.current && el.clientHeight) {
      const turn = [...el.querySelectorAll("[data-turn]")].at(-1);
      const smooth = goTo.current === "question" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (turn && !card) scroll(turn.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - ROOM_ABOVE, smooth ? "smooth" : "auto");
      // A short chat opens at its end, and stays there as more arrives.
      const over = past();
      if (goTo.current === "opened" && over !== null && over <= NEAR) follow.current = true;
      goTo.current = null;
    } else if (!card && follow.current && performance.now() > ownUntil.current) followEnd("auto");
    last.current.height = el.scrollHeight;
    measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the refs and the functions around them never change
  }, [messages, views, freshId]);

  // The room under a new question depends on the box's height. Text also grows between messages, as it's
  // shown a few words at a time, so the view keeps to its end by watching its size.
  const watcher = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    watcher.current?.disconnect();
    watcher.current = null;
    box.current = el;
    if (!el || typeof ResizeObserver === "undefined") return;
    const resized = () => {
      if (!el.clientHeight) return;
      el.style.setProperty("--chat-view", `${el.clientHeight}px`);
      // Room kept for the scrollbar on each side, so what's around the box can line up with its text.
      el.parentElement?.style.setProperty("--chat-gutter", `${(el.offsetWidth - el.clientWidth) / 2}px`);
      if (follow.current && !cards.holding && performance.now() > ownUntil.current) followEnd("auto");
      measure();
    };
    watcher.current = new ResizeObserver(resized);
    watcher.current.observe(el);
    if (el.firstElementChild) watcher.current.observe(el.firstElementChild);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
  }, []);
  useEffect(() => () => watcher.current?.disconnect(), []);

  const onScroll = useCallback(() => {
    const el = box.current;
    if (!el) return;
    // Closing a list or answering a card shortens the page, which moves the view without the reader.
    const shorter = el.scrollHeight < last.current.height - 1;
    const up = el.scrollTop < last.current.top - 2 && !shorter;
    last.current = { top: el.scrollTop, height: el.scrollHeight };
    const over = past();
    const atEnd = over !== null && over <= NEAR;
    const own = performance.now() < ownUntil.current;
    if (up && !own) follow.current = false;
    // Their own scroll to the end, not the room kept under a new question.
    else if (!own && atEnd && over > -el.clientHeight / 2) follow.current = true;
    cards.scrolled(atEnd);
    measure();
  }, [cards, measure]);

  const toEnd = useCallback((how: { behavior: ScrollBehavior }) => {
    follow.current = true;
    followEnd(how.behavior);
  }, []);

  const shown = useCallback(() => {
    if (cards.settle(box.current, { again: true })) return;
    if (goTo.current) return;
    follow.current = true;
    followEnd("auto");
    measure();
  }, [cards, measure]);

  return { ref, onScroll, fresh: freshId !== null, below, cards, toEnd, shown, measure };
}
