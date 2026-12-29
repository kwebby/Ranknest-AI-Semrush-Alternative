/**
 * Images that Carousels and Thumb AI are paying for, or have paid for but haven't saved yet. Server-only.
 *
 * It makes sure that nothing paid for is lost, and that nothing that may have been paid for is paid for
 * again without asking:
 *
 *  - Just before each paid request, a record is written to <SEOFY_DATA_DIR>/paid-images. If it can't be
 *    written, or the records can't be read, nothing is sent.
 *  - The image is kept beside its record as soon as it arrives, before anything else is done with it. If
 *    the disk is the problem, it's kept in memory, and the page says it'll be lost when the app closes.
 *  - The record is removed only once its image is saved, or when someone deletes the image or the slide
 *    or thumbnail it's for. It's never removed to make room: at the limit, new paid images are refused.
 *  - A request that ends without an image may have been charged for, unless its error is certain that it
 *    wasn't (./image-charge.ts). So may one the app closed on. Another one is then refused until someone
 *    has been told, and asks for it (`tryAgain`). Nothing is ever tried again by itself.
 *
 * Each record belongs to one carousel slide or one thumbnail project. The record's token names its image's
 * file for good, so saving it again never makes a second copy. Saving never pays for anything.
 *
 * Some providers answer with a link to the image. It can hold a private token, so it's only ever in the
 * record (a private file, which backups and clean-ups don't include), and never in a log, an error or an
 * answer.
 *
 * Checking and starting has no `await` in it. One server process owns the data folder (as with the
 * database), so what's running is kept in memory. That's on globalThis, because each route can have its
 * own copy of this module.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/backup/paths";
import { pg } from "@/lib/db/pg";
import { chargeOf } from "./image-charge";
import { downloadImage } from "./image-openrouter";

/** The one carousel slide, thumbnail project or AI Flow post that a paid image is for. */
export interface PaidOwner {
  tool: "carousel" | "thumb" | "flow";
  /** The carousel's id, the project's or the flow's. */
  id: string;
  /** The carousel's slide, or the flow's post node, by its id. Thumbnails don't have one. */
  slide?: string;
}

/**
 * sent    it's been asked for, with no answer yet. If nothing is waiting for one, it's "unsure"
 * unsure  it ended without an image, and may have been charged for
 * kept    it's been paid for, and the image (or a link to it) is here
 * lost    it's been paid for, and can't be recovered
 */
type PaidState = "sent" | "unsure" | "kept" | "lost";

export interface PaidRecord<Save = unknown> {
  v: 1;
  token: string;
  owner: PaidOwner;
  /** The site it was bought for, if there was one. */
  site: string | null;
  /** Where it is, for a message: "carousel #12". */
  label: string;
  state: PaidState;
  /** The same for two requests only when they'd make the same image. */
  request: string;
  at: string;
  /** What the tool needs to save the image. */
  save: Save;
  /** Why it's "unsure" or "lost". */
  why?: string;
  /** Never leaves this file. */
  link?: string;
  mime?: string;
  /** The image is only in memory, because it couldn't be written to disk. */
  memory?: true;
}

/** What the page may know about a record. */
export interface WaitingImage {
  token: string;
  slide: string | null;
  state: "unsure" | "kept" | "lost";
  message: string;
  at: string;
}

export type PaidRefusalCode =
  | "maybe_charged"
  | "image_lost"
  | "image_not_downloaded"
  | "paid_images_full"
  | "cannot_keep"
  | "cannot_check"
  | "not_kept"
  | "wrong_site"
  | "busy";

/** Why there's no image, or nothing was changed. `message` is for the person. Unless it was `started`, nothing was paid for. */
export class PaidRefused extends Error {
  constructor(
    readonly code: PaidRefusalCode,
    message: string,
    /** The record it's about. Sending it back as `tryAgain` is the person's yes. */
    readonly token?: string,
    /** This request was sent, and may have been charged for. */
    readonly started = false,
  ) {
    super(message);
    this.name = "PaidRefused";
  }
}

