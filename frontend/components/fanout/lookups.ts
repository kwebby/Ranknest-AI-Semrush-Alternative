"use client";

import { useSyncExternalStore } from "react";
import { usd } from "@/lib/dataforseo/prices";
import type { HeldLookup } from "@/lib/geo/fanout/held";
import { ENGINE_LABEL } from "@/lib/geo/fanout/model";
import type { FanoutAnswer, FanoutEngine } from "@/lib/geo/fanout/types";
import { mdText } from "@/lib/llm-prompt/md";
import { fanoutFetch } from "./ui";

/**
 * Paid lookups that are running, or that have something waiting for a person. They're kept outside the
 * pages, so closing the panel, or opening another page or property, can't lose an answer somebody paid
 * for. Each belongs to the property and keyword it was bought for, whatever is open later.
 *
 * The server keeps paid answers that couldn't be saved on disk (lib/geo/fanout/paid), so they're still
 * there after a reload or a restart: `refreshWaiting` gets them. This window also keeps the ones it got
 * itself, in case the server has lost them.
 */

export interface Order {
  property: string;
  /** The property's site, as people know it. */
  site: string;
  keyword: string;
  /** The keyword as the app compares it. */
  key: string;
  engines: FanoutEngine[];
  /** What the price card showed and the user approved, with its token. The server checks them. */
  approved: { approvedHigh: number; approvedAi: boolean; approvedModel?: string; locationName?: string; languageCode?: string; card?: string };
}

/** A lookup bought in this window. */
export interface PaidLookup extends Omit<Order, "approved"> {
  id: number;
  /**
   * running  waiting for the answers
   * joined   the same lookup was already running, or had just finished, so nothing was paid for this one
   * done     finished and saved, after its panel was closed
   * saved    its answers couldn't be saved at first, and now they are
   * failed   ended with an error, after its panel was closed
   */
  state: "running" | "joined" | "done" | "saved" | "failed";
  runId: string;
  error: string | null;
}

/** Something paid for that's waiting to be saved or discarded, or is running where this window can't see. */
export interface Waiting extends HeldLookup {
  property: string;
  site: string;
  /** The server has it. If not, this window's copy is the only one. */
  onServer: boolean;
  busy: "save" | "discard" | null;
  error: string | null;
}

interface Store {
  lookups: readonly PaidLookup[];
  waiting: readonly Waiting[];
  /** Properties whose waiting answers couldn't be checked for. Never shown as "none". */
  unchecked: readonly string[];
}
const EMPTY: Store = { lookups: [], waiting: [], unchecked: [] };
let store = EMPTY;
let lastId = 0;
const listeners = new Set<() => void>();

const warn = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = "";
};
let warning = false;

/** Closing the app would lose it: it isn't on disk. */
export const onlyHere = (w: Pick<Waiting, "onServer" | "onDisk" | "answers" | "unreadable">): boolean => w.answers.length + w.unreadable.length > 0 && (!w.onServer || !w.onDisk);

function set(next: Partial<Store>): void {
  store = { ...store, ...next };
  const wanted = store.waiting.some(onlyHere);
  if (wanted !== warning) {
    warning = wanted;
    if (wanted) window.addEventListener("beforeunload", warn);
    else window.removeEventListener("beforeunload", warn);
  }
  for (const tell of [...listeners]) tell();
}
const change = (id: number, to: Partial<PaidLookup>) => set({ lookups: store.lookups.map((l) => (l.id === id ? { ...l, ...to } : l)) });
const remove = (id: number) => set({ lookups: store.lookups.filter((l) => l.id !== id) });
const changeWaiting = (runId: string, to: Partial<Waiting>) => set({ waiting: store.waiting.map((w) => (w.runId === runId ? { ...w, ...to } : w)) });

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
export function useLookups(): Store {
  return useSyncExternalStore(
    subscribe,
    () => store,
    () => EMPTY,
  );
}

type At = Pick<Order, "property" | "key">;
/** Whether this window's lookup of this keyword, for this property, is running. */
export const isRunning = (all: Store, at: At): boolean => all.lookups.some((l) => l.state === "running" && l.property === at.property && l.key === at.key);

const API = "/api/geo/query-fan-out/answer";

/** The newest check of each property counts: an older reply can come back after it. */
const checks = new Map<string, number>();

