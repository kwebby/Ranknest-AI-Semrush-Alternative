/**
 * The `.rnbackup` container: a plain zip, written and read here with Node's own zlib.
 *
 * Why not fflate's streaming Zip/Unzip: a streaming zip writer does not know an entry's size
 * until it has written it, so it sets the "data descriptor" flag and puts the sizes AFTER the
 * data. That is legal, but a stored (uncompressed) entry then has no marker for where it ends,
 * and streaming readers — fflate's Unzip among them — can run past it. Media files are stored
 * rather than deflated (they are already compressed), so every backup has such entries.
 *
 * This writer never uses data descriptors. The archive is a file on disk, so it writes each
 * local header with placeholder sizes, streams the entry, then goes back and patches the CRC
 * and both sizes in place. Every local header is therefore complete, which is also what lets
 * readManifest() read the first entry without touching the rest of a multi-gigabyte file.
 *
 * Nothing holds a whole archive in memory: entries stream from disk through deflate straight
 * into the file (batched into 1 MiB writes), and reading streams back the same way. Each entry
 * is hashed (sha256) while it is written; `checksums.json`, always the last entry, lists them
 * and verifyArchive() recomputes every one before a restore trusts the file.
 *
 * Limits: no Zip64, so an archive (and any entry) must stay under 4 GB and hold at most
 * 65,535 entries. Both are refused with a plain message instead of writing a file that other
 * tools would misread. Server-only.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable, pipeline as streamPipeline } from "node:stream";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { BackupError } from "./jobs";
import { BACKUP_FORMAT, type BackupManifest } from "./types";

export const MANIFEST_ENTRY = "manifest.json";
export const CHECKSUMS_ENTRY = "checksums.json";
export const SETTINGS_ENTRY = "settings.rnsettings";

/** The largest archive, entry offset or entry size a zip without Zip64 can describe. */
export const ZIP_MAX_BYTES = 0xffffffff;
export const ZIP_MAX_ENTRIES = 0xffff;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const FLAG_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
/** "Made by" Unix, spec 2.0 — so unzip restores ordinary rw-r--r-- permissions. */
const MADE_BY = (3 << 8) | 20;
const FILE_ATTR = (0o100644 << 16) >>> 0;
const WRITE_BATCH = 1 << 20;
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;
const MAX_CHECKSUMS_BYTES = 64 * 1024 * 1024;

/** Already-compressed formats: deflating them again costs time and saves nothing. */
const STORED_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf", ".zip", ".gz", ".mp4", ".woff2"]);

export function isPrecompressed(name: string): boolean {
  return STORED_EXT.has(path.extname(name).toLowerCase());
}

