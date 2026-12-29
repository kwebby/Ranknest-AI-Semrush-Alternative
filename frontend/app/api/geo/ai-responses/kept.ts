/**
 * Paid AI Responses runs and Prompt Research reports that couldn't be saved in History. They're kept
 * here until they are, so the user never pays for them again: in memory, and in
 * SEOFY_DATA_DIR/unsaved-results/<id>.json, so a restart doesn't lose them. The same way as Brand
 * Performance's lib/geo/brandperf-unsaved.ts, for results the page asked for and is still showing.
 *
 * - Each one is kept before its first save is tried, with its id in the row's meta (`keptId`), so a
 *   save that worked but said it failed is found, and never saved twice.
 * - Saving again is free: it only writes to History. It's only for the site (Brain) the result was
 *   made for, and everyone saving the same one at once shares one save.
 * - If it can't tell whether an earlier save worked, it saves nothing (SavedUnavailable).
 * - At most KEPT_MAX are kept. A new one that doesn't fit isn't kept, and the page says so. Files it
 *   can't read are left alone, and count towards the limit.
 *
 * Server-only.
 */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { dataDir } from "@/lib/backup/paths";
import { brainScopeOf } from "@/lib/brain/scope";
import { bufferList } from "@/lib/history/buffer";
import { historyDb, saveHistory } from "@/lib/history/store";
import type { SaveHistoryInput } from "@/lib/history/types";

export const KEPT_MAX = 20;

export type KeptTool = "airesponses" | "promptresearch";

export interface KeptResult {
  id: string;
  tool: KeptTool;
  /** The Brain of the site it was made for. "" for none. */
  scope: string;
  /** What's shown in the notice, such as the prompt or the topic. */
  title: string;
  keptAt: number;
  /** What's written to History, with `meta.keptId` set to `id`. */
  save: SaveHistoryInput;
}

/** It couldn't be told whether it's already saved, so nothing was saved. */
export class SavedUnavailable extends Error {
  constructor(cause: unknown) {
    super("saved_unavailable", { cause });
  }
}

/** Saving it again was refused. */
export class SaveRefused extends Error {
  constructor(readonly code: "not_kept" | "other_property") {
    super(code);
  }
}

interface Entry {
  kept: KeptResult;
  onDisk: boolean;
  /** Its first save failed. Before that, it isn't offered. */
  waiting: boolean;
  saving: Promise<string> | null;
}

interface State {
  entries: Map<string, Entry>;
  read: string | null;
  unreadable: number;
}

const shared = globalThis as typeof globalThis & { __rnUnsavedResults?: State };
const state = (): State => (shared.__rnUnsavedResults ??= { entries: new Map(), read: null, unreadable: 0 });

const folder = (): string => path.join(dataDir(), "unsaved-results");
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function fileOf(id: string): string {
  if (!ID.test(id)) throw new Error("not a kept result's id");
  return path.join(folder(), `${id}.json`);
}

function parse(text: string, id: string): KeptResult | null {
  try {
    const kept = JSON.parse(text) as KeptResult;
    const ok = kept.id === id && (kept.tool === "airesponses" || kept.tool === "promptresearch") && typeof kept.scope === "string" && typeof kept.title === "string";
    return ok && kept.save?.tool === kept.tool && Number.isFinite(kept.keptAt) ? kept : null;
  } catch {
    return null;
  }
}

/** Every kept result. Reads the folder once. If it can't, it throws: it can't tell what's kept. */
function all(): Map<string, Entry> {
  const now = state();
  const dir = folder();
  if (now.read === dir) return now.entries;
  try {
    readFolder(now, dir);
  } catch (err) {
    throw new SavedUnavailable(err);
  }
  return now.entries;
}

function readFolder(now: State, dir: string): void {
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  let unreadable = 0;
  for (const name of names) {
    const id = name.endsWith(".json") ? name.slice(0, -".json".length) : "";
    if (!ID.test(id) || now.entries.has(id)) continue;
    const kept = parse(fs.readFileSync(path.join(dir, name), "utf8"), id);
    if (kept) now.entries.set(id, { kept, onDisk: true, waiting: true, saving: null });
    else {
      unreadable += 1;
      console.error(`[unsaved results] ${name} isn't a result this version can read. It's been left where it is.`);
    }
  }
  now.unreadable = unreadable;
  now.read = dir;
}