/** Asks the server what's waiting for a property. Free, and it only reads. */
export async function refreshWaiting(property: string, site: string): Promise<void> {
  if (!property) return;
  const check = (checks.get(property) ?? 0) + 1;
  checks.set(property, check);
  try {
    const { held } = await fanoutFetch<{ held: HeldLookup[] }>(`${API}?${new URLSearchParams({ property, held: "1" })}`);
    if (checks.get(property) !== check) return;
    showWaiting(property, site, held);
  } catch {
    if (checks.get(property) === check) set({ unchecked: [...new Set([...store.unchecked, property])] });
  }
}

/** What the server has for a property now. This window's own copies stay when the server doesn't have them. */
function showWaiting(property: string, site: string, held: HeldLookup[]): void {
  const before = new Map(store.waiting.map((w) => [w.runId, w] as const));
  const now = held.map((h): Waiting => ({ ...h, property, site, onServer: true, busy: before.get(h.runId)?.busy ?? null, error: before.get(h.runId)?.error ?? null }));
  const ids = new Set(held.map((h) => h.runId));
  set({
    waiting: [...store.waiting.filter((w) => w.property !== property || (!w.onServer && !ids.has(w.runId))), ...now],
    unchecked: store.unchecked.filter((p) => p !== property),
  });
}

/**
 * SPENDING: buys one lookup. Only GetFanout.run may call this, from the price card's own button. While
 * the same property's lookup of the same keyword is running in this window, it sends nothing and
 * returns null. In any other window, the server joins them.
 *
 * `isHere` says whether the panel that asked is still open. If it isn't, the notice says how it ended.
 * Nothing here ever opens a page.
 */
export async function buyLookup({ approved, ...order }: Order, isHere: () => boolean): Promise<{ runId: string; allSaved: boolean } | null> {
  if (isRunning(store, order)) return null;
  if (!order.property) throw new Error("Pick a property first, with the picker at the top: a lookup is saved under it. Nothing was sent.");
  const id = (lastId += 1);
  set({ lookups: [...store.lookups, { ...order, id, state: "running", runId: "", error: null }] });
  try {
    const json = await fanoutFetch<{ runId: string; answers: FanoutAnswer[]; unsaved?: FanoutEngine[]; joined?: boolean }>(API, {
      method: "POST",
      body: JSON.stringify({ property: order.property, keyword: order.keyword, engines: order.engines, ...approved }),
    });
    const unsaved = json.unsaved ?? [];
    if (unsaved.length) {
      const answers = json.answers.filter((a) => unsaved.includes(a.engine));
      // This window's copy, until the server says what it has.
      const copy: Waiting = {
        runId: json.runId, keyword: order.keyword, engines: order.engines, state: "waiting", answers, saved: order.engines.filter((e) => json.answers.some((a) => a.engine === e) && !unsaved.includes(e)), cutOff: [], failed: [], unreadable: [],
        cost: answers.reduce((n, a) => n + (a.cost || 0), 0), startedAt: new Date().toISOString(), onDisk: false, property: order.property, site: order.site, onServer: false, busy: null, error: null,
      };
      set({ waiting: [...store.waiting.filter((w) => w.runId !== json.runId), copy] });
    }
    // It also has any reply that couldn't be read.
    void refreshWaiting(order.property, order.site);
    if (json.joined) change(id, { state: "joined", runId: json.runId });
    else if (unsaved.length || isHere()) remove(id);
    else change(id, { state: "done", runId: json.runId });
    return { runId: json.runId, allSaved: !unsaved.length };
  } catch (err) {
    const e = err as Error & { code?: string };
    // The app's server may have carried on without us. Asking again joins it, or finds what it kept, but
    // not once it has finished and been saved.
    if (e.code === "network") e.message = `${e.message} The lookup may still have run and been paid for: check History before you ask again.`;
    // It was paid for before, and what came back is waiting: show it.
    if (e.code === "waiting" || e.code === "full" || e.code === "network") void refreshWaiting(order.property, order.site);
    if (isHere()) remove(id);
    else change(id, { state: "failed", error: e.message });
    throw e;
  }
}

/** What to say when a free save or discard failed. If the app couldn't be reached, it may still have worked. */
export function notDone(err: unknown, what: "save" | "discard"): string {
  const { code, message } = err as Error & { code?: string };
  if (code === "network") return `${message} It may still have been ${what === "save" ? "saved" : "discarded"}: check before you try again. Neither costs anything.`;
  return `${message} ${what === "save" ? "It's still here." : "Nothing was discarded."}`;
}

