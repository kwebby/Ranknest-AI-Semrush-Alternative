"use client";

/**
 * Opening sign-in pages in a new tab, and copying a link or a code.
 */

/** Opens a URL in a new tab. */
export function openOutside(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}

export interface OutsideTarget {
  open(url: string): void;
  /** Nothing to open after all (the request failed): closes a prepared tab. */
  cancel(): void;
}

/**
 * For a URL that arrives after a request: a tab opened after an `await` is blocked as a pop-up, so
 * one is prepared inside the click and pointed at the URL when it arrives.
 */
export function prepareOutside(): OutsideTarget {
  let tab: Window | null = null;
  try {
    tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
  } catch {
    tab = null;
  }
  return {
    open: (url) => {
      if (tab && !tab.closed) tab.location.href = url;
      else window.open(url, "_blank", "noopener,noreferrer");
    },
    cancel: () => {
      try {
        tab?.close();
      } catch {
        /* already gone */
      }
    },
  };
}

/** Copies text; resolves false when the clipboard refused (no focus, blocked). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
