"use client";

import { useCallback } from "react";
import { useSearchParams } from "next/navigation";

/**
 * A choice kept in the page's address, such as a view (?view=board) or a settings section, so its
 * browser tab reopens where it was left. The usual choice has no parameter.
 *
 * ONLY for choices that are free to open again. A browser tab brings its address back with one
 * click, so anything that indexes, previews, writes or makes a picture must stay behind its own
 * button and out of the address.
 */
export function useChoice<V extends string>(name: string, values: readonly V[], usual: V): [V, (next: V) => void] {
  const raw = useSearchParams().get(name);
  const value = values.find((v) => v === raw) ?? usual;
  const set = useCallback(
    (next: V) => {
      const url = new URL(window.location.href);
      if (next === usual) url.searchParams.delete(name);
      else url.searchParams.set(name, next);
      // Next keeps useSearchParams in step with replaceState, without loading the page again.
      window.history.replaceState(null, "", url.pathname + url.search);
    },
    [name, usual],
  );
  return [value, set];
}
