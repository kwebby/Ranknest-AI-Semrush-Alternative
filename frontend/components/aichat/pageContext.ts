/**
 * The page-context registry ("Include this page"): how a page tells AI chat what it shows.
 *
 * A page that has something worth sending calls usePageContextProvider with a function that builds
 * a PageContext (lib/ai/attachments/pageContext.ts) from its own state — never from the DOM. The
 * Dock's chip (and the dashboard's hand-off) asks readPageContext() at the moment it previews and
 * sends, so what goes is what the page holds then, and only while the user has the chip on.
 * Pages without a provider have no chip: nothing is scraped to make one up.
 *
 * The newest provider wins (a dialog over a page can register its own), and a provider that throws
 * or returns nothing counts as none. One registry per window: the module is the state.
 *
 * Why the store compares content: the dashboard renders the chip (usePageContext) ABOVE the insight
 * cards that provide the context, and the cards' view is a new object on every render. When every
 * provider change notified the surfaces, the parent re-rendered, the child's deps were new again,
 * it notified again, and React stopped the page with "Maximum update depth exceeded". So the store
 * keeps one snapshot — the offered context and its JSON — and tells the surfaces only when that
 * JSON changes, and the snapshot object stays the same while it doesn't. A provider can then report
 * a change as often as it likes (every render, unchanged registrations, Strict Mode's double
 * effects): only a real change of what the page offers renders anything.
 *
 * Client-only (hooks), no JSX.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";
import { cleanPageContext, type PageContext } from "@/lib/ai/attachments/pageContext";

export type PageContextProvider = () => PageContext | null;

let seq = 0;
const providers: { id: number; build: PageContextProvider }[] = [];
const listeners = new Set<() => void>();
/** What the surfaces were last told: the offered context and its JSON, the thing compared. */
let snapshot: { key: string; context: PageContext | null } = { key: "null", context: null };

/** The page's context right now, cleaned and clipped as the server will clean it — or null. */
export function readPageContext(): PageContext | null {
  for (let i = providers.length - 1; i >= 0; i--) {
    try {
      const ctx = cleanPageContext(providers[i].build());
      if (ctx) return ctx;
    } catch {
      // A provider that fails offers nothing; the chip simply does not show.
    }
  }
  return null;
}

/**
 * Look again at what the page offers, and tell the surfaces only if it is different from what they
 * were last told. Never called during a render: from effects, registration and tests.
 */
function refresh(): void {
  const context = readPageContext();
  const key = JSON.stringify(context);
  if (key === snapshot.key) return;
  snapshot = { key, context };
  for (const l of [...listeners]) l();
}

/** Register a provider; the returned function removes it. */
export function registerPageContext(build: PageContextProvider): () => void {
  const id = ++seq;
  providers.push({ id, build });
  refresh();
  return () => {
    const i = providers.findIndex((p) => p.id === id);
    if (i >= 0) providers.splice(i, 1);
    refresh();
  };
}

/** A provider's data may have changed: the surfaces hear about it only if what goes did change. */
export const pageContextChanged = refresh;

/** Listen for changes of what the page offers (the function returned stops listening). */
export function subscribePageContext(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

const currentContext = (): PageContext | null => snapshot.context;
const noContext = (): PageContext | null => null;

/**
 * A page offers its context while it is mounted. `build` runs when a surface asks (preview, send)
 * and after a render whose `deps` changed, to see whether what it offers changed. Deps that are new
 * objects on every render (a derived view) cost one comparison per render, never a render of
 * their own: the store compares content before telling anyone (refresh).
 */
export function usePageContextProvider(build: PageContextProvider, deps: readonly unknown[]): void {
  const ref = useRef(build);
  useEffect(() => {
    ref.current = build;
  });
  useEffect(() => registerPageContext(() => ref.current()), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(refresh, deps);
}

/** What the current page offers: the same object until what it offers changes. */
export function usePageContext(): PageContext | null {
  return useSyncExternalStore(subscribePageContext, currentContext, noContext);
}

/** Tests only: forget every provider. */
export function resetPageContextsForTests(): void {
  providers.length = 0;
  refresh();
}
