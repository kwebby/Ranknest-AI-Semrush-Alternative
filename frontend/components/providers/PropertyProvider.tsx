"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PROPERTY_COOKIE } from "@/lib/brain/scope";
import { SITE_REFUSED_EVENT, pickSite } from "@/lib/siteData";

/**
 * The Search Console property every tool is scoped to. Loaded from
 * GET /api/gsc/properties; the user's pick is remembered under `seofy.property`
 * and falls back to the first available property. When that is because the account no longer has
 * the user's site, `lostSite` names it and the shell says so: what they do next is for another
 * site. A route that refuses the selected site makes the list load again (SITE_REFUSED_EVENT).
 *
 * The selection is also mirrored into the `rn_property` cookie, so every server route —
 * including the many that never receive a property (keyword research, SERP checks, searches)
 * — knows which property's Brain the user is working in (lib/brain/active.ts).
 *
 * `whenLoaded()` resolves with the selection once the list has loaded (at once after that).
 * AI chat waits on it before a NEW chat's first message, which used to go out with no property —
 * and be filed in General — when it was sent before the list came back.
 */

export interface Property {
  siteUrl: string;
  displayName?: string;
  permissionLevel?: string;
}

type PropertyContextValue = {
  properties: Property[];
  selected: Property | null;
  connected: boolean;
  loading: boolean;
  select: (siteUrl: string) => void;
  refresh: () => Promise<void>;
  /** The user's site, when the account no longer has it and the picker moved off it. */
  lostSite: string | null;
  dismissLostSite: () => void;
  /** The selection once the list has loaded (null: nothing connected, or it took longer than `maxMs`). */
  whenLoaded: (maxMs?: number) => Promise<Property | null>;
};

const PropertyContext = createContext<PropertyContextValue | undefined>(undefined);
const STORAGE_KEY = "seofy.property";

export function PropertyProvider({ children }: { children: ReactNode }) {
  const [properties, setProperties] = useState<Property[]>([]);
  const [connected, setConnected] = useState(false);
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [lostSite, setLostSite] = useState<string | null>(null);
  const selectedRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/gsc/properties", { cache: "no-store" });
      if (!res.ok) throw new Error(`properties ${res.status}`);
      const json = (await res.json()) as { properties?: Property[]; connected?: boolean; unchecked?: boolean };
      const next = json.properties ?? [];
      // An unchanged list keeps its identity: a new one would make every page load again.
      setProperties((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      setConnected(json.connected ?? false);
      const wanted = selectedRef.current ?? window.localStorage.getItem(STORAGE_KEY);
      const { site, lost } = pickSite(next, wanted, !!json.connected && !json.unchecked);
      selectedRef.current = site;
      setSelectedUrl(site);
      // Said while it is true: not when Google couldn't be reached, or once the site is back.
      setLostSite((was) => lost ?? (was && next.some((p) => p.siteUrl === was) ? null : was));
    } catch {
      // Couldn't ask: keep the list on screen rather than empty the picker mid-session.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The server refused the selected site: the list here is out of date (access lost, or another
  // Google account). A refusal about any other site says nothing about the picker.
  useEffect(() => {
    let last = 0;
    const onRefused = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== selectedRef.current || Date.now() - last < 5000) return;
      last = Date.now();
      void load();
    };
    window.addEventListener(SITE_REFUSED_EVENT, onRefused);
    return () => window.removeEventListener(SITE_REFUSED_EVENT, onRefused);
  }, [load]);

  const select = useCallback((siteUrl: string) => {
    selectedRef.current = siteUrl;
    setSelectedUrl(siteUrl);
    setLostSite(null);
    window.localStorage.setItem(STORAGE_KEY, siteUrl);
  }, []);

  /** Seen: the site the picker moved to is the user's choice now, so it isn't said again on launch. */
  const dismissLostSite = useCallback(() => {
    setLostSite(null);
    if (selectedRef.current) window.localStorage.setItem(STORAGE_KEY, selectedRef.current);
  }, []);

  const selected = useMemo(
    () => properties.find((p) => p.siteUrl === selectedUrl) ?? properties[0] ?? null,
    [properties, selectedUrl],
  );

  // Callers waiting for the list (whenLoaded) hear the selection as soon as it is known.
  const settled = useRef<{ loading: boolean; selected: Property | null }>({ loading: true, selected: null });
  settled.current = { loading, selected };
  const waiters = useRef<((p: Property | null) => void)[]>([]);
  useEffect(() => {
    if (loading) return;
    const waiting = waiters.current;
    waiters.current = [];
    for (const resolve of waiting) resolve(selected);
  }, [loading, selected]);
  const whenLoaded = useCallback((maxMs = 8000): Promise<Property | null> => {
    if (!settled.current.loading) return Promise.resolve(settled.current.selected);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(settled.current.loading ? null : settled.current.selected), maxMs);
      waiters.current.push((p) => {
        clearTimeout(timer);
        resolve(p);
      });
    });
  }, []);

  // After the list has loaded — the automatic fallback to the first property counts too, it is
  // what every page is using. Nothing connected clears it: that activity belongs to General.
  useEffect(() => {
    if (loading) return;
    try {
      document.cookie = selected
        ? `${PROPERTY_COOKIE}=${encodeURIComponent(selected.siteUrl)}; Path=/; SameSite=Lax; Max-Age=31536000`
        : `${PROPERTY_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0`;
    } catch {
      // Cookies can be unavailable; activity then lands in General.
    }
  }, [selected, loading]);

  const value = useMemo<PropertyContextValue>(
    () => ({ properties, selected, connected, loading, select, refresh: load, lostSite, dismissLostSite, whenLoaded }),
    [properties, selected, connected, loading, select, load, lostSite, dismissLostSite, whenLoaded],
  );

  return <PropertyContext.Provider value={value}>{children}</PropertyContext.Provider>;
}

export function useProperty(): PropertyContextValue {
  const ctx = useContext(PropertyContext);
  if (!ctx) throw new Error("useProperty must be used within PropertyProvider");
  return ctx;
}
