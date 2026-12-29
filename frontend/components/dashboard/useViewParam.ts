"use client";

import { useCallback } from "react";
import { useSearchParams } from "next/navigation";

/**
 * A page's view, kept in its address (?view=board), so its tab reopens on the view it was left on.
 * The usual view has no parameter.
 *
 * Only for views that never start a paid run when they open: a browser tab brings its address back
 * with one click. That is why Trends keeps its source out of the address.
 */
export function useViewParam<V extends string>(values: readonly V[], usual: V): [V, (next: V) => void] {
  const raw = useSearchParams().get("view");
  const value = values.find((v) => v === raw) ?? usual;
  const set = useCallback(
    (next: V) => {
      const url = new URL(window.location.href);
      if (next === usual) url.searchParams.delete("view");
      else url.searchParams.set("view", next);
      // Next keeps useSearchParams in step with replaceState, without loading the page again.
      window.history.replaceState(null, "", url.pathname + url.search);
    },
    [usual],
  );
  return [value, set];
}
