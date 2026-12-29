"use client";

/**
 * Things that must outlive the page showing them: a reply being written, a save on its way, words not
 * saved yet. Each is kept under its own id, in memory, so whatever arrives late goes back to what it
 * belongs to and nowhere else, whatever is on screen by then.
 *
 * A change never makes an item: once one is removed, nothing that arrives later can bring it back.
 *
 * Memory lasts until the app closes or the page reloads. Items can also be copied to this browser's
 * storage, which outlasts both. Each has its own entry, so two windows don't overwrite each other's.
 */

import { useSyncExternalStore } from "react";

/** A new id, as the database makes them (a UUID). */
export function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export class Kept<T extends { readonly id: string }> {
  private readonly items = new Map<string, T>();
  private readonly listeners = new Set<() => void>();
  private changes = 0;

  /** `prefix` names this kind of item in the browser's storage. */
  constructor(private readonly prefix: string) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly version = (): number => this.changes;

  get(id: string | null | undefined): T | null {
    return (id && this.items.get(id)) || null;
  }
  all(): T[] {
    return [...this.items.values()];
  }
  put(item: T): T {
    this.items.set(item.id, item);
    this.tell();
    return item;
  }
  /** Changes an item that's still here. */
  change(id: string, next: (item: T) => T): T | null {
    const item = this.items.get(id);
    return item ? this.put(next(item)) : null;
  }
  /** Removes it, with its copy in the browser's storage. */
  remove(id: string): void {
    this.clearCopy(id);
    if (this.items.delete(id)) this.tell();
  }

  /** Copies an item to the browser's storage. False when it can't: private windows, or no room. */
  copy(id: string, value: object): boolean {
    try {
      window.localStorage.setItem(this.prefix + id, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }
  clearCopy(id: string): void {
    try {
      window.localStorage.removeItem(this.prefix + id);
    } catch {
      /* it was never copied */
    }
  }
  /** Every copy in the browser's storage, except damaged ones. Check each before using it. */
  copies(): unknown[] {
    const found: unknown[] = [];
    try {
      const { localStorage } = window;
      const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => !!k?.startsWith(this.prefix));
      for (const key of keys) {
        try {
          found.push(JSON.parse(localStorage.getItem(key) ?? "null"));
        } catch {
          /* not one of ours, or cut off: never in the way of the others */
        }
      }
    } catch {
      /* no storage here */
    }
    return found;
  }

  /** Forgets what's in memory, as closing the app does. The tests use it to reload. */
  forget(): void {
    this.items.clear();
    this.tell();
  }

  private tell(): void {
    this.changes += 1;
    for (const listener of [...this.listeners]) listener();
  }
}

/** Draws again whenever one of these items changes. Read them with get() and all(). */
export function useKept<T extends { readonly id: string }>(kept: Kept<T>): void {
  useSyncExternalStore(kept.subscribe, kept.version, () => 0);
}
