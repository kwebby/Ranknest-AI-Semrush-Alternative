/**
 * POST /api/backup/upload?name=<file name> — raw file body → { ref, name, bytes }.
 *
 * The page streams a `.rnbackup` or
 * `.rnsettings` here and gets back a ref for /api/backup/restore/inspect or
 * /api/settings-transfer/inspect (`{ kind: "upload", ref }`). The body goes straight to
 * `.backup-work/incoming` on disk, never into memory, capped at 8 GB.
 *
 * This is the one write in the feature that cannot be JSON, so refuseCrossSite() does not fit.
 * It requires the custom `X-Ranknest-Upload: 1` header instead: a page on another site cannot
 * send a custom header without a CORS preflight, which nothing here answers. A browser's
 * `Sec-Fetch-Site: cross-site`, a foreign Origin, and a Host this app doesn't answer to are refused
 * as well (isCrossSite) — the last because a DNS-rebound page counts as same-origin and CAN
 * send the custom header.
 *
 * middleware.ts does not run on this route (see its matcher): Next copies the body of every
 * request the middleware sees and that copy ends the body at 10 MB, which turned real backups
 * into truncated uploads that only failed later as "damaged". So the host check (isCrossSite) runs here,
 * before the body is read. And the file is only accepted when the bytes received
 * match the declared Content-Length: anything that ends a body early must never produce a ref.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { type NextRequest, NextResponse } from "next/server";
import { BadRequest } from "@/lib/backup/create";
import { holdWorkPath } from "@/lib/backup/files";
import { BackupError } from "@/lib/backup/jobs";
import { ensureDir, incomingDir } from "@/lib/backup/paths";
import { BACKUP_EXT, SETTINGS_EXT, formatBytes } from "@/lib/backup/types";
import { fail, isCrossSite } from "../_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 8 * 1024 ** 3;

class TooLarge extends Error {}
class CutShort extends Error {}

function freeBytes(dir: string): number | null {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  if (req.headers.get("x-ranknest-upload") !== "1" || isCrossSite(req)) {
    return NextResponse.json({ error: "Uploads must come from RanknestAI itself.", code: "forbidden" }, { status: 403 });
  }
  let dest = "";
  let release: (() => void) | null = null;
  try {
    const rawName = path.basename((req.nextUrl.searchParams.get("name") ?? "").replace(/\\/g, "/")).trim();
    const lower = rawName.toLowerCase();
    const ext = lower.endsWith(BACKUP_EXT) ? BACKUP_EXT : lower.endsWith(SETTINGS_EXT) ? SETTINGS_EXT : null;
    if (!ext) throw new BadRequest(`Choose a RanknestAI backup (${BACKUP_EXT}) or settings file (${SETTINGS_EXT}).`);
    if (!req.body) throw new BadRequest("The file was empty.");
    const lengthHeader = req.headers.get("content-length");
    const declared = lengthHeader === null || lengthHeader.trim() === "" ? NaN : Number(lengthHeader);
    if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) throw new TooLarge();

    const dir = ensureDir(incomingDir());
    const free = freeBytes(dir);
    if (free !== null && Number.isFinite(declared) && declared > 0 && free < declared + 64 * 1024 * 1024) {
      throw new BackupError("disk_full", `Not enough free disk space for this file (${formatBytes(declared)}).`);
    }
    const ref = `upload-${randomUUID()}${ext}`;
    dest = path.join(dir, ref);
    release = holdWorkPath(dest);
    let bytes = 0;
    const cap = async function* (src: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
      for await (const chunk of src) {
        bytes += chunk.length;
        if (bytes > MAX_UPLOAD_BYTES) throw new TooLarge();
        yield chunk;
      }
    };
    await pipeline(
      Readable.fromWeb(req.body as unknown as WebReadableStream<Uint8Array>),
      cap,
      fs.createWriteStream(dest, { flags: "wx", mode: 0o600 }),
      { signal: req.signal },
    );
    if (bytes === 0) throw new BadRequest("The file was empty.");
    if (Number.isFinite(declared) && bytes !== declared) throw new CutShort();
    return NextResponse.json({ ref, name: rawName.slice(0, 200), bytes });
  } catch (err) {
    if (dest) await fsp.rm(dest, { force: true }).catch(() => undefined);
    if (err instanceof CutShort) {
      return NextResponse.json(
        { error: "The upload was cut short, so the file was not kept. Try again.", code: "bad_request" },
        { status: 400 },
      );
    }
    if (err instanceof TooLarge) {
      return NextResponse.json({ error: "That file is larger than 8 GB, which is more than any backup can be.", code: "bad_request" }, { status: 413 });
    }
    if ((err as NodeJS.ErrnoException)?.code === "ENOSPC") return fail(new BackupError("disk_full", "The disk filled up during the upload."));
    if (req.signal.aborted || (err as Error)?.name === "AbortError") {
      return NextResponse.json({ error: "The upload was interrupted.", code: "canceled" }, { status: 400 });
    }
    return fail(err);
  } finally {
    release?.();
  }
}