/** One macrotask turn, so HTTP requests (job polls, Cancel) are answered between loop steps. */
export function breathe(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * A breathe() for loops with many small steps: it yields only once `everyMs` have passed since
 * the last yield. PGlite queries and small cached file reads resolve without ever reaching the
 * event loop's poll phase, so such a loop can otherwise starve every request for seconds.
 */
export function breather(everyMs = 40): () => Promise<void> {
  let last = Date.now();
  return async () => {
    if (Date.now() - last < everyMs) return;
    await breathe();
    last = Date.now();
  };
}

export function tooLargeError(): BackupError {
  return new BackupError(
    "internal",
    "This backup would be larger than 4 GB, which the backup format cannot hold yet. Remove old carousel images, thumbnails or X Master files in Storage & cleanup, then try again.",
  );
}

function tooManyEntriesError(): BackupError {
  return new BackupError(
    "internal",
    `This backup would hold more than ${ZIP_MAX_ENTRIES.toLocaleString("en-US")} files, which the backup format cannot hold yet. Remove old files in Storage & cleanup, then try again.`,
  );
}

function damaged(detail: string): BackupError {
  return new BackupError("corrupt", `This backup file is damaged or incomplete (${detail}). If it was copied or downloaded, try that again.`);
}

function notABackup(): BackupError {
  return new BackupError("incompatible", "This file is not a RanknestAI backup.");
}

/**
 * Entry names are relative, forward-slash paths with no empty, "." or ".." segments. Checked
 * on write (a bug here would produce a file other tools extract outside their folder) and on
 * read (a tampered archive must never write outside the staging folder).
 */
export function isSafeEntryName(name: string): boolean {
  if (!name || name.length > 1024) return false;
  if (name.includes("\\") || name.includes("\0") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  return name.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

async function readFully(fh: fsp.FileHandle, buf: Buffer, position: number): Promise<void> {
  let done = 0;
  while (done < buf.length) {
    const { bytesRead } = await fh.read(buf, done, buf.length - done, position + done);
    if (bytesRead === 0) throw damaged("it ends early");
    done += bytesRead;
  }
}

async function writeFully(fh: fsp.FileHandle, buf: Buffer, position: number): Promise<void> {
  let done = 0;
  while (done < buf.length) {
    const { bytesWritten } = await fh.write(buf, done, buf.length - done, position + done);
    done += bytesWritten;
  }
}

/* ───────────────────────────── writer ───────────────────────────── */

interface CentralRecord {
  name: Buffer;
  method: number;
  time: number;
  date: number;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
}

export interface AddEntryOptions {
  /** Store without deflate. Defaults to true for already-compressed media (isPrecompressed). */
  store?: boolean;
  signal?: AbortSignal;
  /** Called with each chunk's uncompressed length, for progress. */
  onBytes?: (bytes: number) => void;
}

export interface AddedEntry {
  size: number;
  compressed: number;
  sha256: string;
}

export class ArchiveWriter {
  /** sha256 of every entry written so far, keyed by entry name; becomes checksums.json. */
  readonly checksums: Record<string, string> = {};
  private pos = 0;
  private flushed = 0;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private readonly records: CentralRecord[] = [];
  private readonly names = new Set<string>();
  private done = false;

  private constructor(
    readonly filePath: string,
    private readonly fh: fsp.FileHandle,
  ) {}

  static async create(filePath: string): Promise<ArchiveWriter> {
    const fh = await fsp.open(filePath, "w", 0o600);
    return new ArchiveWriter(filePath, fh);
  }

  /** Bytes written so far (the archive's size once finish() returns). */
  get size(): number {
    return this.pos;
  }

  get entryCount(): number {
    return this.records.length;
  }

  addBuffer(name: string, data: Buffer, opts: AddEntryOptions = {}): Promise<AddedEntry> {
    return this.add(name, [data], opts);
  }

  /**
   * Opens the file BEFORE writing anything, so a file that vanished since it was listed throws
   * (ENOENT) with the archive untouched and the caller can simply skip it.
   */
  async addFile(name: string, filePath: string, opts: AddEntryOptions = {}): Promise<AddedEntry> {
    const fh = await fsp.open(filePath, "r");
    try {
      return await this.add(name, fh.createReadStream({ highWaterMark: WRITE_BATCH, autoClose: false }), opts);
    } finally {
      await fh.close().catch(() => undefined);
    }
  }

  /** Stream one entry into the archive. Entries land in the order they are added. */
  async add(
    name: string,
    source: Iterable<Buffer> | AsyncIterable<Buffer | string>,
    opts: AddEntryOptions = {},
    track = true,
  ): Promise<AddedEntry> {
    if (this.done) throw new Error("The archive is already finished.");
    if (!isSafeEntryName(name)) throw new Error(`Unsafe archive entry name: ${name}`);
    if (this.names.has(name)) throw new Error(`Duplicate archive entry: ${name}`);
    // One slot stays free for checksums.json.
    if (this.records.length >= ZIP_MAX_ENTRIES - 1) throw tooManyEntriesError();
    this.names.add(name);

    const store = opts.store ?? isPrecompressed(name);
    const method = store ? METHOD_STORE : METHOD_DEFLATE;
    const nameBuf = Buffer.from(name, "utf8");
    const offset = this.pos;
    const { time, date } = dosDateTime(new Date());
    const header = Buffer.alloc(30 + nameBuf.length);
    header.writeUInt32LE(SIG_LOCAL, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(FLAG_UTF8, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    // 14..25: CRC, compressed and uncompressed size — patched once the data is written.
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(0, 28);
    nameBuf.copy(header, 30);
    await this.write(header);

    let crc = 0;
    let size = 0;
    const hash = crypto.createHash("sha256");
    const dataStart = this.pos;
    const onBytes = opts.onBytes;
    const tap = async function* (src: AsyncIterable<Buffer | string>): AsyncGenerator<Buffer> {
      for await (const chunk of src) {
        const b = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        crc = zlib.crc32(b, crc);
        hash.update(b);
        size += b.length;
        if (size > ZIP_MAX_BYTES) throw tooLargeError();
        onBytes?.(b.length);
        yield b;
      }
    };
    const sink = async (src: AsyncIterable<Buffer>): Promise<void> => {
      for await (const chunk of src) await this.write(chunk);
    };
    const pipeOpts = opts.signal ? { signal: opts.signal } : {};
    const input = Readable.from(source as AsyncIterable<Buffer | string>, { objectMode: false });
    if (store) await pipeline(input, tap, sink, pipeOpts);
    else await pipeline(input, tap, zlib.createDeflateRaw({ level: 6 }), sink, pipeOpts);

    const compressed = this.pos - dataStart;
    if (this.pos > ZIP_MAX_BYTES) throw tooLargeError();
    const patch = Buffer.alloc(12);
    patch.writeUInt32LE(crc >>> 0, 0);
    patch.writeUInt32LE(compressed, 4);
    patch.writeUInt32LE(size, 8);
    if (offset >= this.flushed) patch.copy(header, 14); // still in the write batch
    else await writeFully(this.fh, patch, offset + 14);

    this.records.push({ name: nameBuf, method, time, date, crc: crc >>> 0, compressed, size, offset });
    const sha256 = hash.digest("hex");
    if (track) this.checksums[name] = sha256;
    return { size, compressed, sha256 };
  }

  /** Write checksums.json, the central directory and the end record, then close the file. */
  async finish(): Promise<{ bytes: number; entries: number }> {
    await this.add(CHECKSUMS_ENTRY, [Buffer.from(JSON.stringify(this.checksums))], { store: false }, false);
    const cdStart = this.pos;
    for (const r of this.records) {
      const h = Buffer.alloc(46 + r.name.length);
      h.writeUInt32LE(SIG_CENTRAL, 0);
      h.writeUInt16LE(MADE_BY, 4);
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(FLAG_UTF8, 8);
      h.writeUInt16LE(r.method, 10);
      h.writeUInt16LE(r.time, 12);
      h.writeUInt16LE(r.date, 14);
      h.writeUInt32LE(r.crc, 16);
      h.writeUInt32LE(r.compressed, 20);
      h.writeUInt32LE(r.size, 24);
      h.writeUInt16LE(r.name.length, 28);
      // 30 extra, 32 comment, 34 disk, 36 internal attributes: all zero.
      h.writeUInt32LE(FILE_ATTR, 38);
      h.writeUInt32LE(r.offset, 42);
      r.name.copy(h, 46);
      await this.write(h);
    }
    const cdSize = this.pos - cdStart;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(SIG_END, 0);
    end.writeUInt16LE(this.records.length, 8);
    end.writeUInt16LE(this.records.length, 10);
    end.writeUInt32LE(cdSize, 12);
    end.writeUInt32LE(cdStart, 16);
    await this.write(end);
    if (this.pos > ZIP_MAX_BYTES) throw tooLargeError();
    await this.flush();
    this.done = true;
    await this.fh.close();
    return { bytes: this.pos, entries: this.records.length };
  }

  /** Close and delete a half-written archive. Safe to call more than once. */
  async abort(): Promise<void> {
    if (!this.done) {
      this.done = true;
      await this.fh.close().catch(() => undefined);
    }
    await fsp.rm(this.filePath, { force: true }).catch(() => undefined);
  }

  private async write(buf: Buffer): Promise<void> {
    this.pending.push(buf);
    this.pendingBytes += buf.length;
    this.pos += buf.length;
    if (this.pendingBytes >= WRITE_BATCH) await this.flush();
  }

  private async flush(): Promise<void> {
    if (!this.pendingBytes) return;
    const buf = this.pending.length === 1 ? this.pending[0] : Buffer.concat(this.pending, this.pendingBytes);
    const at = this.flushed;
    this.flushed += this.pendingBytes;
    this.pending = [];
    this.pendingBytes = 0;
    await writeFully(this.fh, buf, at);
  }
}

/* ───────────────────────────── reader ───────────────────────────── */

export interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  /** Offset of the entry's local header. */
  offset: number;
}

/** Random-access reader over the central directory. Opens the file only while it reads. */
export class ArchiveReader {
  private readonly byName: Map<string, ZipEntry>;

  private constructor(
    readonly filePath: string,
    readonly size: number,
    readonly entries: ZipEntry[],
  ) {
    this.byName = new Map(entries.map((e) => [e.name, e]));
  }

  static async open(filePath: string): Promise<ArchiveReader> {
    const st = await fsp.stat(filePath);
    if (!st.isFile()) throw notABackup();
    if (st.size > ZIP_MAX_BYTES) {
      throw new BackupError("incompatible", "This backup is larger than 4 GB, which this version of RanknestAI cannot read.");
    }
    if (st.size < 22) throw notABackup();
    const fh = await fsp.open(filePath, "r");
    try {
      const tailLen = Math.min(st.size, 22 + 0xffff);
      const tail = Buffer.alloc(tailLen);
      await readFully(fh, tail, st.size - tailLen);
      let at = -1;
      for (let i = tailLen - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) === SIG_END) {
          at = i;
          break;
        }
      }
      if (at < 0) throw damaged("its file index is missing");
      const total = tail.readUInt16LE(at + 10);
      const cdSize = tail.readUInt32LE(at + 12);
      const cdOffset = tail.readUInt32LE(at + 16);
      if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
        throw new BackupError("incompatible", "This backup uses a large-archive format this version of RanknestAI cannot read.");
      }
      if (cdOffset + cdSize > st.size) throw damaged("its file index points past the end");
      const cd = Buffer.alloc(cdSize);
      await readFully(fh, cd, cdOffset);

      const entries: ZipEntry[] = [];
      const seen = new Set<string>();
      let p = 0;
      for (let i = 0; i < total; i++) {
        if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG_CENTRAL) throw damaged("its file index is unreadable");
        const nameLen = cd.readUInt16LE(p + 28);
        const extraLen = cd.readUInt16LE(p + 30);
        const commentLen = cd.readUInt16LE(p + 32);
        if (p + 46 + nameLen > cd.length) throw damaged("its file index is unreadable");
        const entry: ZipEntry = {
          name: cd.toString("utf8", p + 46, p + 46 + nameLen),
          flags: cd.readUInt16LE(p + 8),
          method: cd.readUInt16LE(p + 10),
          crc: cd.readUInt32LE(p + 16),
          compressedSize: cd.readUInt32LE(p + 20),
          size: cd.readUInt32LE(p + 24),
          offset: cd.readUInt32LE(p + 42),
        };
        if (entry.compressedSize === 0xffffffff || entry.size === 0xffffffff || entry.offset === 0xffffffff) {
          throw new BackupError("incompatible", "This backup uses a large-archive format this version of RanknestAI cannot read.");
        }
        if (seen.has(entry.name)) throw damaged(`"${entry.name}" appears twice`);
        seen.add(entry.name);
        entries.push(entry);
        p += 46 + nameLen + extraLen + commentLen;
      }
      entries.sort((a, b) => a.offset - b.offset);
      return new ArchiveReader(filePath, st.size, entries);
    } finally {
      await fh.close();
    }
  }

  get(name: string): ZipEntry | undefined {
    return this.byName.get(name);
  }

  /** Where the entry's data starts, read from its local header. */
  private async dataStart(entry: ZipEntry): Promise<number> {
    const fh = await fsp.open(this.filePath, "r");
    try {
      const head = Buffer.alloc(30);
      await readFully(fh, head, entry.offset);
      if (head.readUInt32LE(0) !== SIG_LOCAL) throw damaged(`"${entry.name}" is not where the index says`);
      const start = entry.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      if (start + entry.compressedSize > this.size) throw damaged(`"${entry.name}" runs past the end`);
      return start;
    } finally {
      await fh.close();
    }
  }

  /**
   * The entry's uncompressed bytes as a stream of chunks. Size and CRC are checked at the end,
   * so a consumer that reaches the end of the iteration has provably intact data.
   */
  async *chunks(entry: ZipEntry, signal?: AbortSignal): AsyncGenerator<Buffer> {
    if (entry.method !== METHOD_STORE && entry.method !== METHOD_DEFLATE) {
      throw new BackupError("incompatible", `This backup stores "${entry.name}" in a way RanknestAI cannot read.`);
    }
    let crc = 0;
    let size = 0;
    if (entry.compressedSize > 0) {
      const start = await this.dataStart(entry);
      const src = fs.createReadStream(this.filePath, {
        start,
        end: start + entry.compressedSize - 1,
        highWaterMark: WRITE_BATCH,
      });
      const out: Readable =
        entry.method === METHOD_DEFLATE ? streamPipeline(src, zlib.createInflateRaw(), () => undefined) : src;
      try {
        for await (const chunk of out as AsyncIterable<Buffer>) {
          if (signal?.aborted) throw new BackupError("canceled", "Canceled.");
          crc = zlib.crc32(chunk, crc);
          size += chunk.length;
          if (size > entry.size) throw damaged(`"${entry.name}" is longer than recorded`);
          yield chunk;
        }
      } catch (err) {
        if (err instanceof BackupError) throw err;
        throw damaged(`"${entry.name}" could not be decompressed`);
      } finally {
        src.destroy();
        if (out !== src) out.destroy();
      }
    }
    if (size !== entry.size || crc >>> 0 !== entry.crc) throw damaged(`"${entry.name}" does not match its checksum`);
  }

  async readBuffer(entry: ZipEntry, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
    if (entry.size > maxBytes) throw damaged(`"${entry.name}" is unexpectedly large`);
    const parts: Buffer[] = [];
    for await (const chunk of this.chunks(entry, signal)) parts.push(chunk);
    return Buffer.concat(parts);
  }

  /** Write the entry to `toPath` (which must not exist yet). */
  async extract(entry: ZipEntry, toPath: string, signal?: AbortSignal, onBytes?: (n: number) => void): Promise<void> {
    const chunks = this.chunks(entry, signal);
    const counted = async function* (): AsyncGenerator<Buffer> {
      for await (const c of chunks) {
        onBytes?.(c.length);
        yield c;
      }
    };
    await pipeline(Readable.from(counted()), fs.createWriteStream(toPath, { flags: "wx", mode: 0o644 }));
  }

  async sha256(entry: ZipEntry, signal?: AbortSignal, onBytes?: (n: number) => void): Promise<string> {
    const hash = crypto.createHash("sha256");
    for await (const chunk of this.chunks(entry, signal)) {
      hash.update(chunk);
      onBytes?.(chunk.length);
    }
    return hash.digest("hex");
  }
}

