/**
 * GET /api/backup/download?kind=local|export&ref=… — streams a local backup (ref = its file name
 * in the backups folder) or a settings export (ref = its file name in .backup-work/exports) as
 * an attachment.
 * Only `.rnbackup` / `.rnsettings` files in those two folders can be reached; the file is never
 * read into memory.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { type NextRequest, NextResponse } from "next/server";
import { BadRequest } from "@/lib/backup/create";
import { resolveLocalRef } from "@/lib/backup/destinations/local";
import { BackupError } from "@/lib/backup/jobs";
import { exportsDir, safeId } from "@/lib/backup/paths";
import { BACKUP_EXT, SETTINGS_EXT } from "@/lib/backup/types";
import { fail, isCrossSite } from "../_lib/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function resolveExport(ref: string): Promise<string> {
  const notFound = new BackupError("not_found", "That file is no longer there. Export it again.");
  let name: string;
  try {
    name = safeId(ref);
  } catch {
    throw notFound;
  }
  const lower = name.toLowerCase();
  if (name !== ref || !(lower.endsWith(SETTINGS_EXT) || lower.endsWith(BACKUP_EXT))) throw notFound;
  const file = path.join(exportsDir(), name);
  const st = await fsp.lstat(file).catch(() => null);
  if (!st || !st.isFile()) throw notFound;
  return file;
}

export async function GET(req: NextRequest) {
  if (isCrossSite(req)) return NextResponse.json({ error: "cross_site" }, { status: 403 });
  try {
    const kind = req.nextUrl.searchParams.get("kind");
    const ref = req.nextUrl.searchParams.get("ref") ?? "";
    if (kind !== "local" && kind !== "export") throw new BadRequest("Unknown download.");
    const file = kind === "local" ? await resolveLocalRef(ref) : await resolveExport(ref);
    const size = (await fsp.stat(file)).size;
    const name = path.basename(file);
    const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    const stream = Readable.toWeb(fs.createReadStream(file, { highWaterMark: 1 << 20 })) as unknown as ReadableStream<Uint8Array>;
    return new Response(stream, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(size),
        "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return fail(err);
  }
}
