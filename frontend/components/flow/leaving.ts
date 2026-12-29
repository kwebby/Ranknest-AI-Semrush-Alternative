/**
 * Saving an AI Flow canvas when its page is hidden, reloaded or closed. Its editors wait 600 ms before
 * handing over what was typed, and the canvas waits 2.5 seconds to save, so about 3 seconds of work was
 * lost. Opening another page of the app already saved.
 *
 * Browsers say the page is going with `pagehide`, `visibilitychange`, or both, one after the other, and
 * nothing that's only started later is sure to happen. So everything here happens before `left` returns.
 *
 * Pure: FlowApp gives it what to do, and the tests give it a pretend page.
 */

/** Sent to every editor on the page. One holding text it hasn't handed over does it now, and sets `handed`. */
export const HAND_OVER = "flow:hand-over";
export type HandOver = CustomEvent<{ handed: boolean }>;

/**
 * A browser refuses `keepalive` (which lets a request finish after its page has gone) when the bodies it's
 * sending that way come to more than 64 KB. This leaves room for another one.
 */
export const KEEPALIVE_BYTES = 60_000;

/** A save's options when its page is going. A bigger one is an ordinary request, so it may not finish. */
export const whenLeaving = (body: string): { keepalive?: true } =>
  body.length <= KEEPALIVE_BYTES && new TextEncoder().encode(body).length <= KEEPALIVE_BYTES ? { keepalive: true } : {};

export interface Leaving {
  /** Has the editors hand over their text. Returns whether any did. By then, the canvas holds it. */
  handOver: () => boolean;
  /** A save is waiting for its timer, or for an earlier save to end. */
  waiting: () => boolean;
  /** A save has been sent and hasn't been answered. */
  sending: () => boolean;
  /** The last save failed, or its answer never came. */
  unconfirmed: () => boolean;
  /** Sends a save now, without waiting for an earlier one. */
  sendNow: () => void;
  /** Sends one after any earlier one has ended. */
  sendNext: () => void;
}

/**
 * The page is hidden, or going. Nothing is sent when there's nothing new, so two of these in a row save
 * once. While a save is being sent, a page that's only hidden waits for it, so they stay in order. One
 * that's going can't wait. Its save has the same version checks as any other.
 */
export function left(going: boolean, page: Leaving): void {
  const handed = page.handOver();
  if (!handed && !page.waiting() && (page.sending() || !page.unconfirmed())) return;
  if (going || !page.sending()) page.sendNow();
  else page.sendNext();
}
