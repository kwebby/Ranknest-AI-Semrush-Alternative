"use client";

import { useEffect, useState } from "react";
import { isSubdomainSite, plainHost, rememberCountsMain } from "./owns";

export interface SiteOption {
  site: string;
  main: string | null;
  countMain: boolean;
}

/**
 * A subdomain site's option to also count its main domain, read once from the server (free). Until it's
 * read, and if it can't be, it's off. Pages that mark "your site" call this, so lib/geo/owns.ts agrees with
 * the server. `save` changes it (Properties).
 */
export function useSiteOption(site: string | null | undefined): { option: SiteOption | null; save: (on: boolean) => Promise<string | null> } {
  const host = plainHost(site ?? "");
  const [option, setOption] = useState<SiteOption | null>(null);
  useEffect(() => {
    if (!host || !isSubdomainSite(host)) return setOption(null);
    let live = true;
    void fetch(`/api/geo/ai-visibility/site-option?property=${encodeURIComponent(site ?? "")}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: SiteOption | null) => {
        if (!live || !json || typeof json.countMain !== "boolean") return;
        rememberCountsMain(host, json.countMain);
        setOption({ site: host, main: json.main, countMain: json.countMain });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [host, site]);
  const save = async (on: boolean): Promise<string | null> => {
    try {
      const res = await fetch("/api/geo/ai-visibility/site-option", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ property: site, countMain: on }) });
      const json = (await res.json().catch(() => null)) as (SiteOption & { message?: string }) | null;
      if (!res.ok || !json || typeof json.countMain !== "boolean") return json?.message ?? "The option couldn't be saved. Try again.";
      rememberCountsMain(host, json.countMain);
      setOption({ site: host, main: json.main, countMain: json.countMain });
      return null;
    } catch {
      return "The option couldn't be saved. Try again.";
    }
  };
  return { option, save };
}