export const MAX_RECORDS = 100;
export const MAX_BYTES = 500 * 1024 * 1024;
/** Of those, how much can be in memory only. */
export const MAX_IN_MEMORY = 10;
export const MAX_MEMORY_BYTES = 200 * 1024 * 1024;
/** Room kept for each image that's still being made. A bigger one is still kept. */
export const ROOM = 20 * 1024 * 1024;

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const ID = new RegExp(`^${UUID}$`);
const FOLDER = new RegExp(`^(carousel|thumb|flow)-(${UUID})$`);
const RECORD = new RegExp(`^(${UUID})\\.json$`);
const IMAGE = new RegExp(`^(${UUID})\\.image\\.([a-z0-9]{1,5})$`);
const PART = new RegExp(`^${UUID}\\.(?:json|image\\.[a-z0-9]{1,5})\\.part$`);

interface State {
  /** Being made or saved now, by its token. Nothing else may change or remove it. */
  live: Set<string>;
  /** What couldn't be written to disk: the newest record, and its image. */
  memory: Map<string, { record: PaidRecord; image: { bytes: Buffer; ext: string } | null }>;
  /** Carousels and projects deleted while one of their images was being made. */
  deleted: Set<string>;
  /** When forgetGone last looked. */
  looked: number;
}
const state = (): State => {
  const g = globalThis as typeof globalThis & { __ranknestPaidImages?: State };
  return (g.__ranknestPaidImages ??= { live: new Set(), memory: new Map(), deleted: new Set(), looked: 0 });
};

/* ───────────────────────────── the files ───────────────────────────── */

type Doc = Pick<PaidOwner, "tool" | "id">;

export const paidImagesDir = (): string => path.join(dataDir(), "paid-images");
const folderOf = (doc: Doc): string => `${doc.tool}-${doc.id}`;

function dirOf(doc: Doc): string {
  if (!FOLDER.test(folderOf(doc))) throw new Error("not a carousel's, a thumbnail's or a flow's id");
  return path.join(paidImagesDir(), folderOf(doc));
}

/** The names in a folder. None when the folder isn't there. Any other problem throws, so it's never taken for "none". */
function namesIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** All of it or none of it: a crash part-way leaves what was there before. */
function writeWhole(dir: string, name: string, data: string | Buffer): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const part = path.join(dir, `${name}.part`);
  try {
    const fd = fs.openSync(part, "w", 0o600);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(part, path.join(dir, name));
  } catch (err) {
    // Half of it is no use, and on a full disk it takes up the room that's needed.
    fs.rmSync(part, { force: true });
    throw err;
  }
}

const writeRecord = (r: PaidRecord): void => writeWhole(dirOf(r.owner), `${r.token}.json`, JSON.stringify(r));

function parse(doc: Doc, name: string): PaidRecord {
  const r = JSON.parse(fs.readFileSync(path.join(dirOf(doc), name), "utf8")) as PaidRecord;
  const ok =
    r?.v === 1 &&
    `${r.token}.json` === name &&
    r.owner?.tool === doc.tool &&
    r.owner.id === doc.id &&
    ["sent", "unsure", "kept", "lost"].includes(r.state) &&
    typeof r.request === "string" &&
    typeof r.at === "string" &&
    typeof r.save === "object";
  if (!ok) throw new Error("not a paid image's record");
  return r;
}

const CUT_OFF = "RanknestAI closed before the answer came back.";
const CLOSED = "it was only in memory when RanknestAI closed";
const NO_FILE = "its file isn't there any more";
const EXPIRED = "the provider's link to it has expired";

/**
 * Every record of a carousel or project as it is now, oldest first. Throws if they can't all be read: one
 * that can't be could be the image somebody is about to pay for again.
 */
