/**
 * Geometry shared by the dock's launcher and the two panels it opens (mini chat, quick note).
 *
 * The launcher sits `--dock-b` above the bottom edge; the Dock sets that variable per route
 * (higher on /flow/[seq], where AI Flow's minimap owns the corner). Panels open 60px above
 * it — the launcher's 48px plus a 12px gap — and are capped to the space left above, so a
 * raised dock on a short window still shows the whole panel. Under 640px they become a
 * full-width bottom sheet instead of a floating card.
 *
 * The panels stay MOUNTED while minimised (a chat keeps streaming, a draft note keeps its
 * text), so "closed" is invisible + inert rather than unmounted. `visibility` is part of the
 * closing transition so the card fades out before it stops being painted — but not of the
 * opening one: a transition from hidden starts at hidden, and the caret put in the composer
 * (or note) on that first frame would be refused, leaving the keys to the page underneath.
 *
 * Plain class strings (no template pieces) so Tailwind's scanner sees every one of them.
 */

export const LAUNCHER_POS = "fixed right-4 bottom-[var(--dock-b)] z-[95]";

export const PANEL_POS =
  "fixed right-4 bottom-[calc(var(--dock-b)_+_60px)] max-h-[calc(100dvh_-_var(--dock-b)_-_76px)] max-sm:inset-x-0 max-sm:bottom-0 max-sm:max-h-[90dvh] max-sm:w-auto";

/**
 * The panels' layer. Normally the launcher's (z-95), under the app's modals. A panel that a row
 * action opened from INSIDE a modal — History's saved-run preview (z-110), the thumbnail tools
 * (up to z-300) — goes above every modal instead, or it would open out of sight behind the one
 * the user is working in. The dock drops it back once no panel is showing.
 */
export const panelLayer = (overModal: boolean): string => (overModal ? "z-[400]" : "z-[95]");

/** `nokey`: xyflow's Delete/Backspace (it listens on document) skips keys pressed inside a panel. */
export const PANEL_SURFACE =
  "nokey flex flex-col rounded-xl border border-line2 bg-panel text-ink shadow-2xl max-sm:rounded-b-none";

export const PANEL_MOTION = "origin-bottom-right duration-200 ease-out motion-reduce:transition-none";

/**
 * Open is `translate: none; scale: none`, not the identity values: any other value makes the
 * panel the containing block for FIXED descendants, and the assistant's citation cards
 * (components/ui/Markdown.tsx) are fixed-positioned from viewport coordinates.
 */
export const panelShown = (open: boolean): string =>
  open
    ? "visible translate-none scale-none opacity-100 transition-[opacity,translate,scale]"
    : "pointer-events-none invisible translate-y-2 scale-95 opacity-0 transition-[opacity,translate,scale,visibility]";

/** An icon button in a panel header. */
export const HEADER_BUTTON = "rn-btn rn-btn-quiet rn-btn-icon [&>svg]:size-4!";

/** The app shell's own shortcuts: ⌘K (command palette) and ⌘J / ⌘⇧J (the dock). */
const SHELL_KEYS = new Set(["k", "j"]);

/**
 * Keys pressed in a dock panel are the panel's. The panels float over full-screen boards whose
 * shortcuts listen on window for single keys (the planner's tools, AI Flow's "t", "s", "i"…)
 * and do not count a focused button as typing, so a letter typed after clicking a panel button
 * would add a node to the board underneath. Call from the panel's onKeyDown: React's listener
 * sits below window, so stopping there keeps the key off the page — except the shell shortcuts,
 * which must work from anywhere.
 */
export function keepKeysInPanel(e: { key: string; metaKey: boolean; ctrlKey: boolean; stopPropagation: () => void }) {
  if ((e.metaKey || e.ctrlKey) && SHELL_KEYS.has(e.key.toLowerCase())) return;
  e.stopPropagation();
}

/** Fired on window when the dock saves a quick note; an open planner board adds it live. */
export const PLANNER_ITEM_ADDED = "planner:item-added";

/**
 * Fired on window with `{ pages }` when AI chat changed, moved or deleted planner items: an open
 * board showing one of those pages reads it again (components/planner/live.ts).
 */
export const PLANNER_CHANGED = "planner:changed";

const isMac = (): boolean =>
  typeof navigator === "undefined" || /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

/**
 * A shortcut as the user's keyboard spells it: "⌘⇧J" on a Mac, "Ctrl+Shift+J" elsewhere.
 * Reads navigator, so render it with suppressHydrationWarning (the server guesses a Mac).
 */
export const shortcut = (key: string, { shift = false } = {}): string =>
  isMac() ? `⌘${shift ? "⇧" : ""}${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;
