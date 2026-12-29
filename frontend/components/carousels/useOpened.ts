"use client";

import { useCallback, useState } from "react";
import { usePathname } from "next/navigation";

/**
 * Which carousel or thumbnail a page has open, kept in step with its address both ways.
 *
 * A new one gets its own address without loading the page again, because that would lose what's on
 * screen (`adopt`). Next.js still thinks the old page is open, so clicking that page's tab changes only
 * the address. Without this hook, the Carousels tab would go on showing the editor. Here, an address the
 * page didn't choose itself starts a new `session`. Use that as a React key: the old one closes
 * completely, so nothing it's still waiting for, such as a picture being painted, can land in the new one.
 */
export interface Opened {
  id: string | null;
  session: number;
}

/**
 * What to show once the address changes. `here` is the id in the address, null on the page for a new
 * one, and undefined on any other page (this one is closing, so nothing changes).
 */
export function follow<T extends Opened & { seen: string | null | undefined }>(now: T, here: string | null | undefined): T {
  if (here === now.seen || here === undefined) return now;
  return { ...now, id: here, seen: here, session: here === now.id ? now.session : now.session + 1 };
}

/** Reads the id in an address under `base`. `fresh` is the address for a new one, and `others` are its other pages. */
export function idIn(path: string, base: string, fresh: string, others: readonly string[]): string | null | undefined {
  const clean = path.replace(/\/+$/, "");
  if (clean === fresh) return null;
  if (!clean.startsWith(`${base}/`)) return undefined;
  const id = clean.slice(base.length + 1);
  return id.includes("/") || others.includes(id) ? undefined : id;
}

export function useOpened({
  initialId,
  base,
  fresh,
  others,
}: {
  initialId?: string;
  base: string;
  fresh: string;
  others: readonly string[];
}): Opened & { adopt: (id: string) => void } {
  const here = idIn(usePathname() ?? "", base, fresh, others);
  const [state, setState] = useState<Opened & { seen: string | null | undefined }>(() => ({ id: initialId ?? null, seen: here, session: 0 }));
  const now = follow(state, here);
  if (now !== state) setState(now);

  const adopt = useCallback(
    (id: string) => {
      // The page may have been left while its answer was on the way. Its address isn't ours to change then.
      if (!window.location.pathname.startsWith(base)) return;
      setState((s) => ({ ...s, id }));
      const href = `${base}/${id}`;
      if (window.location.pathname !== href) window.history.replaceState(null, "", href);
    },
    [base],
  );
  return { id: now.id, session: now.session, adopt };
}