/**
 * Recompute every entry's sha256 and compare it with checksums.json. Also checks that the
 * two lists match exactly and that the manifest is the first entry. Throws BackupError
 * ("corrupt") on the first difference.
 */
export async function verifyArchive(
  reader: ArchiveReader,
  opts: { signal?: AbortSignal; onProgress?: (doneBytes: number, totalBytes: number) => void } = {},
): Promise<{ entries: number; bytes: number }> {
  if (reader.entries[0]?.name !== MANIFEST_ENTRY) throw damaged("it does not start with a manifest");
  const sumsEntry = reader.get(CHECKSUMS_ENTRY);
  if (!sumsEntry) throw damaged("its checksum list is missing");
  let sums: Record<string, string>;
  try {
    sums = JSON.parse((await reader.readBuffer(sumsEntry, MAX_CHECKSUMS_BYTES, opts.signal)).toString("utf8"));
  } catch (err) {
    if (err instanceof BackupError) throw err;
    throw damaged("its checksum list is unreadable");
  }
  if (!sums || typeof sums !== "object" || Array.isArray(sums)) throw damaged("its checksum list is unreadable");
  const entries = reader.entries.filter((e) => e.name !== CHECKSUMS_ENTRY);
  if (entries.length !== Object.keys(sums).length) throw damaged("the checksum list does not match its contents");
  const total = entries.reduce((n, e) => n + e.size, 0);
  const pause = breather();
  let done = 0;
  for (const entry of entries) {
    await pause();
    const expected = sums[entry.name];
    if (typeof expected !== "string") throw damaged(`"${entry.name}" has no checksum`);
    const actual = await reader.sha256(entry, opts.signal, (n) => {
      done += n;
      opts.onProgress?.(done, total);
    });
    if (actual !== expected) throw damaged(`"${entry.name}" does not match its checksum`);
  }
  return { entries: entries.length, bytes: total };
}

