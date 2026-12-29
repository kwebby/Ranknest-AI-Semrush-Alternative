import { brainScopeOf } from "@/lib/brain/scope";
import type { Choices } from "./model";

/**
 * Which run each property's page was following, kept in this browser, so leaving the page, opening
 * another tab or restarting the app doesn't lose it. Only the run's id and choices are kept, under the
 * property's Brain, and the server decides what became of it. Nothing here makes a request.
 *
 * It's forgotten once its result has been shown, and replaced when another run starts.
 */
export interface Followed {
  id: string;
  choices: Choices;
}

const keyFor = (property: string): string => `rn.brandperf.run:${brainScopeOf(property)}`;
/** This window's own listeners: the browser only tells the other windows. */
const listeners = new Set<(key: string) => void>();

export function recall(property: string): Followed | null {
  try {
    const { id, choices: c } = JSON.parse(window.localStorage.getItem(keyFor(property)) ?? "null") as Followed;
    const words = [id, c.domain, c.brand, c.locationName, c.languageCode, ...c.competitors];
    return words.every((word) => typeof word === "string") && id ? { id, choices: c } : null;
  } catch {
    return null;
  }
}

export function remember(property: string, run: Followed): void {
  try {
    window.localStorage.setItem(keyFor(property), JSON.stringify({ id: run.id, choices: run.choices }));
  } catch {
    // Without storage, a page can still find a running job through the server.
  }
  for (const tell of [...listeners]) tell(keyFor(property));
}

/** Forgets this run. If another tab has started one since, that one is kept. */
export function forget(property: string, id: string): void {
  if (recall(property)?.id !== id) return;
  try {
    window.localStorage.removeItem(keyFor(property));
  } catch {
    // Nothing was kept.
  }
}

/** Says when a run is remembered for this property, in this window or another. */
export function onRemembered(property: string, tell: () => void): () => void {
  const here = (key: string) => {
    if (key === keyFor(property)) tell();
  };
  const elsewhere = (e: StorageEvent) => {
    if (e.newValue && e.key) here(e.key);
  };
  listeners.add(here);
  window.addEventListener("storage", elsewhere);
  return () => {
    listeners.delete(here);
    window.removeEventListener("storage", elsewhere);
  };
}
