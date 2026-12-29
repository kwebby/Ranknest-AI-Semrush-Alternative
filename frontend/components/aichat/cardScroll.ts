"use client";

import { useState } from "react";

/**
 * Scrolling a chat to the cards a run stops at — AI chat, the Dock and X Master's chat.
 *
 * Each chat follows its newest text while the user is at the bottom. A choice card can be much
 * taller than the chat (a carousel's setup card, a slide script to approve): followed to its
 * bottom, the user first saw Size, Slides and Continue while the title and the template gallery —
 * what they were being asked — sat a screen above. So when a NEW waiting card appears
 * (`data-waiting-card`, ./ChoiceCard and ./ConfirmCard), its top is brought into view (a card that
 * fits is shown whole), and while a tall one waits the chat stops following its end — until the
 * user scrolls down to the end themselves, or the card is answered (it leaves the page).
 *
 * The browser does the scrolling with its own smooth scroll, or a jump when the user asked for
 * less motion (a script's smooth scroll ignores the OS setting). Plain logic over a scroll box, so
 * the tests drive it with a stand-in element; useCardScroll keeps one per chat.
 */

/** Room left above a card's top, so its border does not touch the edge. */
const PAD = 12;
/** How long a smooth scroll is given before scroll events count as the user's own. */
const SETTLE_MS = 900;

/**
 * Where to scroll so a card shows: a card taller than the view with its top `pad` below the top;
 * one that fits whole, moving as little as possible. Null when it already shows that way.
 */
export function cardScrollTop(m: { scrollTop: number; viewHeight: number; cardTop: number; cardHeight: number }, pad = PAD): number | null {
  const top = Math.max(0, Math.round(m.cardTop - pad));
  if (m.cardHeight + 2 * pad > m.viewHeight) return Math.abs(m.scrollTop - top) < 1 ? null : top;
  if (m.cardTop - pad < m.scrollTop) return top;
  const bottom = Math.round(m.cardTop + m.cardHeight + pad - m.viewHeight);
  return bottom > m.scrollTop ? bottom : null;
}

/** What the scroller needs of the chat's scroll box (an HTMLElement, or a test's stand-in). */
export interface ScrollBox {
  scrollTop: number;
  clientHeight: number;
  getBoundingClientRect(): { top: number };
  querySelectorAll(selector: string): ArrayLike<{ getAttribute(name: string): string | null; getBoundingClientRect(): { top: number; height: number } }>;
  scrollTo(opts: { top: number; behavior: "auto" | "smooth" }): void;
}

const reducedMotion = (): boolean =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export class CardScroller {
  /** Cards already brought into view once: a card is news when it arrives, not on every update. */
  private readonly seen = new Set<string>();
  /** The tall card being read: the chat does not follow its end while it waits. */
  private held: string | null = null;
  private settleUntil = 0;

  constructor(
    /** The chat's own "follow the end" flag, when it keeps one: off while a tall card is read, on again after. */
    private readonly stick?: { current: boolean },
    private readonly now: () => number = Date.now,
    private readonly still: () => boolean = reducedMotion,
  ) {}

  /** The card the chat holds still for, if any. */
  get holding(): string | null {
    return this.held;
  }

  /**
   * Call where the chat would follow its end (after its messages change). Truthy when a waiting
   * card has the scroll and the chat must not jump to its end: "new" when one was just brought
   * into view, "held" while a tall one is still being read. `again`: the chat was hidden (the
   * Dock reopening), so the cards on it are news again.
   */
  settle(el: ScrollBox | null, opts: { again?: boolean } = {}): "new" | "held" | false {
    if (!el) return false;
    const cards = Array.from(el.querySelectorAll("[data-waiting-card]"));
    const ids = cards.map((c) => c.getAttribute("data-waiting-card") ?? "");
    // The card it held for was answered (or the reply ended): follow the end again.
    if (this.held && !ids.includes(this.held)) {
      this.held = null;
      if (this.stick) this.stick.current = true;
    }
    if (opts.again) for (const id of ids) this.seen.delete(id);
    const holding = this.held ? "held" : false;
    // A chat that is not laid out (no height) has nowhere to scroll to: looked at again when shown.
    if (!el.clientHeight) return holding;
    const at = ids.findIndex((id) => id && !this.seen.has(id));
    for (const id of ids) this.seen.add(id);
    if (at === -1) return holding;

    const box = el.getBoundingClientRect();
    const r = cards[at].getBoundingClientRect();
    const top = cardScrollTop({ scrollTop: el.scrollTop, viewHeight: el.clientHeight, cardTop: r.top - box.top + el.scrollTop, cardHeight: r.height });
    if (top !== null) {
      const still = this.still();
      this.settleUntil = still ? 0 : this.now() + SETTLE_MS;
      el.scrollTo({ top, behavior: still ? "auto" : "smooth" });
    }
    if (r.height + 2 * PAD > el.clientHeight) {
      this.held = ids[at];
      if (this.stick) this.stick.current = false;
    }
    return "new";
  }

  /** Call from the chat's scroll handler: the user scrolling down to the end hands the scroll back. */
  scrolled(atEnd: boolean): void {
    if (!this.held || this.now() < this.settleUntil) return;
    if (atEnd) this.held = null;
  }
}

/** One CardScroller for the life of a chat view. */
export function useCardScroll(stick?: { current: boolean }): CardScroller {
  const [scroller] = useState(() => new CardScroller(stick));
  return scroller;
}
