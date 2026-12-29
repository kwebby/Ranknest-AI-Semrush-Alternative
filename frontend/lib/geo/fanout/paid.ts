/**
 * Query Fan-Out's paid work: lookups, the "what to write" analysis, and Compare's AI report. Server-only.
 *
 * It makes sure that the same work is never paid for twice, and that nothing paid for is lost:
 *
 *  - startOnce checks and starts with no `await` in between. A second, identical request joins the first
 *    and gets its result, without paying.
 *  - Each price card has a token (cardToken). If the same work has finished since that card was shown (in
 *    another window, say), approving it opens that result, without paying. If that can't be told any
 *    more (the app has restarted), it's refused and the price is shown again.
 *  - Before anything is sent, a record is written to <SEOFY_DATA_DIR>/fanout-paid. If it can't be written,
 *    or it's unclear whether this was paid for already, nothing is sent.
 *  - Each paid reply goes into its record as soon as it arrives, before anything else is done with it. The
 *    record is removed only once everything in it is saved, or somebody discards it.
 *  - After a restart, a part that was sent but never answered may have been charged. It's never sent again
 *    by itself. The same work is refused until what's kept has been saved, finished or discarded.
 *  - There's a limit on how many records there are, and their size. When it's reached, new paid work is
 *    refused. A record is never removed to make room.
 *
 * One server process owns the data folder (as with the database), so what's running is kept in memory.
 * That's on globalThis, because each route can have its own copy of this module.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/backup/paths";

export type PaidKind = "lookup" | "analysis" | "report";

/**
 * waiting  not sent yet
 * sent     sent, with no reply yet. If it isn't running, it may have been charged
 * kept     paid for, and its reply is in `data`
 * saved    saved where it belongs
 * failed   it ended without a usable reply. `data` has the reply, if there was one
 */
export interface PaidPart {
  name: string;
  state: "waiting" | "sent" | "kept" | "saved" | "failed";
  data?: unknown;
  note?: string;
  /** What a saved one cost, as reported. */
  cost?: number;
}

export interface PaidWork<Order = unknown> {
  v: 1;
  id: string;
  kind: PaidKind;
  identity: string;
  /** The Brain it belongs to. */
  scope: string;
  /** The Search Console property it was bought for. AI chat doesn't name one, so then it's null. */
  property: string | null;
  /** The site it's about. */
  target: string;
  /** Everything needed to save or finish it. */
  order: Order;
  parts: PaidPart[];
  startedAt: string;
}

/** Who's asking: the site in the request, once it's been checked. */
export interface PaidOwner {
  scope: string;
  property: string;
  target: string;
}

/** Why nothing was sent, or nothing was changed. Nothing was spent. */
export class PaidRefused extends Error {
  constructor(
    readonly code: "waiting" | "full" | "unsure" | "busy" | "stale" | "unknown_work",
    message: string,
    readonly work?: string,
  ) {
    super(message);
  }
}

export const MAX_WORKS = 100;
export const MAX_BYTES = 32 * 1024 * 1024;

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const NAME = /^(lookup|analysis|report)\.([0-9a-f]{32})\.([0-9a-f-]{36})\.json$/;

interface Running {
  kind: PaidKind;
  id: string;
  identity: string;
  property: string | null;
  /** Room kept for what it may still write. */
  room: number;
  done: Promise<unknown>;
}
interface State {
  running: Map<string, Running>;
  /** What's being saved or discarded now. */
  busy: Map<string, { action: string; done: Promise<unknown> }>;
  /** The newest version of a record that couldn't be written to disk. */
  memory: Map<string, PaidWork>;
  /** This run of the app, and how much paid work has finished in it. */
  boot: string;
  count: number;
  /** The last few that finished, oldest first. */
  finished: { number: number; kind: PaidKind; identity: string; property: string | null; id: string; result: unknown }[];
}
/** How many finished results a price card can still be checked against. */
const FINISHED_KEPT = 50;
const state = (): State => {
  const g = globalThis as typeof globalThis & { __rnFanoutPaid?: State };
  return (g.__rnFanoutPaid ??= { running: new Map(), busy: new Map(), memory: new Map(), boot: randomUUID(), count: 0, finished: [] });
};

/* ───────────────────────────── the files ───────────────────────────── */

export const paidDir = (): string => path.join(dataDir(), "fanout-paid");
const fileOf = (w: Pick<PaidWork, "kind" | "identity" | "id">): string => path.join(paidDir(), `${w.kind}.${w.identity}.${w.id}.json`);

