/**
 * The Stop signal of the tool call in progress, readable by code far below the tool.
 *
 * A tool such as write_content calls the Flow writer, which makes several complete() calls of its
 * own and takes no signal: without this, Stop settled the tool at once while the model calls it
 * had started kept running (and on the Claude plan kept one of its two slots busy, so the user's
 * next message queued behind work they had stopped). The run loop runs every tool inside
 * `withAmbientSignal`, and lib/ai/provider.ts falls back to `ambientSignal()` when a caller passes
 * none — so any AI call made on behalf of a run ends when the run is stopped, or when the tool
 * call runs out of time. Outside a run there is no ambient signal and nothing changes.
 *
 * The same hook is meant for the DataForSEO client, the crawler fetch and the image client:
 * `signalWith(AbortSignal.timeout(ms))` keeps their own timeout and adds Stop.
 *
 * Kept free of everything else in lib/ai/agent so provider.ts can import it without pulling in
 * the run machinery. The store sits on globalThis because Next.js evaluates a module once per
 * route bundle, and a tool started by one bundle can reach code compiled into another.
 *
 * Server-only.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const KEY = Symbol.for("ranknest.ai.agent.ambientSignal");

const store = (): AsyncLocalStorage<AbortSignal | undefined> => {
  const g = globalThis as { [KEY]?: AsyncLocalStorage<AbortSignal | undefined> };
  return (g[KEY] ??= new AsyncLocalStorage<AbortSignal | undefined>());
};

/** Run `fn` (and everything it starts) with `signal` as the ambient Stop signal. */
export function withAmbientSignal<T>(signal: AbortSignal | undefined, fn: () => T): T {
  return store().run(signal, fn);
}

/** The Stop signal of the run's tool call this code is part of, or undefined outside a run. */
export function ambientSignal(): AbortSignal | undefined {
  return store().getStore();
}

/**
 * One signal that aborts when any of these does (undefined entries skipped). The same signal
 * passed twice is used once; with a single signal it is returned as it is.
 */
export function anySignal(...signals: (AbortSignal | null | undefined)[]): AbortSignal | undefined {
  const list = [...new Set(signals.filter((s): s is AbortSignal => !!s))];
  if (list.length <= 1) return list[0];
  return AbortSignal.any(list);
}

/** `own` (a caller's timeout, say) combined with the ambient Stop signal. */
export const signalWith = (own?: AbortSignal | null): AbortSignal | undefined => anySignal(own, ambientSignal());
