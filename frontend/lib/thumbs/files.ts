/**
 * Where Thumb AI keeps image bytes.
 *
 * NOT `public/`. Next's production
 * server only serves what was there at BUILD time, so anything written at
 * runtime 404s, though it works in dev. Everything goes to
 * SEOFY_DATA_DIR and is streamed back through /api/thumbs/file.
 *
 * Server-only.
 */

import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fetchPublicBytes } from "@/lib/http/publicUrl";

/** Rejects path traversal: a single optional subdir, then a simple filename. */
const NAME_RE = /^(?:[A-Za-z0-9_-]{1,64}\/)?[A-Za-z0-9_-]{1,80}\.[a-z0-9]{1,5}$/;

// The image API rejects application/octet-stream, so an extension missing here used to
// make an otherwise valid upload fail at generation time rather than at upload time.
const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  jfif: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  tif: "image/tiff",
  tiff: "image/tiff",
  svg: "image/svg+xml",
};

export function thumbFilesDir(): string {
  const base = process.env.SEOFY_DATA_DIR || join(process.cwd(), ".data");
  return join(base, "thumb-files");
}

export function thumbFileUrl(name: string): string {
  return `/api/thumbs/file?name=${encodeURIComponent(name)}`;
}

export function mimeFor(name: string): string {
  // These files only ever arrive through an image/* upload check, so defaulting to PNG is
  // both safer and more useful than octet-stream, which the image API refuses outright.
  return MIME[(name.split(".").pop() || "").toLowerCase()] ?? "image/png";
}

function safeExt(fileName: string, type: string): string {
  const raw = (fileName.split(".").pop() || type.split("/").pop() || "png")
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 5)
    .toLowerCase();
  return raw || "png";
}

/** With the same `id` (a UUID), it's the same file and URL every time. */
export async function saveThumbFile(
  data: ArrayBuffer | Buffer,
  opts: { fileName?: string; type?: string; subdir?: string; id?: string } = {},
): Promise<{ name: string; url: string }> {
  const ext = safeExt(opts.fileName ?? "", opts.type ?? "");
  const sub = opts.subdir?.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  const base = `${opts.id ?? randomUUID()}.${ext}`;
  const name = sub ? `${sub}/${base}` : base;
  if (!NAME_RE.test(name)) throw new Error("not a name this store uses");
  await mkdir(sub ? join(thumbFilesDir(), sub) : thumbFilesDir(), { recursive: true });
  await writeFile(join(thumbFilesDir(), name), Buffer.from(data as ArrayBuffer));
  return { name, url: thumbFileUrl(name) };
}

export async function readThumbFile(name: string): Promise<Buffer | null> {
  if (!NAME_RE.test(name)) return null; // no path traversal
  try {
    return await readFile(join(thumbFilesDir(), name));
  } catch {
    return null;
  }
}

/**
 * Delete one stored image by its (validated) name. Deleting a project or template leaves its
 * images on disk; Storage & cleanup calls this once nothing refers to the file any more. False
 * when the name is not one this store writes, or the file was already gone.
 */
export async function deleteThumbFile(name: string): Promise<boolean> {
  if (!NAME_RE.test(name)) return false; // no path traversal
  try {
    await unlink(join(thumbFilesDir(), name));
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy a remote thumbnail into local storage.
 *
 * Fetched templates MUST be mirrored rather than hotlinked: i.ytimg.com URLs are stable
 * today but the template library is meant to outlive the source video, and a template
 * whose picture disappears when a creator deletes their upload is not a template.
 */
export async function mirrorRemoteImage(
  url: string,
  subdir?: string,
  fallbacks: string[] = [],
): Promise<{ name: string; url: string } | null> {
  for (const candidate of [url, ...fallbacks]) {
    if (!candidate) continue;
    try {
      // The address comes with the request: only a public one is read, every redirect checked
      // (lib/http/publicUrl), so a template cannot mirror this machine's own API into the store.
      const res = await fetchPublicBytes(candidate, { maxBytes: 25 * 1024 * 1024, timeoutMs: 30_000, accept: "image/*" });
      if (!res) continue; // this variant does not exist (or is not public) — try a smaller one
      const type = res.contentType ?? "image/jpeg";
      if (!type.startsWith("image/")) continue;
      const buf = res.buf;
      if (!buf.byteLength) continue;
      return await saveThumbFile(buf, {
        fileName: candidate.split("/").pop() ?? "thumb.jpg",
        type,
        subdir,
      });
    } catch {
      /* try the next variant */
    }
  }
  return null;
}