/**
 * The backup's manifest, read from the FIRST entry only — a few KB, however large the file.
 * Throws BackupError: "incompatible" when the file is not a RanknestAI backup at all,
 * "corrupt" when it is one but the manifest is damaged.
 */
export async function readManifest(filePath: string): Promise<BackupManifest> {
  const st = await fsp.stat(filePath);
  if (!st.isFile()) throw notABackup();
  const fh = await fsp.open(filePath, "r");
  let data: Buffer;
  try {
    const head = Buffer.alloc(30);
    const { bytesRead } = await fh.read(head, 0, 30, 0);
    if (bytesRead < 30 || head.readUInt32LE(0) !== SIG_LOCAL) throw notABackup();
    const flags = head.readUInt16LE(6);
    const method = head.readUInt16LE(8);
    const crc = head.readUInt32LE(14);
    const compressed = head.readUInt32LE(18);
    const size = head.readUInt32LE(22);
    const nameLen = head.readUInt16LE(26);
    const extraLen = head.readUInt16LE(28);
    const nameBuf = Buffer.alloc(nameLen);
    await readFully(fh, nameBuf, 30);
    if (nameBuf.toString("utf8") !== MANIFEST_ENTRY) throw notABackup();
    if (flags & FLAG_DESCRIPTOR) {
      // Written by another tool that put the sizes after the data: use the central directory.
      await fh.close().catch(() => undefined);
      const reader = await ArchiveReader.open(filePath);
      const entry = reader.get(MANIFEST_ENTRY);
      if (!entry) throw notABackup();
      return parseManifest(await reader.readBuffer(entry, MAX_MANIFEST_BYTES));
    }
    if (size > MAX_MANIFEST_BYTES || compressed > MAX_MANIFEST_BYTES) throw damaged("its manifest is unexpectedly large");
    const raw = Buffer.alloc(compressed);
    await readFully(fh, raw, 30 + nameLen + extraLen);
    if (method === METHOD_STORE) data = raw;
    else if (method === METHOD_DEFLATE) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: MAX_MANIFEST_BYTES });
      } catch {
        throw damaged("its manifest could not be decompressed");
      }
    } else throw notABackup();
    if (data.length !== size || zlib.crc32(data) >>> 0 !== crc) throw damaged("its manifest does not match its checksum");
  } finally {
    await fh.close().catch(() => undefined);
  }
  return parseManifest(data);
}

function parseManifest(data: Buffer): BackupManifest {
  let json: unknown;
  try {
    json = JSON.parse(data.toString("utf8"));
  } catch {
    throw damaged("its manifest is unreadable");
  }
  if (!json || typeof json !== "object" || (json as { format?: unknown }).format !== BACKUP_FORMAT) throw notABackup();
  return json as BackupManifest;
}
