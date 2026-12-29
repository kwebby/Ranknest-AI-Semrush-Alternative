"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Which of a page's views is open. It is kept in the address (`?view=tiles`), so it's still open when
 * the user comes back to the page's tab. The first view is the page's normal one and adds nothing.
 */
export function useView<V extends string>(views: readonly V[]): [V, (view: V) => void] {
  const normal = views[0];
  const [view, setView] = useState<V>(normal);
  const known = useRef(views);

  // After mount: the server doesn't know the address's parameters.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("view");
    const found = known.current.find((v) => v === asked);
    if (found) setView(found);
  }, []);

  const change = useCallback(
    (next: V) => {
      setView(next);
      const url = new URL(window.location.href);
      if (next === normal) url.searchParams.delete("view");
      else url.searchParams.set("view", next);
      window.history.replaceState(null, "", url);
    },
    [normal],
  );
  return [view, change];
}