/** Saves a lookup's paid answers with the keyword's other lookups, under the property they were bought for. Free. They stay here if that fails. */
export async function saveWaiting(runId: string): Promise<void> {
  const w = store.waiting.find((x) => x.runId === runId);
  if (!w || w.busy || w.state !== "waiting" || !w.property) return;
  changeWaiting(runId, { busy: "save", error: null });
  try {
    const json = await fanoutFetch<{ left: FanoutEngine[]; held: HeldLookup[] }>(API, { method: "POST", body: JSON.stringify({ property: w.property, action: "save", runId }) });
    changeWaiting(runId, { busy: null });
    if (json.left.length) {
      changeWaiting(runId, { error: "It still couldn't be saved. Copy it, or try again." });
    } else {
      set({ waiting: store.waiting.filter((x) => x.runId !== runId) });
      set({ lookups: [...store.lookups, { id: (lastId += 1), property: w.property, site: w.site, keyword: w.keyword, key: "", engines: w.answers.map((a) => a.engine), state: "saved", runId, error: null }] });
    }
    showWaiting(w.property, w.site, json.held);
  } catch (err) {
    const e = err as Error & { code?: string };
    const gone = e.code === "unknown_work";
    changeWaiting(runId, {
      busy: null,
      ...(gone ? { onServer: false } : {}),
      error: gone ? "RanknestAI doesn't have this any more. It may have been saved already: check History. If it isn't there, copy it." : notDone(err, "save"),
    });
    // It may have been saved after all.
    if (!gone) void refreshWaiting(w.property, w.site);
  }
}

/** Discards a lookup's paid answers for good. Free. Only after someone was told what would be lost, and said yes. */
export async function discardWaiting(runId: string): Promise<void> {
  const w = store.waiting.find((x) => x.runId === runId);
  if (!w || w.busy || w.state !== "waiting") return;
  changeWaiting(runId, { busy: "discard", error: null });
  try {
    if (w.onServer) await fanoutFetch(API, { method: "POST", body: JSON.stringify({ property: w.property, action: "discard", runId, confirmed: true }) });
    set({ waiting: store.waiting.filter((x) => x.runId !== runId) });
  } catch (err) {
    const e = err as Error & { code?: string };
    if (e.code === "unknown_work") set({ waiting: store.waiting.filter((x) => x.runId !== runId) });
    else {
      changeWaiting(runId, { busy: null, error: notDone(err, "discard") });
      void refreshWaiting(w.property, w.site);
    }
  }
}

/** Takes a note about a finished lookup off the page. There's nothing in it that could be lost. */
export function closeNote(id: number): void {
  if (store.lookups.some((l) => l.id === id && l.state !== "running")) remove(id);
}

/** Text in a code block it can't close. An AI wrote it, so it must never be read as Markdown. */
export function block(text: string): string {
  const ticks = "`".repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length + 1)));
  return `${ticks}text\n${text}\n${ticks}`;
}

/** Everything the answers hold, to copy. */
export function waitingText(w: Waiting): string {
  const parts = w.answers.map((a) => {
    const facts = [
      `- Asked: ${mdText(a.createdAt)}`,
      a.market ? `- Market: ${mdText(`${a.market.locationName} · ${a.market.languageCode}`)}` : "",
      `- Your brand: ${a.brand.cited ? `cited${a.brand.position ? `, #${a.brand.position}` : ""}` : a.brand.mentioned ? "named, not cited" : "not mentioned"}`,
    ].filter(Boolean);
    const lists: [string, string][] = [
      ["Searches", a.fanOut.join("\n")],
      ["Answer", a.text],
      ["Pages it cited", a.citations.map((c) => c.url).join("\n")],
      ["Pages it read", a.pool.map((p) => p.url || p.domain).join("\n")],
    ];
    return [`## ${ENGINE_LABEL[a.engine]}${a.model ? ` (${mdText(a.model)})` : ""}`, facts.join("\n"), ...lists.filter(([, text]) => text.trim()).map(([name, text]) => `### ${name}\n\n${block(text)}`)].join("\n\n");
  });
  const head = [`- Property: ${mdText(w.property)}`, `- Keyword: ${mdText(w.keyword)}`, `- Lookup: ${mdText(w.runId)}`, `- Cost of these answers: ${usd(w.cost)}`].join("\n");
  const unreadable = w.unreadable.map((r) => `## ${ENGINE_LABEL[r.engine]}: its reply as it came\n\n${block(r.reply)}`);
  return `${[`# Fan-out answers for “${mdText(w.keyword)}”`, head, ...parts, ...unreadable].join("\n\n")}\n`;
}

/** For tests: forgets everything in this window. */
export function forgetLookups(): void {
  checks.clear();
  set(EMPTY);
}