function write(kept: KeptResult): boolean {
  try {
    const file = fileOf(kept.id);
    fs.mkdirSync(folder(), { recursive: true });
    const handle = fs.openSync(`${file}.part`, "w", 0o600);
    try {
      fs.writeFileSync(handle, JSON.stringify(kept));
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(`${file}.part`, file);
    return true;
  } catch (err) {
    console.error("[unsaved results] a paid result couldn't be written to disk:", String((err as Error)?.message ?? err).slice(0, 200));
    return false;
  }
}

function release(id: string): void {
  state().entries.delete(id);
  try {
    fs.rmSync(fileOf(id), { force: true });
  } catch (err) {
    // After a restart it looks unsaved. Saving it again finds it in History, and saves nothing.
    console.error("[unsaved results] a saved result's copy couldn't be removed:", String((err as Error)?.message ?? err).slice(0, 200));
  }
}

/** The History row saved for this kept result, in any Brain, or null. It throws SavedUnavailable when it can't tell. */
export async function savedByKeptId(tool: KeptTool, id: string): Promise<{ id: string; scope: string } | null> {
  try {
    const waiting = bufferList(tool).find((row) => {
      try {
        return (JSON.parse(row.meta ?? "null") as { keptId?: unknown } | null)?.keptId === id;
      } catch {
        return false;
      }
    });
    if (waiting) return { id: waiting.id, scope: brainScopeOf(waiting.scope ?? "") };
    const client = await historyDb();
    if (!client) throw new Error("the database isn't open");
    const { rows } = await client.query<{ id: string; scope: string | null }>("SELECT id, scope FROM history WHERE tool = $1 AND meta->>'keptId' = $2 LIMIT 1", [tool, id]);
    return rows[0] ? { id: String(rows[0].id), scope: brainScopeOf(rows[0].scope ?? "") } : null;
  } catch (err) {
    throw new SavedUnavailable(err);
  }
}

/** Shares one save among everyone who asks. `first`: the route's own save, with none before it. */
function saveKept(entry: Entry, first: boolean): Promise<string> {
  entry.saving ??= (async () => {
    try {
      const before = first ? null : await savedByKeptId(entry.kept.tool, entry.kept.id);
      const saved = before?.id ?? (await saveHistory(entry.kept.save));
      release(entry.kept.id);
      return saved;
    } finally {
      entry.saving = null;
    }
  })();
  return entry.saving;
}

/**
 * Saves a paid result, keeping it first so a failed save loses nothing. Resolves to its History id, or
 * to `unsaved` when it couldn't be saved: `kept` false when there's no room, or the folder can't be read.
 */
export async function saveOrKeep(
  tool: KeptTool,
  scope: string,
  title: string,
  save: SaveHistoryInput,
): Promise<{ id: string } | { unsaved: { id: string; onDisk: boolean } | null }> {
  const id = randomUUID();
  const kept: KeptResult = { id, tool, scope: brainScopeOf(scope), title: title.slice(0, 200), keptAt: Date.now(), save: { ...save, scope: brainScopeOf(scope), meta: { ...save.meta, keptId: id } } };
  let entry: Entry | null = null;
  try {
    if (all().size + state().unreadable < KEPT_MAX) {
      entry = { kept, onDisk: false, waiting: false, saving: null };
      state().entries.set(id, entry);
      entry.onDisk = write(kept);
    }
  } catch (err) {
    console.error("[unsaved results] the kept results couldn't be read:", String((err as Error)?.message ?? err).slice(0, 200));
  }
  try {
    return { id: entry ? await saveKept(entry, true) : await saveHistory(kept.save) };
  } catch (err) {
    console.error(`[unsaved results] a paid ${tool} result couldn't be saved:`, String((err as Error)?.message ?? err).slice(0, 200));
    if (!entry) return { unsaved: null };
    entry.waiting = true;
    return { unsaved: { id, onDisk: entry.onDisk } };
  }
}

/** Saves a kept result again, for the site it belongs to. Free: it only writes to History. */
export async function saveAgain(tool: KeptTool, id: string, scope: string): Promise<string> {
  const brain = brainScopeOf(scope);
  const entry = all().get(id);
  if (!entry || entry.kept.tool !== tool) {
    // Saved meanwhile, by another window or an earlier try.
    const saved = await savedByKeptId(tool, id);
    if (saved && saved.scope === brain) return saved.id;
    throw new SaveRefused("not_kept");
  }
  if (entry.kept.scope !== brain) throw new SaveRefused("other_property");
  return saveKept(entry, false);
}

/** This site's kept results of one tool, newest first. It throws when the folder can't be read. */
export function waitingIn(tool: KeptTool, scope: string): { id: string; title: string; keptAt: number; onDisk: boolean }[] {
  const brain = brainScopeOf(scope);
  return [...all().values()]
    .filter((e) => e.waiting && e.kept.tool === tool && e.kept.scope === brain)
    .sort((a, b) => b.kept.keptAt - a.kept.keptAt)
    .map((e) => ({ id: e.kept.id, title: e.kept.title, keptAt: e.kept.keptAt, onDisk: e.onDisk }));
}
