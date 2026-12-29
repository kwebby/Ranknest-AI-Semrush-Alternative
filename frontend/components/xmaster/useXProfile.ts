"use client";

/**
 * Loads one profile plus its owner account for a section page.
 *
 * Every sub-page needs the same two things (the profile row for identity and settings, the
 * owner account for the avatar and follower count), so they share one hook rather than each
 * page inventing its own loading state.
 *
 * What it returns is always the profile in the address. Each answer is kept with the property it
 * was asked for, so one profile's name, settings or followers never show on another's page, even
 * when a slow answer arrives after the user has moved on. Loading the same profile again (after
 * saving its settings) keeps the page on screen.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { XProfile } from "@/lib/x/types";

export interface OwnerAccount {
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  followers: number;
  isVerified: boolean;
  tier: string | null;
}

/** URLs carry the bare handle; the database namespace is `x:@handle`, always lower-cased. */
export const propertyOf = (handle: string): string => `x:@${handle.replace(/^@/, "").toLowerCase()}`;

interface Loaded {
  property: string;
  profile: XProfile | null;
  owner: OwnerAccount | null;
}

export function useXProfile(handle: string) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const property = propertyOf(handle);
  const asked = useRef(0);

  const reload = useCallback(async () => {
    const id = ++asked.current;
    const [p, a] = await Promise.allSettled([
      fetch(`/api/x/profiles?property=${encodeURIComponent(property)}`, { cache: "no-store" }).then((r) => r.json()),
      fetch(`/api/x/accounts?property=${encodeURIComponent(property)}`, { cache: "no-store" }).then((r) => r.json()),
    ]);
    if (id !== asked.current) return;
    const accounts = a.status === "fulfilled" ? (a.value?.accounts ?? []) : [];
    setLoaded({
      property,
      profile: p.status === "fulfilled" ? (p.value?.profile ?? null) : null,
      owner: accounts.find((x: { role: string }) => x.role === "owner") ?? null,
    });
  }, [property]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const mine = loaded?.property === property ? loaded : null;
  return { profile: mine?.profile ?? null, owner: mine?.owner ?? null, property, loading: !mine, reload };
}
