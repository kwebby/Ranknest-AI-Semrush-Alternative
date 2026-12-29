"use client";

import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";

/**
 * Links into the member's own Supabase dashboard. `_` is Supabase's placeholder for "pick a
 * project", used until the project URL is known; once it is, links go straight to that
 * project's page.
 */

const DASH = "https://supabase.com/dashboard";

export function projectRefFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url.trim()).hostname;
    const m = /^([a-z0-9]{8,40})\.supabase\.(co|in)$/i.exec(host);
    return m ? m[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

export const supabaseLinks = (ref: string | null | undefined) => {
  const project = `${DASH}/project/${ref || "_"}`;
  return {
    project,
    /** Project Settings → Data API: the project URL. */
    apiUrl: `${project}/settings/api`,
    /** Project Settings → API Keys: the publishable / anon key. */
    apiKeys: `${project}/settings/api-keys`,
    /** Authentication → Users: where an admin creates each teammate's login. */
    users: `${project}/auth/users`,
    sqlEditor: `${project}/sql/new`,
    /** The Connect dialog, where the session-pooler connection string lives. */
    connect: `${project}?showConnect=true`,
    tokens: `${DASH}/account/tokens`,
    billing: `${DASH}/org/_/billing`,
  };
};

export function openOutside(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

const linkCls =
  "inline-flex items-center gap-1 rounded font-medium text-acc-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-acc";

/** Inline external link; a real <a> so it can still be copied, opened in a new tab on click. */
export function ExtLink({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => {
        e.preventDefault();
        openOutside(href);
      }}
      className={`${linkCls} ${className}`}
    >
      {children}
      <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}
