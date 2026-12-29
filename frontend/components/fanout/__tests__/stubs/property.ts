// The property picked in the sidebar, for the page tests. It can change while a page is open.
import { useSyncExternalStore } from "react";

const picked = (siteUrl: string) => {
  const site = { siteUrl, displayName: siteUrl.replace("sc-domain:", "") };
  return { properties: [site], selected: site, connected: true, loading: false };
};
const none = { properties: [], selected: null, connected: true, loading: false };

let now: ReturnType<typeof picked> | typeof none = picked("sc-domain:example.com");
const listeners = new Set<() => void>();

/** The usual property, another one, or none. */
export const setProperty = (to: boolean | string) => {
  now = to === false ? none : picked(to === true ? "sc-domain:example.com" : to);
  for (const tell of [...listeners]) tell();
};
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
export const useProperty = () => useSyncExternalStore(subscribe, () => now, () => now);
