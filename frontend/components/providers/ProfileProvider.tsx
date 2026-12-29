"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

/**
 * How the person using this copy appears in it: a name, a username and a picture. There is no account
 * and nothing to sign in to. It's kept in this browser (`seofy.user`) and is empty until they fill it in
 * under Settings → Profile.
 */

export interface Profile {
  name: string;
  username: string;
  avatarUrl: string;
}

const EMPTY: Profile = { name: "", username: "", avatarUrl: "" };
const STORAGE_KEY = "seofy.user";

const ProfileContext = createContext<{ profile: Profile; updateProfile: (patch: Partial<Profile>) => void } | undefined>(undefined);

function read(): Profile {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Profile> | null;
    return { name: text(stored?.name), username: text(stored?.username), avatarUrl: text(stored?.avatarUrl) };
  } catch {
    return EMPTY; // unreadable, or storage is blocked
  }
}

export function ProfileProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile>(EMPTY);

  // After mount, so the first paint matches the server's HTML.
  useEffect(() => {
    void Promise.resolve().then(() => setProfile(read()));
  }, []);

  const updateProfile = useCallback((patch: Partial<Profile>) => {
    setProfile((current) => {
      const next = { ...current, ...patch };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* full, or blocked: it lasts until the page closes */
      }
      return next;
    });
  }, []);

  const value = useMemo(() => ({ profile, updateProfile }), [profile, updateProfile]);
  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfile() {
  const ctx = useContext(ProfileContext);
  if (!ctx) throw new Error("useProfile must be used within ProfileProvider");
  return ctx;
}
