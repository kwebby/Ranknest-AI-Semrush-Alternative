/**
 * Whether a button in this app sent the user to the address on screen.
 *
 * Any website can link to http://localhost:7171/seo/serp-analyzer?keyword=…, and a reload opens the same
 * address again. So an address by itself only fills in a form. A page may start a paid run from it only
 * after one of the app's own buttons, once.
 *
 * Kept in memory on purpose: a link from outside loads the app anew, with nothing here.
 */

let promised: string | null = null;

const query = (href: string): string => new URL(href, "http://localhost").searchParams.toString();

/** Opens a page whose run the button just pressed has promised. */
export function openAndRun(push: (href: string) => void, href: string): void {
  promised = query(href);
  push(href);
}

/** True once after openAndRun, for the page that it opened. */
export function takePress(params: { toString(): string }): boolean {
  const pressed = promised !== null && promised === new URLSearchParams(params.toString()).toString();
  promised = null;
  return pressed;
}
