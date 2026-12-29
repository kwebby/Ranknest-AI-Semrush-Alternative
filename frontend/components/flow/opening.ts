/**
 * What a double-click on the AI Flow canvas does, and what Enter on a selected card does.
 *
 * Both show what's inside the card, so cards need no Open button:
 *  - a document, a social post or a note opens in the full-screen editor;
 *  - research, an outline or an image opens in a view of everything in it (CardInside);
 *  - text and sticky notes take the cursor;
 *  - shapes, icons and drawings have nothing inside.
 *
 * A double-click goes by the cards that were PRESSED, not by the event's target. A press can hand the
 * pointer to the board (React Flow captures it while a selection key is held, for one), and the browser
 * then sends the double-click to the board. Going by the target, that would zoom instead of opening.
 *
 * On empty canvas it still zooms in. A double-click on a button, link, field or connection point does
 * only what that control does. While the user is typing in a card, it selects a word, as usual.
 *
 * Pure: the canvas (FlowApp) and the tests share it.
 */

import type { NodeKind } from "./types";

export type Opens = "editor" | "view" | "typing" | null;

export function opensAs(kind: NodeKind | undefined): Opens {
  switch (kind) {
    case "content":
    case "social":
    case "note":
      return "editor";
    case "research":
    case "outline":
    case "image":
      return "view";
    case "text":
    case "sticky":
      return "typing";
    default:
      return null;
  }
}

/** Things inside a card that a double-click is for. A textarea and the inline editor aren't: they open the card. */
export const CARD_CONTROLS =
  "button, a[href], input, select, label, summary, audio, video, [role='button'], .react-flow__handle, .react-flow__resize-control";

/** Where the user can type, apart from a one-line field (a control, above). */
export const TYPING_PLACES = "textarea, [contenteditable='true']";

export interface Press {
  /** The card that was pressed. "" for the empty canvas, and null for a control in a card or anything else. */
  id: string | null;
  /** It was anywhere on a card, a control included. */
  onCard: boolean;
  /** It was where the user was already typing. */
  typing: boolean;
  /** The pointer moved before it was let go: a drag. */
  moved: boolean;
}

/** The last two presses, oldest first. */
export type Presses = readonly [Press | null, Press | null];

/**
 * - `open`: show what's inside this card, and nothing else happens.
 * - "stop": it was meant for a card but was sent to the canvas, so the canvas mustn't zoom.
 * - "leave": the browser and the canvas handle it, as if this weren't here.
 */
export type DoubleClick = { open: string } | "stop" | "leave";

export function doubleClick(
  [first, second]: Presses,
  { onCard, plain, selecting }: {
    /** The event's own target is in a card. */
    onCard: boolean;
    /** No Shift, ⌘ or Ctrl: those select several cards. */
    plain: boolean;
    /** The select tool is on: the pen and the marker draw. */
    selecting: boolean;
  },
): DoubleClick {
  if (!second?.onCard) return "leave";
  const same = !!second.id && first?.id === second.id;
  if (same && plain && selecting && !first.moved && !second.moved && !second.typing) return { open: second.id! };
  return onCard ? "leave" : "stop";
}

/** A key that only goes with others, or moves the focus: pressing it isn't typing. */
export const isTypingKey = (key: string): boolean =>
  !["Shift", "Control", "Alt", "Meta", "CapsLock", "Tab", "Escape", "Fn"].includes(key);
