/**
 * Writable file store for carousel assets the USER supplies at runtime — attached
 * slide photos, brand logos, PDFs, and uploaded template slides.
 *
 * These CANNOT live in public/: a built app only serves the files that were there when it
 * was built, so an upload would save "successfully" and then 404 in the <img> preview.
 * Everything goes to SEOFY_DATA_DIR/carousel-files (a local .data/ in dev) and is streamed back via
 * GET /api/carousels/file — the same pattern generated slides use (see lib/ai/image.ts).
 *
 * Server-only.
 */

import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { fetchPublicBytes } from "@/lib/http/publicUrl";

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
};

/** "<uuid>.png" or "<template id>/1.png" — one optional subdir, no traversal. */
const NAME_RE = /^[A-Za-z0-9_-]{1,64}(\/[A-Za-z0-9_-]{1,64})?\.[A-Za-z0-9]{1,5}$/;

export function carouselFilesDir(): string {
  const base = process.env.SEOFY_DATA_DIR || join(process.cwd(), ".data");
  return join(base, "carousel-files");
}

export function mimeFor(name: string): string {
  return MIME[(name.split(".").pop() || "").toLowerCase()] ?? "application/octet-stream";
}

/** The URL that serves a stored file back to the browser. */
export function fileUrl(name: string): string {
  return `/api/carousels/file?name=${encodeURIComponent(name)}`;
}

function safeExt(fileName: string, type: string): string {
  const raw = (fileName.split(".").pop() || type.split("/").pop() || "png").replace(/[^a-z0-9]/gi, "").slice(0, 5).toLowerCase();
  return raw || "png";
}

/**
 * Persist an uploaded file. `subdir` groups a template's slides together
 * (carousel-files/<template id>/1.png). Returns the stored name + its serve URL.
 */
export async function saveCarouselFile(
  data: ArrayBuffer | Buffer,
  opts: { fileName?: string; type?: string; subdir?: string; index?: number },
): Promise<{ name: string; url: string }> {
  const ext = safeExt(opts.fileName ?? "", opts.type ?? "");
  const sub = opts.subdir?.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  const base = opts.index != null ? `${opts.index}.${ext}` : `${randomUUID()}.${ext}`;
  const name = sub ? `${sub}/${base}` : base;
  const dir = sub ? join(carouselFilesDir(), sub) : carouselFilesDir();
  await mkdir(dir, { recursive: true });
  await writeFile(join(carouselFilesDir(), name), Buffer.from(data as ArrayBuffer));
  return { name, url: fileUrl(name) };
}

/** The slides of a template the user added, in order. Empty for any other id, or when its files are gone. */
export async function templateSlides(id: string): Promise<string[]> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return []; // no path traversal
  const files = await readdir(join(carouselFilesDir(), id)).catch(() => []);
  return files
    .filter((f) => /\.(jpe?g|png|webp|gif)$/i.test(f))
    .sort((a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0))
    .map((f) => fileUrl(`${id}/${f}`));
}

/** Read a stored file by its (validated) name. */
export async function readCarouselFile(name: string): Promise<Buffer | null> {
  if (!NAME_RE.test(name)) return null; // no path traversal
  try {
    return await readFile(join(carouselFilesDir(), name));
  } catch {
    return null;
  }
}

/**
 * Delete one stored upload by its (validated) name. No delete path removes these files, so
 * Storage & cleanup calls this once nothing refers to the file any more. False when the name
 * is not one this store writes, or the file was already gone.
 */
export async function deleteCarouselFile(name: string): Promise<boolean> {
  if (!NAME_RE.test(name)) return false; // no path traversal
  try {
    await unlink(join(carouselFilesDir(), name));
    return true;
  } catch {
    return false;
  }
}

/** A remote reference image past this is not read (a slide reference is a few MB at most). */
const MAX_REMOTE_IMAGE_BYTES = 25 * 1024 * 1024;

/**
 * Resolve ANY carousel image reference to bytes + mime, whichever store it lives in:
 * a data-dir upload (/api/carousels/file?name=…), a generated slide
 * (/api/carousels/img?name=…), a bundled asset (/carousel-refs/…), or a remote URL.
 * Shared by the vision analyzer and the gpt-image-2 reference loader so every code
 * path accepts every kind of reference.
 */
export async function resolveImage(ref: string): Promise<{ buf: Buffer; mime: string } | null> {
  if (!ref) return null;
  try {
    if (/^data:/i.test(ref)) {
      const m = ref.match(/^data:([^;,]+)[^,]*,([\s\S]*)$/);
      return m ? { buf: Buffer.from(m[2], "base64"), mime: m[1] } : null;
    }
    if (/^https?:\/\//i.test(ref)) {
      // The crawler sidecar listens on 127.0.0.1:8800 and the app server on 7171, so a
      // client-supplied http ref is otherwise a server-side request forgery primitive. A text
      // check of the host missed public names for private addresses (127.0.0.1.nip.io) and
      // redirects: lib/http/publicUrl checks every hop as it connects.
      const res = await fetchPublicBytes(ref, { maxBytes: MAX_REMOTE_IMAGE_BYTES, timeoutMs: 20_000, accept: "image/*,*/*;q=0.5" });
      return res ? { buf: res.buf, mime: res.contentType || "image/png" } : null;
    }
    const stored = ref.match(/\/api\/carousels\/file\?name=([^&]+)/);
    if (stored) {
      const name = decodeURIComponent(stored[1]);
      const buf = await readCarouselFile(name);
      return buf ? { buf, mime: mimeFor(name) } : null;
    }
    // Thumb AI stores its template art and user uploads in a separate directory; the
    // reference loader is shared, so it has to resolve those too.
    const thumb = ref.match(/\/api\/thumbs\/file\?name=([^&]+)/);
    if (thumb) {
      const { readThumbFile, mimeFor: thumbMime } = await import("../thumbs/files");
      const name = decodeURIComponent(thumb[1]);
      const buf = await readThumbFile(name);
      return buf ? { buf, mime: thumbMime(name) } : null;
    }
    const generated = ref.match(/\/api\/carousels\/img\?name=([^&]+)/);
    if (generated) {
      const { readCarouselImage } = await import("../ai/image");
      const buf = await readCarouselImage(decodeURIComponent(generated[1]));
      return buf ? { buf, mime: "image/png" } : null;
    }
    // A bundled public asset (e.g. /carousel-refs/<template id>/cover.webp).
    //
    // This branch is the fallback for ANY ref that matched none of the patterns above, and
    // some refs are client-supplied (Thumb AI posts spec.subject.imageRef straight from the
    // browser). Without a containment check, "../../../../etc/passwd" resolves cleanly out
    // of the app directory and its bytes get uploaded to the image API as a reference.
    const base = resolve(process.cwd(), "public");
    const abs = resolve(base, ref.replace(/^\//, ""));
    if (abs !== base && !abs.startsWith(base + sep)) return null;
    const buf = await readFile(abs);
    return { buf, mime: mimeFor(abs) };
  } catch {
    return null;
  }
}
