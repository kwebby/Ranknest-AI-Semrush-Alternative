/**
 * A social post's image in its export — the same for every way a post leaves AI Flow: the canvas's
 * downloads (POST /api/flow/export), the PDF (lib/flow/pdf exportFlowPdf, also AI chat's flow_export
 * pdf and its print view) and AI chat's flow_export md / html / docx.
 *
 * HTML, Word and the PDF embed it as a data: URI under the title (lib/flow/export withImage, whose CSP
 * lets only that inline image draw); Markdown cannot hold a picture, so the post and its image
 * travel together in a .zip, the .md pointing at the file beside it.
 *
 * Only the images AI Flow itself makes are read (lib/flow/postImage saves them under
 * thumb-files/flow/): a URL from anywhere else, or a path trick, is not followed.
 *
 * Server-only.
 */

import { zipSync } from "fflate";
import { exportSlug, markdownWithImage, type ExportImage } from "./export";
import { imageSize, MIME_OF } from "./raster";
import { postImageOf } from "./socialImages";

const POST_IMAGE_URL_RE = /^\/api\/thumbs\/file\?name=(flow(?:%2F|\/)[A-Za-z0-9_-]{1,80}\.(?:png|jpg|webp))$/;

export interface PostImageFile {
  buf: Buffer;
  mime: string;
  ext: string;
}

/** The bytes of one of AI Flow's post images, by its URL; null for any other URL or a missing file. */
export async function readPostImageFile(url: unknown): Promise<PostImageFile | null> {
  const m = typeof url === "string" ? POST_IMAGE_URL_RE.exec(url) : null;
  if (!m) return null;
  const { readThumbFile, mimeFor } = await import("@/lib/thumbs/files");
  const name = decodeURIComponent(m[1]);
  const buf = await readThumbFile(name).catch(() => null);
  if (!buf) return null;
  return { buf, mime: mimeFor(name), ext: name.split(".").pop() ?? "png" };
}

/** The image a stored post node carries (its `data.image`), read for an export; null when it has none. */
export async function postImageFileOf(data: Record<string, unknown> | null | undefined): Promise<PostImageFile | null> {
  if (!data || data.kind !== "social") return null;
  const image = postImageOf(data.image);
  return image ? readPostImageFile(image.url) : null;
}

export const exportImageAlt = (title: string): string => `Image for “${title.slice(0, 120)}”`;

/** The image as the HTML, Word and print files embed it (with its pixel size, for width/height). */
export function embeddedImage(file: PostImageFile, title: string): ExportImage {
  const size = imageSize(file.buf);
  return {
    // Typed by its bytes: a file kept as the model made it may not be what its name says.
    dataUri: `data:${size ? MIME_OF[size.type] : file.mime};base64,${file.buf.toString("base64")}`,
    alt: exportImageAlt(title),
    ...(size ? { w: size.width, h: size.height } : {}),
  };
}

/** A post's Markdown and its image as one .zip: "<slug>.md" pointing at "<slug>.<ext>" beside it. */
export function zipPostWithImage(markdown: string, title: string, file: PostImageFile): { body: Uint8Array; fileName: string } {
  const slug = exportSlug(title.slice(0, 120));
  const imageName = `${slug}.${file.ext}`;
  const body = zipSync({
    [`${slug}.md`]: new TextEncoder().encode(markdownWithImage(markdown, imageName, exportImageAlt(title))),
    // Already compressed: stored, not deflated again.
    [imageName]: [new Uint8Array(file.buf), { level: 0 }],
  });
  return { body, fileName: `${slug}.zip` };
}
