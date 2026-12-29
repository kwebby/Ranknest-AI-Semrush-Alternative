"use client";

import { useEffect, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";

/**
 * Keeps links to the old single Settings page working: `/settings` is Profile, and a hash that the
 * old page's cards could have been reached by (`/settings#api-keys`, `#webhooks`, …) is forwarded to
 * the page that now holds that card.
 *
 * It also keeps the open page in view in the sidebar. It draws nothing itself. The sidebar lists the nine pages (lib/nav SETTINGS_NAV), each has its own
 * address, and each lays itself out with <SettingsPage>.
 */

const LEGACY_ANCHORS: Record<string, string> = {
  profile: "/settings",
  "api-keys": "/settings/keys",
  apikeys: "/settings/keys",
  keys: "/settings/keys",
  "ai-model": "/settings/keys",
  model: "/settings/keys",
  backup: "/settings/backup",
  restore: "/settings/backup",
  storage: "/settings/storage",
  "data-storage": "/settings/storage",
  data: "/settings/storage",
  cleanup: "/settings/storage",
  team: "/settings/team",
  supabase: "/settings/team",
  update: "/settings/system",
  updates: "/settings/system",
  "software-update": "/settings/system",
  status: "/settings/system",
  "system-status": "/settings/system",
  system: "/settings/system",
  webhooks: "/settings/webhooks",
};

export function SettingsShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "/settings";
  const router = useRouter();

  useEffect(() => {
    if (pathname !== "/settings") return;
    const target = LEGACY_ANCHORS[window.location.hash.replace(/^#/, "").toLowerCase()];
    if (target && target !== "/settings") router.replace(target);
  }, [pathname, router]);

  return <>{children}</>;
}
