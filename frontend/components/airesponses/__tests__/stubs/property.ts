// The property picked in the sidebar, for the page tests. pickProperty() picks another, as a user would,
// or none (null: nothing is connected). Until they're read, `loading` is true and none is selected.
// Its state is shared: in mutants.mjs's copies, this file can be loaded by two names (macOS's temporary
// folder is a link), and both must see the same property.
import { useSyncExternalStore } from "react";

/** A domain, or the whole address of a URL-prefix property (a folder has a Brain of its own). */
const property = (host: string) => ({ siteUrl: host.includes("://") ? host : `sc-domain:${host}`, displayName: host });
const make = (host: string | null, loading = false) => {
  const selected = host === null || loading ? null : property(host);
  return { properties: selected ? [selected, property("other.example")] : [], selected, connected: !!selected, loading };
};
const shared = globalThis as unknown as { __pickedProperty?: { value: ReturnType<typeof make>; listeners: Set<() => void> } };
const state = (shared.__pickedProperty ??= { value: make("example.com"), listeners: new Set() });

export function pickProperty(host: string | null, loading = false): void {
  state.value = make(host, loading);
  for (const tell of [...state.listeners]) tell();
}
const subscribe = (tell: () => void) => {
  state.listeners.add(tell);
  return () => void state.listeners.delete(tell);
};
const read = () => state.value;
export const useProperty = () => useSyncExternalStore(subscribe, read, read);