/** The records' names. None when the folder isn't there yet. Any other problem throws, so it's never taken for "none". */
function names(): string[] {
  try {
    return fs.readdirSync(paidDir()).filter((n) => NAME.test(n));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

function readFile(name: string): PaidWork {
  const work = JSON.parse(fs.readFileSync(path.join(paidDir(), name), "utf8")) as PaidWork;
  const [, kind, identity, id] = NAME.exec(name)!;
  if (work?.v !== 1 || work.kind !== kind || work.identity !== identity || work.id !== id || !Array.isArray(work.parts) || typeof work.scope !== "string") throw new Error("not a paid record");
  return work;
}

/** All of it or none of it: a crash part-way leaves the version before. */
function writeFile(work: PaidWork): void {
  const file = fileOf(work);
  const part = `${file}.part`;
  fs.mkdirSync(paidDir(), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(part, "w", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(work));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(part, file);
}

/** How much there is now, with the room kept for what's running. */
function used(): { works: number; bytes: number } {
  const s = state();
  let bytes = 0;
  const ids = new Set<string>();
  for (const name of names()) {
    bytes += fs.statSync(path.join(paidDir(), name)).size;
    ids.add(NAME.exec(name)![3]);
  }
  for (const [id, work] of s.memory) {
    if (!ids.has(id)) bytes += JSON.stringify(work).length;
    ids.add(id);
  }
  for (const r of s.running.values()) {
    bytes += r.room;
    ids.add(r.id);
  }
  return { works: ids.size, bytes };
}

/* ───────────────────────────── one piece of work ───────────────────────────── */

/** Changes one record, and writes every change to disk. */
export class Keeper<Order = unknown> {
  constructor(readonly work: PaidWork<Order>) {}

  get id(): string {
    return this.work.id;
  }
  part(name: string): PaidPart {
    const found = this.work.parts.find((p) => p.name === name);
    if (!found) throw new Error(`no part ${name}`);
    return found;
  }

  /** Just before a part is paid for. If this can't be written, it throws, and that part must not be sent. */
  send(name: string): void {
    const part = this.part(name);
    const before = { ...part };
    Object.assign(part, { state: "sent", data: undefined, note: undefined });
    try {
      writeFile(this.work);
    } catch (err) {
      Object.assign(part, before);
      throw cannotKeep(err);
    }
    state().memory.delete(this.id);
  }
  /** A paid reply. Call this before doing anything else with it. If it can't be written, it's kept in memory. */
  keep(name: string, data: unknown): void {
    Object.assign(this.part(name), { state: "kept", data, note: undefined });
    this.write();
  }
  saved(name: string, cost = 0): void {
    Object.assign(this.part(name), { state: "saved", data: undefined, cost });
    this.write();
  }
  failed(name: string, note: string, data?: unknown): void {
    Object.assign(this.part(name), { state: "failed", note, data });
    this.write();
  }
  /** Writes what was changed in `work` itself. */
  write(): boolean {
    try {
      writeFile(this.work);
      state().memory.delete(this.id);
      return true;
    } catch (err) {
      console.error("[fanout] could not write a paid record, so it is kept in memory:", (err as Error)?.message ?? err);
      state().memory.set(this.id, structuredClone(this.work) as PaidWork);
      return false;
    }
  }
  /** Everything in it is saved, or was discarded. */
  close(): void {
    fs.rmSync(fileOf(this.work), { force: true });
    state().memory.delete(this.id);
  }
}

const cannotKeep = (err: unknown): PaidRefused => {
  console.error("[fanout] could not write a paid record, so nothing was sent:", (err as Error)?.message ?? err);
  return new PaidRefused("unsure", "RanknestAI couldn't write to its data folder, so a paid answer might have been lost. Nothing was sent. Check that this computer has free space, then try again.");
};
const cannotTell = (err: unknown): PaidRefused => {
  console.error("[fanout] could not read the paid records:", (err as Error)?.message ?? err);
  return new PaidRefused("unsure", "RanknestAI couldn't check whether this was already paid for, so nothing was sent. Try again, and restart the app if it keeps happening.");
};

/** The same for two requests only when everything that changes the result or the price is the same. */
export const identityOf = (everything: unknown[]): string => createHash("sha256").update(JSON.stringify(everything)).digest("hex").slice(0, 32);

/** What a price question about AI calls showed: the AI model, and the size of its calls. */
export interface ApprovedAi {
  model?: string;
  tokens?: number;
}
/** Whether it would still cost what was approved: the same AI model, and no more. AI chat has no card, so it sends neither. */
export const stillApproved = (approved: ApprovedAi | undefined, model: string, tokens = 0): boolean =>
  (approved?.model === undefined || approved.model === model) && (approved?.tokens === undefined || tokens <= approved.tokens);
export const NOT_APPROVED = "The AI model, or the size of its calls, changed since the price was shown. Review it again. Nothing was sent.";

/** What a price card remembers: which work had finished when it was shown. Send it back with the approval. */
export function cardToken(): string {
  const s = state();
  return `${s.boot}.${s.count}`;
}

/** The same work, finished since this card was shown. Throws when that can't be told. No token (AI chat asks and starts at once): nothing to check. */
function finishedSince(card: string | undefined, kind: PaidKind, identity: string, property: string | null): State["finished"][number] | undefined {
  if (card === undefined) return undefined;
  const s = state();
  const [boot, from] = card.split(".");
  const number = Number(from);
  const oldest = s.count - s.finished.length;
  if (boot !== s.boot || !/^\d{1,9}$/.test(from ?? "") || number > s.count || number < oldest) throw new PaidRefused("stale", "The price card is out of date. Review it again. Nothing was sent.");
  return s.finished.find((f) => f.number >= number && f.kind === kind && f.identity === identity && sameProperty(f.property, property));
}

/** Work bought where no property is named (AI chat) matches any: its Brain and site are part of its identity. Two named ones must be the same. */
const sameProperty = (a: string | null, b: string | null): boolean => a === null || b === null || a === b;

/* ───────────────────────────── starting ───────────────────────────── */

export interface Start<Order, Result> {
  kind: PaidKind;
  identity: string;
  scope: string;
  property: string | null;
  target: string;
  order: Order;
  parts: PaidPart[];
  /** The most its record may take on disk. */
  room: number;
  /** The token of the price card that was approved. */
  card?: string;
  /** Does the paid work. The record is on disk by the time this is called. */
  run: (keeper: Keeper<Order>) => Promise<Result>;
}

/** The promise is registered before `run` is called, so a request that arrives meanwhile joins it. */
function begin<Order, Result>(keeper: Keeper<Order>, room: number, run: (keeper: Keeper<Order>) => Promise<Result>): Promise<Result> {
  const { kind, id, identity, property } = keeper.work;
  const done = Promise.resolve()
    .then(() => run(keeper))
    .then((result) => {
      const s = state();
      s.finished.push({ number: s.count, kind, identity, property, id, result });
      s.count += 1;
      if (s.finished.length > FINISHED_KEPT) s.finished.shift();
      return result;
    })
    .finally(() => state().running.delete(id));
  state().running.set(id, { kind, id, identity, property, room, done });
  return done;
}

/**
 * Starts this work, or joins the same work that's already running. Synchronous from its first check to
 * the moment it's registered, so two requests at the same moment can't both start it. Throws
 * PaidRefused, with nothing sent, when the same work is waiting for someone, there's no room, or it
 * can't be sure.
 */
export function startOnce<Order, Result>(start: Start<Order, Result>): { joined: boolean; id: string; done: Promise<Result> } {
  const s = state();
  for (const r of s.running.values()) {
    if (r.kind === start.kind && r.identity === start.identity && sameProperty(r.property, start.property)) return { joined: true, id: r.id, done: r.done as Promise<Result> };
  }
  const already = finishedSince(start.card, start.kind, start.identity, start.property);
  if (already) return { joined: true, id: already.id, done: Promise.resolve(already.result as Result) };
  const waiting = (work: string) => new PaidRefused("waiting", "This was already paid for, and what came back is still waiting. Save, finish or discard it first. Nothing was sent.", work);
  let usedNow: { works: number; bytes: number };
  try {
    for (const name of names()) {
      const [, kind, identity, id] = NAME.exec(name)!;
      if (kind !== start.kind || identity !== start.identity) continue;
      if (sameProperty(readFile(name).property, start.property)) throw waiting(id);
    }
    for (const w of s.memory.values()) if (w.kind === start.kind && w.identity === start.identity && sameProperty(w.property, start.property)) throw waiting(w.id);
    usedNow = used();
  } catch (err) {
    throw err instanceof PaidRefused ? err : cannotTell(err);
  }
  if (usedNow.works + 1 > MAX_WORKS || usedNow.bytes + start.room > MAX_BYTES) {
    throw new PaidRefused("full", "There's no room left to keep paid answers safely, because too many are waiting to be saved. Save or discard some in Query Fan-Out first. Nothing was sent.");
  }
  const { kind, identity, scope, property, target, order, parts } = start;
  const work: PaidWork<Order> = { v: 1, id: randomUUID(), kind, identity, scope, property, target, order, parts, startedAt: new Date().toISOString() };
  try {
    writeFile(work);
  } catch (err) {
    throw cannotKeep(err);
  }
  return { joined: false, id: work.id, done: begin(new Keeper(work), start.room, start.run) };
}

/** Finishes work that stopped part-way, or joins that if it's already being done. As synchronous as startOnce. */
export function continueOnce<Order, Result>(owner: PaidOwner, kind: PaidKind, id: string, room: number, run: (keeper: Keeper<Order>) => Promise<Result>, check: (work: PaidWork<Order>) => void = () => undefined): { joined: boolean; done: Promise<Result> } {
  const s = state();
  const work = ownWork<Order>(owner, kind, id);
  const running = s.running.get(id);
  if (running) return { joined: true, done: running.done as Promise<Result> };
  if (s.busy.has(id)) throw busy();
  check(work);
  return { joined: false, done: begin(new Keeper(work), room, run) };
}

/* ───────────────────────────── what's kept ───────────────────────────── */

const busy = () => new PaidRefused("busy", "This is still being worked on. Try again in a moment.");
const unknownWork = () => new PaidRefused("unknown_work", "This site has no such paid work waiting. It may have been saved or discarded already.");

export const isRunningWork = (id: string): boolean => state().running.has(id);
/** Whether its newest version is on disk. If not, closing the app would lose it. */
export const isOnDisk = (id: string): boolean => !state().memory.has(id);

export function owns(owner: PaidOwner, work: Pick<PaidWork, "scope" | "property" | "target">): boolean {
  if (!owner.scope || !owner.property || work.scope !== owner.scope) return false;
  return work.property === null ? work.target === owner.target : work.property === owner.property;
}

/** One piece of work, only if this site owns it. Another site's looks the same as one that doesn't exist. */
export function ownWork<Order>(owner: PaidOwner, kind: PaidKind, id: string): PaidWork<Order> {
  if (!ID.test(id)) throw unknownWork();
  let work: PaidWork | undefined = state().memory.get(id);
  if (!work) {
    try {
      const name = names().find((n) => n.startsWith(`${kind}.`) && n.endsWith(`.${id}.json`));
      work = name ? readFile(name) : undefined;
    } catch (err) {
      throw cannotTell(err);
    }
  }
  if (!work || work.kind !== kind || !owns(owner, work)) throw unknownWork();
  return structuredClone(work) as PaidWork<Order>;
}

/** This site's work of one kind, oldest first: running, or waiting for someone. A record that can't be read is left alone. */
export function ownWorks<Order>(owner: PaidOwner, kind: PaidKind): PaidWork<Order>[] {
  const found = new Map<string, PaidWork>();
  let all: string[];
  try {
    all = names();
  } catch (err) {
    // Never shown as "nothing is waiting".
    throw cannotTell(err);
  }
  for (const name of all) {
    if (!name.startsWith(`${kind}.`)) continue;
    try {
      const work = readFile(name);
      found.set(work.id, work);
    } catch (err) {
      console.error("[fanout] a paid record can't be read, and was left as it is:", name, (err as Error)?.message ?? err);
    }
  }
  for (const [id, work] of state().memory) if (work.kind === kind) found.set(id, work);
  return [...found.values()].filter((w) => owns(owner, w)).sort((a, b) => a.startedAt.localeCompare(b.startedAt)) as PaidWork<Order>[];
}

/**
 * Saves or discards one piece of work. Free. The same action arriving twice at once is done once, and
 * both get its result. Refused while the work is running, or another action is changing it.
 */
export function changeOnce<Order, Result>(owner: PaidOwner, kind: PaidKind, id: string, action: string, change: (keeper: Keeper<Order>) => Promise<Result>): Promise<Result> {
  const s = state();
  const work = ownWork<Order>(owner, kind, id);
  const now = s.busy.get(id);
  if (now?.action === action) return now.done as Promise<Result>;
  if (now || s.running.has(id)) throw busy();
  const done = Promise.resolve()
    .then(() => change(new Keeper(work)))
    .finally(() => s.busy.delete(id));
  s.busy.set(id, { action, done });
  return done;
}

/** Discards it for good. Only after someone was told what would be lost, and said yes. */
export function discardWork(owner: PaidOwner, kind: PaidKind, id: string): Promise<void> {
  return changeOnce(owner, kind, id, "discard", async (keeper) => keeper.close());
}

/** For tests: forgets what's in memory, as a restart does. What's on disk stays. */
export function forgetPaidMemory(): void {
  if (process.env.NODE_ENV === "production") throw new Error("forgetPaidMemory is only for tests");
  const s = state();
  s.running.clear();
  s.busy.clear();
  s.memory.clear();
  Object.assign(s, { boot: randomUUID(), count: 0, finished: [] });
}
