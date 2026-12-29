/**
 * The colour pairs AI chat's parts share, so the chat page, the mini chat and the cards (also in X
 * Master's chat) read at the same contrast in both themes. Buttons and fields use the app's shared
 * controls (rn-btn, rn-in …).
 */

/** Secondary small text: elapsed time, step details, "Worked for". */
export const QUIET = "text-ink2";

/** A small plain button that looks like a link. */
export const TEXT_BUTTON =
  "cursor-pointer rounded-[4px] font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc disabled:cursor-not-allowed disabled:opacity-50 disabled:no-underline";

/** A card in the conversation: something to answer, or something made. */
export const CHAT_CARD = "rounded-[14px] border border-line2";