function readAll(doc: Doc): PaidRecord[] {
  // With an id that can't be one, there's nothing to read.
  if (!FOLDER.test(folderOf(doc))) return [];
  const { live, memory } = state();
  const names = namesIn(dirOf(doc));
  const images = new Set(names.flatMap((n) => IMAGE.exec(n)?.[1] ?? []));
  const found = new Map<string, PaidRecord>();
  for (const name of names) {
    const token = RECORD.exec(name)?.[1];
    if (!token || memory.has(token)) continue;
    const r = parse(doc, name);
    // The image is written before its record says so, so it counts whatever the record says.
    if (!live.has(token) && !images.has(token)) {
      if (r.state === "sent") Object.assign(r, { state: "unsure", why: CUT_OFF });
      else if (r.state === "kept" && !r.link) Object.assign(r, { state: "lost", why: r.memory ? CLOSED : NO_FILE });
    } else if (!live.has(token)) Object.assign(r, { state: "kept" });
    found.set(token, r);
  }
  for (const { record } of memory.values()) {
    if (record.owner.tool === doc.tool && record.owner.id === doc.id) found.set(record.token, { ...record });
  }
  return [...found.values()].sort((a, b) => a.at.localeCompare(b.at));
}

const cannotCheck = (err: unknown): PaidRefused => {
  console.error("[images] couldn't read the paid images that are waiting:", (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name);
  return new PaidRefused(
    "cannot_check",
    "RanknestAI couldn't check whether this image has already been paid for, so nothing was started or paid for. Try again, and restart the app if it keeps happening.",
  );
};

/** The records for one slide or project that nothing is working on, oldest first. Throws PaidRefused if they can't be read. */
function recordsFor(owner: PaidOwner): PaidRecord[] {
  try {
    return readAll(owner).filter((r) => r.owner.slide === owner.slide && !state().live.has(r.token));
  } catch (err) {
    throw cannotCheck(err);
  }
}

/** Removes a record and its image, in that order: an image with no record is a leftover, but a record with no image would look lost. */
function remove(doc: Doc, token: string): void {
  if (!ID.test(token)) throw new Error("not a token");
  const dir = dirOf(doc);
  fs.rmSync(path.join(dir, `${token}.json`), { force: true });
  state().memory.delete(token);
  for (const name of namesIn(dir)) {
    if (IMAGE.exec(name)?.[1] === token || (PART.test(name) && name.startsWith(token))) fs.rmSync(path.join(dir, name), { force: true });
  }
  if (!namesIn(dir).length) fs.rmSync(dir, { recursive: true, force: true });
}

/** Writes what's only in memory to disk, in case there's room for it now. */
function writeDown(): void {
  const { live, memory } = state();
  for (const [token, { record, image }] of memory) {
    if (live.has(token)) continue;
    const { memory: _inMemory, link, ...rest } = record;
    try {
      if (image) writeWhole(dirOf(record.owner), `${token}.image.${image.ext}`, image.bytes);
      writeRecord(image || !link ? rest : { ...rest, link });
      memory.delete(token);
    } catch {
      return;
    }
  }
}

/** How much is kept now, with room for what's still being made. */
function used(): { records: number; bytes: number; inMemory: number; memoryBytes: number; labels: string[] } {
  const { live, memory } = state();
  const tokens = new Set<string>([...live, ...memory.keys()]);
  const labels = new Set<string>();
  let bytes = live.size * ROOM;
  for (const folder of namesIn(paidImagesDir())) {
    const [, tool, id] = FOLDER.exec(folder) ?? [];
    if (!id) continue;
    const doc = { tool: tool as PaidOwner["tool"], id };
    for (const name of namesIn(dirOf(doc))) {
      const token = RECORD.exec(name)?.[1];
      if (token) {
        tokens.add(token);
        try {
          labels.add(parse(doc, name).label);
        } catch {
          /* it still takes up room */
        }
      }
      bytes += fs.statSync(path.join(dirOf(doc), name)).size;
    }
  }
  let memoryBytes = live.size * ROOM;
  for (const { record, image } of memory.values()) {
    memoryBytes += image?.bytes.length ?? 0;
    labels.add(record.label);
  }
  return { records: tokens.size, bytes, inMemory: memory.size + live.size, memoryBytes, labels: [...labels] };
}

/* ───────────────────────────── one paid image ───────────────────────────── */

/** The end of a file's name, made the way lib/thumbs/files makes one. */
const extOf = (mime: string): string => (mime.split("/")[1]?.split(/[+;]/)[0] ?? "").replace(/[^a-z0-9]/gi, "").slice(0, 5).toLowerCase() || "png";

/**
 * One paid image, while something is making or saving it. Call exactly one of `failed`, `close` or
 * `release` at the end.
 */
export class PaidImage<Save = unknown> {
  constructor(readonly record: PaidRecord<Save>, private readonly replaces: readonly string[] = []) {
    state().live.add(record.token);
  }

  get token(): string {
    return this.record.token;
  }

  /** Whether it'd still be here if the app closed now. */
  get onDisk(): boolean {
    return !state().memory.has(this.token);
  }

  /** The request ended without an image. Says whether it was charged for, as far as anyone can tell. */
  failed(err: unknown): "no" | "unknown" {
    const charged = chargeOf(err) === "no" ? "no" : "unknown";
    if (charged === "no") {
      this.quietly("remove", () => remove(this.record.owner, this.token));
    } else {
      this.record.state = "unsure";
      this.record.why = whyOf(err).slice(0, 300);
      this.write();
      this.settleOlder();
    }
    this.release();
    return charged;
  }

  /** What came back. Call this before doing anything else with it. It never throws. */
  keep(image: { bytes: Buffer | null; link: string | null; mime: string }): void {
    Object.assign(this.record, { state: "kept", mime: image.mime });
    if (image.bytes) this.keepBytes(image.bytes, image.mime);
    else {
      if (image.link) this.record.link = image.link;
      this.write();
    }
    this.settleOlder();
  }

  /**
   * The image, downloaded first if all we have is its link. Free. Throws PaidRefused when it can't be had:
   * now (it's still kept), or ever again (it's "lost").
   */
  async image(): Promise<{ bytes: Buffer; ext: string }> {
    const held = state().memory.get(this.token)?.image;
    if (held) return held;
    const dir = dirOf(this.record.owner);
    const name = namesIn(dir).find((n) => IMAGE.exec(n)?.[1] === this.token);
    if (name) return { bytes: fs.readFileSync(path.join(dir, name)), ext: IMAGE.exec(name)![2] };
    const { link, mime = "image/png" } = this.record;
    if (link) {
      const got = await downloadImage(link, mime);
      if (got.bytes?.length) {
        this.keepBytes(got.bytes, got.mime);
        return { bytes: got.bytes, ext: extOf(got.mime) };
      }
      const status = got.bytes ? null : got.status;
      // Too busy, too slow or too early: it may still be there.
      if (status !== null && status >= 400 && status < 500 && ![408, 425, 429].includes(status)) throw this.lose(EXPIRED);
      throw new PaidRefused("image_not_downloaded", "The image was made and paid for, but it couldn't be downloaded. It's been kept, so you can save it again for free.", this.token);
    }
    throw this.lose(NO_FILE);
  }

  /** It's saved where it belongs, or there's nowhere left to save it. Removes what was kept. */
  close(): void {
    this.quietly("remove", () => remove(this.record.owner, this.token));
    state().live.delete(this.token);
  }

  /** It isn't saved, so it stays kept. */
  release(): void {
    const { live, deleted } = state();
    live.delete(this.token);
    if (deleted.has(folderOf(this.record.owner))) this.quietly("remove", () => remove(this.record.owner, this.token));
  }

  private keepBytes(bytes: Buffer, mime: string): void {
    const ext = extOf(mime);
    const was = { link: this.record.link, memory: this.record.memory };
    this.record.mime = mime;
    delete this.record.link;
    delete this.record.memory;
    try {
      writeWhole(dirOf(this.record.owner), `${this.token}.image.${ext}`, bytes);
      writeRecord(this.record);
      state().memory.delete(this.token);
    } catch (err) {
      console.error("[images] a paid image couldn't be written to disk, so it's only kept in memory:", (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name);
      // With its link, it can still be downloaded after a restart. Otherwise, it can't.
      if (was.link) this.record.link = was.link;
      else this.record.memory = true;
      state().memory.set(this.token, { record: this.record, image: { bytes, ext } });
      this.quietly("write", () => writeRecord(this.record));
    }
  }

  private write(): void {
    try {
      writeRecord(this.record);
      state().memory.delete(this.token);
    } catch (err) {
      console.error("[images] a paid image's record couldn't be written, so it's kept in memory:", (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name);
      state().memory.set(this.token, { record: this.record, image: state().memory.get(this.token)?.image ?? null });
    }
  }

  private lose(why: string): PaidRefused {
    Object.assign(this.record, { state: "lost", why });
    delete this.record.link;
    this.write();
    return new PaidRefused("image_lost", `${lostImage(this.record)} Making it again is another charge.`, this.token);
  }

  /** The requests somebody agreed to make again. This one takes their place, now that it may have been charged for. */
  private settleOlder(): void {
    for (const token of this.replaces) if (!state().live.has(token)) this.quietly("remove", () => remove(this.record.owner, token));
  }

  private quietly(what: string, run: () => void): void {
    try {
      run();
    } catch (err) {
      console.error(`[images] couldn't ${what} a paid image's record:`, (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name);
    }
  }
}

const lostImage = (r: PaidRecord): string => `This image was made and paid for, but ${r.why ?? NO_FILE}, so it can't be recovered.`;

/** What to say about a record that's in the way of paying again. */
function refusalFor(r: PaidRecord): PaidRefused {
  return r.state === "lost"
    ? new PaidRefused("image_lost", `${lostImage(r)} Nothing new was started. Making it again is another charge.`, r.token)
    : new PaidRefused(
        "maybe_charged",
        "An earlier request for this image didn't finish, and RanknestAI can't tell whether the provider charged for it. Nothing new was started. If you try again, you could be charged twice.",
        r.token,
      );
}

const TIMED_OUT = "The image request timed out.";
const whyOf = (err: unknown): string => ((err as Error | null)?.name === "TimeoutError" ? TIMED_OUT : String((err as Error | null)?.message ?? "").trim());

/** What to say when a request ends and nobody can tell whether it was charged for. */
export function cannotTell(err: unknown): string {
  const why = (typeof err === "string" ? err : whyOf(err)) || "The image request didn't finish.";
  return `${why}${/[.!?]$/.test(why) ? "" : "."} RanknestAI can't tell whether the provider charged for it, so it won't try again by itself. If you try again, you could be charged twice.`;
}

/* ───────────────────────────── paying ───────────────────────────── */

export const requestKey = (everything: unknown[]): string => createHash("sha256").update(JSON.stringify(everything)).digest("hex");

export interface PaidOrder<Save> {
  owner: PaidOwner;
  site: string | null;
  label: string;
  request: string;
  save: Save;
  /** The person's yes to paying again: the token of the record they were told about. */
  tryAgain?: string | null;
}

/**
 * Writes the record for one paid image. Call it just before the request is sent, and don't send it if
 * this throws. Nothing is awaited from the first check to the record being on disk.
 *
 * It refuses while an earlier request may have been charged for, or its image was lost, unless `tryAgain`
 * names the newest of those. That yes covers one request, which takes their place. If it's refused before
 * any work, it was never charged for, so they stay and it asks again.
 */
export function startPaid<Save>(order: PaidOrder<Save>): PaidImage<Save> {
  const { tryAgain, ...rest } = order;
  writeDown();
  const unsettled = recordsFor(order.owner).filter((r) => r.state === "unsure" || r.state === "lost");
  const newest = unsettled.at(-1);
  if (newest && newest.token !== tryAgain) throw refusalFor(newest);

  let now: ReturnType<typeof used>;
  try {
    now = used();
  } catch (err) {
    throw cannotCheck(err);
  }
  if (now.records >= MAX_RECORDS || now.bytes + ROOM > MAX_BYTES || now.inMemory >= MAX_IN_MEMORY || now.memoryBytes + ROOM > MAX_MEMORY_BYTES) {
    const where = now.labels.slice(0, 5).join(", ");
    throw new PaidRefused(
      "paid_images_full",
      `RanknestAI is already keeping as many unsaved images as it can, so nothing new was started or paid for. Save or delete some of them first${where ? `: they're in ${where}${now.labels.length > 5 ? " and others" : ""}` : ""}.`,
    );
  }

  const record: PaidRecord<Save> = { v: 1, token: randomUUID(), state: "sent", at: new Date().toISOString(), ...rest };
  try {
    writeRecord(record);
  } catch (err) {
    console.error("[images] couldn't write a paid image's record, so nothing was sent:", (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name);
    throw new PaidRefused(
      "cannot_keep",
      "RanknestAI couldn't write to its data folder, so a paid image might have been lost. Nothing was started or paid for. Check that this computer has free space, then try again.",
    );
  }
  return new PaidImage(record, unsettled.map((r) => r.token));
}

/** An image as it came back: the image itself, or a link to it. */
export interface Arrived {
  bytes: Buffer | null;
  link: string | null;
  mime: string;
}

/**
 * Pays for one image and keeps it, ready to be saved. `send` makes the request, and has to call what
 * it's given just before it's sent. `check` runs at the same moment: if it throws, nothing is sent.
 *
 * It throws PaidRefused when a person has to decide something. `started` says whether this request may
 * have been charged for. Any other error is certainly free.
 */
export async function payForImage<Save>(
  order: PaidOrder<Save>,
  send: (beforeSend: () => void) => Promise<readonly Arrived[]>,
  check: () => void = () => undefined,
): Promise<PaidImage<Save>> {
  const sent: { image: PaidImage<Save> | null } = { image: null };
  try {
    const images = await send(() => {
      check();
      sent.image = startPaid(order);
    });
    const image = images.find((i) => i.bytes?.length) ?? images.find((i) => i.link);
    if (!image) throw new Error("no usable image returned");
    if (!sent.image) throw new Error("an image was made with no record of it");
    sent.image.keep(image);
    return sent.image;
  } catch (err) {
    if (!sent.image || sent.image.failed(err) === "no") throw err;
    throw new PaidRefused("maybe_charged", cannotTell(err), sent.image.token, true);
  }
}

/* ───────────────────────────── saved straight away ───────────────────────────── */

/** Who one paid image is for, when the tool saves it as soon as it arrives (AI Flow). */
export interface PaidFor {
  owner: PaidOwner;
  site: string | null;
  /** Where it is, for a message: "an AI Flow post". */
  label: string;
  /** The person's yes to paying again, after being told an earlier request may have been charged for. */
  tryAgain?: string | null;
}

/** What's being paid for now through payOnce, so the same request joins it instead of paying again. */
const joins = (): Map<string, Promise<string>> => {
  const g = globalThis as typeof globalThis & { __ranknestPaidJoins?: Map<string, Promise<string>> };
  return (g.__ranknestPaidJoins ??= new Map());
};

/**
 * One paid image, saved by `save` as soon as it arrives, which answers with where it is. The same request
 * for the same owner while one is running joins it. An image already paid for with exactly this request,
 * and kept because it couldn't be saved, is saved instead, for free. Otherwise it's paid for with a
 * record, so an image lost on the way is kept, and a request that may have been charged for is asked
 * about before paying again. Throws PaidRefused when a person has to decide something.
 */
export function payOnce(
  paid: PaidFor,
  request: string,
  send: (beforeSend: () => void) => Promise<readonly Arrived[]>,
  save: (bytes: Buffer, ext: string) => Promise<string>,
): Promise<string> {
  const key = JSON.stringify([folderOf(paid.owner), paid.owner.slide ?? null, request]);
  const running = joins();
  const already = running.get(key);
  if (already) return already;
  const job = (async () => {
    let image = keptFor<null>(paid.owner, request);
    if (image && image.record.site && paid.site && image.record.site !== paid.site) {
      image.release();
      image = null;
    }
    image ??= await payForImage({ ...paid, request, save: null }, send);
    let got: { bytes: Buffer; ext: string };
    try {
      got = await image.image();
    } catch (err) {
      image.release();
      throw err;
    }
    let where: string;
    try {
      where = await save(got.bytes, got.ext);
    } catch (err) {
      image.release();
      console.error("[images] couldn't save a paid image, so it's kept:", (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name);
      throw new PaidRefused(
        "cannot_keep",
        "The image was made and paid for, but RanknestAI couldn't save it. It's been kept, so trying again saves it for free. Check that this computer has free space.",
        image.token,
      );
    }
    image.close();
    return where;
  })();
  running.set(key, job);
  const done = () => {
    if (running.get(key) === job) running.delete(key);
  };
  job.then(done, done);
  return job;
}

/* ───────────────────────────── what's kept ───────────────────────────── */

/**
 * Whether paying for another of this slide's or project's images would be refused, before anything else
 * is done. startPaid checks it again. Throws PaidRefused.
 */
export function checkPaid(owner: PaidOwner, tryAgain?: string | null): void {
  const newest = recordsFor(owner).findLast((r) => r.state === "unsure" || r.state === "lost");
  if (newest && newest.token !== tryAgain) throw refusalFor(newest);
}

/** The newest image kept for exactly this request, ready to be saved. Throws PaidRefused if that can't be checked. */
export function keptFor<Save>(owner: PaidOwner, request: string): PaidImage<Save> | null {
  const found = recordsFor(owner).findLast((r) => r.state === "kept" && r.request === request);
  return found ? new PaidImage(found as PaidRecord<Save>) : null;
}

/** How many of this slide's or project's images are kept and not saved. Throws PaidRefused if that can't be checked. */
export const keptCount = (owner: PaidOwner): number => recordsFor(owner).filter((r) => r.state === "kept").length;

/** A record that only its own slide or project can use, and only for the site it was bought for. */
function ownRecord(owner: PaidOwner, site: string | null, token: string): PaidRecord {
  if (state().live.has(token)) throw new PaidRefused("busy", "This image is already being made or saved. Try again when that's done.");
  const found = recordsFor(owner).find((r) => r.token === token);
  if (!found) throw new PaidRefused("not_kept", "This image isn't waiting here any more. It may already have been saved or deleted.");
  if (found.site && site && found.site !== site) throw new PaidRefused("wrong_site", "This image was made for a different site, so it can't be used here. Nothing was changed.");
  return found;
}

/**
 * One kept image, ready to be saved. `site` is the one its carousel or thumbnail belongs to now. Nothing
 * else can save or delete it until this is done with it.
 */
export function openKept<Save>(owner: PaidOwner, site: string | null, token: string): PaidImage<Save> {
  const found = ownRecord(owner, site, token);
  if (found.state !== "kept") throw refusalFor(found);
  return new PaidImage(found as PaidRecord<Save>);
}

/** Deletes a kept image, or clears a warning. Only after someone was told what that means, and said yes. */
export function deleteKept(owner: PaidOwner, site: string | null, token: string): void {
  ownRecord(owner, site, token);
  try {
    remove(owner, token);
  } catch (err) {
    console.error("[images] couldn't delete a kept image:", (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name);
    throw new PaidRefused("cannot_keep", "RanknestAI couldn't change its data folder, so nothing was deleted. Try again.");
  }
}

/** What's waiting for someone, oldest first. Throws PaidRefused if that can't be read. */
export function waitingImages(doc: Doc): WaitingImage[] {
  let records: PaidRecord[];
  writeDown();
  try {
    records = readAll(doc).filter((r) => !state().live.has(r.token));
  } catch (err) {
    throw cannotCheck(err);
  }
  return records.flatMap((r) => {
    if (r.state === "sent") return [];
    const message =
      r.state === "kept"
        ? state().memory.has(r.token) && !r.link
          ? "This image is paid for but isn't saved. It's only in memory, because it couldn't be written to disk, so it'll be lost when RanknestAI closes. Saving it is free."
          : "This image is paid for but isn't saved. Saving it is free."
        : r.state === "lost"
          ? lostImage(r)
          : cannotTell(r.why);
    return [{ token: r.token, slide: r.owner.slide ?? null, state: r.state, message, at: r.at }];
  });
}

/* ───────────────────────────── deleting ───────────────────────────── */

/**
 * A carousel or thumbnail project was deleted, so what was kept for it goes too. With `slides`, only the
 * slides that aren't among them were. Whatever is being made or saved now is removed when that ends. It
 * never throws, because the carousel, project or slide is already gone.
 */
export function forgetPaidImages(doc: Doc, slides?: readonly string[]): void {
  const { live, memory, deleted } = state();
  try {
    if (!FOLDER.test(folderOf(doc))) return;
    const names = namesIn(dirOf(doc));
    const tokens = new Set(names.flatMap((n) => RECORD.exec(n)?.[1] ?? IMAGE.exec(n)?.[1] ?? []));
    for (const [token, { record }] of memory) if (record.owner.tool === doc.tool && record.owner.id === doc.id) tokens.add(token);
    for (const token of tokens) {
      if (live.has(token)) {
        if (!slides) deleted.add(folderOf(doc));
        continue;
      }
      if (slides) {
        const r = memory.get(token)?.record ?? (names.includes(`${token}.json`) ? parse(doc, `${token}.json`) : null);
        // An image whose record has gone was saved or deleted, and only its file was left.
        if (r && (!r.owner.slide || slides.includes(r.owner.slide))) continue;
      }
      remove(doc, token);
    }
  } catch (err) {
    console.error("[images] couldn't remove a deleted item's kept images:", (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name);
  }
}

const DAY = 24 * 60 * 60_000;

/**
 * Restoring a backup replaces the database, but not these. This removes what's left of carousels and
 * projects that aren't in it, once it's a week old, so there's time to undo the restore. If it can't be
 * sure that one has gone, it stays. It also removes the file of an image that was saved or deleted just
 * before the app closed, when its record had gone but its file hadn't. It looks at most once an hour, and
 * never throws.
 */
export async function forgetGone(now = Date.now()): Promise<void> {
  const s = state();
  if (now - s.looked < DAY / 24) return;
  s.looked = now;
  try {
    const docs = namesIn(paidImagesDir()).flatMap((name): Doc[] => {
      const [, tool, id] = FOLDER.exec(name) ?? [];
      return id ? [{ tool: tool as PaidOwner["tool"], id }] : [];
    });
    for (const doc of docs) {
      const names = namesIn(dirOf(doc));
      for (const name of names) {
        const token = IMAGE.exec(name)?.[1];
        if (token && !names.includes(`${token}.json`) && !s.live.has(token) && !s.memory.has(token)) remove(doc, token);
      }
    }
    const db = docs.length ? await pg() : null;
    if (!db) return;
    for (const doc of docs) {
      const records = readAll(doc);
      if (!records.length || records.some((r) => s.live.has(r.token) || !(now - Date.parse(r.at) > 7 * DAY))) continue;
      const { rows } = await db.query<{ id: string }>(`SELECT id::text AS id FROM ${doc.tool === "carousel" ? "carousels" : doc.tool === "flow" ? "flows" : "thumb_projects"} WHERE id = $1`, [doc.id]);
      if (!rows.length) forgetPaidImages(doc);
    }
  } catch (err) {
    console.error("[images] couldn't look for what's left of deleted items:", (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name);
  }
}

/** For tests: forgets what's in memory, as closing the app does. What's on disk stays. */
export function forgetPaidMemory(): void {
  if (process.env.NODE_ENV === "production") throw new Error("forgetPaidMemory is only for tests");
  const s = state();
  s.live.clear();
  s.memory.clear();
  s.deleted.clear();
  s.looked = 0;
}
