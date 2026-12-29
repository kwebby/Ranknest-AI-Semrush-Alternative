/**
 * The dashboard → AI chat hand-off, and why a link alone is not enough to send a message.
 *
 * `/ai/chat?q=<prompt>&from=dashboard` used to send `q` as the user's own message on load. The
 * app listens on a known loopback port, so ANY web page could open that URL and have AI chat run
 * a prompt the user never typed — one that reads the Brain or Search Console and hands it on.
 * Now the dashboard's prompt box marks the hand-off in this tab's sessionStorage right before it
 * navigates (markHandoff), and the chat page sends `q` only when it finds that mark for the same
 * text, written moments ago (takeHandoff, which also clears it: one mark, one message). Another
 * site cannot write this origin's sessionStorage, and a new tab or window starts with none, so
 * a link from outside — or a link inside the app — only fills the composer for the user to
 * read and send.
 *
 * The prompt box's "Include this page" goes with the mark (`context`): the dashboard's own
 * page context, cleaned again when it is read back, and sent with the message only when the mark
 * vouches for it — a link cannot attach a page any more than it can send a message.
 *
 * No React, no DOM beyond the storage, so the rule is tested on its own.
 */

import { cleanPageContext, type PageContext } from "@/lib/ai/attachments/pageContext";

const KEY = "seofy.chat.handoff";

/** How long a mark stays good: the dashboard navigates at once; minutes later it is a stale tab. */
export const HANDOFF_MAX_AGE_MS = 30_000;

export interface HandoffMark {
  /** One-time id, so two hand-offs of the same words are still two marks. */
  nonce: string;
  /** The prompt as the dashboard put it in the URL (trimmed). */
  text: string;
  /** Date.now() when it was written. */
  at: number;
  /** The page the user chose to include with the message ("Include this page"). */
  context?: PageContext;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const session = (): Store | null => {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    // Storage blocked: no mark can be written, so the hand-off fills the composer instead.
    return null;
  }
};

const nonce = (): string =>
  typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** The dashboard's prompt box, right before router.push(handoffHref(prompt)). */
export function markHandoff(prompt: string, store: Store | null = session(), now = Date.now(), context: PageContext | null = null): void {
  const text = prompt.trim();
  if (!store || !text) return;
  const mark: HandoffMark = { nonce: nonce(), text, at: now, ...(context ? { context } : {}) };
  try {
    store.setItem(KEY, JSON.stringify(mark));
  } catch {
    /* full or blocked — the chat page will only fill the composer */
  }
}

/** Whether a stored mark vouches for `q`: same text, written within the last HANDOFF_MAX_AGE_MS. */
export function markVouches(raw: string | null, q: string, now = Date.now()): boolean {
  if (!raw) return false;
  let mark: Partial<HandoffMark>;
  try {
    mark = JSON.parse(raw) as Partial<HandoffMark>;
  } catch {
    return false;
  }
  if (!mark || typeof mark !== "object") return false;
  if (typeof mark.nonce !== "string" || !mark.nonce || typeof mark.text !== "string" || typeof mark.at !== "number") return false;
  const age = now - mark.at;
  return mark.text === q.trim() && age >= 0 && age <= HANDOFF_MAX_AGE_MS;
}

/**
 * The chat page, on `?q=`: true when the dashboard marked this exact prompt just now. The mark is
 * removed either way, so a reload or a second tab cannot reuse it.
 */
export function takeHandoff(q: string, store: Store | null = session(), now = Date.now()): boolean {
  return takeHandoffMark(q, store, now) !== null;
}

/**
 * takeHandoff, with what the mark carried: null when it does not vouch for `q`, else the page
 * context the user included (cleaned again; null when there was none).
 */
export function takeHandoffMark(q: string, store: Store | null = session(), now = Date.now()): { context: PageContext | null } | null {
  if (!store) return null;
  let raw: string | null = null;
  try {
    raw = store.getItem(KEY);
    store.removeItem(KEY);
  } catch {
    return null;
  }
  if (!markVouches(raw, q, now)) return null;
  let context: PageContext | null = null;
  try {
    context = cleanPageContext((JSON.parse(raw!) as Partial<HandoffMark>).context);
  } catch {
    context = null;
  }
  return { context };
}
