/**
 * Keeps the made-up services answering while Next runs.
 *
 * In development, Next puts back the fetch it saved at startup each time a file changes (router-server's
 * resetFetch). That would replace the made-up services with the real network, which the
 * guard then blocks, so pages would have no data. Next also wraps the current fetch when a route loads, for
 * its caching (patchFetch). That's fine, because the wrapper calls what it wrapped.
 *
 * So only a wrapper made by Next may take its place, and only one made after this ran, around our own
 * fetch. Setting anything else puts our fetch back.
 */
type Fetch = typeof globalThis.fetch;

export function keepFetch(ours: Fetch, holder: { fetch: Fetch } = globalThis) {
  // Any wrapper from before now is around the real fetch.
  const before = holder.fetch;
  let current: Fetch = ours;
  Object.defineProperty(holder, "fetch", {
    configurable: false,
    enumerable: true,
    get: () => current,
    set: (next: (Fetch & { __nextPatched?: boolean }) | undefined) => {
      current = typeof next === "function" && next.__nextPatched === true && next !== before ? next : ours;
    },
  });
}
