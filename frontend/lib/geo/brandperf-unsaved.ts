/**
 * Brand Performance reports that have been paid for but aren't saved yet.
 *
 * Every finished report is kept here BEFORE its first save, in memory and in
 * SEOFY_DATA_DIR/brandperf-unsaved, and it's only removed once it's saved. So a failed save, a full disk
 * or a restart can't lose it. It can be saved again for free, as many times as needed. Until then, asking
 * for the same analysis returns this report instead of paying for another (lib/geo/brandperf-jobs.ts).
 *
 * SAVED ONCE: everyone who saves a report at the same time shares one save. A later try first looks in
 * History for this job's report, because an earlier one may have worked without saying so. If History
 * can't be read, nothing is saved, and they can try again.
 *
 * There are never more than KEPT_MAX: no new analysis starts when there's no room to keep its report.
 * None is ever dropped to make room, and a file that can't be read is left alone, but takes up room.
 *
 * Server-only. Nothing here can pay for anything.
 */

import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/backup/paths";
import { saveHistory } from "@/lib/history/store";
import type { SaveHistoryInput } from "@/lib/history/types";
import type { BrandPerfChoices } from "./brandperf-jobs";
import { savedByJob } from "./brandperf-saved";
import type { BrandPerfReport } from "./types";

export const KEPT_MAX = 20;

export interface KeptReport {
  /** Its job's id. */
  id: string;
  /** What makes another analysis the same one (brandperf-jobs keyOf). */
  key: string;
  /** Its brandPerfKey: what Analyze looks for, whichever competitors it used. */
  subject: string;
  /** The Brain it belongs to. */
  scope: string;
  choices: BrandPerfChoices;
  report: BrandPerfReport;
  finishedAt: number;
  /** Exactly what goes into History. */
  save: SaveHistoryInput;
}

/** The kept reports couldn't be read. It doesn't mean there are none. */
export class KeptUnavailable extends Error {
  constructor(cause: unknown) {
    super("kept_unavailable", { cause });
    this.name = "KeptUnavailable";
  }
}

/** Why a report can't be saved, as a code for the page. It's still kept. */
export class SaveRefused extends Error {
  constructor(readonly code: "not_kept" | "other_property" | "still_saving") {
    super(code);
    this.name = "SaveRefused";
  }
}

interface Entry {
  kept: KeptReport;
  /** It's in a file, so it's still here after a restart. */
  onDisk: boolean;
  /** Its first save failed or is taking too long. Before that, its job is still running. */
  waiting: boolean;
  /** A save that hasn't finished. Everyone who asks shares it. */
  saving: Promise<string> | null;
}

interface State {
  entries: Map<string, Entry>;
  /** The folder that's been read, so it's read once. */
  read: string | null;
  /** Files there that aren't reports this version can read. */
  unreadable: number;
}

const shared = globalThis as typeof globalThis & { __rnBrandPerfKept?: State };
const state = (): State => (shared.__rnBrandPerfKept ??= { entries: new Map(), read: null, unreadable: 0 });

const folder = (): string => path.join(dataDir(), "brandperf-unsaved");
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function fileOf(id: string): string {
  if (!ID.test(id)) throw new Error("not a job's id");
  return path.join(folder(), `${id}.json`);
}

/** The report in a file's text, or null when it isn't one. */
function parse(text: string, id: string): KeptReport | null {
  try {
    const kept = JSON.parse(text) as KeptReport;
    const words = [kept.key, kept.subject, kept.scope, kept.choices.domain, kept.choices.brand, kept.save.query];
    const ok = kept.id === id && words.every((w) => typeof w === "string") && Array.isArray(kept.choices.competitors) && Array.isArray(kept.report.competitors);
    return ok && kept.save.tool === "brandperf" && Number.isFinite(kept.finishedAt) ? kept : null;
  } catch {
    return null;
  }
}

/** Every kept report. Reads the folder the first time, and throws KeptUnavailable if it can't. */
function all(): Map<string, Entry> {
  const now = state();
  const dir = folder();
  if (now.read === dir) return now.entries;
  try {
    const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    let unreadable = 0;
    for (const name of names) {
      const id = name.endsWith(".json") ? name.slice(0, -".json".length) : "";
      if (!ID.test(id) || now.entries.has(id)) continue;
      const kept = parse(fs.readFileSync(path.join(dir, name), "utf8"), id);
      if (kept) now.entries.set(id, { kept, onDisk: true, waiting: true, saving: null });
      else {
        unreadable += 1;
        console.error(`[brandperf] ${name} isn't a report this version can read. It's been left where it is.`);
      }
    }
    now.unreadable = unreadable;
    now.read = dir;
    return now.entries;
  } catch (err) {
    throw new KeptUnavailable(err);
  }
}

