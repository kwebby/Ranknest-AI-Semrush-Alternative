/**
 * Unsaved Voice and Formats edits, one of each per property. They're kept in memory until they're
 * saved or discarded, so changing tabs or pages doesn't lose them. Closing the app does.
 *
 * A save runs here too, not in the tab that started it, so one that finishes after the user has left
 * that tab still ends properly. Nothing can edit a draft while it's being saved.
 */

import { useCallback, useSyncExternalStore } from "react";

export interface Draft<T> {
  value: T;
  /** What was saved when the edits began (a fingerprint). */
  base: string;
  saving?: boolean;
  /** Why the last save didn't work. */
  error?: string;
}

export type DraftKind = "voice" | "formats";

const drafts = new Map<string, Draft<unknown>>();
const listeners = new Set<() => void>();

const idOf = (kind: DraftKind, property: string) => `${kind} ${property}`;

function put(id: string, draft: Draft<unknown> | null) {
  if (draft) drafts.set(id, draft);
  else drafts.delete(id);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useDraft<T>(kind: DraftKind, property: string): Draft<T> | null {
  const read = useCallback(() => (drafts.get(idOf(kind, property)) as Draft<T> | undefined) ?? null, [kind, property]);
  return useSyncExternalStore(subscribe, read, () => null);
}

/** Starts or changes a draft. `saved` is what's saved now, and only counts when it starts one. */
export function editDraft<T>(kind: DraftKind, property: string, value: T, saved: unknown) {
  const id = idOf(kind, property);
  const now = drafts.get(id);
  if (now?.saving) return;
  put(id, { value, base: now?.base ?? fingerprint(saved) });
}

export const dropDraft = (kind: DraftKind, property: string) => put(idOf(kind, property), null);

/** Sends the draft. `send` returns why it wasn't saved, or null when it was. Only a saved draft goes. */
export async function saveDraft<T>(kind: DraftKind, property: string, send: (value: T) => Promise<string | null>): Promise<void> {
  const id = idOf(kind, property);
  const draft = drafts.get(id) as Draft<T> | undefined;
  if (!draft || draft.saving) return;
  const saving = { value: draft.value, base: draft.base, saving: true };
  put(id, saving);
  const error = await send(draft.value).catch(() => "That didn't work. Try again.");
  // Cleared while it was being sent: don't bring it back.
  if (drafts.get(id) !== saving) return;
  put(id, error ? { value: draft.value, base: draft.base, error } : null);
}

/** The same for the same data, whatever order its keys are in (the database changes it). */
export const fingerprint = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  ) ?? "";
