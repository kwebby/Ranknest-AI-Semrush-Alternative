"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { dataFor, type SiteData } from "@/lib/siteData";

/**
 * State that belongs to the selected site. `data` is null as soon as the site changes, so the last
 * site's numbers never sit under the new one's name while it loads or if it fails. `keep` drops an
 * answer that arrives after the user has moved on; `isCurrent` is the same check, for the spinner.
 */
export function useSiteData<T>(site: string | null | undefined) {
  const [held, setHeld] = useState<SiteData<T> | null>(null);
  const current = useRef(site);
  useLayoutEffect(() => {
    current.current = site;
  }, [site]);
  const isCurrent = useCallback((asked: string) => current.current === asked, []);
  const keep = useCallback((asked: string, value: T | null) => {
    if (current.current === asked) setHeld(value === null ? null : { site: asked, value });
  }, []);
  return { data: dataFor(held, site), keep, isCurrent };
}