/** Writes it under another name first, so a crash never leaves half a report. False when it couldn't be written. */
function write(kept: KeptReport): boolean {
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
    console.error("[brandperf] a paid report couldn't be written to disk, so it's only kept until the app closes:", String((err as Error)?.message ?? err).slice(0, 200));
    return false;
  }
}

/** Keeps a finished report until it's saved. It never throws: even with no disk, it stays in memory. */
export function keepReport(kept: KeptReport): void {
  const entry: Entry = { kept, onDisk: false, waiting: false, saving: null };
  state().entries.set(kept.id, entry);
  entry.onDisk = write(kept);
}

function release(id: string): void {
  state().entries.delete(id);
  try {
    fs.rmSync(fileOf(id), { force: true });
  } catch (err) {
    // After a restart, it looks unsaved. Saving it again finds it in History, and saves nothing.
    console.error("[brandperf] a saved report's copy couldn't be removed:", String((err as Error)?.message ?? err).slice(0, 200));
  }
}

/**
 * Saves a kept report in History once, and then stops keeping it. Resolves to its History id. `first`
 * is its job's own save, with none before it. Any later one looks for an earlier one's report first.
 */
export function saveKept(id: string, first = false): Promise<string> {
  const entry = state().entries.get(id);
  if (!entry) return Promise.reject(new SaveRefused("not_kept"));
  entry.saving ??= (async () => {
    try {
      const before = first ? null : await savedByJob(id);
      const saved = before?.id ?? (await saveHistory(entry.kept.save));
      release(id);
      return saved;
    } finally {
      entry.saving = null;
    }
  })();
  return entry.saving;
}

/** Its first save failed or is taking too long, so it can be shown, and saved again. */
export function waitToSave(id: string): void {
  const entry = state().entries.get(id);
  if (!entry) return;
  entry.waiting = true;
  if (!entry.onDisk) entry.onDisk = write(entry.kept);
}

/** Saves one again for the property it belongs to, waiting at most `wait` ms. It never pays for anything. */
export async function saveAgain(id: string, scope: string, wait = 15_000): Promise<string> {
  const entry = all().get(id);
  if (!entry) {
    // Another window saved it, or a slow save has finished since.
    const saved = await savedByJob(id);
    if (saved && saved.scope === scope) return saved.id;
    throw new SaveRefused("not_kept");
  }
  if (entry.kept.scope !== scope) throw new SaveRefused("other_property");
  return inTime(saveKept(id), wait, () => new SaveRefused("still_saving"));
}

/** The same promise, or an error once `ms` has passed. The work itself goes on. */
export function inTime<T>(work: Promise<T>, ms: number, late: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(late()), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

export interface WaitingReport {
  kept: KeptReport;
  onDisk: boolean;
}

const newestFirst = (a: WaitingReport, b: WaitingReport): number => b.kept.finishedAt - a.kept.finishedAt;
const waiting = (match: (kept: KeptReport) => boolean): WaitingReport[] =>
  [...all().values()].filter((entry) => entry.waiting && match(entry.kept)).map(({ kept, onDisk }) => ({ kept, onDisk })).sort(newestFirst);

/* Reports that are waiting to be saved. These throw KeptUnavailable when they can't tell. */

export const waitingById = (id: string): WaitingReport | null => waiting((kept) => kept.id === id)[0] ?? null;
/** Exactly this analysis's. */
export const waitingByKey = (key: string): WaitingReport | null => waiting((kept) => kept.key === key)[0] ?? null;
/** What Analyze opens: this Brain's, with this brandPerfKey, whichever competitors it used. */
export const waitingBySubject = (subject: string, scope: string): WaitingReport | null =>
  waiting((kept) => kept.subject === subject && kept.scope === scope)[0] ?? null;
export const waitingIn = (scope: string): WaitingReport[] => waiting((kept) => kept.scope === scope);

/** How many there are, with any being saved now and any file that can't be read. */
export const keptCount = (): number => all().size + state().unreadable;
