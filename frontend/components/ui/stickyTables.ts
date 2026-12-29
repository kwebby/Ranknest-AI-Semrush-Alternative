/**
 * Why a table's header can't simply be `position: sticky`: it sticks to its nearest scroll container,
 * and almost every table sits in one that never scrolls down. An `overflow-x-auto` wrapper (there for
 * wide tables) or a card's `overflow-hidden` traps the header, which then scrolls away with the page.
 * So each `overflow-x-auto` wrapper gets a mode from what its table needs right now:
 *  - "fits": no sideways scroll needed, so the wrapper stops being a scroller (`overflow: clip` keeps its
 *    rounded corners) and the header sticks to the page's scroller;
 *  - "scrolls": too wide, so the wrapper keeps the sideways scroll and becomes a box no taller than the
 *    window, with the header sticking inside it (nothing can stick past a sideways scroller).
 * No DOM here, so the rules are tested on its own. The CSS is in app/globals.css.
 */
export type TableScrollMode = "fits" | "scrolls";

/**
 * `contentWidth` is measured on what the wrapper holds: its own scrollWidth leaves out what it clips, so
 * it would never see a table outgrow it, and the far columns would be cut off with no way to reach them.
 */
export function tableScrollMode(size: { contentWidth: number; clientWidth: number }): TableScrollMode {
  // Sub-pixel table widths round up: one pixel over is not worth a scrollbar.
  return size.contentWidth > size.clientWidth + 1 ? "scrolls" : "fits";
}

/**
 * The `top` that puts a stuck header flush with its scroller's edge. Sticky measures from the scroller's
 * content edge, so a page's padding (<main>'s 24px) left the header that far down, with rows passing
 * visibly in the strip above it.
 */
export function stickyTop(scrollerPaddingTop: number): string {
  return scrollerPaddingTop > 0 ? `${-scrollerPaddingTop}px` : "0px";
}
